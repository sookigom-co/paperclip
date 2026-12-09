#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getReleasePackages } from "./release-package-map.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOP_LEVEL_VERSION_LINE = /^  "version": "[^"]*"(,?)$/m;
const FORK_VERSION_PATTERN = /^\d+\.\d+\.\d+-[0-9A-Za-z-]+\.\d+$/;
const CATALOG_PACKAGE_DIR = "packages/skills-catalog";
const TSX_ENTRYPOINT = "cli/node_modules/tsx/dist/cli.mjs";

// Rewrites only the top-level version line so workspace: specifiers and file formatting stay as committed.
export function stampPackageVersion(source, version) {
  const versionLines = source.match(new RegExp(TOP_LEVEL_VERSION_LINE.source, "gm")) ?? [];
  if (versionLines.length !== 1) {
    throw new Error(`expected exactly one top-level "version" line, found ${versionLines.length}`);
  }

  const next = source.replace(TOP_LEVEL_VERSION_LINE, `  "version": "${version}"$1`);
  const expected = { ...JSON.parse(source), version };
  if (JSON.stringify(JSON.parse(next)) !== JSON.stringify(expected)) {
    throw new Error("rewriting the version line changed other package.json fields");
  }

  return next;
}

export function assertForkVersion(version) {
  if (!FORK_VERSION_PATTERN.test(version)) {
    throw new Error(
      `fork version must carry a prerelease tag that npm never publishes, such as 2026.1207.0-sookigom.1; got "${version}"`,
    );
  }
}

export function stampPackageVersions(version, packageJsonPaths) {
  assertForkVersion(version);
  const changed = [];

  for (const packageJsonPath of packageJsonPaths) {
    const source = readFileSync(packageJsonPath, "utf8");
    const next = stampPackageVersion(source, version);
    if (next === source) continue;
    writeFileSync(packageJsonPath, next);
    changed.push(packageJsonPath);
  }

  return changed;
}

function rebuildCatalogManifest() {
  const tsx = join(repoRoot, TSX_ENTRYPOINT);
  if (!existsSync(tsx)) {
    throw new Error(
      `${TSX_ENTRYPOINT} is missing; run pnpm install and then pnpm --filter @paperclipai/skills-catalog build:manifest, or pass --skip-catalog`,
    );
  }

  execFileSync(process.execPath, [tsx, "scripts/build-catalog-manifest.ts"], {
    cwd: join(repoRoot, CATALOG_PACKAGE_DIR),
    stdio: "inherit",
  });
}

function usage() {
  process.stderr.write(
    [
      "Usage:",
      "  node scripts/stamp-fork-version.mjs <upstream-version>-<fork>.<n> [--skip-catalog]",
      "",
      "Example:",
      "  node scripts/stamp-fork-version.mjs 2026.1207.0-sookigom.1",
      "",
    ].join("\n"),
  );
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const [version, ...flags] = process.argv.slice(2);
  if (!version || flags.some((flag) => flag !== "--skip-catalog")) {
    usage();
    process.exit(1);
  }

  const changed = stampPackageVersions(version, getReleasePackages().map((pkg) => pkg.pkgPath));
  process.stdout.write(`Stamped ${changed.length} package.json file(s) with ${version}.\n`);

  if (!flags.includes("--skip-catalog")) {
    rebuildCatalogManifest();
  }
}
