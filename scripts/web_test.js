// Tests of the Web UI's HTML building functions (web/app.js), run by
// scripts/check.sh: node scripts/web_test.js
// Takes the functions out of app.js by name, so what runs is the shipped code.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
function fn(name) {
  const a = Math.max(src.indexOf(`\nfunction ${name}(`), src.indexOf(`\nasync function ${name}(`));
  if (a < 0) throw new Error(`web/app.js has no function ${name}`);
  return src.slice(a, src.indexOf('\n}\n', a) + 3);
}
const box = { state: { fileLinks: true }, fileGlyph: () => '', splitFileRef: (r) => ({ path: r }), looksLikeFileRef: (r) => /^[\w./-]+\.(md|xo|js)$/.test(r), isImagePath: (u) => /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(u) };
vm.createContext(box);
vm.runInContext(['esc', 'jsArg', 'fileLinkHtml', 'renderInline', 'pickMachine', 'defaultWorkspace', 'labelMachines', 'sessionPlace', 'ensureSession', 'sendPrompt', 'liveCards', 'liveHtml', 'liveFormHtml'].map(fn).join('\n'), box);

let failed = 0;
function check(name, got, want) {
  if (got === want) return;
  failed++;
  console.error(`FAIL ${name}\n  got:  ${got}\n  want: ${want}`);
}

// The attribute names of every tag in html, read as a browser reads them: a
// quoted value runs to its closing quote, and what follows is a new attribute.
function attrs(html) {
  const out = [];
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    i++;
    if (!/[a-z]/i.test(html[i] || '')) continue;
    while (i < html.length && !/[\s>/]/.test(html[i])) i++;
    while (i < html.length && html[i] !== '>') {
      if (/[\s/]/.test(html[i])) { i++; continue; }
      let n = i++;
      while (i < html.length && !/[\s>/=]/.test(html[i])) i++;
      out.push(html.slice(n, i).toLowerCase());
      if (html[i] !== '=') continue;
      i++;
      if (html[i] === '"' || html[i] === "'") { const q = html.indexOf(html[i], i + 1); i = q < 0 ? html.length : q + 1; } else while (i < html.length && !/[\s>]/.test(html[i])) i++;
    }
  }
  return out;
}
const SAFE = new Set(['href', 'class', 'target', 'rel', 'data-imgurl', 'data-fileref', 'data-label', 'role', 'tabindex']);
const payload = "onmouseover=document.title='X'//";
const hostile = [
  `[diagram](https://a.com/(https://b.com/${payload}x.png)`,
  `[d](https://a.com/(https://b.com/${payload}x.png?q=(https://c.com/y.png)`,
  `![d](https://a.com/(/tmp/${payload}x.png)`,
  `[d](https://a.com/@@CODE_0@@) \` ${payload} \``,
  `[d](https://a.com/\uE0000\uE001) \` ${payload} \``,
  '[d](https://a.com/`' + payload + '`/x.png)',
  '[`a.md`](https://a.com/(https://b.com/x.png)',
  '**[d](https://a.com/**(https://b.com/x.png)**',
];
for (const h of hostile) {
  const html = box.renderInline(h);
  const bad = attrs(html).filter((a) => !SAFE.has(a));
  check(`no new attribute from ${h}`, bad.join(','), '');
  check(`no tag inside an attribute from ${h}`, /="[^"]*<[^"]*"/.test(html), false);
  check(`no marker left from ${h}`, /[\uE000\uE001]/.test(html), false);
}

// What it rendered before stays the same.
const same = [
  ['a **b** *c* ~~d~~', 'a <strong>b</strong> <em>c</em> <del>d</del>'],
  ['`x < y`', '<code>x &lt; y</code>'],
  ['**`x`**', '<strong><code>x</code></strong>'],
  ['[t](https://e.com/a_b?x=1&y=2)', '<a href="https://e.com/a_b?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">t</a>'],
  ['[**t**](https://e.com/)', '<a href="https://e.com/" target="_blank" rel="noopener noreferrer"><strong>t</strong></a>'],
  ['[`t`](https://e.com/)', '<a href="https://e.com/" target="_blank" rel="noopener noreferrer"><code>t</code></a>'],
  ['see https://e.com/a.png now', 'see <a href="https://e.com/a.png" class="img-link" data-imgurl="https://e.com/a.png">https://e.com/a.png</a> now'],
  ['at /tmp/a.png.', 'at <span class="file-ref" data-fileref="/tmp/a.png">/tmp/a.png</span>.'],
  ['[t](no scheme)', '[t](no scheme)'],
  ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)&gt;'],
];
for (const [md, want] of same) check(`render ${md}`, box.renderInline(md), want);

// A name inside an inline handler reaches the function unchanged and runs
// nothing: decode the attribute as a browser does, then run it.
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const name of ["it's.md", "'-alert(1)-'.md", "');alert(1);('", '");alert(1);("', '&quot;);alert(1);(&quot;', 'a\\', 'é "x" <y>', '']) {
  const got = [];
  const attr = `f(${box.jsArg(name)})`;
  check(`quote in attribute for ${name}`, attr.includes('"'), false);
  try { vm.runInNewContext(decode(attr), { f: (x) => got.push(x), alert: () => got.push('ALERT') }); } catch (e) { got.push(String(e)); }
  check(`handler argument ${name}`, JSON.stringify(got), JSON.stringify([name]));
}

// The chosen computer changes only when there is no choice to keep.
const on = [{ id: 'd1', name: 'laptop' }, { id: 'd2', name: 'server' }];
for (const [cur, online, offline, want] of [
  ['', on, [], 'd1'], ['d2', on, [], 'd2'], ['d2', [on[0]], [on[1]], 'd2'], ['d2', [], [on[1]], 'd2'],
  ['gone', on, [], 'd1'], ['t2', on, [], 'd1'], ['server', on, [], 'd2'], ['d1', [], [], ''],
]) check(`pickMachine(${cur}, ${online.length} online)`, box.pickMachine(cur, online, offline), want);

check('a hub sends no folder of its own', box.defaultWorkspace(true, '/data/ws'), '.');
check('a daemon starts in its folder', box.defaultWorkspace(false, '/w'), '/w');

// Computers with one name show the start of their id, as much as tells them apart.
const labels = (...ms) => { const all = ms.map(([id, name]) => ({ id, name })); box.labelMachines(all); return all.map((m) => m.label).join(', '); };
check('labels', labels(['aaaa1', 'mac'], ['bbbb1', 'mac'], ['cccc1', 'server'], ['dddd1', '']), 'mac · aaaa, mac · bbbb, server, dddd1');
check('labels with a common start', labels(['aaaa1x', 'mac'], ['aaaa2x', 'mac']), 'mac · aaaa1, mac · aaaa2');
box.machinesSig = { value: [{ id: 'a1', name: 'mac', label: 'mac · a1' }] };
box.offlineMachinesSig = { value: [] };
check('place of a session', box.sessionPlace({ machine_id: 'a1', remote_control: 'mac' }), 'mac · a1');
check('place in a terminal', box.sessionPlace({ remote_control: 'mac (pid 7)' }), 'mac (pid 7)');
check('no place', box.sessionPlace({}), '');

// A message whose conversation could not start goes back in the box, and the
// page says why.
async function unsent(create, machine = 'a1') {
  const ta = { value: ' hello ' };
  const alerts = [];
  const calls = [];
  Object.assign(box, {
    state: { sid: null, draftWorkspace: '.' }, ctx: { comments: [], quotes: [] }, pendingImages: [{ data: 'img' }],
    quickRepliesSig: {}, isHubSig: { value: true }, selectedMachineSig: { value: machine }, draftProjectSig: { value: '' },
    el: () => ta, autoGrow() {}, renderAttachBar() {}, updateSlashMenu() {}, takeCtxText: () => '', projectById: () => null,
    trustFolderAfter: async () => false, uiAlert: (title, msg) => alerts.push(msg),
    api: async (url) => { calls.push(url); ta.value = 'typed since'; return create(); },
  });
  await box.sendPrompt();
  return JSON.stringify([ta.value, box.pendingImages.length, alerts, calls]);
}

async function unsentTests() {
  check('unsent: offline', await unsent(() => ({ ok: false, status: 503, data: { error: 'mac is offline' } })), JSON.stringify(['hello\ntyped since', 1, ['mac is offline'], ['/sessions']]));
  check('unsent: no answer', await unsent(() => { throw new Error('network'); }), JSON.stringify(['hello\ntyped since', 1, ['The server did not answer.'], ['/sessions']]));
  check('unsent: no computer', await unsent(null, ''), JSON.stringify(['hello', 1, ['Start hxo daemon --hub on a computer, then send again.'], []]));
}

// A live panel's screen comes from a plugin, on a hub from another computer:
// all of it is text.
{
  box.ICONS = { refresh: '', run: '' };
  const evil = `"><img src=x onerror=alert(1)>')`;
  const act = { label: evil, run: ['x'], fields: [{ name: evil, label: evil, value: evil }, { name: 'b', label: evil, kind: 'text' }, { name: 'c', label: evil, kind: 'choice', options: [evil] }] };
  const card = { title: evil, text: evil, note: evil, tag: evil, tone: evil, view: evil, acts: [act, { label: 'Go', main: true }] };
  const t = { view: `a/${evil}`, said: evil, error: '', screen: { tabs: [{ view: evil, title: evil, count: evil }], cards: [card, card, { kind: 'heading', title: evil }] }, form: { card: 0, act: 0, values: { [evil]: evil, b: evil } } };
  const ok = new Set(['class', 'aria-pressed', 'aria-label', 'onclick', 'title', 'role', 'id', 'for', 'rows', 'oninput', 'value', 'autocomplete', 'onsubmit', 'type']);
  for (const err of ['', evil]) {
    t.error = err;
    const html = box.liveHtml(t);
    check('live panel: no tag from a plugin', String(/<img/i.test(html)), 'false');
    check('live panel: no attribute from a plugin', attrs(html).filter((a) => !ok.has(a)).join(' '), '');
  }
  check('live panel: only the pressed card shows a form', String(box.liveHtml(t).split('<form').length - 1), '1');
  check('live panel: nothing before the first screen', String(box.liveHtml({ view: '' }).includes('live-card')), 'false');
}

// No inline handler puts a value between its own quotes: that is jsArg's job.
src.split('\n').forEach((ln, i) => {
  if (/on[a-z]+="[^"]*'\$\{/.test(ln) || /onclick: `[^`]*'\$\{/.test(ln)) check(`web/app.js:${i + 1} quotes a value in a handler`, ln.trim().slice(0, 120), '(use jsArg)');
});

// The panels are those of the chosen computer, although the page first asks
// before it knows that it is on a hub.
async function panelTests() {
  const asked = [];
  const b = { state: { tabs: [] }, chosen: '', up: true, showPanels: () => {}, activeTab: () => null, machineQuery: () => b.chosen,
    api: async (p) => { asked.push(p); return p.includes('=b') && b.up ? { ok: true, data: { panels: [{ id: 'work' }] } } : { ok: false, data: {} }; } };
  vm.createContext(b);
  vm.runInContext(['syncLivePanels', 'loadLivePanels'].map(fn).join('\n'), b);
  await b.loadLivePanels();
  b.chosen = '?machine=b';
  b.up = false;
  await b.syncLivePanels();
  check('panels: none while the computer is away', JSON.stringify(b.state.livePanels), '[]');
  b.up = true;
  await b.syncLivePanels();
  check('panels: of the chosen computer', JSON.stringify(b.state.livePanels), '[{"id":"work"}]');
  await b.syncLivePanels();
  check('panels: asked no more than needed', asked.join(' '), '/ui/panels /ui/panels?machine=b /ui/panels?machine=b');
}

// The remote desktop: a key goes out once, as one message, also while a picture is held.
async function desktopKeyTests() {
  const desk = fs.readFileSync(path.join(__dirname, '..', 'web', 'desktop.js'), 'utf8');
  const part = (from, to) => desk.slice(desk.indexOf(from), desk.indexOf(to, desk.indexOf(from)));
  const b = { performance, queueMicrotask, setTimeout, clearTimeout, document: { hidden: false }, isOn: () => true, keep: () => {}, HOLD_MOST: 80, HOLD_LEAST: 10, PAUSE: 25, SLACK: 0.75 };
  vm.createContext(b);
  vm.runInContext(`${part('class Beat', 'class Lanes')}\n${part('function tapKeys', '\n}\n')}\n}\nthis.Pace = Pace; this.Film = Film; this.tapKeys = tapKeys;`, b);
  const sent = [];
  // As noVNC's: what is in the buffer goes with the next flush, and is dropped after the send.
  class Sock {
    constructor() { this.q = []; }
    flush() { if (this.q.length) { send(this.q.join(' ')); this.q = []; } }
  }
  const sock = new Sock();
  const pace = new b.Pace(() => { sock.q.push('next'); sock.flush(); });
  const send = (m) => { if (m.includes('a')) pace.used(); sent.push(m); };
  const rfb = { _sock: sock, sendKey(sym, code, down) { this._sock.q.push((down ? '+' : '-') + sym); this._sock.flush(); } };
  b.tapKeys(rfb);
  pace.queue.push({ data: 'picture', due: performance.now() + 1000, made: -1 });
  rfb.sendKey('a', 'KeyA', true);
  rfb.sendKey('a', 'KeyA', false);
  await null;
  check('desktop: a key once, then the held picture', sent.join(' | '), '+a -a | next');
  sent.length = 0;
  rfb.sendKey(0xffe1, 'ShiftLeft', true);
  rfb.sendKey(0xffe1, 'ShiftLeft', false);
  check('desktop: Shift is held', sent.length, 2);
  // Pictures as a screen of 60 Hz has them, over the wrap of the Mac's clock: the steps from
  // the 100th on, with that shift.
  const steps = (rate, quick = true) => {
    const film = new b.Film();
    const due = [];
    for (let i = 0; i < 200; i += 1) {
      const made = Math.floor(0xffffff - 2000 + (Math.ceil(i * 60 / rate - 1e-6) * 1000) / 60);
      due.push(made + film.shift(made & 0xffffff, quick));
    }
    const l = due.slice(100).map((x, i) => x - due[i + 99]);
    return `${Math.round(Math.min(...l))} to ${Math.round(Math.max(...l))}`;
  };
  check('desktop: a film of 24 is even', steps(24), '41 to 42');
  check('desktop: a film of 25 is even', steps(25), '39 to 41');
  check('desktop: a slow screen has it as it was', steps(24, false), '33 to 50');
  check('desktop: 60 a second stay as they were', steps(60), '16 to 17');
}

// The remote desktop over UDP: a message whose packets are lost, as rtc/mend.xo makes them.
function desktopMendTests() {
  const desk = fs.readFileSync(path.join(__dirname, '..', 'web', 'desktop.js'), 'utf8');
  const b = {};
  vm.createContext(b);
  vm.runInContext(`${desk.slice(desk.indexOf('class Mend'), desk.indexOf('class Lanes'))}\nthis.Mend = Mend;`, b);
  const packets = (n, data) => {
    const count = Math.ceil(data.length / 1089);
    const groups = Math.ceil(count / 8);
    const one = (kind, i, body) => {
      const p = Buffer.alloc(11 + body.length);
      p.writeUInt8(kind, 0); p.writeUInt32BE(n, 1); p.writeUInt16BE(i, 5); p.writeUInt32BE(data.length, 7);
      p.set(body, 11);
      return new Uint8Array(p).buffer;
    };
    const out = [];
    const spare = Array.from({ length: groups }, (_, g) => new Uint8Array(Math.min(1089, data.length - g * 1089)));
    for (let i = 0; i < count; i += 1) {
      const body = data.subarray(i * 1089, (i + 1) * 1089);
      out.push(one(2, i, body));
      body.forEach((x, k) => { spare[i % groups][k] ^= x; });
    }
    spare.forEach((x, g) => out.push(one(3, g, x)));
    return { out, count, groups };
  };
  let bad = 0;
  for (const size of [1, 1089, 1090, 20000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => (i * 7 + (i >> 8)) & 255);
    const { out, count, groups } = packets(5, data);
    for (let first = 0; first < count; first += 1) {
      const got = [];
      const m = new b.Mend((n, d) => got.push(Buffer.from(d)));
      // As many in a row as there are groups.
      out.forEach((p, i) => { if (i < first || i >= Math.min(count, first + groups)) m.take(p, 0); });
      if (got.length !== 1 || !got[0].equals(Buffer.from(data))) bad += 1;
      for (const p of out) m.take(p, 0);
      if (got.length !== 1) bad += 1;
    }
  }
  check('desktop: lost packets are mended, and a message comes once', bad, 0);
  const none = [];
  const m = new b.Mend((n) => none.push(n));
  const { out } = packets(6, new Uint8Array(3000));
  out.slice(2).forEach((p) => m.take(p, 0));
  m.take(new ArrayBuffer(3), 0);
  check('desktop: two lost of a group wait for the other way', none.length, 0);
}

desktopMendTests();
unsentTests().then(panelTests).then(desktopKeyTests).then(() => {
  if (failed) { console.error(`web_test: ${failed} failed`); process.exit(1); }
  console.log('ok: web_test');
});
