import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarEntry, RawEntry } from "../har";
import { RequestStore } from "../store";
import type { Network } from "./devtools";
import { BACKFILL_RETRIES_MS, DOCUMENT_WAIT_MS, firefoxSource } from "./firefox";
import { type Fixture, type FixtureEvent, firefoxFixture } from "./firefox-fixtures";

type Listener = (value: unknown) => void;

/**
 * Plays a recorded Firefox timeline into the real source and store, in recorded time: each event at its `at`,
 * and `getHAR()` answering with the newest snapshot recorded by then (the first one before any).
 */
async function replay(
  fixture: Fixture,
  options: {
    keepLog?: boolean;
    edit?: (events: FixtureEvent[]) => FixtureEvent[];
    /** Called with every list the source hands to the store's `replace`. */
    onReplace?: (entries: RawEntry[]) => void;
  } = {},
): Promise<RequestStore> {
  const events = options.edit ? options.edit(structuredClone(fixture.events)) : structuredClone(fixture.events);
  const snapshots = events.flatMap((event) => (event.type === "har" ? [event] : []));
  const listeners = { finished: new Set<Listener>(), navigated: new Set<Listener>() };
  const event = (set: Set<Listener>) => ({
    addListener: (listener: Listener) => set.add(listener),
    removeListener: (listener: Listener) => set.delete(listener),
  });
  const network = {
    onRequestFinished: event(listeners.finished),
    onNavigated: event(listeners.navigated),
    getHAR(callback: (log: unknown) => void) {
      const now = Date.now();
      const snapshot = snapshots.filter((s) => s.at <= now).at(-1) ?? snapshots[0];
      const log = structuredClone(snapshot?.log ?? { entries: [] });
      setTimeout(() => callback(log), 0);
    },
  } as unknown as Network;

  const start = events[0]?.at ?? 0;
  vi.useFakeTimers({ now: start });
  const store = new RequestStore();
  store.setKeepLog(options.keepLog ?? false);
  firefoxSource(network).start({
    add: (entries) => store.add(entries),
    replace: (entries, currentPage) => {
      options.onReplace?.(entries);
      store.replace(entries, currentPage);
    },
  });
  for (const next of events) {
    await vi.advanceTimersByTimeAsync(Math.max(0, next.at - Date.now()));
    dispatch(next, listeners);
  }
  await vi.advanceTimersByTimeAsync(DOCUMENT_WAIT_MS + Math.max(...BACKFILL_RETRIES_MS));
  return store;
}

/** Delivers a recorded event to the source's listeners, as Firefox did. */
function dispatch(event: FixtureEvent, listeners: { finished: Set<Listener>; navigated: Set<Listener> }): void {
  if (event.type === "finished") {
    const [content, mimeType] = event.content ?? [null, null];
    const request = event.hasGetContent
      ? { ...event.entry, getContent: (callback: (...args: unknown[]) => void) => callback(content, mimeType) }
      : event.entry;
    for (const listener of listeners.finished) listener(request);
  } else if (event.type === "navigated") {
    for (const listener of listeners.navigated) listener(event.url);
  }
}

const listed = (store: RequestStore) =>
  store.getRows().map((row) => {
    const url = new URL(row.url);
    return url.port === "8000" ? url.pathname : url.href;
  });

const PAGE = ["/api/transit", "/api/transit-as-json", "/api/plain", "/api/echo"];

afterEach(() => {
  vi.useRealTimers();
});

describe("firefoxSource on recorded Firefox timelines", () => {
  it("lists the page's Fetch/XHR requests and reads their bodies", async () => {
    const store = await replay(firefoxFixture("load"));
    expect(listed(store).sort()).toEqual([...PAGE].sort());
    const transit = store.getRows().find((row) => row.url.endsWith("/api/transit"));
    expect(transit?.response.kind).toBe("transit");
    expect(transit?.response.text).toContain("~:user/id");
    // getContent's second argument is the MIME type in Firefox, not an encoding.
    const asJson = store.getRows().find((row) => row.url.endsWith("/api/transit-as-json"));
    expect(asJson?.response.kind).toBe("transit");
  });

  it("backfills from getHAR() even when its first answer is empty, with bodies from content.text", async () => {
    const fixture = firefoxFixture("backfill");
    const first = fixture.events[0];
    expect(first?.type === "har" && first.log.entries).toEqual([]);
    const store = await replay(fixture);
    expect(listed(store).sort()).toEqual([...PAGE].sort());
    expect(store.getRows().find((row) => row.url.endsWith("/api/echo"))?.request.kind).toBe("transit");
    expect(store.getRows().find((row) => row.url.endsWith("/api/transit"))?.response.text).toContain("~:user/id");
  });

  it("keeps the list across pushState", async () => {
    const store = await replay(firefoxFixture("push-state"));
    expect(listed(store).sort()).toEqual([...PAGE, "/api/later"].sort());
  });

  it("on reload keeps only the new page's requests, which finished after onNavigated arrived", async () => {
    const store = await replay(firefoxFixture("reload"));
    expect(listed(store).sort()).toEqual([...PAGE].sort());
    const reloadedAt = reloadDocumentStart(firefoxFixture("reload"));
    expect(store.getRows().every((row) => row.startedMs >= reloadedAt)).toBe(true);
  });

  it("on reload keeps the new page's requests that finished before onNavigated arrived", async () => {
    // The other order, also seen in Firefox: the new page's requests finish before its load event reaches the panel.
    const store = await replay(firefoxFixture("reload"), { edit: navigatedLast });
    expect(listed(store).sort()).toEqual([...PAGE].sort());
    expect(store.getRows().every((row) => row.startedMs >= reloadDocumentStart(firefoxFixture("reload")))).toBe(true);
  });

  it("keeps earlier page loads with Keep log on", async () => {
    const store = await replay(firefoxFixture("reload"), { keepLog: true });
    expect(listed(store).sort()).toEqual([...PAGE, ...PAGE].sort());
  });

  it("keeps only the current page load with Firefox's Persist Logs on, unless Keep log is on", async () => {
    expect(listed(await replay(firefoxFixture("persist-logs"))).sort()).toEqual([...PAGE].sort());
    expect(listed(await replay(firefoxFixture("persist-logs"), { keepLog: true }))).toHaveLength(PAGE.length * 3);
  });

  it("lists requests still in flight during getHAR() once they finish, with their whole body", async () => {
    const store = await replay(firefoxFixture("in-flight"));
    expect(listed(store).sort()).toEqual([...PAGE, "/api/drip", "/api/slow"].sort());
    const drip = store.getRows().find((row) => row.url.endsWith("/api/drip"));
    expect(drip?.response.kind).toBe("transit");
    expect(drip?.durationMs).toBeGreaterThan(900);
  });

  it("never lets a getHAR() entry stand for a request onRequestFinished delivered", async () => {
    // The last backfill reads the recorded mid-flight snapshot after /api/drip finished: its entry is partial.
    let last: RawEntry[] = [];
    await replay(firefoxFixture("in-flight"), { onReplace: (entries) => (last = entries) });
    const drip = last.find((raw) => raw.entry.request.url.endsWith("/api/drip"));
    expect(drip?.finished).toBe(true);
    expect(drip?.entry.time).toBeGreaterThan(900);
  });

  it("lists a closed port and an aborted request as failed, and a CORS-blocked response as received", async () => {
    const rows = (await replay(firefoxFixture("failures"))).getRows();
    const row = (path: string) => rows.find((r) => r.url.endsWith(path));
    expect(row("8002/api/closed")?.failed).toBe(true);
    expect(row("/api/slow")?.failed).toBe(true);
    const cors = row("8001/api/transit");
    expect(cors?.failed).toBe(false);
    expect(cors?.status).toBe(200);
  });

  it("falls back to the load event when no document request comes (a page from the back/forward cache)", async () => {
    const store = await replay(firefoxFixture("reload"), {
      edit: (events) => events.filter((e) => !(e.type === "finished" && e.entry.request.url.endsWith(":8000/"))),
    });
    // Without the document, the reload's requests (started before its load event) count as the old page's too.
    expect(listed(store)).toEqual([]);
  });
});

/** When the reload's document request started: the second one for the page. */
function reloadDocumentStart(fixture: Fixture): number {
  const documents = fixture.events.flatMap((e) =>
    e.type === "finished" && e.entry.request.url.endsWith(":8000/") ? [e.entry] : [],
  );
  return Date.parse((documents[1] as HarEntry).startedDateTime);
}

/** Moves the reload's `onNavigated` after the new page's finished requests, keeping the recorded times in order. */
function navigatedLast(events: FixtureEvent[]): FixtureEvent[] {
  const navigations = events.filter((e) => e.type === "navigated");
  const reload = navigations.at(-1) as FixtureEvent;
  const rest = events.filter((e) => e !== reload);
  const last = rest.at(-1) as FixtureEvent;
  return [...rest, { ...reload, at: last.at + 1 }];
}
