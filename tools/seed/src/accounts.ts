import { createHash } from 'node:crypto';
import type { Identity } from '@seans/common/grpc';

export const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** The same name is always the same account, created last spring. */
export function accountOf(name: string): Identity {
  const time = Date.UTC(2026, 3, 1).toString(16).padStart(12, '0');
  const h = hash(name);
  const accountId = `${time.slice(0, 8)}-${time.slice(8)}-7${h.slice(0, 3)}-8${h.slice(3, 6)}-${h.slice(6, 18)}`;
  return { accountId, sessionId: 'seed', role: 'user' };
}
export const admin: Identity = { ...accountOf('admin'), role: 'admin' };
