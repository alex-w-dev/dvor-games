import { EventEmitter } from 'events';
import { LOG_RING_SIZE, MAX_LOG_LINE_BYTES, MAX_LOG_RATE_PER_SEC } from './constants';

export type LogLine = {
  ts: number;
  roomId: string;
  kind: 'lobby' | 'match';
  gameId: number;
  level: 'info' | 'warn' | 'error';
  message: string;
};

class LogBus extends EventEmitter {
  private rings = new Map<string, LogLine[]>();
  private rates = new Map<string, { count: number; window: number }>();

  publish(
    roomId: string,
    meta: { kind: 'lobby' | 'match'; gameId: number },
    level: LogLine['level'],
    args: unknown[],
  ) {
    const now = Date.now();
    const rate = this.rates.get(roomId) ?? { count: 0, window: now };
    if (now - rate.window > 1000) {
      rate.count = 0;
      rate.window = now;
    }
    rate.count += 1;
    this.rates.set(roomId, rate);
    if (rate.count > MAX_LOG_RATE_PER_SEC) return;

    let message = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ');
    if (Buffer.byteLength(message, 'utf8') > MAX_LOG_LINE_BYTES) {
      message = message.slice(0, MAX_LOG_LINE_BYTES);
    }

    const line: LogLine = {
      ts: now,
      roomId,
      kind: meta.kind,
      gameId: meta.gameId,
      level,
      message,
    };
    const ring = this.rings.get(roomId) ?? [];
    ring.push(line);
    while (ring.length > LOG_RING_SIZE) ring.shift();
    this.rings.set(roomId, ring);
    this.emit('log', line);
    this.emit(`log:${roomId}`, line);
  }

  recent(roomId: string): LogLine[] {
    return [...(this.rings.get(roomId) ?? [])];
  }

  subscribe(roomId: string, handler: (line: LogLine) => void): () => void {
    const key = `log:${roomId}`;
    this.on(key, handler);
    return () => this.off(key, handler);
  }
}

export const logBus = new LogBus();
