// Records what Firefox's chrome.devtools.network delivers to the panel, as test fixtures for the DevTools source
// (docs/tasks.md "Firefox support, step 1"). Run `npm run build && node e2e/record-firefox-fixtures.ts`; never
// edit the fixtures by hand. Only traffic to the local test server is recorded, in a throwaway profile, so no real
// cookies or headers end up in the repo. Ports are rewritten to fixed ones so re-recording gives small diffs.
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { Firefox, FirefoxPanel } from "./firefox.ts";
import { IN_FLIGHT_MS, startTestServer, type TestServer } from "./test-server.ts";

const OUT = resolve(import.meta.dirname, "..", "src", "sources", "fixtures", "firefox");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Installed in the panel: appends every event the panel receives, in arrival order, with its arrival time (`at`,
 * the panel's `Date.now()`, the clock of the entries' `startedDateTime`). `getHAR()` is read on start and on
 * `onNavigated`, plus whenever a scenario calls `__snapshot(reason)`.
 */
const RECORDER = `(() => {
  const network = chrome.devtools.network;
  const events = [];
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const snapshot = (reason) => network.getHAR((log) => events.push({ type: "har", at: Date.now(), reason, log: copy(log) }));
  network.onRequestFinished.addListener((request) => {
    const event = { type: "finished", at: Date.now(), entry: copy(request), hasGetContent: typeof request.getContent === "function" };
    events.push(event);
    if (event.hasGetContent) request.getContent((content, second) => { event.content = [content ?? null, second ?? null]; });
  });
  network.onNavigated.addListener((url) => {
    events.push({ type: "navigated", at: Date.now(), url });
    snapshot("navigated");
  });
  window.__events = events;
  window.__snapshot = snapshot;
  snapshot("start");
  return true;
})()`;

interface Scenario {
  name: string;
  description: string;
  prefs?: Record<string, string | boolean>;
  /** Runs the scenario; returns the panel with the recorder. */
  run: (context: Context) => Promise<FirefoxPanel>;
}

interface Context {
  firefox: Firefox;
  server: TestServer;
  other: TestServer;
  closedPort: number;
}

/** Opens DevTools on the Transit tab, installs the recorder, then loads `url`. */
async function openAndLoad(context: Context, url = context.server.url): Promise<FirefoxPanel> {
  const panel = await context.firefox.openPageWithTransitPanel("about:blank");
  await panel.evaluate(RECORDER);
  await context.firefox.navigate(url);
  return panel;
}

/** Waits until the panel received `count` finished requests whose URL contains `path`, with their bodies. */
async function waitForFinished(panel: FirefoxPanel, path: string, count = 1): Promise<void> {
  await panel.waitFor<boolean>(
    `__events.filter((e) => e.type === "finished" && e.entry.request.url.includes(${JSON.stringify(path)}) &&
      (!e.hasGetContent || e.content)).length >= ${count}`,
    (done) => done,
    10_000,
  );
}

/** The test page's requests on load, and the image it must ignore. */
const PAGE_REQUESTS = ["/api/transit", "/api/transit-as-json", "/api/plain", "/api/echo", "/img.png"];

async function waitForPageLoad(panel: FirefoxPanel, count = 1): Promise<void> {
  for (const path of PAGE_REQUESTS) await waitForFinished(panel, path, count);
}

const SCENARIOS: Scenario[] = [
  {
    name: "load",
    description: "DevTools open on the Transit tab, then the test page loads.",
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      return panel;
    },
  },
  {
    name: "backfill",
    description:
      "The test page loads with DevTools open on the Inspector, then an add-on page subscribes for the first time, " +
      "as the panel does when the Transit tab first opens. Recorded in devtools.html, so the recorder is the first " +
      "subscriber: in the panel it would come after the panel's own. A second getHAR() follows 1 s later.",
    async run(context) {
      await context.firefox.evaluateInWindow(`
        const { gDevTools } = require("devtools/client/framework/devtools");
        await gDevTools.showToolboxForTab(gBrowser.selectedTab, { hostType: "bottom", toolId: "inspector" });
      `);
      await context.firefox.navigate(context.server.url);
      await sleep(1_000);
      const page = await FirefoxPanel.attach(context.firefox, "devtools.html");
      await page.evaluate(RECORDER);
      await sleep(1_000);
      await page.evaluate(`(__snapshot("1 s later"), true)`);
      await sleep(1_000);
      return page;
    },
  },
  {
    name: "push-state",
    description: "After the load, the page changes route with pushState, then makes a request.",
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      await context.firefox.evaluateInPage("spa()");
      await context.firefox.evaluateInPage("later().then((r) => r.text())");
      await waitForFinished(panel, "/api/later");
      await sleep(500);
      return panel;
    },
  },
  {
    name: "reload",
    description: "After the load, the page reloads.",
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      await context.firefox.reload();
      await waitForPageLoad(panel, 2);
      await sleep(500);
      return panel;
    },
  },
  {
    name: "in-flight",
    description: `getHAR() while one request waits for its response and one downloads (${IN_FLIGHT_MS} ms each).`,
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      await context.firefox.evaluateInPage(`(() => {
        fetch("/api/slow", { method: "POST", headers: { "content-type": "application/transit+json" }, body: '["^ ","~:query","~:user"]' });
        fetch("/api/drip");
        return true;
      })()`);
      await sleep(IN_FLIGHT_MS / 3);
      await panel.evaluate(`(__snapshot("in-flight"), true)`);
      await waitForFinished(panel, "/api/slow");
      await waitForFinished(panel, "/api/drip");
      return panel;
    },
  },
  {
    name: "failures",
    description: "A closed port, an aborted request, and a cross-origin response blocked by CORS.",
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      await context.firefox.evaluateInPage(`(async () => {
        await fetch("http://127.0.0.1:${context.closedPort}/api/closed").catch(() => {});
        const abort = new AbortController();
        const aborted = fetch("/api/slow", { signal: abort.signal }).catch(() => {});
        setTimeout(() => abort.abort(), 200);
        await aborted;
        await fetch(${JSON.stringify(`${context.other.url}api/transit`)}).catch(() => {});
        return true;
      })()`);
      await waitForFinished(panel, "/api/closed");
      await waitForFinished(panel, "/api/slow");
      await waitForFinished(panel, `${new URL(context.other.url).host}/api/transit`);
      await sleep(500);
      return panel;
    },
  },
  {
    name: "persist-logs",
    description: 'The Network panel\'s "Persist Logs" on; the page loads, then reloads twice.',
    prefs: { "devtools.netmonitor.persistlog": true },
    async run(context) {
      const panel = await openAndLoad(context);
      await waitForPageLoad(panel);
      await context.firefox.reload();
      await waitForPageLoad(panel, 2);
      await context.firefox.reload();
      await waitForPageLoad(panel, 3);
      await sleep(500);
      return panel;
    },
  },
  {
    name: "plain-http-host",
    description: "The test page on plain http to a host name (not 127.0.0.1), where Firefox sends no Sec-Fetch-*.",
    prefs: { "network.dns.localDomains": "app.example.com" },
    async run(context) {
      const url = context.server.url.replace("127.0.0.1", "app.example.com");
      const panel = await openAndLoad(context, url);
      await waitForPageLoad(panel);
      return panel;
    },
  },
];

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Rewrites the run's random ports to fixed ones, everywhere they appear (URLs, Host, Origin, Referer). */
function fixPorts(json: string, ports: Record<number, number>): string {
  let out = json;
  for (const [from, to] of Object.entries(ports)) {
    out = out.replace(new RegExp(`(127\\.0\\.0\\.1|app\\.example\\.com):${from}\\b`, "g"), `$1:${to}`);
  }
  return out;
}

const only = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
for (const scenario of SCENARIOS.filter((s) => only.length === 0 || only.includes(s.name))) {
  const server = await startTestServer();
  const other = await startTestServer();
  const closedPort = await freePort();
  const firefox = await Firefox.launch({ prefs: scenario.prefs });
  try {
    const panel = await scenario.run({ firefox, server, other, closedPort });
    const events = await panel.evaluate<unknown[]>("__events");
    const version = await firefox.evaluateInWindow<string>("return Services.appinfo.version");
    const ports = {
      [new URL(server.url).port]: 8000,
      [new URL(other.url).port]: 8001,
      [closedPort]: 8002,
    } as Record<number, number>;
    const json = fixPorts(
      JSON.stringify({ scenario: scenario.name, description: scenario.description, firefox: version, events }, null, 2),
      ports,
    );
    writeFileSync(resolve(OUT, `${scenario.name}.json`), `${json}\n`);
    console.log(`${scenario.name}: ${events.length} events`);
  } finally {
    await firefox.close();
    await server.close();
    await other.close();
  }
}
