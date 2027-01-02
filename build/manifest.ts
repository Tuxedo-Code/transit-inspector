import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Whether Chrome (and the Web Store) accept `version` in a manifest:
 * 1-4 dot-separated integers from 0 to 65535, without leading zeros or suffixes like `-beta`.
 */
export function isValidManifestVersion(version: string): boolean {
  const parts = version.split(".");
  return parts.length <= 4 && parts.every((part) => /^(0|[1-9]\d{0,4})$/.test(part) && Number(part) <= 65535);
}

/** Returns the manifest with its version set from package.json, the single version source. */
export function manifestWithVersion(manifest: Record<string, unknown>, version: string): Record<string, unknown> {
  if (!isValidManifestVersion(version)) {
    throw new Error(`package.json version "${version}" is not a valid extension version (1-4 integers, e.g. 1.2.3)`);
  }
  return { ...manifest, version };
}

/**
 * Firefox's manifest: the Chromium one plus `browser_specific_settings.gecko` (docs/spec.md "Privacy").
 * AMO requires the id for MV3 and, for new listings, the data-collection declaration; 140 is the first Firefox
 * that reads that declaration. No `gecko_android`: Firefox for Android has no DevTools.
 */
export function firefoxManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  return {
    ...manifest,
    browser_specific_settings: {
      gecko: {
        id: "transit-inspector@tuxedocode.dk",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
    },
  };
}

/** The icon files a manifest refers to, relative to the manifest. */
export function manifestIcons(manifest: Record<string, unknown>): string[] {
  return Object.values((manifest.icons ?? {}) as Record<string, string>);
}

const toJson = (manifest: Record<string, unknown>) => `${JSON.stringify(manifest, null, 2)}\n`;

/**
 * Emits manifest.json into the build output with the package.json version filled in, and copies its icons.
 * Once the bundle is written, copies the whole output to `firefoxDir` with the Firefox manifest, so both
 * browsers get the same code.
 */
export function manifestPlugin(manifestPath: string, packagePath: string, firefoxDir: string): Plugin {
  const read = () => JSON.parse(readFileSync(manifestPath, "utf8"));
  let outDir = "";
  return {
    name: "transit-inspector:manifest",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const manifest = JSON.parse(readFileSync(resolve(outDir, "manifest.json"), "utf8"));
      rmSync(firefoxDir, { recursive: true, force: true });
      cpSync(outDir, firefoxDir, { recursive: true });
      writeFileSync(resolve(firefoxDir, "manifest.json"), toJson(firefoxManifest(manifest)));
    },
    buildStart() {
      this.addWatchFile(manifestPath);
      this.addWatchFile(packagePath);
      for (const icon of manifestIcons(read())) this.addWatchFile(resolve(dirname(manifestPath), icon));
    },
    generateBundle() {
      const manifest = read();
      const { version } = JSON.parse(readFileSync(packagePath, "utf8"));
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: toJson(manifestWithVersion(manifest, version)),
      });
      for (const icon of manifestIcons(manifest)) {
        this.emitFile({ type: "asset", fileName: icon, source: readFileSync(resolve(dirname(manifestPath), icon)) });
      }
    },
  };
}
