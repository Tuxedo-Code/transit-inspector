import { describe, expect, it } from "vitest";
import sample from "../samples/basic.har?raw";
import { documentKind, type HarEntry, isListed, toRow } from "./har";
import { isSelectable } from "./model";
import { finishedEntries, firefoxFixture, type Scenario, shortUrl } from "./sources/firefox-fixtures";
import { rawEntriesFromHar } from "./sources/har-file";

const noContent = async () => ({ content: null, encoding: "" });

const raws = rawEntriesFromHar(JSON.parse(sample));
const rowFor = async (path: string) => {
  const raw = raws.find((r) => new URL(r.entry.request.url).pathname === path);
  if (!raw) throw new Error(`no sample entry for ${path}`);
  return toRow(raw);
};

describe("toRow on the sample HAR", () => {
  it("lists only fetch and XHR entries", () => {
    const listed = raws.filter((r) => isListed(r)).map((r) => new URL(r.entry.request.url).pathname);
    expect(listed).not.toContain("/static/logo.png");
    expect(listed).toContain("/api/feed");
  });

  it("doesn't list requests still waiting for a response, but lists failed ones", () => {
    const failed = raws.find((r) => r.entry.request.url.endsWith("/api/stream"));
    if (!failed) throw new Error("missing sample");
    expect(isListed(failed)).toBe(true);
    // DevTools' log has in-flight requests too: status 0 like a failure, but without an error.
    const waiting = { ...failed, entry: { ...failed.entry, response: { ...failed.entry.response, _error: null } } };
    expect(isListed(waiting)).toBe(false);
  });

  it("detects Transit responses and payloads and keeps their bodies", async () => {
    const row = await rowFor("/api/orders");
    expect(row.request.kind).toBe("transit");
    expect(row.response.kind).toBe("transit");
    expect(row.request.text).toContain("~:order/items");
    expect(row.status).toBe(201);
    expect(isSelectable(row)).toBe(true);
  });

  it("detects Transit served as application/json", async () => {
    const row = await rowFor("/api/feed");
    expect(row.response.kind).toBe("transit");
    expect(row.resourceType).toBe("xhr");
  });

  it("keeps the non-Transit side of a selectable row", async () => {
    const row = await rowFor("/api/events");
    expect(row.request.kind).toBe("json");
    expect(row.request.text).toBe('{"event":"click"}');
    expect(isSelectable(row)).toBe(true);
  });

  it("drops bodies of rows without Transit", async () => {
    const row = await rowFor("/api/config");
    expect(row.response.kind).toBe("json");
    expect(row.response.text).toBeNull();
    expect(isSelectable(row)).toBe(false);
  });

  it("flags msgpack and failed requests", async () => {
    expect((await rowFor("/api/archive")).response.kind).toBe("msgpack");
    const failed = await rowFor("/api/stream");
    expect(failed.failed).toBe(true);
    expect(isSelectable(failed)).toBe(false);
  });

  it("decodes error responses like any other", async () => {
    const row = await rowFor("/api/payments");
    expect(row.status).toBe(500);
    expect(row.response.kind).toBe("transit");
  });

  it("marks bodies DevTools no longer has as unavailable", async () => {
    const raw = raws.find((r) => r.entry.request.url.endsWith("/api/users/42"));
    if (!raw) throw new Error("missing sample");
    const row = await toRow({ ...raw, getContent: () => Promise.reject(new Error("evicted")) });
    expect(row.response.kind).toBe("unavailable");
  });
});

describe("Firefox entries (recorded fixtures, no _resourceType)", () => {
  const listedPaths = (entries: HarEntry[], finished: boolean) =>
    entries.filter((entry) => isListed({ entry, finished, getContent: noContent })).map(shortUrl);

  it("lists fetch and XHR by Sec-Fetch-Dest, not the document, images or the favicon", () => {
    expect(listedPaths(finishedEntries(firefoxFixture("load")), true).sort()).toEqual([
      "/api/echo",
      "/api/plain",
      "/api/transit",
      "/api/transit-as-json",
    ]);
  });

  it("falls back to the content type where Firefox sends no Sec-Fetch-Dest (plain http to a host name)", () => {
    const entries = finishedEntries(firefoxFixture("plain-http-host"));
    expect(entries.every((entry) => !entry.request.headers.some((h) => /^sec-fetch-dest$/i.test(h.name)))).toBe(true);
    // The test server answers the image and favicon with a text/plain 404, which can't be told from a fetch.
    expect(listedPaths(entries, true).sort()).toEqual([
      "/api/echo",
      "/api/plain",
      "/api/transit",
      "/api/transit-as-json",
      "/favicon.ico",
      "/img.png",
    ]);
  });

  it("lists finished requests with status 0 as failed: a closed port and an aborted request", async () => {
    const entries = finishedEntries(firefoxFixture("failures"));
    expect(listedPaths(entries, true)).toEqual(
      expect.arrayContaining(["http://127.0.0.1:8002/api/closed", "/api/slow", "http://127.0.0.1:8001/api/transit"]),
    );
    const closed = entries.find((entry) => entry.request.url.endsWith("/api/closed")) as HarEntry;
    const row = await toRow({ entry: closed, finished: true, getContent: noContent });
    expect(row.failed).toBe(true);
  });

  it("doesn't list a request still waiting in getHAR(), but lists one downloading", () => {
    const snapshot = firefoxFixture("in-flight").events.find((e) => e.type === "har" && e.reason === "in-flight");
    if (snapshot?.type !== "har") throw new Error("missing snapshot");
    const listed = listedPaths(snapshot.log.entries, false);
    expect(listed).toContain("/api/drip");
    expect(listed).not.toContain("/api/slow");
  });

  it("tells the document request apart, for sure only with Sec-Fetch-Dest", () => {
    const documents = (scenario: Scenario) =>
      finishedEntries(firefoxFixture(scenario)).flatMap((entry) => {
        const kind = documentKind(entry);
        return kind ? [`${shortUrl(entry)} ${kind}`] : [];
      });
    expect(documents("load")).toEqual(["/ top-level"]);
    expect(documents("plain-http-host")).toEqual(["/ maybe"]);
  });
});
