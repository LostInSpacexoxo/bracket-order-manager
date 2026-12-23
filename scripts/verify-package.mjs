import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'bracket-install-'));
const env = {
  ...process.env,
  npm_config_offline: 'true',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  GIT_ALLOW_PROTOCOL: 'file',
  NODE_OPTIONS: '--import=' + pathToFileURL(join(root, 'test/offline.mjs')).href,
};
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const npm = (args, cwd) => run(process.execPath, [process.env.npm_execpath, ...args], cwd);

try {
  const sha = run('git', ['rev-parse', 'HEAD']).trim();
  const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', temp]));
  assert(packed[0].files.some((f) => f.path === 'dist/cli.js'));
  assert(
    packed[0].files.every(
      (f) => f.path.startsWith('dist/') || ['package.json', 'README.md', 'LICENSE'].includes(f.path),
    ),
  );
  const installs = {
    tarball: join(temp, packed[0].filename),
    git: 'git+' + pathToFileURL(root).href + '#' + sha,
  };
  for (const [mode, source] of Object.entries(installs)) {
    const cwd = join(temp, mode);
    mkdirSync(cwd);
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'bracket-consumer', private: true, type: 'module' }),
    );
    npm(['install', '--offline', source], cwd);
    const args = [
      'plan',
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
      '--fixture',
      '--format',
      'json',
    ];
    const plan = JSON.parse(npm(['exec', '--offline', '--', 'bracket-order-manager', ...args], cwd));
    assert.equal(plan.rewardQuote, '2');
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import * as api from 'bracket-order-manager';
      for (const key of ['planBracket','fetchVenueContext','executeBracket','cancelManagedBracket','journalStatus'])
        assert.equal(typeof api[key], 'function');
      const p = await api.planBracket({ exchange:'gateio',market:'spot',symbol:'BTC/USDT',side:'buy',
        entryPrice:'50000',riskQuote:'1',stopLossBps:'100',riskReward:'2',fixture:true });
      assert.equal(p.entryNotional,'100');
    `,
      ],
      cwd,
    );
    console.log(
      mode + ' install, CLI and ESM import passed' + (mode === 'git' ? ' at ' + sha.slice(0, 8) : ''),
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
