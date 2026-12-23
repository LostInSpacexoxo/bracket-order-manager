import { D, decimal } from '../decimal.js';
import type { Exchange, InstrumentRules, Market } from '../types.js';

export interface Pair {
  exchange: Exchange;
  market: Market;
  symbol: string;
  base: string;
  quote: string;
}

export type Row = Record<string, unknown>;

export function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected instrument record');
  return value as Row;
}

export function records(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('Expected instrument list');
  return value.map(row);
}

export function match(rows: Row[], predicate: (r: Row) => boolean): Row {
  const found = rows.filter(predicate);
  if (found.length !== 1)
    throw new Error(found.length ? 'Ambiguous instrument' : 'Unsupported or inactive instrument');
  return found[0]!;
}

export function requireMatch(condition: boolean) {
  if (!condition) throw new Error('Unsupported or inactive instrument');
}

export function amount(v: unknown, label: string, allowZero = false) {
  // The wire decoder only leaves short, exactly representable integers as numbers.
  const n = decimal(typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v, label);
  if (n.lt(0) || (!allowZero && n.isZero())) throw new Error(`Invalid ${label}`);
  return n;
}

export function precision(v: unknown, label: string, minimum = 0): number {
  if (!Number.isInteger(v) || typeof v !== 'number' || v < minimum || v > 48)
    throw new Error(`Invalid ${label}`);
  return v;
}

export function increment(v: unknown, label: string, minimum = 0) {
  return new D(10).pow(-precision(v, label, minimum)).toFixed();
}

interface Fields {
  tick?: unknown;
  sigDecimals?: number;
  step: unknown;
  contract?: unknown;
  min?: unknown;
  max?: unknown;
  notional?: unknown;
}

export function rules(pair: Pair, instrument: unknown, f: Fields): InstrumentRules {
  if (typeof instrument !== 'string' || !instrument) throw new Error('Missing native instrument');
  const step = amount(f.step, 'qtyStep');
  const tick = f.sigDecimals === undefined ? amount(f.tick, 'priceTick') : null;
  const bound = (v: unknown, label: string) => (v == null ? null : amount(v, label, true).toFixed());
  const minQty = bound(f.min, 'minQty');
  const maxQty = bound(f.max, 'maxQty');
  if (minQty !== null && maxQty !== null && new D(minQty).gt(maxQty))
    throw new Error('Inconsistent quantity bounds');
  return {
    ...pair,
    instrument,
    priceTick: tick?.toFixed() ?? null,
    priceSignificantFigures: tick ? null : 5,
    qtyStep: step.toFixed(),
    contractSize: pair.market === 'spot' ? '1' : amount(f.contract, 'contractSize').toFixed(),
    minQty,
    maxQty,
    minNotional: bound(f.notional, 'minNotional'),
    priceDecimals: tick?.dp() ?? f.sigDecimals!,
    qtyDecimals: step.dp(),
  };
}
