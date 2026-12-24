// The remote desktop's page: noVNC over /desktop/ws (desktop.xo).
import { RFB } from '/assets/novnc.js';

const $ = (id) => document.getElementById(id);
let rfb = null;
let refusal = '';

// How much the screen may send. noVNC asks for the next change as soon as it
// has drawn the last one, and a server sends all it can: 8 MB/s was seen. A
// server keeps the changes until it is asked, so asking later sends fewer
// pictures, not fewer changes. A small change is asked for at once.
const BYTES_PER_SECOND = 2e6;
const MIN_GAP_MS = 33;
const MAX_GAP_MS = 1000;
const askNow = RFB.messages.fbUpdateRequest;
const pace = { bytes: 0, asked: 0, timer: 0, waiting: null };

// Fewer colours: 16 bits a pixel (5 red, 6 green, 5 blue) take about half the
// bytes. noVNC knows only 32 and 8 (at 8, macOS hangs up), so what depends on
// the size of a pixel is replaced here: the format asked for, the encodings
// (the ones read here), and the readers of zlib, raw and the pointer's image.
const FEWER = 'hxo-desktop-fewer-colours';
const colours = { fewer: false, wanted: false };
try { colours.wanted = localStorage.getItem(FEWER) === '1'; } catch { /* no storage */ }

const rgbaOf = new Uint32Array(65536);
for (let p = 0; p < 65536; p++) {
  const r = p >> 11, g = (p >> 5) & 63, b = p & 31;
  rgbaOf[p] = (0xff000000 | (((b * 527 + 23) >> 6) << 16) | (((g * 259 + 33) >> 6) << 8) | ((r * 527 + 23) >> 6)) >>> 0;
}

function to32(bytes, count) {
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) out[i] = rgbaOf[bytes[2 * i] | (bytes[2 * i + 1] << 8)];
  return new Uint8Array(out.buffer);
}

const wholePixelFormat = RFB.messages.pixelFormat;
RFB.messages.pixelFormat = (sock, ...rest) => {
  if (!colours.fewer) { wholePixelFormat(sock, ...rest); return; }
  // SetPixelFormat: 16 bits, depth 16, little endian, true colour, maxima, shifts.
  for (const b of [0, 0, 0, 0, 16, 16, 0, 1, 0, 31, 0, 63, 0, 31, 11, 5, 0, 0, 0, 0]) sock.sQpush8(b);
  sock.flush();
};

function readBothWays(r) {
  const zlib = r._decoders[6];
  const raw = r._decoders[0];
  let length = -1;
  r._decoders[6] = {
    decodeRect(x, y, w, h, sock, display, depth) {
      if (!colours.fewer) return zlib.decodeRect(x, y, w, h, sock, display, depth);
      if (!w || !h) return true;
      if (length < 0) {
        if (sock.rQwait('ZLIB', 4)) return false;
        length = sock.rQshift32();
      }
      if (sock.rQwait('ZLIB', length)) return false;
      const data = new Uint8Array(sock.rQshiftBytes(length, false));
      length = -1;
      // One compressed stream for the whole connection, in either format.
      zlib._zlib.setInput(data);
      const pixels = zlib._zlib.inflate(w * h * 2);
      zlib._zlib.setInput(null);
      display.blitImage(x, y, w, h, to32(pixels, w * h), 0);
      return true;
    },
  };
  let row = 0;
  r._decoders[0] = {
    decodeRect(x, y, w, h, sock, display, depth) {
      if (!colours.fewer) return raw.decodeRect(x, y, w, h, sock, display, depth);
      if (!w || !h) return true;
      for (; row < h; row++) {
        if (sock.rQwait('RAW', w * 2)) return false;
        display.blitImage(x, y + row, w, 1, to32(sock.rQshiftBytes(w * 2, false), w), 0);
      }
      row = 0;
      return true;
    },
  };
  const cursor = r._handleCursor;
  r._handleCursor = function () {
    if (!colours.fewer) return cursor.call(this);
    const { x, y, width: w, height: h } = this._FBU;
    const line = Math.ceil(w / 8);
    if (this._sock.rQwait('cursor encoding', w * h * 2 + line * h)) return false;
    const rgba = to32(this._sock.rQshiftBytes(w * h * 2), w * h);
    const mask = this._sock.rQshiftBytes(line * h);
    for (let i = 0; i < w * h; i++) {
      const col = i % w;
      if (!((mask[Math.floor(i / w) * line + (col >> 3)] << (col & 7)) & 0x80)) rgba[4 * i + 3] = 0;
    }
    this._updateCursor(rgba, x, y, w, h);
    return true;
  };
  const sendEncodings = r._sendEncodings;
  r._sendEncodings = function () {
    if (!colours.fewer) { sendEncodings.call(this); return; }
    // CopyRect, zlib, raw; then a new size, last rectangle, QEMU's keys, the
    // size with its screens, the name, the pointer.
    RFB.messages.clientEncodings(this._sock, [1, 6, 0, -223, -224, -258, -308, -307, -239]);
  };
}

function askWhenDue() {
  clearTimeout(pace.timer);
  // Only while the server owes no picture: one under way has the old format.
  if (pace.waiting && rfb && pace.waiting[0] === rfb._sock && colours.wanted !== colours.fewer) {
    colours.fewer = colours.wanted;
    const [sock, , ...area] = pace.waiting;
    Object.assign(pace, { waiting: null, bytes: 0, asked: performance.now() });
    RFB.messages.pixelFormat(sock, 24, true);
    rfb._sendEncodings();
    askNow(sock, false, ...area);
    return;
  }
  // Nobody sees a hidden page: it asks again when it is shown.
  if (!pace.waiting || document.hidden) return;
  const gap = Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, (pace.bytes / BYTES_PER_SECOND) * 1000));
  const left = pace.asked + gap - performance.now();
  if (left > 0) { pace.timer = setTimeout(askWhenDue, left); return; }
  const args = pace.waiting;
  pace.waiting = null;
  pace.bytes = 0;
  pace.asked = performance.now();
  if (rfb && args[0] === rfb._sock) askNow(...args);
}

RFB.messages.fbUpdateRequest = (sock, incremental, ...area) => {
  if (!incremental) { askNow(sock, incremental, ...area); return; }
  pace.waiting = [sock, incremental, ...area];
  askWhenDue();
};
document.addEventListener('visibilitychange', askWhenDue);

function say(text) { $('status').textContent = text; }

function show(connected) {
  for (const id of ['view', 'scale', 'fewer', 'paste', 'end']) $(id).hidden = !connected;
  $('again').hidden = connected;
}

function askSignIn(types) {
  $('user-row').hidden = !types.includes('username');
  $('pass-row').hidden = !types.includes('password');
  $('signin').hidden = false;
  $('screen').hidden = true;
  say('Sign in needed');
  (types.includes('username') && !$('user').value ? $('user') : $('pass')).focus();
}

// On a hub, ?machine= names the computer.
const machine = new URLSearchParams(location.search).get('machine') || '';
const where = machine ? `?machine=${encodeURIComponent(machine)}` : '';
const bytesOf = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const textOf = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let challenge = null;

async function post(path, body) {
  const r = await fetch(path + where, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Refused (${r.status}).`);
  return d;
}

function failed(text) {
  say(text);
  $('confirm').hidden = true;
  $('again').hidden = false;
}

// The challenge is fetched ahead: Safari asks for a passkey only straight from a click.
async function askPasskey() {
  if (!window.PublicKeyCredential || !window.isSecureContext) { failed('This browser offers no passkeys here: open the hub over HTTPS.'); return; }
  try { challenge = await post('/desktop/passkey/options'); } catch (e) { failed(e.message); return; }
  say('Confirm it is you');
  $('confirm').hidden = false;
}

$('confirm').addEventListener('click', async () => {
  const o = challenge;
  challenge = null;
  $('confirm').hidden = true;
  if (!o) return;
  try {
    const c = await navigator.credentials.get({ publicKey: {
      challenge: bytesOf(o.challenge), rpId: o.rpId, userVerification: 'required', timeout: 60000,
      allowCredentials: o.allow.map((id) => ({ type: 'public-key', id: bytesOf(id) })) } });
    const { ticket } = await post('/desktop/passkey', {
      id: c.id, clientDataJSON: textOf(c.response.clientDataJSON),
      authenticatorData: textOf(c.response.authenticatorData), signature: textOf(c.response.signature) });
    openScreen(ticket);
  } catch (e) {
    failed(e.name === 'NotAllowedError' ? 'The passkey was not confirmed.' : e.message);
  }
});

async function connect() {
  $('again').hidden = true;
  refusal = '';
  say('Connecting...');
  let r;
  try {
    r = await fetch(`/desktop/status${where}`);
  } catch {
    say('The daemon does not answer.');
    $('again').hidden = false;
    return;
  }
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    say(e.error || `Refused (${r.status}).`);
    $('again').hidden = false;
    return;
  }
  const ok = await r.json().catch(() => ({}));
  if (ok.passkey) await askPasskey(); else openScreen('');
}

function openScreen(ticket) {
  say('Connecting...');
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/desktop/ws${where}${ticket ? `&ticket=${ticket}` : ''}`);
  ws.addEventListener('message', (ev) => { pace.bytes += ev.data.byteLength; });
  Object.assign(pace, { bytes: 0, asked: 0, waiting: null });
  colours.fewer = colours.wanted;
  const mine = new RFB($('screen'), ws);
  readBothWays(mine);
  rfb = mine;
  mine.scaleViewport = $('scale').getAttribute('aria-pressed') === 'true';
  mine.clipViewport = !mine.scaleViewport;
  mine.dragViewport = false;
  mine.viewOnly = $('view').getAttribute('aria-pressed') === 'true';
  mine.addEventListener('credentialsrequired', (ev) => askSignIn(ev.detail.types));
  mine.addEventListener('securityfailure', (ev) => { refusal = ev.detail.reason || 'Sign in failed.'; });
  mine.addEventListener('desktopname', (ev) => { document.title = `${ev.detail.name} - Hxo`; });
  mine.addEventListener('clipboard', (ev) => { navigator.clipboard?.writeText(ev.detail.text).catch(() => {}); });
  mine.addEventListener('connect', () => {
    $('signin').hidden = true;
    $('screen').hidden = false;
    say('Connected');
    show(true);
    mine.focus();
  });
  mine.addEventListener('disconnect', (ev) => {
    if (rfb !== mine) return;
    rfb = null;
    clearTimeout(pace.timer);
    pace.waiting = null;
    $('signin').hidden = true;
    $('pass').value = '';
    show(false);
    say(refusal || (ev.detail.clean ? 'Disconnected' : 'The connection was lost.'));
  });
}

$('signin').addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!rfb) return;
  $('signin').hidden = true;
  $('screen').hidden = false;
  say('Signing in...');
  rfb.sendCredentials({ username: $('user').value, password: $('pass').value });
  $('pass').value = '';
});

function toggle(id, apply) {
  $(id).addEventListener('click', () => {
    const on = $(id).getAttribute('aria-pressed') !== 'true';
    $(id).setAttribute('aria-pressed', String(on));
    if (rfb) { apply(on); rfb.focus(); }
  });
}
toggle('view', (on) => { rfb.viewOnly = on; });
toggle('scale', (on) => { rfb.scaleViewport = on; rfb.clipViewport = !on; rfb.dragViewport = false; });
toggle('fewer', (on) => {
  colours.wanted = on;
  try { localStorage.setItem(FEWER, on ? '1' : '0'); } catch { /* no storage */ }
  askWhenDue();
});
$('fewer').setAttribute('aria-pressed', String(colours.wanted));
$('paste').addEventListener('click', async () => {
  try {
    rfb?.clipboardPasteFrom(await navigator.clipboard.readText());
    say('Clipboard sent: paste it there.');
  } catch {
    say('The browser did not give its clipboard.');
  }
  rfb?.focus();
});
$('end').addEventListener('click', () => rfb?.disconnect());
$('again').addEventListener('click', connect);
connect();
