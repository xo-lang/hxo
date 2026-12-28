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

// Each time noVNC asks for more, a picture has been read and the last one drawn; the daemon keeps two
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
// noVNC sends one click of a wheel for each event, however far that went, and a
// Mac scrolls a line for it: a touchpad crawled. So a click for each line of the
// way, with what is left kept for the next, all in one message. Turned back, or
// after a rest, it begins anew.
const LINE = 10;
const CLICKS = 60;
const SPEED = 'hxo-desktop-scroll';
let speed = 1.5;
try { speed = Math.min(4, Math.max(0.5, Number(localStorage.getItem(SPEED)) || speed)); } catch { /* no storage */ }
$('speed').value = String(speed);
const showSpeed = () => { $('times').textContent = `${speed}x`; };
showSpeed();
$('speed').addEventListener('input', () => {
  speed = Number($('speed').value);
  showSpeed();
  try { localStorage.setItem(SPEED, String(speed)); } catch { /* no storage */ }
});
$('speed').addEventListener('change', () => rfb?.focus());
{
  let [x, y, last] = [0, 0, 0];
  // On the class: each connection binds it as it is made.
  RFB.prototype._handleWheel = function (ev) {
    if (this._rfbConnectionState !== 'connected' || this._viewOnly) return;
    ev.stopPropagation();
    ev.preventDefault();
    const px = ev.deltaMode === 1 ? 2 * LINE : ev.deltaMode === 2 ? 400 : 1;
    const [dx, dy] = [ev.deltaX * px, ev.deltaY * px];
    if (ev.timeStamp - last > 300 || dx * x < 0) x = 0;
    if (ev.timeStamp - last > 300 || dy * y < 0) y = 0;
    last = ev.timeStamp;
    x += dx;
    y += dy;
    const line = LINE * (isOn('display') ? zoom / 100 : 1) / speed;
    const [across, down] = [Math.trunc(x / line), Math.trunc(y / line)];
    x -= across * line;
    y -= down * line;
    const box = this._canvas.getBoundingClientRect();
    const at = [this._display.absX(ev.clientX - box.left), this._display.absY(ev.clientY - box.top)].map((n) => Math.max(0, Math.round(n)));
    const held = (ev.buttons & 1) | (ev.buttons & 4 ? 2 : 0) | (ev.buttons & 2 ? 4 : 0);
    const out = [];
    for (const [n, less, more] of [[down, 8, 16], [across, 32, 64]]) {
      for (let i = Math.min(Math.abs(n), CLICKS); i > 0; i--) {
        for (const mask of [held | (n < 0 ? less : more), held]) out.push(5, mask, at[0] >> 8, at[0] & 255, at[1] >> 8, at[1] & 255);
      }
    }
    if (out.length) this._sock._websocket.send(new Uint8Array(out));
  };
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
  for (const id of ['display', 'clip', 'audio', 'detail', 'view', 'scroll', 'whole', 'keys', 'time', 'end']) $(id).hidden = !connected;
  $('again').hidden = connected;
  // Only the helper that makes video can change the display.
  if (!picture.h264) $('display').hidden = true;
  if (!('AudioDecoder' in window)) $('audio').hidden = true;
  $('twice').hidden = $('even').hidden = !connected || !canPair;
  $('udp').hidden = !connected || !timing.ws?.udp;
  fitNews('');
  if (!connected) { allow.closed = false; videoNews(''); }
  if (connected && !$('display').hidden && isOn('display')) fitDisplay(); else $('zoom').hidden = true;
}

function askSignIn(types) {
  $('user-row').hidden = !types.includes('username');
  $('pass-row').hidden = !types.includes('password');
  // The lock screen is the user's: without a name it is not known whose this is.
  $('unlock-row').hidden = !types.includes('username');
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
  canPair = ok.pair === true;
  if (ok.passkey) await askPasskey(); else openScreen('');
}

// Two connections at once (desktop_lanes.xo): everything goes over both, numbered,
// and the first copy counts, so a packet lost on one holds nothing up. noVNC
// sees one WebSocket. The hub names the key to the second one on the first.
const TWICE = 'hxo-desktop-two-connections';
try { $('twice').setAttribute('aria-checked', String(localStorage.getItem(TWICE) !== '0')); } catch { /* no storage */ }
let canPair = false;
const UDP = 'hxo-desktop-udp';
try { $('udp').setAttribute('aria-checked', String(localStorage.getItem(UDP) !== '0')); } catch { /* no storage */ }
const socketTo = (more) => {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/desktop/ws${where}${more}`);
  ws.binaryType = 'arraybuffer';
  return ws;
};

// An even pace for what plays there. Pictures come unevenly over the internet, and
// drawn as they come a video jumps. While pictures follow each other and nobody uses
// the keyboard, a button or the wheel, each is held until the same time after it was
// made (desktop_video.xo writes that), as long as the latest of the last minute took:
// one in a hundred that comes later is a pause to see every few seconds.
const EVEN = 'hxo-desktop-even';
try { $('even').setAttribute('aria-checked', String(localStorage.getItem(EVEN) !== '0')); } catch { /* no storage */ }
const HOLD_MOST = 160;
const HOLD_LEAST = 70;
// A picture this much later than it should follow the one before is seen as a pause.
const PAUSE = 25;
// How far a picture may be from its time, in refreshes, before the beat is found anew.
const SLACK = 0.75;

// The last step of it: a picture goes on the canvas with a refresh of this screen, not
// whenever it is decoded, or some stay a refresh longer than others. noVNC draws behind the
// canvas and copies that over in `flip`, so only that waits.
class Beat {
  constructor(drawn) {
    Object.assign(this, { drawn, plans: [], next: null, timer: 0, last: null, until: 0, runs: false, tickAt: 0, steps: [], period: 1000 / 60, skipped: 0 });
  }

  on(display) {
    const flip = display.flip.bind(display);
    const frame = display.videoFrame.bind(display);
    let video = false;
    display.videoFrame = (...a) => { video = true; frame(...a); };
    display.flip = (queued) => {
      if (!queued) {
        const n = display._renderQ.length;
        flip(false);
        // It waits behind its picture there.
        if (video && display._renderQ.length > n) display._renderQ[n].plan = this.plans.shift();
        video = false;
        return;
      }
      const plan = display._renderQ[0]?.plan;
      if (this.next) { this.skipped += 1; this.put(performance.now()); }
      this.next = { plan, flip: () => flip(true) };
      if (!plan || plan.due < 0 || document.hidden) { this.put(performance.now()); return; }
      plan.ready = performance.now();
      // A window that nobody can see has no refreshes.
      this.timer = setTimeout(() => this.put(performance.now()), 100);
      this.start();
    };
  }

  start() {
    this.until = performance.now() + 1000;
    if (this.runs) return;
    this.runs = true;
    this.tickAt = 0;
    const tick = (ts) => {
      if (this.tickAt) {
        this.steps.push(ts - this.tickAt);
        if (this.steps.length > 60) this.steps.shift();
        if (this.steps.length > 10) this.period = Math.max(4, middle(this.steps, 0.5));
      }
      this.tickAt = ts;
      if (this.next && ts >= this.want(this.next.plan.due) - this.period / 2) this.put(ts);
      if (performance.now() < this.until) requestAnimationFrame(tick); else this.runs = false;
    };
    requestAnimationFrame(tick);
  }

  /// As long after the last one as they are apart at the Mac: times that fall just between
  /// two refreshes would go to either. Unless that has drifted off.
  want(due) {
    const l = this.last;
    if (!l || l.due < 0 || due - l.due > 250) return due;
    const same = l.at + due - l.due;
    return Math.abs(same - due) < SLACK * this.period ? same : due;
  }

  put(at) {
    clearTimeout(this.timer);
    const x = this.next;
    this.next = null;
    if (!x) return;
    x.flip();
    if (!x.plan) return;
    this.last = { at, due: x.plan.due };
    this.drawn(x.plan, at);
  }

  /// All at once from here on.
  now() {
    for (const p of this.plans) p.due = -1;
    this.put(performance.now());
  }
}

// A film has 24 or 25 pictures a second, and a screen of 60 Hz shows them for two and for
// three refreshes in turn. That is how the Mac had them; here each gets the same time, if
// this screen is a quicker one.
const FILM = 48;
class Film {
  constructor() { this.clear(); }

  clear() { Object.assign(this, { at: [], share: 0, step: 0 }); }

  /// How much later than it was made (or earlier: less than 0) a picture is due.
  shift(made, quick) {
    const l = this.at;
    let gap = l.length ? made - this.made : 0;
    gap -= Math.round(gap / 0x1000000) * 0x1000000;
    this.made = made;
    if (gap < 0 || gap > 200) this.clear();
    this.at.push(this.at.length ? this.at[this.at.length - 1] + gap : 0);
    if (this.at.length > FILM) this.at.shift();
    const n = this.at.length;
    if (n < FILM / 2) return 0;
    // The usual step. One that was left out makes a gap of two, and something else that
    // changed on the screen a picture between two.
    const gaps = this.at.slice(1).map((x, i) => x - this.at[i]);
    const usual = gaps.filter((x) => x > 25 && x < 60);
    const step = usual.reduce((a, x) => a + x, 0) / usual.length;
    let off = 0;
    let fits = quick && usual.length > n * 0.7 && step > 28 && step < 46;
    if (fits) {
      // The straight line through them all.
      const k = [0];
      // What is over goes to the next: a picture between two makes two parts of one step.
      let over = 0;
      for (const x of gaps) {
        const part = x / step + over;
        const whole = Math.round(part);
        over = (part - whole) * 0.9;
        k.push(k[k.length - 1] + whole);
      }
      const [mk, mt] = [k, this.at].map((v) => v.reduce((a, x) => a + x, 0) / n);
      let [up, down] = [0, 0];
      k.forEach((x, i) => { up += (x - mk) * (this.at[i] - mt); down += (x - mk) ** 2; });
      this.step = up / down;
      const line = k.map((x, i) => mt + (x - mk) * this.step - this.at[i]);
      off = line[n - 1];
      fits = line.filter((x) => Math.abs(x) < 13).length >= n * 0.9;
    }
    // Little by little: the change itself would be a jump.
    this.share = Math.min(1, Math.max(0, this.share + (fits ? 0.05 : -0.1)));
    return this.share * Math.min(13, Math.max(-13, off));
  }
}

class Pace {
  constructor(show) {
    Object.assign(this, { show, queue: [], timer: 0, hold: 0, trips: [], times: [], usedAt: -1e9, last: null, came: [], shown: [], out: null, takes: [], lead: 10, pauses: [], film: new Film() });
    this.beat = new Beat((plan, at) => this.drawn(plan, at));
  }

  /// When a video picture was made, by the Mac's clock (24 bits of ms), or -1.
  made(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 24) return -1;
    const v = new DataView(data);
    const at = v.getInt32(12) === -223 ? 16 : 4;
    if (v.getUint32(0) > 2 || data.byteLength < at + 20 || v.getInt32(at + 8) !== 50) return -1;
    const flags = v.getUint32(at + 16);
    return flags & 4 ? flags >>> 8 : -1;
  }

  /// A key, a button or the wheel: at once from here on.
  used() {
    this.usedAt = performance.now();
    this.hold = 0;
    // After this message is out: noVNC answers a picture at once, and would send what is
    // still in its buffer, this key, a second time.
    queueMicrotask(() => { this.beat.now(); this.run(true); });
  }

  take(data) {
    const now = performance.now();
    const made = this.made(data);
    let due = now;
    let plan = null;
    if (made >= 0) {
      // The clocks differ by some fixed time: the quickest one lately is the measure.
      if (this.base === undefined) this.base = now - made;
      let trip = now - made - this.base;
      trip -= Math.round(trip / 0x1000000) * 0x1000000;
      this.trips.push([now, trip]);
      while (this.trips[0][0] < now - 60000) this.trips.shift();
      this.times.push(now);
      while (this.times[0] < now - 1000) this.times.shift();
      let [least, most] = [trip, trip];
      for (const [, x] of this.trips) { if (x < least) least = x; if (x > most) most = x; }
      const late = trip - least;
      const plays = isOn('even') && !document.hidden && this.times.length >= 15 && now - this.usedAt > 1000;
      // Out of here before its time: for the decoder, and as `Beat.want` can be earlier.
      const early = this.lead + SLACK * this.beat.period;
      const want = plays ? Math.min(HOLD_MOST, Math.max(HOLD_LEAST, most - least + 2)) + early + 9 * this.film.share : 0;
      // A step at a time, or the change itself would be a jump; and hardly back, as each
      // change moves pictures to another refresh and the next rough moment comes.
      this.hold += Math.max(-0.1, Math.min(3, want - this.hold));
      const shift = this.film.shift(made, this.beat.period < 12);
      const at = now + this.hold - late + (plays ? shift : 0);
      due = Math.max(now, at - early);
      plan = { due: this.hold ? at : -1, made, now, ready: 0, even: made + (plays ? shift : 0) };
    }
    this.queue.push({ data, due, plan });
    this.run(document.hidden);
  }

  run(all) {
    clearTimeout(this.timer);
    while (this.queue.length) {
      const x = this.queue[0];
      const at = performance.now();
      // One at a time: the next would be drawn over one that waits for its refresh.
      const wait = Math.max(x.due - at, this.out ? this.out.began + 100 - at : 0);
      if (!all && wait > 0.5) {
        this.timer = setTimeout(() => this.run(false), wait);
        return;
      }
      this.queue.shift();
      if (x.plan) {
        if (all) x.plan.due = -1;
        x.plan.began = at;
        this.out = x.plan.due < 0 ? null : x.plan;
        this.beat.plans.push(x.plan);
        // None is left behind by a picture that came to nothing.
        if (this.beat.plans.length > 30) this.beat.plans.shift();
      }
      this.show(x.data);
    }
  }

  /// It is on this screen. How much the time between two pictures differs from that at
  /// the Mac, as they came and as they are seen.
  drawn(x, at) {
    if (x.ready) {
      keep(this.takes, x.ready - x.began);
      if (this.takes.length > 100) this.takes.shift();
      if (this.takes.length > 20) this.lead = Math.min(20, Math.max(4, middle(this.takes, 0.95) + 2));
    }
    const l = this.last;
    this.last = { made: x.made, even: x.even, now: x.now, at };
    const gap = l ? x.made - l.made : 0;
    if (gap > 0 && gap <= 200) {
      keep(this.came, Math.abs(x.now - l.now - gap));
      const over = at - l.at - (x.even - l.even);
      keep(this.shown, Math.abs(over));
      // Late on the way, or held up here.
      if (over > PAUSE && x.due >= 0) this.pauses.push({ ms: Math.round(over), way: x.now - l.now - gap > over / 2 });
    }
    if (this.out !== x) return;
    this.out = null;
    if (this.queue.length) this.run(false);
  }
}

// Messages out of packets of which some are lost (rtc/mend.xo): one missing part of
// each group is made from the others and a spare one.
class Mend {
  constructor(done) {
    Object.assign(this, { done, parts: new Map(), mended: 0 });
  }

  take(data, there) {
    if (data.byteLength < 12) return;
    const v = new DataView(data);
    const [kind, n, i, len] = [v.getUint8(0), v.getUint32(1), v.getUint16(5), v.getUint32(7)];
    if (n <= there) return;
    let m = this.parts.get(n);
    if (!m) {
      for (const k of this.parts.keys()) if (k <= there) this.parts.delete(k);
      const count = Math.ceil(len / 1089);
      this.parts.set(n, m = { len, count, groups: Math.ceil(count / 8), got: new Map(), spare: new Map(), all: null });
    }
    if (m.all || len !== m.len) return;
    const body = new Uint8Array(data, 11);
    if (kind === 2 && i < m.count) m.got.set(i, body); else if (kind === 3 && i < m.groups) m.spare.set(i, body); else return;
    this.mend(m, i % m.groups);
    if (m.got.size < m.count) return;
    m.all = new Uint8Array(m.len);
    for (const [k, b] of m.got) m.all.set(b, k * 1089);
    const { all } = m;
    m.got = m.spare = m.all = new Map();
    this.done(n, all.buffer);
  }

  mend(m, g) {
    const spare = m.spare.get(g);
    if (!spare) return;
    let gone = -1;
    for (let k = g; k < m.count; k += m.groups) if (!m.got.has(k)) { if (gone >= 0) return; gone = k; }
    if (gone < 0) return;
    const x = spare.slice(0, Math.min(1089, m.len - gone * 1089));
    for (let k = g; k < m.count; k += m.groups) {
      const b = m.got.get(k);
      if (b) for (let j = Math.min(b.length, x.length) - 1; j >= 0; j -= 1) x[j] ^= b[j];
    }
    m.got.set(gone, x);
    this.mended += 1;
  }
}

class Lanes extends EventTarget {
  constructor(first) {
    super();
    Object.assign(this, { first, second: null, key: '', on: isOn('twice'), wait: 1000, retry: 0, paused: false, sent: 0, there: 0, early: new Map(), won: [0, 0, 0], udp: false, peer: null, air: null, airWait: 5000, airRetry: 0, mend: null, binaryType: 'arraybuffer', protocol: '', onopen: null, onmessage: null, onerror: null, onclose: null });
    this.pace = new Pace((data) => this.say(data));
    first.addEventListener('open', () => this.tell(new Event('open')));
    first.addEventListener('error', () => this.tell(new Event('error')));
    first.addEventListener('message', (ev) => this.heard(ev.data, 0));
    first.addEventListener('close', (ev) => {
      this.land();
      this.pair(false);
      this.pace.run(true);
      this.tell(new CloseEvent('close', { code: ev.code, reason: ev.reason, wasClean: ev.wasClean }));
    });
  }

  get readyState() { return this.first.readyState; }

  tell(ev) {
    if (this.dispatchEvent(ev)) this[`on${ev.type}`]?.(ev);
  }

  heard(data, lane) {
    if (typeof data === 'string') {
      // The hub's own words, not numbered: the key, and its answers to pings.
      let m = {};
      try { m = JSON.parse(data); } catch { /* not ours */ }
      if (m.type === 'pair') { this.key = m.key; this.udp = m.udp === true && 'RTCPeerConnection' in window; this.pair(this.on); this.fly(); } else if (m.type === 'answer') this.answered(m.sdp); else this.say(data);
      return;
    }
    const v = new DataView(data);
    const n = v.getUint32(1);
    if (n <= this.there || this.early.has(n)) return;
    this.won[lane] += 1;
    this.early.set(n, v.getUint8(0) ? new TextDecoder().decode(data.slice(5)) : data.slice(5));
    while (this.early.has(this.there + 1)) {
      this.there += 1;
      const next = this.early.get(this.there);
      this.early.delete(this.there);
      // Text is no part of the picture: the times of the line are told in it.
      if (typeof next !== 'string') this.pace.take(next); else if (next.startsWith('{"type":"answer"')) this.answered(JSON.parse(next).sdp); else this.say(next);
    }
  }

  // A listener before noVNC's may keep a message from it.
  say(data) {
    let kept = false;
    const ev = new MessageEvent('message', { data });
    ev.stopImmediatePropagation = () => { kept = true; MessageEvent.prototype.stopImmediatePropagation.call(ev); };
    this.dispatchEvent(ev);
    if (!kept) this.onmessage?.(ev);
  }

  send(data) {
    const text = typeof data === 'string';
    const b = text ? new TextEncoder().encode(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    // VNC's key message, and the pointer's with a button (the wheel is four of them).
    if (!text && (b[0] === 4 || (b[0] === 5 && b[1]))) this.pace.used();
    const all = new Uint8Array(9 + b.length);
    const v = new DataView(all.buffer);
    v.setUint8(0, text ? 1 : 0);
    v.setUint32(1, this.sent += 1);
    v.setUint32(5, this.there);
    all.set(b, 9);
    this.both(all);
  }

  /// As it is, on each: what the hub answers itself.
  both(data) {
    this.first.send(data);
    if (this.second?.readyState === 1) this.second.send(data);
    // What is long is no key or pointer, and may wait.
    if (typeof data !== 'string' && this.air && data.byteLength < 1000) try { this.air.send(data); } catch { /* it is going */ }
  }

  /// Offers the computer a line over UDP through the hub (desktop_udp.xo), beside the first
  /// connections.
  async fly() {
    if (this.peer || !this.udp || !isOn('udp') || this.first.readyState !== 1) return;
    clearTimeout(this.airRetry);
    const pc = this.peer = new RTCPeerConnection();
    const line = pc.createDataChannel('desktop', { ordered: false });
    line.binaryType = 'arraybuffer';
    const mend = new Mend((n, data) => this.heard(data, 2));
    const over = () => {
      if (this.peer !== pc) return;
      this.land();
      this.airRetry = setTimeout(() => this.fly(), this.airWait);
      this.airWait = Math.min(120000, this.airWait * 2);
      this.pair(this.on);
    };
    const late = setTimeout(over, 10000);
    line.onopen = () => {
      clearTimeout(late);
      if (this.peer !== pc) return;
      Object.assign(this, { air: line, mend, airWait: 5000 });
      if (timing?.ws === this) timing.from = timing.n + 80;
    };
    line.onmessage = (ev) => mend.take(ev.data, this.there);
    line.onclose = over;
    pc.onconnectionstatechange = () => { if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) over(); };
    try {
      await pc.setLocalDescription();
      if (this.peer === pc) this.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription.sdp }));
    } catch { over(); }
  }

  answered(sdp) {
    if (sdp && this.peer?.signalingState === 'have-local-offer') this.peer.setRemoteDescription({ type: 'answer', sdp }).catch(() => {});
  }

  land() {
    clearTimeout(this.airRetry);
    const pc = this.peer;
    Object.assign(this, { peer: null, air: null, mend: null });
    pc?.close();
  }

  unpair() {
    clearTimeout(this.retry);
    const ws = this.second;
    this.second = null;
    ws?.close();
  }

  /// Opens the second connection, and again when it is lost; or closes it.
  pair(on) {
    this.on = on;
    this.paused = false;
    clearTimeout(this.retry);
    if (!on) {
      this.unpair();
      return;
    }
    if (this.second || !this.key || this.first.readyState !== 1) return;
    const ws = this.second = socketTo(`&second=${this.key}`);
    ws.addEventListener('open', () => {
      this.wait = 1000;
      // Judged by answers that came since.
      if (timing?.ws === this) timing.from = timing.n + 80;
    });
    ws.addEventListener('message', (ev) => this.heard(ev.data, 1));
    ws.addEventListener('close', () => {
      if (this.second !== ws) return;
      this.second = null;
      this.retry = setTimeout(() => this.pair(this.on), this.wait);
      this.wait = Math.min(30000, this.wait * 2);
    });
  }

  pause(ms) {
    this.pair(false);
    this.paused = true;
    this.retry = setTimeout(() => this.pair(true), ms);
  }

  close(code, reason) {
    this.land();
    this.pair(false);
    this.first.close(code, reason);
  }
}

function openScreen(ticket) {
  say('Connecting...');
  const more = ticket ? `&ticket=${ticket}` : '';
  const ws = canPair ? new Lanes(socketTo(`${more}&pair=1`)) : socketTo(more);
  held = [];
  shareOver(ws);
  timeOver(ws);
  const mine = new RFB($('screen'), ws);
  alwaysAPointer(mine);
  tapKeys(mine);
  if (ws.pace) ws.pace.beat.on(mine._display);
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
    askAudio();
    startUnlock();
    mine._refreshCursor();
    mine.focus();
  });
  mine.addEventListener('disconnect', (ev) => {
    if (rfb !== mine) return;
    rfb = null;
    forget();
    clip.ready = false;
    noSound();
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
  forget();
  if ($('unlock').checked && !$('unlock-row').hidden) Object.assign(unlock, { user: $('user').value.trim(), pass: $('pass').value });
  try { localStorage.setItem(UNLOCK, $('unlock').checked ? '1' : '0'); } catch { /* no storage */ }
  rfb.sendCredentials({ username: $('user').value, password: $('pass').value });
  $('pass').value = '';
});

// The same password on the lock screen (desktop_unlock.xo), when the box is ticked:
// once the picture has its size, the computer is asked whether this user's lock screen
// is up, and only after a yes it is typed, twice at most. Then it is forgotten.
// Only the tick is kept in the browser.
const UNLOCK = 'hxo-desktop-unlock';
const unlock = { user: '', pass: '', timer: 0, asked: false, woken: false, tries: 0 };
try { $('unlock').checked = localStorage.getItem(UNLOCK) === '1'; } catch { /* no storage */ }

function forget() {
  clearTimeout(unlock.timer);
  Object.assign(unlock, { user: '', pass: '', asked: false, woken: false, tries: 0 });
}

function startUnlock() {
  if (!unlock.pass) return;
  // The display gets its size first (`fitNews`), or says nothing of it.
  unlock.timer = setTimeout(askLocked, isOn('display') && !$('display').hidden ? 6000 : 800);
}

function askLocked() {
  if (!unlock.user || unlock.asked || !rfb) return;
  clearTimeout(unlock.timer);
  unlock.asked = true;
  picture.sock?._websocket.send(JSON.stringify({ type: 'lock', user: unlock.user }));
  // No answer: an older computer.
  unlock.timer = setTimeout(forget, 9000);
}

function askAgain(ms) {
  unlock.timer = setTimeout(() => {
    picture.sock?._websocket.send(JSON.stringify({ type: 'lock', user: unlock.user }));
    unlock.timer = setTimeout(forget, 5000);
  }, ms);
}

function lockSays(locked) {
  if (!unlock.user) return;
  clearTimeout(unlock.timer);
  if (unlock.tries === 2 && locked) say('Connected. That password did not unlock it.', true);
  if (!locked || unlock.tries === 2 || !rfb || rfb.viewOnly) { forget(); return; }
  // Quick at first. A lock screen that is only coming up drops what comes at once: then
  // again, slowly. The computer has just taken this password, so it is not a wrong one.
  if (unlock.tries === 1 && !unlock.woken) {
    unlock.woken = true;
    selectAll();
    askAgain(1500);
    return;
  }
  const [begin, gap] = unlock.tries ? [100, 40] : [60, 15];
  unlock.tries += 1;
  selectAll();
  // None after `forget`.
  const left = [...unlock.pass];
  if (unlock.tries === 2) unlock.pass = '';
  const step = () => {
    if (!rfb || rfb.viewOnly) { forget(); return; }
    if (left.length) {
      typeOne(left.shift());
      unlock.timer = setTimeout(step, gap);
    } else {
      rfb.sendKey(0xff0d, 'Enter');
      askAgain(unlock.tries === 2 ? 3000 : 1200);
    }
  };
  unlock.timer = setTimeout(step, begin);
}
// Who types there now does it themselves: the two must not mix.
window.addEventListener('keydown', (ev) => { if (ev.isTrusted && unlock.asked) forget(); }, true);

// A Mac repeats a key that is down for 225 ms, or 150 at its quickest. Down and up went
// as two messages, so a stall between them doubled the letter. Now they go as one, at once;
// a key that is held here goes again each time this browser repeats it. Shift, Control,
// Option, Command and the like stay down as long as they are.
function tapKeys(on) {
  const send = on.sendKey.bind(on);
  on.sendKey = (sym, code, down) => {
    if ((sym >= 0xffe1 && sym <= 0xffee) || sym === 0xff7e || sym === 0xfe03) { send(sym, code, down); return; }
    if (down === false) return;
    const sock = on._sock;
    sock.flush = () => {};
    try { send(sym, code, true); } finally { delete sock.flush; }
    send(sym, code, false);
  };
}

// So that nothing typed there before stays in front.
function selectAll() {
  rfb.sendKey(COMMAND, 'MetaLeft', true);
  rfb.sendKey(97, 'KeyA');
  rfb.sendKey(COMMAND, 'MetaLeft', false);
}

// As from a keyboard: Shift is held for what needs it on a US one.
function typeOne(c) {
  const shift = 0xffe1;
  const point = c.codePointAt(0);
  const up = /[A-Z~!@#$%^&*()_+{}|:"<>?]/.test(c);
  if (up) rfb.sendKey(shift, 'ShiftLeft', true);
  rfb.sendKey(point < 0x100 ? point : 0x1000000 + point, null);
  if (up) rfb.sendKey(shift, 'ShiftLeft', false);
}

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
    if (m.type === 'video') videoNews(m.state);
    if (m.type === 'pointer') pointerNews(m);
    if (m.type === 'lock') lockSays(m.locked === true);
    if (m.type === 'audio') heard(m.data);
    if (m.type === 'pong') answered(m);
    if (m.type !== 'clipboard') return;
    if (m.ready) clip.ready = true;
    else if (isOn('clip')) copiedThere(m.text || '');
  });
}

function askClipboard() {
  if (!isOn('clip')) clip.ready = false;
  if (clip.sock?.readyState === 1) clip.sock.send(JSON.stringify({ type: 'clipboard', on: isOn('clip') }));
}

// What that computer plays (desktop_audio.xo), Opus in packets of 20 ms. Each is
// put after the last, a little ahead of now, so that a late one leaves no gap;
// what would be heard too late is left out, so that it stays beside the picture.
const LISTEN = 'hxo-desktop-audio';
const AHEAD = 0.12;
const LATE = 0.18;
const sound = { ctx: null, decoder: null, until: 0, at: 0, ahead: 0 };
try { $('audio').setAttribute('aria-checked', String(localStorage.getItem(LISTEN) !== '0')); } catch { /* no storage */ }

function askAudio() {
  const on = isOn('audio') && 'AudioDecoder' in window;
  if (clip.sock?.readyState === 1) clip.sock.send(JSON.stringify({ type: 'audio', on }));
  if (!on) return noSound();
  sound.ctx ||= new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  wakeSound();
}
// A browser lets a page play only after a click or a key.
function wakeSound() {
  if (sound.ctx?.state === 'suspended') sound.ctx.resume().catch(() => {});
}
for (const kind of ['pointerdown', 'keydown']) addEventListener(kind, wakeSound, true);

function noSound() {
  if (sound.decoder && sound.decoder.state !== 'closed') sound.decoder.close();
  sound.ctx?.close();
  Object.assign(sound, { ctx: null, decoder: null, until: 0, at: 0 });
}
function heard(data) {
  if (!sound.ctx || sound.ctx.state !== 'running') return;
  if (!sound.decoder || sound.decoder.state === 'closed') {
    sound.decoder = new AudioDecoder({ output: play, error: () => {} });
    sound.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 });
  }
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  sound.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: sound.at, data: bytes }));
  sound.at += 20000;
}
function play(d) {
  const { ctx } = sound;
  const now = ctx?.currentTime;
  // As late as the pictures, which are held (`Pace`), and never less than it needs itself.
  const want = Math.max(AHEAD, (timing?.ws.pace?.hold || 0) / 1000 + 0.03);
  if (ctx && sound.until < now) sound.ahead = (sound.until = now + want) - now;
  if (ctx && sound.until < now + want + LATE) {
    // There by playing 2% slower or faster: a gap would be heard.
    sound.ahead += (sound.until - now - sound.ahead) * 0.05;
    const off = want - sound.ahead;
    const rate = Math.abs(off) < 0.02 ? 1 : off > 0 ? 0.98 : 1.02;
    const b = ctx.createBuffer(d.numberOfChannels, d.numberOfFrames, d.sampleRate);
    for (let i = 0; i < d.numberOfChannels; i++) d.copyTo(b.getChannelData(i), { planeIndex: i, format: 'f32-planar' });
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.playbackRate.value = rate;
    s.connect(ctx.destination);
    s.start(sound.until);
    sound.until += b.duration / rate;
  }
  d.close();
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
// In a window a browser keeps some shortcuts (Cmd+Q, W, T, N), and no page gets
// them. On the full screen Chrome and Edge give them to a page that asks; holding
// Esc leaves. Chrome keeps Cmd+Q even there, but not from a page installed as an
// app (its IsReservedCommandOrKey). Elsewhere, and in a window, a button sends each.
$('whole').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch { /* a browser without it, or that says no */ }
  rfb?.focus();
});
document.addEventListener('fullscreenchange', async () => {
  const on = !!document.fullscreenElement;
  let all = false;
  if (on) { try { await navigator.keyboard.lock(); all = true; } catch { /* a browser without it */ } }
  else navigator.keyboard?.unlock?.();
  $('whole').setAttribute('aria-checked', String(on));
  $('whole-note').textContent = !on ? '' : all ? 'Shortcuts go to that computer, except \u2318Q, which the browser keeps: use the button below, or install this page as an app. Hold Esc to leave.' : 'This browser keeps shortcuts such as \u2318Q for itself: use the buttons below.';
  $('whole-note').hidden = !on;
  rfb?.focus();
});
if (!document.fullscreenEnabled) $('whole').style.display = 'none';
// macOS's server takes the left Alt for Command.
const COMMAND = 0xffe9;
$('keys').addEventListener('click', (ev) => {
  const key = ev.target.dataset?.key;
  if (!key || !rfb || rfb.viewOnly) return;
  const sym = key === 'Tab' ? 0xff09 : key.charCodeAt(0);
  rfb.sendKey(COMMAND, 'MetaLeft', true);
  rfb.sendKey(sym, null, true);
  rfb.sendKey(sym, null, false);
  rfb.sendKey(COMMAND, 'MetaLeft', false);
  rfb.focus();
});
// The other computer's display itself, in this window's shape, also when that
// changes. It goes back when this is switched off or the connection ends.
// Zoomed, it has fewer points for the same window: bigger, and less to send.
const ZOOM = 'hxo-desktop-zoom';
const ZOOMS = [75, 90, 100, 110, 125, 150, 175, 200];
let zoom = 100;
try { if (ZOOMS.includes(Number(localStorage.getItem(ZOOM)))) zoom = Number(localStorage.getItem(ZOOM)); } catch { /* no storage */ }
const FIT = 'hxo-desktop-fit';
try { $('display').setAttribute('aria-checked', String(localStorage.getItem(FIT) !== '0')); } catch { /* no storage */ }

// What the daemon says of it (desktop_video.xo): macOS takes a second or two.
// With ?fitlocked=0 a locked computer keeps its own resolution.
let changing = 0;
function fitNews(state) {
  clearTimeout(changing);
  // A moment for the lock screen to be drawn anew.
  if (unlock.pass && !unlock.asked && ['shown', 'failed'].includes(state)) { clearTimeout(unlock.timer); unlock.timer = setTimeout(askLocked, 150); }
  const busy = state === 'changing';
  $('busy').hidden = !busy;
  $('screen').classList.toggle('changing', busy);
  if (busy) changing = setTimeout(() => fitNews(''), 12000);
  $('fit-note').textContent = state === 'waiting' ? 'Starts once you unlock that computer.' : state === 'failed' ? 'That computer did not change its display.' : '';
  $('fit-note').hidden = !$('fit-note').textContent;
  if (state === 'failed') { $('display').setAttribute('aria-checked', 'false'); showZoom(); }
}

// macOS gives no video and no sound of a screen until its owner has allowed the helper
// there (desktop_video.xo): the page still has pictures, so it says why and how.
const allow = { closed: false, asked: false };
function videoNews(state) {
  const denied = state === 'denied';
  $('video-note').hidden = !denied;
  $('allow').hidden = !denied || allow.closed;
  $('allow-text').textContent = !denied ? '' : `${allow.asked ? 'Not allowed yet. ' : ''}No smooth video and no sound: that Mac does not allow Hxo Screen to record its screen. On that Mac, open System Settings, Privacy & Security, Screen Recording, and turn on Hxo Screen.`;
  allow.asked = false;
  // Its sound was refused with the video.
  if (state === 'shown') askAudio();
}
$('allow-close').addEventListener('click', () => { allow.closed = true; $('allow').hidden = true; });
$('allow-again').addEventListener('click', () => { allow.asked = true; $('allow-text').textContent = 'Asking that Mac...'; sendPicture(); });

function fitDisplay() {
  showZoom();
  const box = $('screen').getBoundingClientRect();
  const [width, height] = [box.width, box.height].map((n) => Math.round(n * 100 / zoom));
  picture.sock?._websocket.send(JSON.stringify({ type: 'display', on: isOn('display'), width, height, locked: new URLSearchParams(location.search).get('fitlocked') !== '0' }));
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
toggle('audio', (on) => {
  try { localStorage.setItem(LISTEN, on ? '1' : '0'); } catch { /* no storage */ }
  askAudio();
});
toggle('detail', (on) => {
  picture.full = on;
  try { localStorage.setItem(DETAIL, on ? '1' : '0'); } catch { /* no storage */ }
  sendPicture();
});
$('detail').setAttribute('aria-checked', String(picture.full));
toggle('even', (on) => {
  try { localStorage.setItem(EVEN, on ? '1' : '0'); } catch { /* no storage */ }
  Object.assign(timing.ws.pace, { came: [], shown: [], pauses: [] });
});
// Counted anew, to compare with and without.
function countAnew() {
  Object.assign(timing, { began: Date.now(), stalls: [], stall: null, all: [], hub: [], pauses: 0 });
  timing.ws.won = [0, 0, 0];
  if (timing.ws.pace) timing.ws.pace.pauses = [];
}
toggle('twice', (on) => {
  try { localStorage.setItem(TWICE, on ? '1' : '0'); } catch { /* no storage */ }
  timing.ws.pair(on);
  countAnew();
});
toggle('udp', (on) => {
  try { localStorage.setItem(UDP, on ? '1' : '0'); } catch { /* no storage */ }
  timing.ws.airWait = 5000;
  if (on) timing.ws.fly(); else { timing.ws.land(); timing.ws.pair(timing.ws.on); }
  countAnew();
});
// How long the connection takes, and where it stands still (desktop_timing.xo).
// Four times a second a question to the hub and one to the computer, on the
// pictures' own connection. An answer much later than usual is a stall, and
// late ones in a row are the same one. Whose it is, in this order: this page did
// not run in time; the hub's own answer was late too, so it is the way between
// here and the hub; the answer waited at the computer, or that was too busy to run; else it is the way
// between the hub and the computer.
const EACH = 250;
// How often this page looks whether it has stood still itself.
const LOOK = 50;
const LATE_BY = 100;
const PLACES = { page: 'this browser', near: 'you to hub', there: 'the Mac', far: 'hub to Mac', way: 'on the way' };
let timing = null;
const middle = (list, at = 0.5) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * at))];

function timeOver(ws) {
  clearInterval(timing?.timer);
  const t = timing = { ws, began: Date.now(), n: 0, asked: new Map(), all: [], hub: [], draws: [], stalls: [], stall: null, frames: 0, write: 0, trip: 0, ticked: 0, looked: 0, skip: true, came: [], best: 0, pauses: 0, from: 0, slow: 0, judged: false };
  // From a video frame's arrival (an update whose first part is encoding 50, or
  // the new size, -223) until noVNC has drawn it. It asks for one more once it has
  // read it, and holds the next one back until this one is drawn.
  ws.addEventListener('message', (ev) => {
    if (!(ev.data instanceof ArrayBuffer) || ev.data.byteLength < 16) return;
    const v = new DataView(ev.data);
    if (v.getUint32(0) > 2 || ![50, -223].includes(v.getInt32(12))) return;
    t.came.push(performance.now());
    if (t.came.length > 24) t.came = [];
  });
  ws.addEventListener('close', () => { clearInterval(t.timer); });
  t.timer = setInterval(() => {
    if (ws.readyState !== 1 || !rfb) return;
    // Nothing is asked over the sign in form, and a hidden page's timers and
    // pictures stand still: that is no stall.
    if (document.hidden || $('screen').hidden) { t.skip = true; t.asked.clear(); return; }
    const now = performance.now();
    const froze = t.skip ? 0 : now - t.looked - LOOK;
    t.skip = false;
    t.looked = now;
    if (froze > LATE_BY) {
      for (const a of t.asked.values()) a.froze += froze;
      // Also when no answer was due meanwhile.
      stalled(froze, 'page');
    }
    if (now - t.ticked < EACH - LOOK / 2) return;
    t.ticked = now;
    const n = t.n += 1;
    t.asked.set(n, { at: now, froze: 0, hub: 0 });
    // An older hub or computer never answers.
    t.asked.delete(n - 120);
    if (machine) (ws.both ? ws.both.bind(ws) : ws.send.bind(ws))(JSON.stringify({ type: 'ping', to: 'hub', n }));
    ws.send(JSON.stringify({ type: 'ping', to: 'computer', n }));
    if (n % 4 === 0) showTimes();
  }, LOOK);
}
const askMore = RFB.messages.fbUpdateRequest;
RFB.messages.fbUpdateRequest = (sock, incremental, ...area) => {
  const at = incremental ? timing?.came.shift() : 0;
  if (at) {
    const t = timing;
    // Its last frame, still in the decoder, is waited for.
    Promise.resolve(rfb._display.pending() && rfb._display.flush()).then(() => { if (!document.hidden) keep(t.draws, performance.now() - at); });
  }
  askMore(sock, incremental, ...area);
};
document.addEventListener('visibilitychange', () => { if (timing) { timing.skip = true; timing.came = []; timing.asked.clear(); } });

// The last two minutes.
function keep(list, x) {
  list.push(x);
  if (list.length > 480) list.shift();
}

function answered(m) {
  const t = timing;
  const a = t?.asked.get(m.n);
  if (!a) return;
  const now = performance.now();
  const took = now - a.at;
  // Heard before the timer that is late as well.
  const froze = a.froze + Math.max(0, now - t.looked - LOOK);
  if (m.to === 'hub') {
    // Over two connections it answers twice.
    if (!a.hub) keep(t.hub, took);
    a.hub ||= took;
    return;
  }
  t.asked.delete(m.n);
  t.frames += m.frames;
  t.write = Math.max(t.write, m.write);
  t.trip = Math.max(t.trip, m.trip);
  const usual = t.all.length < 8 ? took : middle(t.all);
  const late = took - usual;
  keep(t.all, took);
  tooMuch(t);
  if (late < LATE_BY) { t.stall = null; return; }
  // The hub answers over TCP: over UDP that does not tell which half was late.
  const where = froze > late / 2 ? 'page' : a.hub && a.hub - middle(t.hub) > late / 2 ? 'near' : Math.max(m.waited, m.busy) > late / 2 ? 'there' : a.hub && !t.ws.air ? 'far' : 'way';
  // What the Mac was at: not running, or one message that kept the others waiting.
  stalled(late, where, where !== 'there' ? '' : m.busy > m.waited ? 'busy' : m.held > late / 2 ? m.by : '');
}

// Twice the data can be more than a line carries: then everything takes longer,
// not one answer now and then. Twenty seconds of that pause the second connection.
// If ten seconds without it are no quicker, the line is slow by itself and it comes
// back at once; else after 20 seconds, and twice as long each time after that.
const FULL_BY = 30;
function tooMuch(t) {
  if (t.all.length < 80 || t.n % 8 || t.n < t.from) return;
  if (t.ws.paused) {
    if (t.judged) return;
    t.judged = true;
    const without = middle(t.all.slice(-32));
    if (without < t.slow - FULL_BY / 2) return;
    t.best = without;
    t.pauses -= 1;
    t.ws.pair(true);
    return;
  }
  const lately = middle(t.all.slice(-80));
  t.best = Math.min(t.best || lately, lately);
  if (t.ws.second?.readyState !== 1 || lately < t.best + FULL_BY) return;
  Object.assign(t, { slow: middle(t.all.slice(-32)), judged: false, from: t.n + 40, pauses: t.pauses + 1 });
  t.ws.pause(Math.min(32, 2 ** (t.pauses - 1)) * 20000);
}

function stalled(late, where, by = '') {
  const t = timing;
  const ms = Math.round(late);
  if (t.stall) {
    t.stall.ms = Math.max(t.stall.ms, ms);
    // "far" and "way" are what is left when nothing else was seen: the hub may have
    // answered just before the way to it stood still.
    if (['far', 'way'].includes(t.stall.where)) Object.assign(t.stall, { where, by });
    return;
  }
  t.stall = { at: Date.now(), ms, where, by };
  t.stalls.push(t.stall);
  if (t.stalls.length > 500) t.stalls.shift();
}

function showTimes() {
  const t = timing;
  if (!t?.all.length || $('time').hidden) return;
  const ms = (x) => `${Math.round(x)} ms`;
  const lately = t.stalls.filter((s) => s.at > Date.now() - 60000).length;
  $('took').textContent = `${ms(middle(t.all))}${lately ? `, ${lately} stall${lately > 1 ? 's' : ''}` : ''}`;
  $('took').toggleAttribute('data-bad', lately > 0);
  if ($('times-note').hidden) return;
  const rows = [['Round trip', ms(middle(t.all))]];
  if (t.hub.length) rows.push(['You to hub', ms(middle(t.hub))], ['Hub to Mac', ms(Math.max(0, middle(t.all) - middle(t.hub)))]);
  rows.push(['Slowest 5%', ms(middle(t.all, 0.95))]);
  if (t.draws.length) rows.push(['Drawing', ms(middle(t.draws))]);
  const p = t.ws.pace;
  if (p?.shown.length > 20) {
    rows.push(['Pictures', `${p.times.filter((x) => x > performance.now() - 1000).length}/s`]);
    rows.push(['\u00a0\u00a0came uneven', ms(middle(p.came, 0.95))], ['\u00a0\u00a0seen uneven', ms(middle(p.shown, 0.95))], ['\u00a0\u00a0held', ms(p.hold)]);
    if (p.film.share > 0.5) rows.push(['\u00a0\u00a0evened to', `${(1000 / p.film.step).toFixed(1)}/s`]);
    const worst = (l) => `${l.length}, max ${ms(Math.max(...l.map((x) => x.ms)))}`;
    const [way, here] = [p.pauses.filter((x) => x.way), p.pauses.filter((x) => !x.way)];
    rows.push(['Pauses seen', p.pauses.length ? '' : '0']);
    if (way.length) rows.push(['\u00a0\u00a0came late', worst(way)]);
    if (here.length) rows.push(['\u00a0\u00a0this browser', worst(here)]);
    if (p.beat.steps.length > 10) rows.push(['This screen', `${Math.round(1000 / p.beat.period)} Hz`]);
  }
  if (t.ws.second?.readyState === 1) rows.push(['First by second', `${Math.round(100 * t.ws.won[1] / Math.max(1, t.ws.won[0] + t.ws.won[1] + t.ws.won[2]))}%`]);
  if (t.ws.air) {
    rows.push(['First by UDP', `${Math.round(100 * t.ws.won[2] / Math.max(1, t.ws.won[0] + t.ws.won[1] + t.ws.won[2]))}%`]);
    if (t.ws.mend.mended) rows.push(['\u00a0\u00a0mended', String(t.ws.mend.mended)]);
  }
  if (t.ws.paused) rows.push(['Second one', 'paused, line full']);
  const minutes = Math.max(1, Math.round((Date.now() - t.began) / 60000));
  rows.push([`Stalls in ${minutes} min`, String(t.stalls.length)]);
  for (const [k, name] of Object.entries(PLACES)) {
    const all = t.stalls.filter((x) => x.where === k);
    for (const by of new Set(all.map((x) => x.by))) {
      const s = all.filter((x) => x.by === by);
      rows.push([`\u00a0\u00a0${name}${by ? `, ${by}` : ''}`, `${s.length}, max ${ms(Math.max(...s.map((x) => x.ms)))}`]);
    }
  }
  $('times-note').querySelector('dl').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => {
    const e = document.createElement(tag);
    e.textContent = text;
    return e;
  })));
}
$('time').addEventListener('click', () => {
  const on = $('times-note').hidden;
  $('times-note').hidden = !on;
  $('time').setAttribute('aria-expanded', String(on));
  showTimes();
  keepPanel();
});
$('copy-times').addEventListener('click', () => {
  const t = timing;
  const sum = (l) => (l.length ? { median: Math.round(middle(l)), p95: Math.round(middle(l, 0.95)), worst: Math.round(Math.max(...l)) } : null);
  const text = JSON.stringify({ seconds: Math.round((Date.now() - t.began) / 1000), there_and_back: sum(t.all), to_the_hub: sum(t.hub), draw: sum(t.draws), frames: t.frames, longest_write: t.write, longest_frame_trip: t.trip, first_by: t.ws.won, came_uneven: sum(t.ws.pace?.came || []), shown_uneven: sum(t.ws.pace?.shown || []), held: Math.round(t.ws.pace?.hold || 0), pauses_seen: t.ws.pace?.pauses || [], evened_to: t.ws.pace?.film.share > 0.5 ? Math.round(10000 / t.ws.pace.film.step) / 10 : 0, screen_hz: Math.round(1000 / (t.ws.pace?.beat.period || 1000)), drawn_over: t.ws.pace?.beat.skipped || 0, two_connections: t.ws.second?.readyState === 1, udp: !!t.ws.air, mended: t.ws.mend?.mended || 0, pauses: t.pauses, paused: !!t.ws.paused, stalls: t.stalls.map((s) => ({ ...s, at: new Date(s.at).toISOString() })) });
  navigator.clipboard?.writeText(text).then(() => { clip.here = text; $('copy-times').textContent = 'Copied'; }, () => { $('copy-times').textContent = 'The browser refused'; });
  setTimeout(() => { $('copy-times').textContent = 'Copy the numbers'; }, 2000);
});
$('end').addEventListener('click', () => rfb?.disconnect());
$('again').addEventListener('click', connect);
connect();
