// The remote desktop's page: noVNC over /desktop/ws (desktop.xo).
import { RFB } from '/assets/novnc.js';

const $ = (id) => document.getElementById(id);
let rfb = null;
let refusal = '';

function say(text) { $('status').textContent = text; }

function show(connected) {
  for (const id of ['view', 'scale', 'paste', 'end']) $(id).hidden = !connected;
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

async function connect() {
  $('again').hidden = true;
  refusal = '';
  say('Connecting...');
  let r;
  try {
    r = await fetch('/desktop/status');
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
  const mine = new RFB($('screen'), `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/desktop/ws`);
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
