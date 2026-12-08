import { buildSync } from "esbuild";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(os.tmpdir(), `df-smoke-${Date.now()}.cjs`);

buildSync({
  stdin: {
    contents: `
import { createSim, applyTickPacket } from "./src/simulation.ts";
import { getMap } from "./src/maps/index.ts";

const map = getMap("training-yard");
const sim = createSim(map, {
  mapId: map.id,
  slots: [{ slot: 0, playerId: "p1", color: "red" }],
});
const finish = map.zones.finish;
const maxTicks = map.width * map.height;
for (let i = 0; i < maxTicks; i++) {
  applyTickPacket(sim, {
    n: i + 1,
    cmds:
      i === 0
        ? [{ type: "move", playerId: "p1", unitIds: ["s1"], x: finish.x, y: finish.y }]
        : [],
  });
  if (sim.outcome) break;
}
if (!sim.outcome || sim.outcome.results.p1 !== "win") {
  console.error("expected win", sim.outcome);
  process.exit(1);
}

const map2 = getMap("two-outposts");
const sim2 = createSim(map2, {
  mapId: map2.id,
  slots: [
    { slot: 0, playerId: "a", color: "red" },
    { slot: 1, playerId: "b", color: "blue" },
  ],
});
const center = map2.zones.center;
for (let i = 0; i < 50; i++) {
  applyTickPacket(sim2, {
    n: i + 1,
    cmds:
      i === 0
        ? [{ type: "move", playerId: "a", unitIds: ["a1"], x: center.x, y: center.y }]
        : [],
  });
  if (sim2.outcome) break;
}
if (!sim2.outcome || sim2.outcome.results.a !== "win" || sim2.outcome.results.b !== "lose") {
  console.error("expected duel win", sim2.outcome);
  process.exit(1);
}

const sim3 = createSim(map, {
  mapId: map.id,
  slots: [{ slot: 0, playerId: "p1", color: "red" }],
});
for (let i = 0; i < map.outcome.deadlineTick; i++) {
  applyTickPacket(sim3, { n: i + 1, cmds: [] });
}
if (!sim3.outcome || sim3.outcome.results.p1 !== "lose" || sim3.outcome.reason !== "deadline") {
  console.error("expected deadline lose", sim3.outcome);
  process.exit(1);
}
console.log("smoke-sim ok");
`,
    resolveDir: root,
    sourcefile: "smoke-harness.ts",
    loader: "ts",
  },
  outfile,
  bundle: true,
  format: "cjs",
  platform: "node",
});

const r = spawnSync(process.execPath, [outfile], { encoding: "utf8" });
rmSync(outfile, { force: true });
process.stdout.write(r.stdout || "");
process.stderr.write(r.stderr || "");
process.exit(r.status ?? 1);
