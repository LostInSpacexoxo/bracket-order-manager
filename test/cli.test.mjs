import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { journalStatus } from '../dist/index.js';

const cli = ['--import', './test/offline.mjs', 'dist/cli.js'];
const plan = [
  '--exchange',
  'gateio',
  '--market',
  'spot',
  '--symbol',
  'BTC/USDT',
  '--side',
  'buy',
  '--entry-price',
  '50000',
  '--risk-quote',
  '1',
  '--stop-loss-bps',
  '100',
  '--risk-reward',
  '2',
];
const cmd = (args) => spawnSync(process.execPath, [...cli, ...args], { encoding: 'utf8' });
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bracket-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'bracket.jsonl');
}
test('README fixture command produces the documented bytes', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const match = readme.match(
    /\x60{3}sh\nnpx bracket-order-manager (plan [^\n]+)\n\x60{3}\n\n\x60{3}text\n([\s\S]+?)\x60{3}/,
  );
  assert(match);
  const out = cmd(match[1].split(' '));
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, match[2]);
});
test('CLI dry-run, JSONL status, and explicit cancel guard', (t) => {
  const journal = temp(t);
  const run = cmd(['run', ...plan, '--fixture', '--journal', journal, '--format', 'json']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).state, 'dry_run');
  assert.equal(cmd(['status', '--journal', journal, '--format', 'json']).stdout, run.stdout);
  assert.equal(cmd(['cancel', '--journal', journal]).status, 1);
  assert.equal(cmd(['cancel', '--journal', journal, '--live', '--format', 'json']).stdout, run.stdout);
});
test('CLI rejects live without keys and hides unknown option values', () => {
  const env = { ...process.env };
  delete env.GATEIO_API_KEY;
  const live = spawnSync(process.execPath, [...cli, 'run', ...plan, '--live'], { env, encoding: 'utf8' });
  assert.equal(live.status, 1);
  assert.match(live.stderr, /Missing environment variable/);
  const bad = cmd(['run', ...plan, '--api-key=private-error-body-marker']);
  assert.equal(bad.status, 1);
  assert(!bad.stderr.includes('marker'));
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  test('CLI ' + signal + ' cancels and confirms the tracked entry', async (t) => {
    const journal = temp(t);
    const child = spawn(
      process.execPath,
      [
        '--import',
        './test/mock-gate.mjs',
        ...cli,
        'run',
        ...plan,
        '--live',
        '--journal',
        journal,
        '--format',
        'json',
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GATEIO_API_KEY: 'fixture-only', GATEIO_API_SECRET: 'fixture-only' },
      },
    );
    t.after(() => child.kill('SIGKILL'));
    let out = '',
      err = '';
    child.stdout.on('data', (s) => (out += s));
    child.stderr.on('data', (s) => (err += s));
    const done = new Promise((ok) => child.on('close', (code) => ok(code)));
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && child.exitCode === null) {
      let state;
      try {
        state = journalStatus(journal).state;
      } catch {
        /* journal not yet created */
      }
      if (state === 'entry_submitted') break;
      await sleep(20);
    }
    assert.equal(journalStatus(journal).state, 'entry_submitted', err);
    child.kill(signal);
    assert.equal(await done, 0, err);
    assert.equal(JSON.parse(out).state, 'canceled');
    assert.deepEqual(journalStatus(journal).openManagedOrderIds, []);
    assert(![out, err, readFileSync(journal, 'utf8')].some((s) => s.includes('fixture-only')));
  });
}
test('CLI accepts an aggressive signed entry offset', () => {
  const offsetPlan = plan.filter((s) => !['--entry-price', '50000'].includes(s));
  const out = cmd(['plan', ...offsetPlan, '--fixture', '--entry-offset-bps', '-10', '--format', 'json']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).entryPrice, '50050');
});
