import { createHash } from "node:crypto";

/** Stable positive int32-ish id from slug (no Postgres). */
export function gameIdFromSlug(slug: string): number {
  const buf = createHash("sha256").update(`dvor-game:${slug}`).digest();
  const n = buf.readUInt32BE(0) % 2_000_000_000;
  return n === 0 ? 1 : n;
}

export function gameVersionIdFromSlug(slug: string): string {
  return `local-${slug}`;
}
