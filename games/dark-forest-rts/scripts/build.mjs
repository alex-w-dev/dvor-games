import { build as esbuild } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as viteBuild } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

await viteBuild({
  configFile: path.join(root, "vite.config.ts"),
  root,
});

mkdirSync(path.join(dist, "server"), { recursive: true });

for (const name of ["lobby", "match"]) {
  await esbuild({
    entryPoints: [path.join(root, "server", `${name}.ts`)],
    outfile: path.join(dist, "server", `${name}.js`),
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2020",
    legalComments: "none",
  });
}

cpSync(
  path.join(root, "platform.manifest.json"),
  path.join(dist, "platform.manifest.json"),
);

if (!existsSync(path.join(dist, "index.html"))) {
  console.error("dist/index.html missing");
  process.exit(1);
}
if (!existsSync(path.join(dist, "server", "lobby.js"))) {
  console.error("dist/server/lobby.js missing");
  process.exit(1);
}
if (!existsSync(path.join(dist, "server", "match.js"))) {
  console.error("dist/server/match.js missing");
  process.exit(1);
}

console.log("built", dist);
