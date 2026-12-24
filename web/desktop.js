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

// The browser's own pixels there are for the picture: a video has no more.
function fitNow() {
  const box = $('screen').getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return [0, 0];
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
    const other = (d) => now.some((n, i) => Math.abs(n - was[i]) > d(was[i]));
    if (isOn('display')) {
      if (other(() => 1)) { sendPicture(); fitDisplay(); }
    } else if (other((n) => n * 0.03)) sendPicture();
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

// Its image has the size it has there, in points: zoomed as the picture is.
// The helper's word goes first (desktop_pointer.xo): the browser's own pointer of
// that name, or the image, sharp.
let told = null;
async function pointerNews(m) {
  told = m;
  if (m.image) {
    const im = new Image();
    im.src = `data:image/png;base64,${m.image}`;
    try { await im.decode(); } catch { return; }
    if (told !== m) return;
    m.picture = im;
  }
  rfb?._refreshCursor();
}
function toldPointer() {
  if (told.css) return told.css;
  const by = isOn('display') ? zoom / 100 : 1;
  const c = document.createElement('canvas');
  const [w, h, x, y] = [told.width, told.height, told.x, told.y].map((n) => Math.round(n * by));
  [c.width, c.height] = [2 * w, 2 * h];
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(told.picture, 0, 0, 2 * w, 2 * h);
  return `image-set(url(${c.toDataURL()}) 2x) ${x} ${y}, default`;
}
function alwaysAPointer(r) {
  told = null;
  r._refreshCursor = function () {
    if (told?.css || told?.picture) {
      this._cursor.clear();
      this._canvas.style.cursor = toldPointer();
      return;
    }
    let { rgbaPixels: px, hotx, hoty, w, h } = this._cursorImage;
    let seen = false;
    for (let i = 3; i < px.length && !seen; i += 4) seen = px[i] > 0;
    if (!seen) [px, hotx, hoty, w, h] = [ARROW, 1, 1, 14, 21];
    const by = isOn('display') ? zoom / 100 : 1;
    if (by !== 1) {
      const [from, to] = [0, 1].map(() => document.createElement('canvas'));
      [from.width, from.height] = [w, h];
      from.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
      [w, h, hotx, hoty] = [w, h, hotx, hoty].map((n) => Math.round(n * by));
      [to.width, to.height] = [w, h];
      const g = to.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(from, 0, 0, w, h);
      px = new Uint8Array(g.getImageData(0, 0, w, h).data);
    }
    this._cursor.change(px, hotx, hoty, w, h);
  };
}

// The keys go to the picture while nothing else here takes them. The browser, or
// something in it, can take the focus off it, as after a sign-in: the mouse goes
// on working then and the keys went nowhere.
function elsewhere() {
  if (!rfb || $('screen').hidden) return false;
  const a = document.activeElement;
  return !$('screen').contains(a) && !($('panel').contains(a) && a.matches(':focus-visible'));
}
addEventListener('keydown', (ev) => {
  if (!ev.isTrusted || !elsewhere()) return;
  rfb.focus();
  ev.stopImmediatePropagation();
  if (!document.activeElement.dispatchEvent(new KeyboardEvent('keydown', ev))) ev.preventDefault();
}, true);
// The browser's own window has them: only a click gives them back.
const hint = (on) => { $('hint').hidden = !on; };
$('screen').addEventListener('pointermove', () => hint(!!rfb && !rfb.viewOnly && !document.hasFocus()));
$('screen').addEventListener('pointerleave', () => hint(false));
addEventListener('focus', () => { hint(false); if (elsewhere()) rfb.focus(); });

// The controls: a panel over the picture, moved by its top and collapsed to a
// button. x and y are its place in the room the window leaves it, 0 to 1, so
// that it stays in its corner when either changes size.
const PANEL = 'hxo-desktop-panel';
const EDGE = 12;
const panel = { x: 1, y: 1, small: false };
try {
  const p = JSON.parse(localStorage.getItem(PANEL) || '{}');
  for (const k of ['x', 'y']) if (p[k] >= 0 && p[k] <= 1) panel[k] = p[k];
  panel.small = p.small === true;
} catch { /* no storage */ }
const keepPanel = () => { try { localStorage.setItem(PANEL, JSON.stringify(panel)); } catch { /* no storage */ } };
const room = () => [innerWidth - $('panel').offsetWidth - 2 * EDGE, innerHeight - $('panel').offsetHeight - 2 * EDGE].map((n) => Math.max(1, n));

function place() {
  const [w, h] = room();
  $('panel').style.transform = `translate(${Math.round(EDGE + panel.x * w)}px, ${Math.round(EDGE + panel.y * h)}px)`;
}
function fold(small) {
  $('panel').classList.toggle('small', small);
  $('fold').setAttribute('aria-expanded', String(!small));
  $('fold').title = small ? 'Controls' : 'Collapse';
  place();
}
new ResizeObserver(place).observe($('panel'));
addEventListener('resize', place);

let drag = null;
$('grip').addEventListener('pointerdown', (ev) => {
  if (ev.button) return;
  const small = $('panel').classList.contains('small');
  if (!small && ev.target.closest('button')) return;
  const box = $('panel').getBoundingClientRect();
  drag = { id: ev.pointerId, dx: ev.clientX - box.left, dy: ev.clientY - box.top, x: ev.clientX, y: ev.clientY, moved: false };
  $('grip').setPointerCapture(ev.pointerId);
});
$('grip').addEventListener('pointermove', (ev) => {
  if (!drag || ev.pointerId !== drag.id) return;
  if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return;
  drag.moved = true;
  $('panel').classList.add('moving');
  const [w, h] = room();
  panel.x = Math.min(1, Math.max(0, (ev.clientX - drag.dx - EDGE) / w));
  panel.y = Math.min(1, Math.max(0, (ev.clientY - drag.dy - EDGE) / h));
  place();
});
const dropped = (ev) => {
  if (!drag || ev.pointerId !== drag.id) return;
  const { moved } = drag;
  drag = null;
  $('panel').classList.remove('moving');
  if (moved) keepPanel();
  // Held by the grip, the button gets no click of its own.
  else if (ev.type === 'pointerup' && $('panel').classList.contains('small')) refold();
};
$('grip').addEventListener('pointerup', dropped);
$('grip').addEventListener('pointercancel', dropped);
function refold() {
  panel.small = !$('panel').classList.contains('small');
  fold(panel.small);
  keepPanel();
  if (rfb && !$('screen').hidden) rfb.focus();
}
$('fold').addEventListener('click', (ev) => {
  // From the keys, or the open panel's: a tap on the collapsed one is above.
  if (ev.detail === 0 || !$('panel').classList.contains('small')) refold();
});

function say(text, on = false) {
  $('status').textContent = text;
  $('dot').toggleAttribute('data-on', on);
  // What the person must see or answer is not left behind a button.
  fold(on && panel.small);
}
const isOn = (id) => $(id).getAttribute('aria-checked') === 'true';

function show(connected) {
  for (const id of ['display', 'clip', 'detail', 'view', 'end']) $(id).hidden = !connected;
  $('again').hidden = connected;
  // Only the helper that makes video can change the display.
  if (!picture.h264) $('display').hidden = true;
  fitNews('');
  if (connected && !$('display').hidden && isOn('display')) fitDisplay(); else $('zoom').hidden = true;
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
  shareOver(ws);
  const mine = new RFB($('screen'), ws);
  alwaysAPointer(mine);
  rfb = mine;
  mine.scaleViewport = true;
  mine.viewOnly = isOn('view');
  mine.addEventListener('credentialsrequired', (ev) => askSignIn(ev.detail.types));
  mine.addEventListener('securityfailure', (ev) => { refusal = ev.detail.reason || 'Sign in failed.'; });
  mine.addEventListener('desktopname', (ev) => { document.title = `${ev.detail.name} - Hxo`; });
  mine.addEventListener('clipboard', (ev) => { if (isOn('clip') && !clip.ready) copiedThere(ev.detail.text); });
  mine.addEventListener('connect', () => {
    $('signin').hidden = true;
    $('screen').hidden = false;
    // Out of the picture's way.
    panel.small = true;
    keepPanel();
    say('Connected', true);
    show(true);
    askClipboard();
    mine._refreshCursor();
    mine.focus();
  });
  mine.addEventListener('disconnect', (ev) => {
    if (rfb !== mine) return;
    rfb = null;
    clip.ready = false;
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

// One clipboard, as text (desktop_clipboard.xo): copied there, it is put in this
// browser's; pasted there with this computer's keys, this browser's goes first.
// Where the helper is missing, VNC's own message, which holds Latin-1 only.
const SHARE = 'hxo-desktop-clipboard';
const LONGEST = 200000;
const clip = {
  sock: null,
  ready: false,
  /// The last text known to be in this browser's clipboard, and one copied there
  /// that the browser has not taken yet.
  here: null,
  waiting: null,
  /// Something was copied there since, and this window has had the focus.
  newer: false,
};
try { $('clip').setAttribute('aria-checked', String(localStorage.getItem(SHARE) !== '0')); } catch { /* no storage */ }

function shareOver(ws) {
  Object.assign(clip, { sock: ws, ready: false, waiting: null, newer: false });
  // Before noVNC, which reads all as VNC's bytes.
  ws.addEventListener('message', (ev) => {
    if (typeof ev.data !== 'string') return;
    ev.stopImmediatePropagation();
    let m = {};
    try { m = JSON.parse(ev.data); } catch { /* not ours */ }
    if (m.type === 'display') fitNews(m.state);
    if (m.type === 'pointer') pointerNews(m);
    if (m.type !== 'clipboard') return;
    if (m.ready) clip.ready = true;
    else if (isOn('clip')) copiedThere(m.text || '');
  });
}

function askClipboard() {
  if (!isOn('clip')) clip.ready = false;
  if (clip.sock?.readyState === 1) clip.sock.send(JSON.stringify({ type: 'clipboard', on: isOn('clip') }));
}

function copiedThere(text) {
  clip.newer = true;
  clip.waiting = text || null;
  takeWaiting();
}

// Some browsers let a page write only just after a key or a click: tried again then.
function takeWaiting() {
  const text = clip.waiting;
  if (text === null) return;
  navigator.clipboard?.writeText(text).then(() => {
    clip.here = text;
    if (clip.waiting === text) clip.waiting = null;
  }, () => {});
}

function warn(text) {
  say(text, true);
  fold(false);
  setTimeout(() => { if (rfb && $('status').textContent === text) say('Connected', true); }, 5000);
}

function putThere(text) {
  // An older one must not replace what was copied there since.
  if (!text || text === clip.here || clip.newer) return;
  if (new TextEncoder().encode(text).length > LONGEST) { warn('That text is too long to paste there.'); return; }
  clip.here = text;
  if (clip.ready) clip.sock.send(JSON.stringify({ type: 'paste', text }));
  else rfb.clipboardPasteFrom(text);
}

// The browser hands its clipboard to a paste without asking anyone, so the key
// is left to it and sent on once the text is.
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
let pasting = null;
function pasteNow(text) {
  if (!pasting) return;
  clearTimeout(pasting.timer);
  const { key } = pasting;
  pasting = null;
  if (!rfb) return;
  putThere(text);
  rfb.sendKey(key, 'KeyV');
}
addEventListener('keydown', (ev) => {
  takeWaiting();
  if (!rfb || rfb.viewOnly || !isOn('clip') || !$('screen').contains(ev.target)) return;
  if (ev.code !== 'KeyV' || ev.altKey || !(mac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey)) return;
  ev.stopImmediatePropagation();
  pasteNow('');
  pasting = { key: ev.shiftKey ? 0x56 : 0x76, timer: setTimeout(() => pasteNow(''), 200) };
}, true);
addEventListener('paste', (ev) => {
  if (!pasting) return;
  ev.preventDefault();
  pasteNow(ev.clipboardData?.getData('text/plain') || '');
}, true);
addEventListener('pointerdown', takeWaiting, true);
addEventListener('blur', () => { clip.newer = false; });

// For a paste from a menu there: this browser's text ahead of it, where the
// person has allowed the page to read it.
async function readHere() {
  if (!rfb || rfb.viewOnly || !isOn('clip')) return;
  try { putThere(await navigator.clipboard.readText()); } catch { /* not allowed */ }
}
addEventListener('focus', async () => {
  try {
    if ((await navigator.permissions.query({ name: 'clipboard-read' })).state === 'granted') readHere();
  } catch { /* a browser without that permission */ }
});

function toggle(id, apply) {
  $(id).addEventListener('click', () => {
    const on = !isOn(id);
    $(id).setAttribute('aria-checked', String(on));
    if (rfb) { apply(on); rfb.focus(); }
  });
}
toggle('view', (on) => { rfb.viewOnly = on; });
// The other computer's display itself, in this window's shape, also when that
// changes. It goes back when this is switched off or the connection ends.
// Zoomed, it has fewer points for the same window: bigger, and less to send.
const ZOOM = 'hxo-desktop-zoom';
const ZOOMS = [75, 90, 100, 110, 125, 150, 175, 200];
let zoom = 100;
try { if (ZOOMS.includes(Number(localStorage.getItem(ZOOM)))) zoom = Number(localStorage.getItem(ZOOM)); } catch { /* no storage */ }
const FIT = 'hxo-desktop-fit';
try { $('display').setAttribute('aria-checked', String(localStorage.getItem(FIT) !== '0')); } catch { /* no storage */ }

// What the daemon says of it (desktop_video.xo): macOS takes a second or two,
// and a locked computer keeps its own resolution, so that its lock screen is seen.
let changing = 0;
function fitNews(state) {
  clearTimeout(changing);
  const busy = state === 'changing';
  $('busy').hidden = !busy;
  $('screen').classList.toggle('changing', busy);
  if (busy) changing = setTimeout(() => fitNews(''), 12000);
  $('fit-note').textContent = state === 'waiting' ? 'Starts once you unlock that computer.' : state === 'failed' ? 'That computer did not change its display.' : '';
  $('fit-note').hidden = !$('fit-note').textContent;
  if (state === 'failed') { $('display').setAttribute('aria-checked', 'false'); showZoom(); }
}
function fitDisplay() {
  showZoom();
  const box = $('screen').getBoundingClientRect();
  const [width, height] = [box.width, box.height].map((n) => Math.round(n * 100 / zoom));
  picture.sock?._websocket.send(JSON.stringify({ type: 'display', on: isOn('display'), width, height }));
}
function showZoom() {
  rfb?._refreshCursor();
  $('zoom').hidden = $('display').hidden || !isOn('display');
  $('percent').textContent = `${zoom}%`;
  $('smaller').disabled = zoom === ZOOMS[0];
  $('bigger').disabled = zoom === ZOOMS[ZOOMS.length - 1];
}
// Several presses are one change of the display.
let zooming = 0;
for (const [id, step] of [['smaller', -1], ['bigger', 1]]) {
  $(id).addEventListener('click', () => {
    zoom = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(zoom) + step))];
    try { localStorage.setItem(ZOOM, String(zoom)); } catch { /* no storage */ }
    showZoom();
    clearTimeout(zooming);
    zooming = setTimeout(() => { if (rfb && isOn('display')) { fitDisplay(); rfb.focus(); } }, 500);
  });
}
toggle('display', (on) => {
  try { localStorage.setItem(FIT, on ? '1' : '0'); } catch { /* no storage */ }
  fitDisplay();
});
toggle('clip', (on) => {
  try { localStorage.setItem(SHARE, on ? '1' : '0'); } catch { /* no storage */ }
  askClipboard();
  if (on) readHere();
});
toggle('detail', (on) => {
  picture.full = on;
  try { localStorage.setItem(DETAIL, on ? '1' : '0'); } catch { /* no storage */ }
  sendPicture();
});
$('detail').setAttribute('aria-checked', String(picture.full));
$('end').addEventListener('click', () => rfb?.disconnect());
$('again').addEventListener('click', connect);
connect();
