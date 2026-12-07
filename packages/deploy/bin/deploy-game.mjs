#!/usr/bin/env node
/**
 * Root helper: pnpm run deploy <game-folder-name> [--patch]
 * Resolves games/<name>, optionally bumps patch version, runs deploy.
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const args = process.argv.slice(2);
const patch =
  args.includes("--patch") ||
  args.includes("-p") ||
  process.env.DVOR_BUMP_PATCH === "true";
const name = args.find((a) => !a.startsWith("-"));

if (!name) {
  console.error("Usage: pnpm run deploy <game-name> [--patch]");
  console.error("Example: pnpm run deploy stress-lab --patch");
  process.exit(1);
}

const gameRoot = path.join(repoRoot, "games", name);
const pkgPath = path.join(gameRoot, "package.json");
if (!existsSync(pkgPath)) {
  console.error("Game not found:", gameRoot);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));

if (patch) {
  const current =
    typeof pkg.version === "string" && pkg.version.trim()
      ? pkg.version.trim()
      : "";
  if (!current) {
    console.error("package.json#version is required to --patch");
    process.exit(1);
  }
  const parts = current.split(".");
  if (!parts.every((p) => /^\d+$/.test(p)) || parts.length < 2) {
    console.error(`cannot bump version "${current}"`);
    process.exit(1);
  }
  const last = Number(parts[parts.length - 1]);
  parts[parts.length - 1] = String(last + 1);
  const next = parts.join(".");
  pkg.version = next;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  console.log(`==> bump ${name} ${current} → ${next}`);
}

console.log(
  `==> deploy @games/${name} (slug=${pkg.dvor?.slug ?? "?"}, version=${pkg.version ?? "?"})`,
);
execSync("pnpm run deploy", { cwd: gameRoot, stdio: "inherit" });
