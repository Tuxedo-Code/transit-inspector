import { entryId, isListed, type RawEntry, toRow } from "./har";
import type { RequestRow } from "./model";
import type { Sink } from "./sources/source";

export const MAX_ROWS = 1000;

type Listener = (rows: readonly RequestRow[]) => void;

/** The entries of the current page load, leaving out earlier loads' entries that DevTools kept (its "Keep log"). */
function onPage(entries: RawEntry[], currentPage: string | undefined): RawEntry[] {
  if (currentPage === undefined) return entries;
  return entries.filter((raw) => raw.entry.pageref === undefined || raw.entry.pageref === currentPage);
}

/**
 * Holds the captured rows in start-time order and keeps them in sync with a source.
 * Rows are converted asynchronously (bodies are read lazily), so results from before
 * a `replace` or `clear` are discarded via a generation counter.
 */
export class RequestStore implements Sink {
  private rows: RequestRow[] = [];
  private readonly known = new Map<string, RequestRow>();
  /** Ids the user cleared; ignored if a later `replace` brings them back. */
  private readonly cleared = new Set<string>();
  /**
   * Ids of earlier page loads that a `replace` without "Keep log" left out, while DevTools still lists them. Turning
   * "Keep log" on later doesn't bring them back.
   */
  private readonly leftOut = new Set<string>();
  /**
   * Order in which entries arrived from the source. HAR start times only have millisecond precision,
   * so requests often share one; arrival order (DevTools lists entries in start order) breaks the tie.
   */
  private readonly arrival = new Map<string, number>();
  private nextArrival = 0;
  /** The newest entry being converted per request; an older conversion that finishes later is discarded. */
  private readonly latest = new Map<string, RawEntry>();
  private generation = 0;
  /** "Keep log": a `replace` drops nothing, so rows from earlier page loads stay. */
  private keepLog = false;
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.rows);
    return () => this.listeners.delete(listener);
  }

  getRows(): readonly RequestRow[] {
    return this.rows;
  }

  /** Finished entries replace rows read earlier, e.g. from a `replace` while their request was in flight. */
  add(entries: RawEntry[]): void {
    this.ingest(entries, true);
  }

  getKeepLog(): boolean {
    return this.keepLog;
  }

  /** Turning it off drops nothing by itself; the next page load does, like the Network panel's "Keep log". */
  setKeepLog(keep: boolean): void {
    this.keepLog = keep;
  }

  /**
   * Without "Keep log", the list becomes the current page load's entries: rows missing from them are dropped, and
   * entries from earlier loads that DevTools kept (its own "Keep log") are ignored. With it, nothing is dropped, and
   * earlier loads are listed too, except entries an earlier `replace` without it left out.
   */
  replace(entries: RawEntry[], currentPage?: string): void {
    entries = this.toList(entries, currentPage);
    const ids = new Set(entries.map((raw) => entryId(raw.entry)));
    for (const id of this.cleared) if (!ids.has(id)) this.cleared.delete(id);
    if (this.keepLog) {
      // Rows kept from earlier loads keep their place among requests started in the same millisecond.
      for (const id of ids) this.arrive(id);
    } else {
      this.restartWith(ids);
    }
    this.latest.clear();
    this.generation++;
    this.rows = [...this.known.values()].sort(this.byStart);
    this.emit();
    this.ingest(entries, false);
  }

  /** The entries of a `replace` to list: the current page load's, and with "Keep log" the earlier ones not left out. */
  private toList(entries: RawEntry[], currentPage: string | undefined): RawEntry[] {
    const listed = new Set(entries.map((raw) => entryId(raw.entry)));
    for (const id of this.leftOut) if (!listed.has(id)) this.leftOut.delete(id);
    const current = new Set(onPage(entries, currentPage));
    if (this.keepLog) return entries.filter((raw) => current.has(raw) || !this.leftOut.has(entryId(raw.entry)));
    for (const raw of entries) if (!current.has(raw)) this.leftOut.add(entryId(raw.entry));
    return [...current];
  }

  clear(): void {
    for (const id of this.known.keys()) this.cleared.add(id);
    this.known.clear();
    this.arrival.clear();
    this.latest.clear();
    this.generation++;
    this.rows = [];
    this.emit();
  }

  private ingest(entries: RawEntry[], replaceKnown: boolean): void {
    const generation = this.generation;
    for (const raw of entries) {
      if (!isListed(raw)) continue;
      const id = entryId(raw.entry);
      if (this.cleared.has(id) || (!replaceKnown && this.known.has(id))) continue;
      this.arrive(id);
      this.latest.set(id, raw);
      void toRow(raw).then((row) => {
        if (this.latest.get(id) !== raw) return;
        this.latest.delete(id);
        if (generation !== this.generation || this.cleared.has(id)) return;
        this.insert(row);
      });
    }
  }

  /** Records when a request first arrived; a request that arrived before keeps its place. */
  private arrive(id: string): void {
    if (!this.arrival.has(id)) this.arrival.set(id, this.nextArrival++);
  }

  /** Makes `ids`, a page load's entries, the only rows, in their order. */
  private restartWith(ids: Set<string>): void {
    // Keep rows that are still present so their bodies aren't read again.
    for (const id of this.known.keys()) if (!ids.has(id)) this.known.delete(id);
    // The replacement list is authoritative for order too (DevTools lists a page load's entries in start order).
    this.arrival.clear();
    for (const id of ids) this.arrive(id);
  }

  /** Inserts a row at its start-time position, replacing any earlier row for the same request. */
  private insert(row: RequestRow): void {
    this.known.set(row.id, row);
    const rows = this.rows.filter((existing) => existing.id !== row.id);
    let index = rows.length;
    while (index > 0 && this.byStart(rows[index - 1] as RequestRow, row) > 0) index--;
    rows.splice(index, 0, row);
    while (rows.length > MAX_ROWS) {
      const dropped = rows.shift() as RequestRow;
      this.known.delete(dropped.id);
      this.arrival.delete(dropped.id);
    }
    this.rows = rows;
    this.emit();
  }

  private readonly byStart = (a: RequestRow, b: RequestRow): number =>
    a.startedMs - b.startedMs || (this.arrival.get(a.id) ?? 0) - (this.arrival.get(b.id) ?? 0);

  private emit(): void {
    for (const listener of this.listeners) listener(this.rows);
  }
}
