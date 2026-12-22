// A hub with a computer connected exits soon after SIGTERM (launchd, Fly.io):
// the computer's tunnel must not hold it for the full 30 s drain.
// Usage: node scripts/stop_test.js [bin/hxo]
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const bin = path.resolve(process.argv[2] || path.join(__dirname, '..', 'bin', 'hxo'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hxo-stop-'));
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () => new Promise((res) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});

function start(name, args) {
  const home = path.join(root, name);
  fs.mkdirSync(path.join(home, 'ws'), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, HXO_UPDATE: 'off', HXO_NO_BROWSER: '1' };
  const p = spawn(bin, args(home), { cwd: path.join(home, 'ws'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.home = home;
  p.out = '';
  p.stdout.on('data', (d) => { p.out += d; });
  p.stderr.on('data', (d) => { p.out += d; });
  p.done = new Promise((r) => p.on('exit', r));
  procs.push(p);
  return p;
}

async function until(what, f) {
  for (let i = 0; i < 150; i++) {
    const v = await f();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

async function main() {
  const [hp, dp] = [await freePort(), await freePort()];
  const url = `http://127.0.0.1:${hp}`;
  const hub = start('hub', () => ['hub', '--addr', `127.0.0.1:${hp}`]);
  await until('the hub to listen', () => hub.out.includes('listening'));
  const pc = start('pc', (h) => ['daemon', '--workspace', path.join(h, 'ws'), '--addr', `127.0.0.1:${dp}`, '--hub', url]);
  const code = (await until('a device code', () => pc.out.match(/code=([A-Z0-9-]+)/)))[1];
  const token = fs.readFileSync(path.join(hub.home, '.hxo', 'token'), 'utf8').trim();
  const r = await fetch(`${url}/device/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `code=${code}&approve=1`,
  });
  if (!r.ok) throw new Error(`approve answered ${r.status}`);
  await until('the computer to connect', () => hub.out.includes('computer connected'));
  const t0 = Date.now();
  hub.kill('SIGTERM');
  const ended = await Promise.race([hub.done.then(() => true), sleep(10000).then(() => false)]);
  if (!ended) throw new Error('the hub was still running 10 s after SIGTERM with a computer connected');
  console.log(`ok: stop_test (the hub stopped in ${Date.now() - t0} ms)`);
}

main().then(() => 0, (e) => { console.error(`FAIL: stop_test: ${e.message}`); return 1; }).then(async (rc) => {
  for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
  await Promise.all(procs.map((p) => p.done));
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(rc);
});
