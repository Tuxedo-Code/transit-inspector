import type { Entry } from "har-format";
import { type Body, isSelectable, type RequestRow } from "./model";
import { classifyBody, shouldFetchBody } from "./transit/detect";

/** A HAR entry as Chrome and Firefox produce it. `_resourceType` and `_error` are Chrome only. */
export type HarEntry = Entry & {
  _resourceType?: string;
  response: Entry["response"] & { _error?: string | null };
};

export interface Content {
  content: string | null;
  encoding: string;
}

/** A HAR entry plus a way to read its response body: the shape shared by DevTools and HAR files. */
export interface RawEntry {
  entry: HarEntry;
  getContent: () => Promise<Content>;
  /**
   * Delivered by `onRequestFinished`, so the request is done: status 0 means it failed, even without Chrome's
   * `_error` (Firefox has none). Entries read from a log may still be in flight.
   */
  finished?: boolean;
}

const LISTED_TYPES = new Set(["fetch", "xhr"]);

/** What plain-http pages load besides Fetch/XHR: documents, scripts, styles and media. */
const NOT_FETCH_MIME =
  /^(text\/(html|css|javascript|ecmascript)|application\/(xhtml\+xml|(x-)?javascript|ecmascript|wasm)|(image|audio|video|font)\/)/i;

export function entryId(entry: HarEntry): string {
  return `${entry.startedDateTime} ${entry.request.method} ${entry.request.url}`;
}

function headerValue(headers: { name: string; value: string }[], name: string): string {
  return headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
}

function responseMimeType(entry: HarEntry): string {
  return entry.response.content.mimeType || headerValue(entry.response.headers, "content-type");
}

/**
 * Whether the page made the request with fetch() or XHR (spec "Request capture rules"). Chrome says so in
 * `_resourceType`. Firefox doesn't, but sends `Sec-Fetch-Dest: empty` for fetch, XHR and beacons, only to
 * potentially trustworthy origins; elsewhere the response's content type rules out documents, scripts, styles
 * and media.
 */
export function isFetchOrXhr(entry: HarEntry): boolean {
  if (entry._resourceType !== undefined) return LISTED_TYPES.has(entry._resourceType);
  const dest = headerValue(entry.request.headers, "sec-fetch-dest");
  if (dest) return dest === "empty";
  return !NOT_FETCH_MIME.test(responseMimeType(entry));
}

/**
 * A page load's document request: what starts it, in Firefox's timeline (spec "Capture and navigation in
 * Firefox"). `"top-level"` where Firefox sends `Sec-Fetch-Dest` (frames send `iframe`); elsewhere any HTML is
 * `"maybe"`, a frame's too.
 */
export function documentKind(entry: HarEntry): "top-level" | "maybe" | null {
  const dest = headerValue(entry.request.headers, "sec-fetch-dest");
  if (dest) return dest === "document" ? "top-level" : null;
  return /^(text\/html|application\/xhtml\+xml)/i.test(responseMimeType(entry)) ? "maybe" : null;
}

/**
 * A browser's log also holds requests still in flight. One waiting for its response has status 0 like a failed
 * request; Chrome marks failures with `_error`, Firefox doesn't, so there status 0 is listed only once the request
 * finished (spec "Capture and navigation").
 */
function awaitingResponse(raw: RawEntry): boolean {
  return raw.entry.response.status === 0 && !raw.entry.response._error && !raw.finished;
}

/** Fetch/XHR requests that got a response or failed. */
export function isListed(raw: RawEntry): boolean {
  return isFetchOrXhr(raw.entry) && !awaitingResponse(raw);
}

const BINARY_MIME = /^(image|audio|video|font)\/|^application\/(octet-stream|pdf|zip)/i;

/** Classifies a body we deliberately don't read (it can't be Transit). */
function kindWithoutReading(mimeType: string, size: number): Body["kind"] {
  const kind = classifyBody(mimeType, null);
  if (kind === "msgpack" || size <= 0) return kind;
  return BINARY_MIME.test(mimeType) ? "binary" : "text";
}

/** Converts a Fetch/XHR entry into a row, reading the response body only when it could be Transit. */
export async function toRow(raw: RawEntry): Promise<RequestRow> {
  const { entry } = raw;
  const failed = entry.response.status === 0 || Boolean(entry.response._error);

  const requestText = entry.request.postData?.text ?? null;
  const requestMime = entry.request.postData?.mimeType || headerValue(entry.request.headers, "content-type");
  const request: Body = { kind: classifyBody(requestMime, requestText), mimeType: requestMime, text: requestText };

  const responseMime = responseMimeType(entry);
  const response: Body = { kind: "empty", mimeType: responseMime, text: null };
  if (!failed) {
    if (shouldFetchBody(responseMime)) {
      try {
        const { content, encoding } = await raw.getContent();
        response.kind = classifyBody(responseMime, content, encoding);
        response.text = content;
      } catch {
        response.kind = "unavailable";
      }
    } else {
      response.kind = kindWithoutReading(responseMime, entry.response.content.size);
    }
  }

  const row: RequestRow = {
    id: entryId(entry),
    url: entry.request.url,
    method: entry.request.method,
    status: entry.response.status,
    statusText: entry.response.statusText,
    startedDateTime: entry.startedDateTime,
    startedMs: Date.parse(entry.startedDateTime),
    durationMs: entry.time,
    size: Math.max(entry.response.content.size, 0),
    resourceType: entry._resourceType ?? "",
    failed,
    request,
    response,
  };
  if (!isSelectable(row)) {
    row.request.text = null;
    row.response.text = null;
  }
  return row;
}
