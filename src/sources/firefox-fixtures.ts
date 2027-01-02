// Test helper: the recorded Firefox fixtures (`node e2e/record-firefox-fixtures.ts`; never edited by hand).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { HarEntry } from "../har";

export interface HarLog {
  pages?: { id: string; startedDateTime: string }[];
  entries: HarEntry[];
}

/** What the panel received, in arrival order; `at` is when (the panel's `Date.now()`). */
export type FixtureEvent = { at: number } & (
  | { type: "har"; reason: string; log: HarLog }
  /** `content` is what `getContent()` passed its callback: the body, then (in Firefox) the MIME type. */
  | { type: "finished"; entry: HarEntry; hasGetContent: boolean; content?: [string | null, string | null] }
  | { type: "navigated"; url: string }
);

export interface Fixture {
  scenario: string;
  description: string;
  firefox: string;
  events: FixtureEvent[];
}

export type Scenario =
  | "load"
  | "backfill"
  | "push-state"
  | "reload"
  | "in-flight"
  | "failures"
  | "persist-logs"
  | "plain-http-host";

export function firefoxFixture(scenario: Scenario): Fixture {
  return JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures", "firefox", `${scenario}.json`), "utf8"));
}

/** The entries `onRequestFinished` delivered. */
export function finishedEntries(fixture: Fixture): HarEntry[] {
  return fixture.events.flatMap((event) => (event.type === "finished" ? [event.entry] : []));
}

/** The path, or the whole URL for other origins than the test page's. */
export function shortUrl(entry: HarEntry): string {
  const url = new URL(entry.request.url);
  return url.port === "8000" ? `${url.pathname}${url.search}` : url.href;
}
