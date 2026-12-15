/**
 * The container must survive a failed first check.
 *
 * `entrypoint.sh` used to exit when its initial check failed, and compose's
 * `restart: unless-stopped` turned that into a fresh Hyundai login every
 * minute: 464 restarts on 2026-12-15, against an account that can lock out.
 *
 * The real script runs here, with its absolute paths moved into a temp
 * directory and `npx`, `cron` and `tail` replaced by stubs.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.join(__dirname, '..', 'deployment', 'entrypoint.sh');
const CREDENTIALS = 'BLUELINK_USERNAME=u\nBLUELINK_PASSWORD=p\nBLUELINK_PIN=1\n';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluelinky-entrypoint-'));
  for (const dir of ['app', 'etc', 'bin', 'var/log/fuel-monitor']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function stub(name: string, body: string): void {
  fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function runEntrypoint(checkExitCode: number, env = CREDENTIALS) {
  fs.writeFileSync(path.join(root, 'app', '.env'), env);
  stub('npx', `echo "ran: $*"; exit ${checkExitCode}`);
  stub('cron', 'echo "cron started"');
  stub('tail', 'exit 0');
  const script = fs
    .readFileSync(SCRIPT, 'utf-8')
    .replace(/\/(app|etc\/environment|var\/log)\b/g, `${root}/$1`);
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf-8',
    env: { PATH: `${root}/bin:/usr/bin:/bin` },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

describe('entrypoint.sh', () => {
  it('starts cron after a good first check', () => {
    const { status, output } = runEntrypoint(0);
    expect(output).toContain('ran: tsx monitor.ts');
    expect(output).toContain('Initial check successful');
    expect(output).toContain('cron started');
    expect(status).toBe(0);
  });

  it('reports a failed first check and starts cron anyway', () => {
    const { status, output } = runEntrypoint(1);
    expect(output).toContain('Initial check failed');
    expect(output).not.toContain('Initial check successful');
    expect(output).toContain('cron started');
    expect(status).toBe(0);
  });

  it('still refuses to start without credentials, before any request', () => {
    const { status, output } = runEntrypoint(0, 'BLUELINK_USERNAME=u\n');
    expect(output).toContain('Missing required environment variables');
    expect(output).not.toContain('ran:');
    expect(output).not.toContain('cron started');
    expect(status).toBe(1);
  });
});
