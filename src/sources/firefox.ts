import { documentKind, entryId, isFetchOrXhr, type RawEntry } from "../har";
import { MAX_ROWS } from "../store";
import { type DevtoolsRequest, type Network, wrap } from "./devtools";
import type { Sink, Source } from "./source";

/** How long after `onNavigated` the new page's document request may still arrive. */
export const DOCUMENT_WAIT_MS = 2_000;
/**
 * When to read `getHAR()` again after the panel starts. The first call can connect Firefox's network log and come
 * back empty; the requests from before arrive about 110 ms later (measured in Firefox 162).
 */
export const BACKFILL_RETRIES_MS = [250, 1_000, 3_000];

const withoutHash = (url: string) => url.split("#")[0] as string;

interface DocumentRequest {
  url: string;
  startedMs: number;
  /** Firefox's `Sec-Fetch-Dest` says it's the top-level page's; without that header it may be a frame's. */
  topLevel: boolean;
}

interface Navigation {
  url: string;
  /** When the previous `onNavigated` arrived: the new page's document request started after it. */
  after: number;
  /** When this one arrived: the page load's start if no document request turns up. */
  at: number;
  found: boolean;
}

/**
 * Requests from Firefox DevTools (spec "Capture and navigation in Firefox"). There, `getHAR()` lags behind
 * `onRequestFinished`, so the source keeps its own log and hands the store the same two calls as in Chrome:
 * - `onRequestFinished` is the record: every finished request, failures included. Its entries are added, and a
 *   `getHAR()` entry never replaces one of them.
 * - `getHAR()` only backfills requests from before the panel started (on start, then a few times more).
 * - `onNavigated` fires at the new page's load event, after its first requests may have finished. The page load
 *   starts at its document request instead, which arrives before or after the event. From there on entries get
 *   the new page's id (Firefox's own `pageref` is missing from `onRequestFinished` entries, and useless with
 *   "Persist Logs"), and the store gets the log with it, so its "Keep log" works as in Chrome.
 */
export function firefoxSource(network: Network = chrome.devtools.network): Source {
  return {
    start(sink) {
      const capture = new FirefoxCapture(network, sink);
      return () => capture.stop();
    },
  };
}

class FirefoxCapture {
  /** Fetch/XHR entries by id, in arrival order, at most MAX_ROWS. */
  private readonly log = new Map<string, RawEntry>();
  /** Document requests seen, oldest first (the last 20). */
  private readonly documents: DocumentRequest[] = [];
  /** Page load start times, oldest first; a page's id is its index. */
  private readonly pages: number[] = [Number.NEGATIVE_INFINITY];
  private lastNavigatedAt = Number.NEGATIVE_INFINITY;
  /** The last `onNavigated`, while its document request may still come. */
  private pending: Navigation | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly network: Network;
  private readonly sink: Sink;

  constructor(network: Network, sink: Sink) {
    this.network = network;
    this.sink = sink;
    network.onRequestFinished.addListener(this.onFinished);
    network.onNavigated.addListener(this.onNavigated);
    this.backfill();
    for (const ms of BACKFILL_RETRIES_MS) this.later(ms, () => this.backfill());
  }

  stop(): void {
    this.network.onRequestFinished.removeListener(this.onFinished);
    this.network.onNavigated.removeListener(this.onNavigated);
    for (const timer of this.timers) clearTimeout(timer);
  }

  private readonly onFinished = (request: DevtoolsRequest) => {
    const raw = wrap(request, true);
    if (this.remember(raw)) this.sink.add([raw]);
  };

  private readonly onNavigated = (url: string) => {
    const navigation = { url: withoutHash(url), after: this.lastNavigatedAt, at: Date.now(), found: false };
    this.pending = navigation;
    this.lastNavigatedAt = navigation.at;
    for (const doc of this.documents) this.matchNavigation(doc);
    this.later(DOCUMENT_WAIT_MS, () => {
      if (this.pending !== navigation) return;
      this.pending = null;
      if (!navigation.found) this.pageLoad(navigation.at);
    });
  };

  private backfill(): void {
    this.network.getHAR((har) => {
      const entries = (har.entries as DevtoolsRequest[]).map((request) => wrap(request));
      for (const raw of entries) if (documentKind(raw.entry)) this.remember(raw);
      // With "Persist Logs", the log holds earlier page loads too: the current one started with the newest
      // top-level document. Without Sec-Fetch-Dest, that might be a frame's, so everything stays.
      const current = this.documents.filter((doc) => doc.topLevel).at(-1);
      if (!this.pending && current) this.pageLoad(current.startedMs);
      for (const raw of entries) if (!documentKind(raw.entry)) this.remember(raw);
      this.replace();
    });
  }

  /** Remembers an entry; false if it isn't one to list, or a finished entry already stands for it. */
  private remember(raw: RawEntry): boolean {
    const kind = documentKind(raw.entry);
    if (kind) {
      this.rememberDocument({
        url: withoutHash(raw.entry.request.url),
        startedMs: Date.parse(raw.entry.startedDateTime),
        topLevel: kind === "top-level",
      });
      return false;
    }
    if (!isFetchOrXhr(raw.entry)) return false;
    const id = entryId(raw.entry);
    if (!raw.finished && this.log.get(id)?.finished) return false;
    this.log.delete(id);
    this.log.set(id, raw);
    if (this.log.size > MAX_ROWS) this.log.delete(this.log.keys().next().value as string);
    this.label(raw);
    return true;
  }

  private rememberDocument(doc: DocumentRequest): void {
    if (this.documents.some((d) => d.url === doc.url && d.startedMs === doc.startedMs)) return;
    this.documents.push(doc);
    if (this.documents.length > 20) this.documents.shift();
    this.matchNavigation(doc);
  }

  /** A document request for the pending navigation's URL, started after the previous one arrived, starts it. */
  private matchNavigation(doc: DocumentRequest): void {
    const pending = this.pending;
    if (!pending || doc.url !== pending.url || doc.startedMs <= pending.after) return;
    pending.found = true;
    this.pageLoad(doc.startedMs);
  }

  /** Starts a page load at `startedMs`, unless a later one already started. */
  private pageLoad(startedMs: number): void {
    if (startedMs <= (this.pages.at(-1) as number)) return;
    this.pages.push(startedMs);
    for (const raw of this.log.values()) this.label(raw);
    this.replace();
  }

  /** Gives an entry the id of the page load it started in. */
  private label(raw: RawEntry): void {
    const startedMs = Date.parse(raw.entry.startedDateTime);
    let index = this.pages.length - 1;
    while (index > 0 && startedMs < (this.pages[index] as number)) index--;
    raw.entry.pageref = `page-${index}`;
  }

  private replace(): void {
    this.sink.replace([...this.log.values()], `page-${this.pages.length - 1}`);
  }

  private later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }
}
