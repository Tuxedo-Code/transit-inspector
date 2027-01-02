import { render } from "preact";
import { applyBrowserLook, IN_FIREFOX } from "./browser";
import { devtoolsSource } from "./sources/devtools";
import { firefoxSource } from "./sources/firefox";
import { harSource } from "./sources/har-file";
import type { Source } from "./sources/source";
import { RequestStore } from "./store";
import { App } from "./ui/App";
import { loadKeepLog } from "./ui/settings";
import { followDevtoolsTheme } from "./ui/theme";

/** DevTools when running as the extension panel; sample data when running in a normal tab during development. */
async function pickSource(): Promise<Source> {
  if (globalThis.chrome?.devtools?.network) return IN_FIREFOX ? firefoxSource() : devtoolsSource();
  if (import.meta.env.DEV) return (await import("./sources/dev-samples")).devSamplesSource();
  return harSource([]);
}

async function main() {
  applyBrowserLook();
  followDevtoolsTheme();
  const store = new RequestStore();
  // Before the source starts, so its first rebuild already keeps earlier page loads DevTools kept.
  store.setKeepLog(loadKeepLog());
  (await pickSource()).start(store);
  const app = document.getElementById("app");
  if (app) render(<App store={store} />, app);
}

void main();
