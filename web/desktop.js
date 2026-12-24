// The remote desktop's page: noVNC over /desktop/ws (desktop.xo).
import { RFB } from '/assets/novnc.js';

const $ = (id) => document.getElementById(id);
let rfb = null;
let refusal = '';

// The daemon makes the picture (desktop_shrink.xo): half size on a big screen,
// as JPEG. A text message tells it so where noVNC first asks for a picture,
// before any has been sent, and again when Full detail is switched. An older
// daemon ignores the message and passes the VNC server's own pictures on.
const DETAIL = 'hxo-desktop-full-detail';
const BIG = 2560;
const picture = { sock: null, width: 0, height: 0, full: false, h264: false };
try { picture.full = localStorage.getItem(DETAIL) === '1'; } catch { /* no storage */ }

function sendPicture() {
  const { sock, width, height, full, h264 } = picture;
  if (!sock || sock.readyState !== 'open') return;
  const by = !full && width > BIG ? 2 : 1;
  const [fit_width, fit_height] = picture.fit = fitNow();
  sock._websocket.send(JSON.stringify({ type: 'picture', by, quality: full ? 90 : 70, width, height, h264: h264 && !full, fit_width, fit_height, full }));
}

// The browser's own pixels there are for the picture: a video has no more. None
// where the picture is not fitted to the window.
function fitNow() {
  const box = $('screen').getBoundingClientRect();
  if ($('scale').getAttribute('aria-pressed') !== 'true' || box.width < 1 || box.height < 1) return [0, 0];
  return [box.width, box.height].map((n) => Math.round(n * devicePixelRatio));
}

// The window has another size, once it has rested: a video of that size.
let resting = 0;
function fitAgain() {
  clearTimeout(resting);
  resting = setTimeout(() => {
    if (!rfb || !picture.h264 || picture.full || $('screen').hidden) return;
    const now = fitNow();
    const was = picture.fit || [0, 0];
    if (now.some((n, i) => Math.abs(n - was[i]) > was[i] * 0.03)) sendPicture();
  }, 400);
}
new ResizeObserver(fitAgain).observe($('screen'));
addEventListener('resize', fitAgain);

// With h264 the daemon sends video where it can (desktop_video.xo). noVNC asks
// for it (encoding 50) when the browser decodes its test picture. That one is
// 32x34, too small for a Mac's hardware, so Chrome there fails it: the browser's
// word on a real size counts too, but for Firefox, which can be wrong. Should
// decoding fail later on, JPEG again.
let decodes = false;
if ('VideoDecoder' in window && !/Firefox/.test(navigator.userAgent)) {
  VideoDecoder.isConfigSupported({ codec: 'avc1.640034', codedWidth: 3840, codedHeight: 2160, optimizeForLatency: true })
    .then((r) => { decodes = r.supported; }, () => {});
}
const askEncodings = RFB.messages.clientEncodings;
RFB.messages.clientEncodings = (sock, encodings) => {
  picture.h264 = decodes || encodings.includes(50);
  askEncodings(sock, encodings);
};
for (const kind of ['error', 'unhandledrejection']) {
  addEventListener(kind, (ev) => {
    if (!picture.h264 || !/decode|Video frame|Pending frame/.test(String((ev.reason || ev.error || ev).message))) return;
    picture.h264 = false;
    sendPicture();
  });
}

// Each time noVNC asks for more, a picture has been drawn; the daemon keeps two
// on their way. Nobody sees a hidden page: it asks again when it is shown.
const askNow = RFB.messages.fbUpdateRequest;
let held = [];
RFB.messages.fbUpdateRequest = (sock, incremental, ...area) => {
  if (!incremental && picture.sock !== sock) {
    Object.assign(picture, { sock, width: area[2], height: area[3] });
    sendPicture();
  }
  if (incremental && document.hidden) held.push([sock, incremental, ...area]);
  else askNow(sock, incremental, ...area);
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const now = held;
  held = [];
  for (const args of now) if (rfb && args[0] === rfb._sock) askNow(...args);
});

// noVNC hides the browser's pointer and shows the one the server sends. When
// that is none, or an empty one: an arrow, so that there is a pointer.
const ARROW = (() => {
  const c = document.createElement('canvas');
  c.width = 14;
  c.height = 21;
  const g = c.getContext('2d');
  g.translate(1, 1);
  g.beginPath();
  for (const [x, y] of [[0, 0], [0, 16], [3.7, 12.6], [6.2, 18.4], [8.6, 17.4], [6.1, 11.7], [11, 11.7]]) g.lineTo(x, y);
  g.closePath();
  g.fillStyle = '#000';
  g.strokeStyle = '#fff';
  g.lineWidth = 2;
  g.stroke();
  g.fill();
  return new Uint8Array(g.getImageData(0, 0, 14, 21).data);
})();

function alwaysAPointer(r) {
  const refresh = r._refreshCursor;
  r._refreshCursor = function () {
    const { rgbaPixels } = this._cursorImage;
    for (let i = 3; i < rgbaPixels.length; i += 4) {
      if (rgbaPixels[i]) { refresh.call(this); return; }
    }
    this._cursor.change(ARROW, 1, 1, 14, 21);
  };
}

function say(text) { $('status').textContent = text; }

function show(connected) {
  for (const id of ['view', 'scale', 'display', 'detail', 'paste', 'end']) $(id).hidden = !connected;
  $('again').hidden = connected;
  // Only the helper that makes video can change the display.
  if (!picture.h264) $('display').hidden = true;
  $('display').setAttribute('aria-pressed', 'false');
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
  held = [];
  const mine = new RFB($('screen'), ws);
  alwaysAPointer(mine);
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
    mine._refreshCursor();
    mine.focus();
  });
  mine.addEventListener('disconnect', (ev) => {
    if (rfb !== mine) return;
    rfb = null;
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
toggle('scale', (on) => { rfb.scaleViewport = on; rfb.clipViewport = !on; rfb.dragViewport = false; fitAgain(); });
// The other computer's display itself, for this window's shape. It goes back when
// this is switched off or the connection ends.
toggle('display', (on) => {
  const box = $('screen').getBoundingClientRect();
  picture.sock?._websocket.send(JSON.stringify({ type: 'display', on, width: Math.round(box.width), height: Math.round(box.height) }));
});
toggle('detail', (on) => {
  picture.full = on;
  try { localStorage.setItem(DETAIL, on ? '1' : '0'); } catch { /* no storage */ }
  sendPicture();
});
$('detail').setAttribute('aria-pressed', String(picture.full));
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
