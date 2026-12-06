import { MAX_JSON_DEPTH, MAX_STATE_BYTES } from '../constants';

export type SyncChannelSnapshot = {
  shared: Record<string, unknown>;
  groups: Map<string, { members: Set<string>; state: Record<string, unknown> }>;
};

function jsonDepth(value: unknown, depth = 0): number {
  if (depth > MAX_JSON_DEPTH) return depth;
  if (!value || typeof value !== 'object') return depth;
  let max = depth;
  for (const v of Object.values(value as Record<string, unknown>)) {
    max = Math.max(max, jsonDepth(v, depth + 1));
  }
  return max;
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** Host-side sync snapshots for WS fan-out. Budget = sum of all channels. */
export class SyncChannelStore {
  shared: Record<string, unknown> = {};
  readonly groups = new Map<
    string,
    { members: Set<string>; state: Record<string, unknown> }
  >();

  setShared(value: unknown) {
    this.shared = asObject(value);
  }

  ensureGroup(groupId: string) {
    let g = this.groups.get(groupId);
    if (!g) {
      g = { members: new Set(), state: {} };
      this.groups.set(groupId, g);
    }
    return g;
  }

  setGroup(groupId: string, value: unknown) {
    const g = this.ensureGroup(groupId);
    g.state = asObject(value);
  }

  addMember(groupId: string, playerId: string) {
    this.ensureGroup(groupId).members.add(playerId);
  }

  removeMember(groupId: string, playerId: string) {
    const g = this.groups.get(groupId);
    if (!g) return;
    g.members.delete(playerId);
  }

  removePlayerFromAll(playerId: string) {
    for (const g of this.groups.values()) {
      g.members.delete(playerId);
    }
  }

  /** Total serialized bytes across shared + all groups. */
  totalBytes(): number {
    let total = Buffer.byteLength(JSON.stringify(this.shared), 'utf8');
    for (const g of this.groups.values()) {
      total += Buffer.byteLength(JSON.stringify(g.state), 'utf8');
    }
    return total;
  }

  maxDepth(): number {
    let max = jsonDepth(this.shared);
    for (const g of this.groups.values()) {
      max = Math.max(max, jsonDepth(g.state));
    }
    return max;
  }

  checkBudget(): 'ok' | 'state_too_large' | 'state_too_deep' {
    if (this.totalBytes() > MAX_STATE_BYTES) return 'state_too_large';
    if (this.maxDepth() > MAX_JSON_DEPTH) return 'state_too_deep';
    return 'ok';
  }
}
