import jwt from 'jsonwebtoken';

export type MatchTicketPayload = {
  sub: string;
  gameId: number;
  gameVersionId: string;
  slug: string;
  kind: 'lobby' | 'match';
  mode?: string;
  /** Match instance created by lobby ctx.match.start */
  instanceId?: string;
  /** Lobby shard index (1-based). Default 1. */
  lobbyShard?: number;
  username?: string;
  avatarUrl?: string;
};

export function verifyTicket(
  ticket: string,
  secret: string,
): MatchTicketPayload {
  const payload = jwt.verify(ticket, secret) as MatchTicketPayload;
  if (!payload?.sub || !payload.gameId || !payload.kind) {
    throw new Error('Invalid ticket payload');
  }
  return payload;
}

export function signTicket(
  payload: MatchTicketPayload,
  secret: string,
): string {
  return jwt.sign(payload, secret, { expiresIn: '5m' });
}
