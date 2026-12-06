/**
 * Entry: set env before any match-runtime modules load (ESM import hoist).
 */
process.env.MATCH_REQUIRE_ISOLATED_VM ??= "false";
await import("./index.ts");
