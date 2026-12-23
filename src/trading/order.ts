import { D } from '../decimal.js';
import type { BracketPlan } from '../plan.js';
import type { Side } from '../types.js';

export type Leg = 'entry' | 'tp' | 'sl';
export interface Ref {
  leg: Leg;
  clientId: string;
  id?: string;
}
export interface Observation {
  state: 'open' | 'filled' | 'canceled';
  id: string;
  childId?: string;
  partial?: boolean;
}
export interface Gateway {
  stopReached?(): Promise<boolean>;
  place(ref: Ref): Promise<string>;
  inspect(ref: Ref): Promise<Observation>;
  cancel(ref: Ref, observed: Observation): Promise<unknown>;
}

export function clientId(p: BracketPlan, nonce: string, leg: Leg) {
  const part = { entry: '0', tp: '1', sl: '2' }[leg];
  if (p.exchange === 'hyperliquid') return '0x62726b' + nonce.slice(0, 25) + part;
  if (p.exchange === 'kraken') return 'brk-' + nonce.slice(0, 13) + part;
  const prefix =
    p.exchange === 'gateio'
      ? 't-'
      : p.exchange === 'coinbase'
        ? 'cbnode'
        : p.exchange === 'htx' && p.market === 'spot'
          ? 'AA8568bd0c'
          : '';
  return prefix + 'brk-' + nonce.slice(0, 20) + part;
}
export function fields(p: BracketPlan, leg: Leg) {
  const exit = leg !== 'entry';
  const side: Side = exit ? (p.side === 'buy' ? 'sell' : 'buy') : p.side;
  const price = leg === 'entry' ? p.entryPrice : leg === 'tp' ? p.takeProfitPrice : p.stopLossPrice;
  return { side, price, exit, stop: leg === 'sl' };
}
export function orderId(value: unknown): string {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[\w.:-]{1,128}$/.test(String(value)))
    throw new Error('Missing order identifier');
  return String(value);
}
export function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error('Order identity or response could not be verified');
}
export function check(ref: Ref, id: unknown, tag: unknown) {
  const actual = orderId(id);
  requireMatch((!ref.id || ref.id === actual) && ref.clientId === tag);
  return actual;
}
export function observation(
  id: string,
  state: string,
  open: string[],
  filled: string[],
  canceled: string[],
  executed?: unknown,
): Observation {
  if (open.includes(state)) return { id, state: 'open' };
  if (filled.includes(state)) return { id, state: 'filled' };
  if (canceled.includes(state))
    return { id, state: 'canceled', partial: executed != null && new D(String(executed)).abs().gt(0) };
  throw new Error('Unrecognized venue order state');
}
// Some SDK fields require a JSON number. Only accept values that serialize back exactly.
export function numeric(s: string) {
  const v = Number(s);
  requireMatch(Number.isFinite(v) && new D(String(v)).eq(s));
  return v;
}
