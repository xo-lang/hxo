// Terminals outlive the daemon: it is stopped, killed and started again, and
// the same shells are there with what they printed meanwhile.
// Usage: node scripts/term_host_test.js [bin/hxo]
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const bin = path.resolve(process.argv[2] || path.join(__dirname, '..', 'bin', 'hxo'));
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hxo-term-host-')));
const dir = path.join(home, '.hxo');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const host = () => JSON.parse(fs.readFileSync(path.join(dir, 'term-host.json'), 'utf8'));
let failed = 0;
let daemon = null;
let port = 0;

function check(name, ok, detail = '') {
  if (ok) return;
  failed++;
  console.error(`FAIL ${name} ${detail}`);
}

async function until(what, f, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    try { const v = await f(); if (v) return v; } catch (_) { /* not yet */ }
  }
  throw new Error(`timed out: ${what}`);
}

async function api(method, p, body) {
  const token = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}

async function start() {
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, SHELL: '/bin/sh', HXO_UPDATE: 'off', HXO_NO_BROWSER: '1', HXO_TERM_HOST_IDLE_MS: '3000' };
  const p = spawn(bin, ['daemon', '--workspace', path.join(home, 'ws'), '--addr', `127.0.0.1:${port}`], { cwd: home, env, stdio: 'ignore' });
  p.gone = new Promise((r) => p.on('exit', r));
  daemon = p;
  await until('the daemon to answer', async () => (await api('GET', '/terminals')).status === 200);
}

async function stop(signal) {
  daemon.kill(signal);
  await daemon.gone;
}

// Output after frame `after`, until it holds `want`: { text, seq, gap }.
async function output(t, after, want) {
  const token = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10000);
  const out = { text: '', seq: after, gap: false, exit: null };
  try {
    const r = await fetch(`http://127.0.0.1:${port}/terminals/${t.id}/stream?created=${t.created_ms}&after=${after}`, { headers: { Authorization: `Bearer ${token}` }, signal: stop.signal });
    let buf = '';
    for await (const b of r.body) {
      buf += Buffer.from(b).toString();
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = (ev.match(/^data: (.*)$/m) || [])[1];
        if (ev.startsWith('event: gap')) out.gap = true;
        if (ev.startsWith('event: exit')) out.exit = JSON.parse(data).code;
        if (ev.startsWith('event: data')) { const d = JSON.parse(data); out.text += Buffer.from(d.b64, 'base64'); out.seq = d.seq; }
      }
      if (want === 'exit' ? out.exit !== null : out.text.includes(want)) break;
    }
  } catch (e) { if (e.name !== 'AbortError') throw e; } finally { clearTimeout(timer); stop.abort(); }
  return out;
}

const type = (t, s) => api('POST', `/terminals/${t.id}/input`, { data: s });

async function main() {
  fs.mkdirSync(path.join(home, 'ws'), { recursive: true });
  port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  await start();
  check('no host before a terminal is opened', !fs.existsSync(path.join(dir, 'term-host.json')));

  const t = (await api('POST', '/terminals', { cols: 90, rows: 30 })).data;
  const h = host();
  check('its file is private', (fs.statSync(path.join(dir, 'term-host.json')).mode & 0o777) === 0o600);
  check('it wants its token', (await fetch(`${h.url}/terminals`)).status === 401);
  await type(t, 'KEEP=me$((40+2)); echo pid=$$.\n');
  const first = await until('the shell pid', async () => (await output(t, 0, '.\r\n')).text.match(/pid=(\d+)\./));
  const shell = Number(first[1]);
  const seen = await output(t, 0, `pid=${shell}.`);
  check('nothing was skipped', !seen.gap);
  check('health does not call it busy', (await api('GET', '/health')).data.busy === 0);

  // Stopped as an update does it, with output while nothing listens.
  await type(t, '(sleep 2; echo while-$((1+1))-down) &\n');
  await sleep(300);
  const mid = await output(t, seen.seq, 'down)');
  await stop('SIGTERM');
  check('the shell outlives a stop', alive(shell));
  await sleep(2200);
  await start();
  const l = (await api('GET', '/terminals')).data.terminals;
  check('the same terminal is listed', l.length === 1 && l[0].id === t.id && l[0].created_ms === t.created_ms && l[0].cols === 90 && l[0].alive, JSON.stringify(l));
  const b = await output(t, mid.seq, 'while-2-down');
  check('what it printed meanwhile, and only that', !b.gap && b.text.includes('while-2-down') && !b.text.includes(`pid=${shell}.`), JSON.stringify(b));
  await type(t, 'echo $KEEP=$$.\n');
  check('the same shell', (await output(t, b.seq, `me42=${shell}.`)).text.includes(`me42=${shell}.`));

  // Killed: nothing of the daemon's gets to run.
  const t2 = (await api('POST', '/terminals', {})).data;
  check('ids go on', t2.id === 'term-2', t2.id);
  check('one host', host().pid === h.pid);
  await type(t2, 'sleep 1; exit 7\n');
  await sleep(200);
  await stop('SIGKILL');
  await sleep(1500);
  await start();
  check('the shell outlives a kill', alive(shell));
  check('one that ended meanwhile says how', (await output(t2, 0, 'exit')).exit === 7);
  const s2 = (await api('POST', `/terminals/${t.id}/resize`, { cols: 111, rows: 33 })).status;
  await type(t, 'stty size\n');
  check('a new size reaches it', s2 === 200 && (await output(t, 0, '33 111')).text.includes('33 111'));

  await api('DELETE', `/terminals/${t.id}`);
  await until('the closed shell to end', () => !alive(shell), 5000).catch((e) => check(e.message, false));
  await until('the idle host to end', () => !alive(h.pid), 10000).catch((e) => check(e.message, false));
  check('it takes its file with it', !fs.existsSync(path.join(dir, 'term-host.json')));

  // A host that dies takes its shells: said, and the next terminal has a new host.
  const t3 = (await api('POST', '/terminals', {})).data;
  check('an id still shown is not given again', t3.id === 'term-3', t3.id);
  process.kill(host().pid, 'SIGKILL');
  check('the end of a host is told', (await output(t3, 0, 'exit')).exit === -1);
  const t4 = (await api('POST', '/terminals', {})).data;
  await type(t4, 'echo new-$((1+1))-host\n');
  check('and the next has a new one', (await output(t4, 0, 'new-2-host')).text.includes('new-2-host'));
}

main().catch((e) => { failed++; console.error(`FAIL ${e.message}`); }).finally(async () => {
  try { process.kill(host().pid, 'SIGTERM'); } catch (_) { /* none */ }
  if (daemon) daemon.kill('SIGTERM');
  await sleep(1500);
  if (failed) { console.error(`${failed} failed; log:\n${fs.existsSync(path.join(dir, 'daemon.log')) ? fs.readFileSync(path.join(dir, 'daemon.log'), 'utf8').slice(-2500) : 'none'}`); }
  fs.rmSync(home, { recursive: true, force: true });
  if (!failed) console.log('ok: term_host_test');
  process.exit(failed ? 1 : 0);
});
