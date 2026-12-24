// Tests of the desktop terminal's parts that need no browser (web/term.js),
// run by scripts/check.sh: node scripts/term_test.js
const path = require('path');
const T = require(path.join(__dirname, '..', 'web', 'term.js'));

let failed = 0;
function check(name, got, want) {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g === w) return;
  failed++;
  console.error(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`);
}
const text = (b) => Buffer.from(b).toString('latin1');
const bytes = (s) => new Uint8Array(Buffer.from(s, 'latin1'));

// ---- keys ----
const key = (k, mods = {}) => ({ key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, ...mods });
const seq = (k, mods, app = false) => T.keyEventSequence(key(k, mods), app);
check('a letter', seq('a'), 'a');
check('Ctrl+C', seq('c', { ctrlKey: true }), '\x03');
check('Up', seq('ArrowUp'), '\x1b[A');
check('Up, application cursor keys', seq('ArrowUp', {}, true), '\x1bOA');
check('Shift+Tab', seq('Tab', { shiftKey: true }), '\x1b[Z');
check('Ctrl+Left is xterm\'s', seq('ArrowLeft', { ctrlKey: true }), null);
check('Shift+Up is xterm\'s', seq('ArrowUp', { shiftKey: true }), null);
check('Ctrl+Space is xterm\'s', seq(' ', { ctrlKey: true }), null);
check('AltGr+Q types @, not a control character', seq('@', { ctrlKey: true, altKey: true }), null);
check('Cmd+V is the browser\'s', seq('v', { metaKey: true }), null);
check('composing', seq('a', { isComposing: true }), null);
check('F5 is xterm\'s', seq('F5'), null);
check('find on a Mac', T.commandFor(key('f', { metaKey: true }), true), 'find');
check('find elsewhere', T.commandFor(key('F', { ctrlKey: true, shiftKey: true }), false), 'find');
check('Ctrl+V on a Mac goes to the program', T.commandFor(key('v', { ctrlKey: true }), true), null);
check('Ctrl+V elsewhere pastes', T.commandFor(key('v', { ctrlKey: true }), false), 'native');
check('Ctrl+C elsewhere', T.commandFor(key('c', { ctrlKey: true }), false), 'copy-or-interrupt');
check('a cursor position answer', T.isTerminalStatusResponse('\x1b[12;40R'), true);
check('a device attributes answer', T.isTerminalStatusResponse('\x1b[?1;2c'), true);
check('an arrow', T.isTerminalStatusResponse('\x1b[A'), false);

// ---- the repaint guard ----
{
  const rows = 6;
  const erase = '\x1b[H' + '\x1b[2K\x1b[1B'.repeat(rows - 1) + '\x1b[2K';
  const draw = (ls) => '\x1b[H' + ls.join('\r\n') + '\x1b[?25h';
  const old = ['one', 'two', 'three', 'four', 'five', 'six'];
  const now = ['three', 'four', 'five', 'six', 'seven', 'eight'];
  const g = new T.RepaintGuard();
  check('a repaint is held until it is complete', text(g.take(bytes(erase + '\x1b[Hthree'), rows, () => old, 0)), '');
  check('holding', g.holding(), true);
  const out = text(g.take(bytes('\r\n' + now.slice(1).join('\r\n') + '\x1b[?25h'), rows, () => old, 1));
  check('the two rows it pushes off are scrolled away first', out.startsWith(`\x1b[${rows};1H\n\n${erase}`), true);
  const same = new T.RepaintGuard();
  check('a repaint of the same rows is left alone', text(same.take(bytes(erase + draw(old)), rows, () => old, 0)), erase + draw(old));
  const alt = new T.RepaintGuard();
  check('the alternate screen is left alone', text(alt.take(bytes(erase + draw(now)), rows, () => null, 0)), erase + draw(now));
  const plain = new T.RepaintGuard();
  check('other output passes at once', text(plain.take(bytes('h\xc3\xa9llo\r\n'), rows, () => old, 0)), 'h\xc3\xa9llo\r\n');
}

// ---- copy clean ----
check('a wrapped sentence is joined', T.cleanCopy('  The quick brown fox jumps over the lazy\n  dog and then keeps on running until the\n  end.', 42), 'The quick brown fox jumps over the lazy dog and then keeps on running until the end.');
check('a list keeps its lines', T.cleanCopy('- one\n- two'), '- one\n- two');
check('a prompt marker goes', T.cleanCopy('$ make test'), 'make test');

// ---- touch ----
check('Ctrl held for r', T.withCtrl('r'), '\x12');
check('Ctrl held for the first letter only', T.withCtrl('Rx'), '\x12x');
check('Ctrl+Space', T.withCtrl(' '), '\0');
check('Ctrl with an arrow', T.withCtrl('\x1bOD'), '\x1b[1;5D');
check('Ctrl with a key that has none', T.withCtrl('5'), '5');
check('the link under a finger', T.linkAt('see https://a.io/x(1). ok', 10), 'https://a.io/x(1)');
check('a bracket around a link is not in it', T.linkAt('(https://a.io/x), ok', 5), 'https://a.io/x');
check('beside a link', T.linkAt('see https://a.io ok', 1), null);
check('the word under a finger', T.wordAt('ls  foo/bar.txt  x', 6), [4, 11]);
check('a blank', T.wordAt('ls  foo', 2), [2, 1]);

// ---- the connection ----
function rig() {
  const log = [];
  const timers = [];
  const env = {
    sockets: [],
    streams: [],
    setTimeout: (f, ms) => { const t = { f, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    WebSocket: class { constructor(url) { this.url = url; this.readyState = 0; this.sent = []; env.sockets.push(this); } send(d) { this.sent.push(typeof d === 'string' ? d : text(d)); } close() { this.readyState = 3; } },
    EventSource: class { constructor(url) { this.url = url; this.readyState = 0; this.on = {}; env.streams.push(this); } addEventListener(n, f) { this.on[n] = f; } close() { this.readyState = 2; } },
  };
  const on = {};
  for (const n of ['gap', 'live', 'gone']) on[n] = () => log.push(n);
  on.data = (b) => log.push(`data ${text(b)}`);
  on.exit = (c) => log.push(`exit ${c}`);
  on.state = (s) => log.push(s);
  const c = new T.Connection({ wsUrl: (s) => `ws:${s}`, streamUrl: (s) => `es:${s}`, post: (w, b) => log.push(`post ${w} ${w === 'input' ? text(b) : `${b.cols}x${b.rows}`}`), on, env });
  const frame = (seq, s) => { const b = new Uint8Array(8 + s.length); new DataView(b.buffer).setBigUint64(0, BigInt(seq)); b.set(bytes(s), 8); return { data: b.buffer }; };
  const accept = (ws) => { ws.readyState = 1; ws.onopen(); };
  const drop = (ws) => { ws.readyState = 3; ws.onclose(); };
  return { c, env, log, timers, frame, accept, drop };
}
{
  const { c, env, log, timers, frame, accept, drop } = rig();
  c.send(bytes('ls'));
  c.resize(120, 40);
  const a = env.sockets[0];
  check('nothing is sent before it opens', a.sent, []);
  accept(a);
  check('the size, then what was typed', a.sent, ['{"type":"resize","cols":120,"rows":40}', 'ls']);
  c.resize(120, 40);
  check('the same size is not sent again', a.sent.length, 2);
  a.onmessage(frame(7, 'hello'));
  drop(a);
  check('it reconnects, not falls back', [env.streams.length, timers.length], [0, 1]);
  c.send(bytes('lost'));
  timers.shift().f();
  const b = env.sockets[1];
  check('from the last frame drawn', b.url, 'ws:7');
  accept(b);
  check('what was typed while it was down is not sent later', b.sent, ['{"type":"resize","cols":120,"rows":40}']);
  a.onmessage(frame(8, 'stale'));
  b.onmessage({ data: '{"type":"gap"}' });
  b.onmessage(frame(9, 'more'));
  b.onmessage({ data: '{"type":"exit","code":3}' });
  check('the output, once each', log, ['running', 'data hello', 'reconnecting', 'running', 'gap', 'data more', 'exit 3']);
  drop(b);
  c.renew();
  check('an ended terminal is not renewed', env.sockets.length, 2);
  check('an ended terminal does not reconnect', timers.length, 0);
}
{
  const { c, env, frame, accept, timers } = rig();
  accept(env.sockets[0]);
  env.sockets[0].onmessage(frame(5, 'x'));
  c.renew();
  check('a phone that slept goes on from the last frame', [env.sockets.length, env.sockets[1].url, env.sockets[0].readyState, timers.length], [2, 'ws:5', 3, 0]);
}
{
  const { c, env, log, drop } = rig();
  c.send(bytes('x'));
  drop(env.sockets[0]);
  const es = env.streams[0];
  check('no WebSocket: the event stream', es.url, 'es:0');
  c.resize(80, 24);
  es.readyState = 1;
  es.onopen();
  es.on.data({ data: JSON.stringify({ b64: Buffer.from('out').toString('base64'), seq: 4 }) });
  c.send(bytes('y'));
  check('input goes by POST', log.filter((l) => l.startsWith('post')).slice(-2), ['post input x', 'post input y']);
  check('output is drawn', log.includes('data out'), true);
}

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('ok: term_test');
