import {
  appendFileSync,
  readFileSync,
  truncateSync,
  openSync,
  closeSync,
  fstatSync,
  fsyncSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import type { BracketPlan } from './plan.js';
import { clientId, orderId, type Ref, type Leg } from './trading/order.js';

type Phase =
  | 'planned'
  | 'dry_run'
  | 'submitting'
  | 'entry_submitted'
  | 'entry_filled'
  | 'exit_submitted'
  | 'exits_placed'
  | 'tp_filled'
  | 'sl_filled'
  | 'cancel_requested'
  | 'order_canceled'
  | 'stop_armed'
  | 'stop_triggered'
  | 'sibling_canceled'
  | 'canceled'
  | 'cap_blocked'
  | 'error';
export interface ManagedOrder extends Ref {
  state: 'unconfirmed' | 'open' | 'filled' | 'canceled';
  partial?: boolean;
  childId?: string;
}
interface Event {
  state: Phase;
  plan?: BracketPlan;
  live?: boolean;
  nonce?: string;
  request?: string;
  order?: ManagedOrder;
  reason?: string;
}

export class Journal {
  plan?: BracketPlan;
  nonce = '';
  request = '';
  live = false;
  last: Phase | undefined;
  reason?: string;
  canceling = false;
  stopArmed = false;
  stopTriggered = false;
  entrySince = 0;
  orders: Partial<Record<Leg, ManagedOrder>> = {};
  constructor(
    private readonly file?: string,
    writable = false,
  ) {
    if (!file) return;
    let data: Buffer;
    try {
      data = readFileSync(file);
    } catch (e) {
      if (writable && (e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('Cannot read bracket journal');
    }
    const end = data.lastIndexOf(10) + 1;
    try {
      for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
        if (!line) continue;
        const { event, checksum } = JSON.parse(line);
        if (checksum !== digest(JSON.stringify(event))) throw new Error();
        this.apply(event, event.time);
      }
    } catch {
      throw new Error('Invalid bracket journal');
    }
    // A write that did not reach its newline was never acknowledged by the manager.
    if (writable && data.length !== end) truncateSync(file, end);
  }
  private apply(e: Event, time: number) {
    if (e.plan) {
      if (this.plan || !/^[a-f0-9]{32}$/.test(e.nonce ?? '')) throw new Error('Invalid journal header');
      this.plan = e.plan;
      this.live = e.live === true;
      this.nonce = e.nonce!;
      this.request = e.request!;
    }
    if (e.order) {
      const o = e.order,
        old = this.orders[o.leg];
      if (
        !this.plan ||
        !['entry', 'tp', 'sl'].includes(o.leg) ||
        o.clientId !== clientId(this.plan, this.nonce, o.leg) ||
        (old?.id && old.id !== o.id) ||
        (o.state !== 'unconfirmed' && !orderId(o.id))
      )
        throw new Error('Invalid managed order');
      this.orders[o.leg] = o;
      if (o.leg === 'entry' && !old) this.entrySince = time;
    }
    if (e.state === 'stop_armed') this.stopArmed = true;
    if (e.state === 'stop_triggered') this.stopTriggered = true;
    if (e.live !== undefined) this.live = e.live;
    if (e.state === 'cancel_requested') this.canceling = true;
    this.last = e.state;
    this.reason = e.reason;
  }
  record(event: Event) {
    const time = Date.now(),
      payload = { ...event, time };
    if (this.file) {
      const checksum = digest(JSON.stringify(payload));
      appendFileSync(this.file, JSON.stringify({ event: payload, checksum }) + '\n', {
        flush: true,
        mode: 0o600,
      });
    }
    this.apply(event, time);
  }
  get active() {
    return Object.values(this.orders).filter((o) => o.state === 'open' || o.state === 'unconfirmed');
  }
  status() {
    const orders = Object.values(this.orders);
    return {
      state: this.last ?? 'empty',
      live: this.live,
      plan: this.plan ?? null,
      openManagedOrderIds: this.active.flatMap((o) => (o.id ? [o.childId ?? o.id] : [])),
      unconfirmedClientOrderIds: this.active.filter((o) => !o.id).map((o) => o.clientId),
      orders,
      ...(this.reason ? { reason: this.reason } : {}),
    };
  }
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export function journalStatus(file: string) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('A journal path is required');
  return new Journal(file).status();
}

// Use a local IPC listener for mutual exclusion. Linux abstract sockets and Windows
// named pipes are released by the kernel on process death, including SIGKILL.
export async function withJournal<T>(file: string | undefined, fn: (j: Journal) => Promise<T>) {
  if (file === undefined) return fn(new Journal());
  if (typeof file !== 'string' || !file.trim()) throw new Error('A journal path is required');
  const path = resolve(file);
  // Path aliases (symlinks and hard links) must contend for the same writer.
  const fd = openSync(path, 'a', 0o600);
  let key: string;
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new Error('Expected a regular journal file');
    key = digest(stat.dev + '/' + stat.ino).slice(0, 40);
    if (stat.size === 0n && process.platform !== 'win32') {
      const dir = openSync(dirname(path), 'r');
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    }
  } finally {
    closeSync(fd);
  }
  const name = 'bracket-manager-' + key;
  const endpoint =
    process.platform === 'linux'
      ? '\0' + name
      : process.platform === 'win32'
        ? '\\\\.\\pipe\\' + name
        : join(tmpdir(), name + '.sock');
  const lock = createServer((socket) => socket.destroy());
  await new Promise<void>((ok, fail) => {
    lock.once('error', () => fail(new Error('Cannot acquire journal lock (another manager may be active)')));
    lock.listen(endpoint, ok);
  });
  try {
    return await fn(new Journal(path, true));
  } finally {
    await new Promise<void>((ok) => lock.close(() => ok()));
  }
}
