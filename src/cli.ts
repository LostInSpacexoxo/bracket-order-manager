#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { executeBracket, planBracket, journalStatus, cancelManagedBracket } from './index.js';
import type { BracketInput } from './types.js';

const help = `bracket-order-manager 0.1.0

  plan   --exchange NAME --market spot|perp --symbol BASE/QUOTE --side buy|sell
         (--risk-quote N | --quote-amount N | --base-amount N)
         (--stop-loss-price N | --stop-loss-bps N)
         (--risk-reward R | --take-profit-price N | --take-profit-bps N)
         [--entry-price N | --entry-offset-bps N] [--fixture]
  run    Same as plan, plus [--live] [--journal PATH] [--cancel-on-exit]
         [--entry-timeout-ms MS]
  status --journal PATH
  cancel --journal PATH --live

Caps: --max-order-notional N (100), --max-risk-quote N (25), --max-open-orders N (3)
Output: --format table|json (table)
`;

const planStrings = [
  'exchange',
  'market',
  'symbol',
  'side',
  'risk-quote',
  'quote-amount',
  'base-amount',
  'entry-price',
  'entry-offset-bps',
  'stop-loss-price',
  'stop-loss-bps',
  'take-profit-price',
  'take-profit-bps',
  'risk-reward',
  'max-order-notional',
  'max-risk-quote',
  'max-open-orders',
];
function table(value: unknown, indent = ''): string {
  if (typeof value !== 'object' || value === null) return String(value);
  return Object.entries(value)
    .map(([k, v]) =>
      typeof v === 'object' && v !== null && Object.keys(v).length
        ? indent + k + '\n' + table(v, indent + '  ')
        : indent + k.padEnd(Math.max(24, k.length + 1)) + (Array.isArray(v) ? '[]' : String(v)),
    )
    .join('\n');
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || args.includes('--help')) {
    process.stdout.write(help);
    return;
  }
  if (cmd === '--version') {
    console.log('0.1.0');
    return;
  }
  if (!['plan', 'run', 'status', 'cancel'].includes(cmd)) throw new Error('Unknown command. Use --help.');
  const planning = cmd === 'plan' || cmd === 'run';
  const strings = [
    'format',
    ...(planning ? planStrings : []),
    ...(cmd !== 'plan' ? ['journal'] : []),
    ...(cmd === 'run' ? ['entry-timeout-ms'] : []),
  ];
  const booleans = [
    ...(planning ? ['fixture'] : []),
    ...(cmd === 'run' || cmd === 'cancel' ? ['live'] : []),
    ...(cmd === 'run' ? ['cancel-on-exit'] : []),
  ];
  const options = Object.fromEntries([
    ...strings.map((k) => [k, { type: 'string' as const }]),
    ...booleans.map((k) => [k, { type: 'boolean' as const }]),
  ]);
  let parsed;
  // parseArgs otherwise interprets a negative offset as another option.
  const offset = args.indexOf('--entry-offset-bps');
  if (offset >= 0 && /^-(?:\d|\.\d)/.test(args[offset + 1] ?? '')) {
    args.splice(offset, 2, '--entry-offset-bps=' + args[offset + 1]);
  }
  try {
    parsed = parseArgs({ args, options, strict: true, tokens: true });
  } catch {
    throw new Error('Invalid command arguments. Use --help.');
  }
  const names = parsed.tokens.filter((t) => t.kind === 'option').map((t) => t.name);
  if (new Set(names).size !== names.length) throw new Error('Duplicate option');
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const format = v.format ?? 'table';
  if (!['json', 'table'].includes(String(format))) throw new Error('Expected table or json format');
  if (planning && !['exchange', 'market', 'symbol', 'side'].every((k) => v[k]))
    throw new Error('Missing exchange, market, symbol or side');
  if (!planning && !v.journal) throw new Error('A journal path is required');

  const input = Object.fromEntries(
    Object.entries(v).map(([k, val]) => {
      const number = ['max-open-orders', 'entry-timeout-ms'].includes(k);
      if (number && !/^\d+$/.test(String(val))) throw new Error('Invalid integer option');
      return [k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), number ? Number(val) : val];
    }),
  ) as unknown as BracketInput;
  let result: unknown;
  if (cmd === 'run') {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.on('SIGINT', abort).on('SIGTERM', abort);
    try {
      result = await executeBracket(input, { signal: controller.signal });
    } finally {
      process.off('SIGINT', abort).off('SIGTERM', abort);
    }
  } else if (cmd === 'plan') result = await planBracket(input);
  else if (cmd === 'status') result = journalStatus(String(v.journal));
  else result = await cancelManagedBracket(String(v.journal), { live: v.live === true });
  console.log(format === 'json' ? JSON.stringify(result, null, 2) : table(result));
}
main().catch((e) => {
  // Filesystem errors can contain arbitrary input paths. SDK boundaries already
  // translate provider errors to bounded local messages.
  console.error(e instanceof Error && !('code' in e) ? e.message : 'Bracket operation failed');
  process.exitCode = 1;
});
