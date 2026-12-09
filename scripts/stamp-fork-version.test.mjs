import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertForkVersion, stampPackageVersion, stampPackageVersions } from "./stamp-fork-version.mjs";

const inlineArrayPackage = [
  "{",
  '  "name": "@paperclipai/plugin-example",',
  '  "version": "0.1.0-alpha.1",',
  '  "files": ["dist", "manifests", "README.md"],',
  '  "dependencies": {',
  '    "@paperclipai/shared": "workspace:*",',
  '    "@paperclipai/plugin-sdk": "workspace:^"',
  "  },",
  '  "nested": {',
  '    "version": "9.9.9"',
  "  }",
  "}",
  "",
].join("\n");

test("only the top-level version line changes", () => {
  const stamped = stampPackageVersion(inlineArrayPackage, "2026.1207.0-sookigom.1");
  assert.equal(stamped, inlineArrayPackage.replace('"version": "0.1.0-alpha.1"', '"version": "2026.1207.0-sookigom.1"'));
  const parsed = JSON.parse(stamped);
  assert.equal(parsed.version, "2026.1207.0-sookigom.1");
  assert.equal(parsed.dependencies["@paperclipai/shared"], "workspace:*");
  assert.equal(parsed.dependencies["@paperclipai/plugin-sdk"], "workspace:^");
  assert.equal(parsed.nested.version, "9.9.9");
});

test("a package.json without exactly one top-level version line is rejected", () => {
  assert.throws(() => stampPackageVersion('{\n  "name": "x"\n}\n', "2026.1207.0-sookigom.1"), /found 0/);
  assert.throws(
    () => stampPackageVersion('{\n  "version": "1.0.0",\n  "version": "2.0.0"\n}\n', "2026.1207.0-sookigom.1"),
    /found 2/,
  );
});

test("versions that npm could publish are rejected", () => {
  assert.throws(() => assertForkVersion("2026.1207.0"), /prerelease tag/);
  assert.throws(() => assertForkVersion("0.3.1"), /prerelease tag/);
  assert.throws(() => assertForkVersion("2026.1207.0-sookigom"), /prerelease tag/);
  assert.doesNotThrow(() => assertForkVersion("2026.1207.0-sookigom.1"));
  assert.doesNotThrow(() => assertForkVersion("2026.1214.0-sookigom.12"));
});

test("stamping files is idempotent and reports only the files it changed", () => {
  const root = mkdtempSync(join(tmpdir(), "stamp-fork-version-"));
  try {
    const first = join(root, "a.json");
    const second = join(root, "b.json");
    writeFileSync(first, inlineArrayPackage);
    writeFileSync(second, '{\n  "name": "b",\n  "version": "2026.1207.0-sookigom.1"\n}\n');

    assert.deepEqual(stampPackageVersions("2026.1207.0-sookigom.1", [first, second]), [first]);
    assert.equal(JSON.parse(readFileSync(first, "utf8")).version, "2026.1207.0-sookigom.1");
    assert.deepEqual(stampPackageVersions("2026.1207.0-sookigom.1", [first, second]), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
