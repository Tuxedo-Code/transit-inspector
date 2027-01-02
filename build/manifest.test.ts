import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { firefoxManifest, isValidManifestVersion, manifestIcons, manifestWithVersion } from "./manifest";

// Deliberate copies of what docs/spec.md "Privacy" allows: change the spec first, then these.
const ALLOWED_KEYS = [
  "content_security_policy",
  "description",
  "devtools_page",
  "homepage_url",
  "icons",
  "manifest_version",
  "name",
];
const HOMEPAGE_URL = "https://github.com/Tuxedo-Code/transit-inspector";
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const GECKO = {
  id: "transit-inspector@tuxedocode.dk",
  strict_min_version: "140.0",
  data_collection_permissions: { required: ["none"] },
};

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "manifest.json"), "utf8"));

describe("source manifest (privacy is binding, see docs/spec.md 'Privacy')", () => {
  it("asks for no permissions or capabilities beyond the DevTools panel", () => {
    expect(Object.keys(manifest).sort()).toEqual(ALLOWED_KEYS);
  });

  it("keeps the CSP that blocks network access", () => {
    expect(manifest.content_security_policy).toEqual({ extension_pages: CSP });
  });

  it("links only to the repo, a fixed URL the browser opens", () => {
    expect(manifest.homepage_url).toBe(HOMEPAGE_URL);
  });

  it("has every icon size the Web Store and Chrome use, each a PNG of that size", () => {
    expect(Object.keys(manifest.icons)).toEqual(["16", "32", "48", "128"]);
    for (const [size, path] of Object.entries<string>(manifest.icons)) {
      const png = readFileSync(resolve(import.meta.dirname, "..", path));
      // PNG signature, then the IHDR chunk with width and height as big-endian 32-bit integers.
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([Number(size), Number(size)]);
    }
  });
});

describe("Firefox manifest (privacy is binding, see docs/spec.md 'Privacy')", () => {
  const firefox = firefoxManifest(manifest);

  it("adds only the gecko settings, which declare that no data is collected", () => {
    expect(Object.keys(firefox).sort()).toEqual([...ALLOWED_KEYS, "browser_specific_settings"].sort());
    expect(firefox.browser_specific_settings).toEqual({ gecko: GECKO });
  });

  it("keeps the CSP that blocks network access", () => {
    expect(firefox.content_security_policy).toEqual({ extension_pages: CSP });
  });
});

describe("manifestIcons", () => {
  it("lists the icon files, or none", () => {
    expect(manifestIcons({ icons: { "16": "icons/16.png", "128": "icons/128.png" } })).toEqual([
      "icons/16.png",
      "icons/128.png",
    ]);
    expect(manifestIcons({})).toEqual([]);
  });
});

describe("manifestWithVersion", () => {
  it("sets the version without changing other fields", () => {
    const manifest = { manifest_version: 3, name: "Transit Inspector", devtools_page: "devtools.html" };
    expect(manifestWithVersion(manifest, "1.2.3")).toEqual({ ...manifest, version: "1.2.3" });
  });

  it("overrides a version already present in the source manifest", () => {
    expect(manifestWithVersion({ version: "0.0.1" }, "1.0.0")).toEqual({ version: "1.0.0" });
  });

  it("rejects a version Chrome won't load", () => {
    expect(() => manifestWithVersion({}, "1.0.0-beta.1")).toThrow(/not a valid extension version/);
  });
});

describe("isValidManifestVersion", () => {
  it.each(["0", "0.1.0", "1.2.3.4", "65535.0"])("accepts %s", (version) => {
    expect(isValidManifestVersion(version)).toBe(true);
  });

  it.each(["", "1.0.0-beta.1", "01.2", "1.2.3.4.5", "70000.0", "1..2", "1.2.", "v1.2"])("rejects %j", (version) => {
    expect(isValidManifestVersion(version)).toBe(false);
  });
});
