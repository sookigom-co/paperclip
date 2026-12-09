import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  materializePublishManifest,
  prepareBundledPackage,
  prepareMissingPackageFiles,
  readWorkspaceVersions,
} from "./prepare-bundled-package.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("workspace ranges resolve to the dependency version, not the consumer version", () => {
  const consumer = { name: "server", version: "0.3.1", dependencies: { sdk: "workspace:*", shared: "workspace:^" } };
  const published = materializePublishManifest(consumer, { workspaceVersions: { sdk: "1.0.0" } });
  assert.equal(published.dependencies.sdk, "1.0.0");
  assert.equal(published.dependencies.shared, "^0.3.1");
});

test("workspace versions are read from the release package manifest", () => {
  const versions = readWorkspaceVersions();
  assert.equal(versions["@paperclipai/server"], JSON.parse(readFileSync(join(repoRoot, "server/package.json"), "utf8")).version);
  assert.equal(versions["@paperclipai/plugin-sdk"], JSON.parse(readFileSync(join(repoRoot, "packages/plugins/sdk/package.json"), "utf8")).version);
});

test("missing declared files come from their prepare script or the repo root", () => {
  const root = mkdtempSync(join(tmpdir(), "prepare-missing-files-"));
  const bin = join(root, "bin");
  const sourceRoot = join(root, "repo");
  const previousPath = process.env.PATH;
  try {
    mkdirSync(bin);
    mkdirSync(join(root, "dist"));
    mkdirSync(join(sourceRoot, "skills/paperclip"), { recursive: true });
    writeFileSync(join(sourceRoot, "skills/paperclip/SKILL.md"), "# paperclip\n");
    writeFileSync(
      join(bin, "pnpm"),
      '#!/bin/sh\n[ "$1 $2" = "run prepare:ui-dist" ] && [ "$PAPERCLIP_RELEASE_REUSE_UI_DIST" = 1 ] && mkdir -p ui-dist && echo ok > ui-dist/index.html\n',
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:${previousPath}`;
    const pkg = { files: ["dist", "ui-dist", "skills", "scripts/install-copilot-assets.mjs"], scripts: { "prepare:ui-dist": "bash prepare.sh" } };
    prepareMissingPackageFiles(root, pkg, { sourceRoot });
    assert.equal(readFileSync(join(root, "ui-dist/index.html"), "utf8"), "ok\n");
    assert.equal(readFileSync(join(root, "skills/paperclip/SKILL.md"), "utf8"), "# paperclip\n");
    assert.equal(existsSync(join(root, "scripts/install-copilot-assets.mjs")), false);
  } finally {
    process.env.PATH = previousPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the server's skills directory is staged from the repository skills directory", () => {
  const root = mkdtempSync(join(tmpdir(), "prepare-server-skills-"));
  try {
    const serverPackage = JSON.parse(readFileSync(join(repoRoot, "server/package.json"), "utf8"));
    assert.ok(serverPackage.files.includes("skills"));
    prepareMissingPackageFiles(root, { files: ["skills"] });
    assert.ok(existsSync(join(root, "skills/paperclip/SKILL.md")));
    assert.ok(existsSync(join(root, "skills/paperclip-board/SKILL.md")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a declared file that is still missing fails with the package and path named", () => {
  const root = mkdtempSync(join(tmpdir(), "prepare-missing-entry-"));
  try {
    const source = join(root, "source");
    mkdirSync(source);
    writeFileSync(join(source, "package.json"), JSON.stringify({ name: "@paperclipai/example", version: "0.0.1", files: ["dist"], bundleDependencies: ["acpx"] }));
    assert.throws(
      () => prepareBundledPackage(source, join(root, "staged"), { sourceRoot: root }),
      new RegExp(`@paperclipai/example lists "dist" in package.json files, but ${join(source, "dist")} does not exist`),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
