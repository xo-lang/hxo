// The Web UI's terminal: xterm.js, a WebSocket to the
// computer it runs on, and the fixes that make it feel right. Loaded with
// web/xterm.js the first time a terminal is opened (loadTermAssets, app.js).
// Design: knowledgebase/designs/web-ui-terminal.md. Tests: scripts/term_test.js.
//
// Several parts look needless and are not: output is written in batches with
// one write in flight, keys are read before xterm sees them (its onData loses
// keystrokes while it draws a large backlog), a fit is asked for until it took,
// and a resize is never sent from a terminal that was not measured.
const HxoTerm = (() => {
'use strict';

// ---- A repaint does not erase what it pushed off ----
//
// Claude Code redraws its whole visible screen when something in it grows: it
// goes home, erases every row (ESC[2K ESC[1B) and draws the last screenful.
// When that grew by k rows, the k rows at the top are erased without reaching
// the scrollback. This holds a repaint until it is complete, works out k by
// lining its rows up against the screen, and scrolls those rows away first.
// Anything that does not match cleanly passes through untouched.
const HOME = '\x1b[H';
const ERASE_DOWN = '\x1b[2K\x1b[1B';
const ERASE = '\x1b[2K';
const CURSOR_SHOW = '\x1b[?25h';
const MAX_HELD = 256 * 1024;
const REPAINT_HOLD_MS = 150;
const MIN_MATCH = 3;
// Bytes are carried as a string of code units 0 to 255, so the patterns can be
// searched for without decoding (TextDecoder('latin1') is windows-1252, which
// corrupts 0x80 to 0x9F).
function bytesToLatin1(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) {
    s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  }
  return s;
}
function latin1ToBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function normalizeRow(s) {
  return s.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}
// The text of the rows a repaint draws, read from its bytes. Columns are
// approximate (a wide character counts as one), which normalizeRow evens out.
function rowsOfRepaint(text, rows) {
  const grid = [];
  let row = 0;
  let col = 0;
  const put = (ch) => {
    if (row < 0 || row >= rows) return;
    const r = grid[row] ??= [];
    r[col] = ch;
    col++;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\x1b') {
      const n = text[i + 1];
      if (n === '[') {
        let j = i + 2;
        while (j < text.length && /[0-9;?<=>]/.test(text[j]))j++;
        const final = text[j];
        const params = text.slice(i + 2, j).replace(/^[?<=>]/, '').split(';').map((p) => p === '' ? 0 : Number(p));
        const p1 = params[0] || 1;
        switch (final) {
          case 'G':
            col = p1 - 1;
            break;
          case 'C':
            col += p1;
            break;
          case 'D':
            col = Math.max(0, col - p1);
            break;
          case 'A':
            row = Math.max(0, row - p1);
            break;
          case 'B':
            row = Math.min(rows - 1, row + p1);
            break;
          case 'H':
          case 'f':
            row = (params[0] || 1) - 1;
            col = (params[1] || 1) - 1;
            break;
          case 'K':
            if (grid[row]) grid[row].length = Math.min(grid[row].length, col);
            break;
          default:
            break;
        }
        i = j + 1;
        continue;
      }
      if (n === ']') {
        let j = i + 2;
        while (j < text.length && text[j] !== '\x07' && !(text[j] === '\x1b' && text[j + 1] === '\\'))j++;
        i = text[j] === '\x07' ? j + 1 : j + 2;
        continue;
      }
      i += 2;
      continue;
    }
    if (c === '\r') {
      col = 0;
      i++;
      continue;
    }
    if (c === '\n') {
      row = Math.min(rows - 1, row + 1);
      i++;
      continue;
    }
    if (c < ' ') {
      i++;
      continue;
    }
    put(c);
    i++;
  }
  const out = [];
  for (let r = 0; r < rows; r++) {
    const cells = grid[r] ?? [];
    let s = '';
    for (let k = 0; k < cells.length; k++)s += cells[k] ?? ' ';
    out.push(s);
  }
  return out;
}
// How many of the screen's top rows the repaint pushes off, or 0 when it cannot
// tell: the shift where the two line up for longest, ties to the smaller.
function rowsPushedOff(screen, repaint) {
  const old = screen.map(normalizeRow);
  const nw = repaint.map(normalizeRow);
  let best = 0;
  let bestRun = -1;
  for (let s = 0; s < old.length; s++) {
    let run = 0;
    let solid = 0;
    for (let r = 0; r + s < old.length && r < nw.length; r++) {
      if (old[s + r] !== nw[r]) break;
      run++;
      if (nw[r] !== '') solid++;
    }
    if (solid < MIN_MATCH && !(s + run === old.length && solid >= 1 && run >= 2)) continue;
    if (run > bestRun) {
      best = s;
      bestRun = run;
    }
  }
  return bestRun < 0 ? 0 : best;
}
// Where a full-screen erase starts in `text`, and where it ends (-1: not yet).
function findFullErase(text, rows, from = 0) {
  let at = text.indexOf(HOME + ERASE, from);
  while (at >= 0) {
    let j = at + HOME.length;
    let n = 0;
    while (text.startsWith(ERASE_DOWN, j)) {
      j += ERASE_DOWN.length;
      n++;
    }
    if (text.length - j < ERASE_DOWN.length && ERASE_DOWN.startsWith(text.slice(j))) {
      return {
        start: at,
        end: -1
      };
    }
    if (text.startsWith(ERASE, j) && !text.startsWith(ERASE_DOWN, j)) {
      j += ERASE.length;
      n++;
    }
    if (n >= rows - 1 && n >= 4) return {
      start: at,
      end: j
    };
    at = text.indexOf(HOME + ERASE, at + 1);
  }
  return null;
}
function partialTail(text) {
  const head = HOME + ERASE;
  for (let n = Math.min(head.length - 1, text.length); n > 0; n--) {
    if (head.startsWith(text.slice(text.length - n))) return n;
  }
  return 0;
}
// A stream filter. `take` returns what may be written now; anything held comes
// out of a later call, or of `take` with `force` once REPAINT_HOLD_MS has
// passed. Bytes go out in order, never dropped, never repeated. The screen is
// only read when everything returned before has been written.
class RepaintGuard {
  held = '';
  heldSince = 0;
  atRepaint = false;
  holding() {
    return this.held.length > 0;
  }
  heldFor(now) {
    return this.held.length > 0 ? now - this.heldSince : 0;
  }
  take(data, rows, screen, now, force = false) {
    if (this.held.length === 0 && data.length > 0) this.heldSince = now;
    this.held += bytesToLatin1(data);
    let out = '';
    for (;;) {
      if (this.held.length === 0) break;
      if (this.atRepaint) {
        const decided = this.decide(rows, screen, force);
        if (decided === null) break;
        out += decided;
        this.atRepaint = false;
        break;
      }
      const found = findFullErase(this.held, rows);
      if (!found) {
        const keep = force ? 0 : partialTail(this.held);
        out += this.held.slice(0, this.held.length - keep);
        this.held = this.held.slice(this.held.length - keep);
        break;
      }
      if (found.end < 0 && !force) {
        out += this.held.slice(0, found.start);
        this.held = this.held.slice(found.start);
        break;
      }
      if (found.end < 0) {
        out += this.held;
        this.held = '';
        break;
      }
      out += this.held.slice(0, found.start);
      this.held = this.held.slice(found.start);
      this.atRepaint = true;
      if (out.length > 0) break;
    }
    if (this.held.length > 0 && out.length > 0) this.heldSince = now;
    return latin1ToBytes(out);
  }
  decide(rows, screen, force) {
    const found = findFullErase(this.held, rows);
    if (found && found.end < 0 && !force) return null;
    if (!found || found.end < 0) {
      const all = this.held;
      this.held = '';
      return all;
    }
    const show = this.held.indexOf(CURSOR_SHOW, found.end);
    if (show < 0 && !force && this.held.length < MAX_HELD) return null;
    const frameEnd = show < 0 ? this.held.length : show + CURSOR_SHOW.length;
    const frame = this.held.slice(0, frameEnd);
    this.held = this.held.slice(frameEnd);
    const current = screen();
    if (!current || current.length !== rows) return frame;
    const drawn = rowsOfRepaint(decodeUtf8(frame.slice(found.end)), rows);
    const k = rowsPushedOff(current, drawn);
    if (k <= 0 || k >= rows) return frame;
    // From the bottom row, k line feeds scroll the top k rows into the
    // scrollback. The repaint's own ESC[H puts the cursor back.
    return `\x1b[${rows};1H` + '\n'.repeat(k) + frame;
  }
}
function decodeUtf8(latin) {
  return new TextDecoder().decode(latin1ToBytes(latin));
}

// ---- Keeping the reading position across a resize ----
//
// xterm remembers the window as a line number, and a resize rewraps the lines
// around it; nor does it move its scrollbar (xtermjs/xterm.js#6172). So the
// place is kept as a count of logical lines back from the cursor, which a
// rewrap does not change, and the scrollbar is set with it.
function endOfText(buffer) {
  return Math.min(buffer.baseY + buffer.cursorY, buffer.length);
}
function readAnchor(term) {
  const buffer = term.buffer.active;
  const anchor = {
    atBottom: buffer.viewportY >= buffer.baseY,
    logicalsFromEnd: 0
  };
  if (anchor.atBottom) return anchor;
  let top = buffer.viewportY;
  while (top > 0 && buffer.getLine(top)?.isWrapped)top--;
  let logicals = 0;
  for (let y = top; y < endOfText(buffer); y++) {
    if (!buffer.getLine(y)?.isWrapped) logicals++;
  }
  anchor.logicalsFromEnd = logicals;
  return anchor;
}
function applyAnchor(term, anchor) {
  const buffer = term.buffer.active;
  if (anchor.atBottom) {
    putWindowOn(term, buffer.baseY);
    return buffer.baseY;
  }
  let logicals = 0;
  let line = 0;
  for (let y = endOfText(buffer) - 1; y >= 0; y--) {
    if (buffer.getLine(y)?.isWrapped) continue;
    logicals++;
    if (logicals === anchor.logicalsFromEnd) {
      line = y;
      break;
    }
  }
  const landed = Math.min(line, buffer.baseY);
  putWindowOn(term, landed);
  return landed;
}
function internalViewport(term) {
  return term._core?._viewport ?? null;
}
function putWindowOn(term, line) {
  const viewport = internalViewport(term);
  if (!viewport) {
    term.scrollToTop();
    term.scrollToLine(line);
    return;
  }
  viewport.scrollToLine(line > 0 ? line - 1 : line + 1, true);
  viewport.scrollToLine(line, true);
}

// ---- Copying text without the terminal's shape ----
//
// Undoes what a program did to fit text in the window: line breaks inside
// sentences, a shared indent, a box's edges, a prompt marker. It is a guess
// (a wrap and a line break look the same on screen), so it is its own menu item.
// A narrower selection has a longest line, not a wrap column.
const MIN_WRAP_WIDTH = 40;
// The largest gap at the end of a line that can still be a wrap.
const MAX_WRAP_GAP = 20;
const GUTTER = /^[│┃║]\s?/;
const EDGE = /\s*[│┃║]$/;
// What starts something new (a bullet, a heading, a prompt, a log record), so
// it is never joined to the line above.
const BLOCK_START = new RegExp('^(?:' + '[-*+\u2022\u25cf\u25cb\u25e6\u2023\u25aa\u23fa\u203a\u00bb>]\\s' + '|\\d{1,3}[.)]\\s' + '|#{1,6}\\s' + '|```' + '|[\u2500-\u257f]' + '|[$%#]\\s' + '|\\d{4}-\\d{2}-\\d{2}' + '|\\d{1,2}:\\d{2}:\\d{2}' + '|[A-Z][a-z]{2}\\s+\\d{1,2}\\s+\\d{1,2}:\\d{2}' + '|\\[' + '|(?:TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|CRIT|FATAL)\\s' + '|\\S+:\\d+:' + ')');
// A wrap falls inside a sentence; a line ending in a brace, a semicolon or an
// operator was ended by whoever wrote it.
const WRAPPABLE_END = /[\p{L}\p{N}.,:!?'"`\u2019\u201d)\]%]$/u;
const PROMPT_MARKER = /^[$!] (?=\S)/;
function firstWord(line) {
  const match = /^\s*(\S+)/.exec(line);
  return match ? match[1] : '';
}
function stripGutter(lines) {
  const content = lines.filter((line) => line !== '');
  if (content.length < 2) return lines;
  let out = lines;
  if (content.every((line) => GUTTER.test(line))) {
    out = out.map((line) => line.replace(GUTTER, ''));
  }
  const remaining = out.filter((line) => line !== '');
  if (remaining.length >= 2 && remaining.every((line) => EDGE.test(line))) {
    out = out.map((line) => line.replace(EDGE, ''));
  }
  return out;
}
function dedent(lines) {
  let common = Infinity;
  for (const line of lines) {
    if (line === '') continue;
    const indent = line.length - line.trimStart().length;
    if (indent < common) common = indent;
  }
  if (!Number.isFinite(common) || common === 0) return lines;
  return lines.map((line) => line === '' ? line : line.slice(common));
}
function cleanCopy(selection, columns = 0) {
  if (selection === '') return '';
  return unwrap(selection, columns).split('\n').map((line) => line.replace(PROMPT_MARKER, '')).join('\n');
}
function unwrap(selection, columns) {
  const trimmed = selection.split('\n').map((line) => line.replace(/[\s\u00a0]+$/, ''));
  const lines = dedent(stripGutter(trimmed));
  const wrapWidth = lines.reduce((widest, line) => Math.max(widest, line.length), 0);
  const nearFull = lines.filter((line) => line.length >= wrapWidth - MAX_WRAP_GAP).length;
  const rowWidth = trimmed.reduce((widest, line) => Math.max(widest, line.length), 0);
  const atEdge = columns > 0 && rowWidth >= columns - Math.min(MAX_WRAP_GAP, Math.floor(columns / 4));
  if (nearFull < 2 && !atEdge) return lines.join('\n');
  if (wrapWidth < MIN_WRAP_WIDTH && !atEdge) return lines.join('\n');
  const out = [];
  let lastWidth = 0;
  for (const line of lines) {
    if (out.length === 0 || line === '' || out[out.length - 1] === '') {
      out.push(line);
      lastWidth = line.length;
      continue;
    }
    // Would this line's first word have fitted on the last one? If not, the
    // break is where the text ran out of window.
    const gap = wrapWidth - lastWidth;
    const word = firstWord(line);
    const wrapped = gap <= Math.max(MAX_WRAP_GAP, word.length) && gap < word.length + 1 && WRAPPABLE_END.test(out[out.length - 1]) && !BLOCK_START.test(line.trimStart());
    if (wrapped) {
      out[out.length - 1] += ' ' + line.trimStart();
    } else {
      out.push(line);
    }
    lastWidth = line.length;
  }
  return out.join('\n');
}

// ---- Keys ----

const ESC = '\x1b';
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

// xterm answers a program's questions (device attributes, cursor position)
// itself. Every viewer would answer, late, and into whatever runs by then, so
// the answers are dropped.
function isTerminalStatusResponse(data) {
  return /^\x1b\[[0-9;?>-]*[cR]$/.test(data);
}

// The bytes for a keydown, or null to leave the key to xterm (chords with Alt,
// arrows with a modifier, function keys, input methods) or to the browser.
// appCursor: the program asked for application cursor keys (DECCKM), which it
// then matches Home, End and the arrows by.
function keyEventSequence(e, appCursor) {
  if (e.isComposing || e.metaKey || e.altKey) return null;
  if (e.ctrlKey) {
    if (e.key.length !== 1 || e.shiftKey) return null;
    const code = e.key.toUpperCase().charCodeAt(0);
    return code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : null;
  }
  if (e.key.length === 1) return e.key;
  if (e.key === 'Tab') return e.shiftKey ? `${ESC}[Z` : '\t';
  if (e.key === 'Enter') return '\r';
  if (e.key === 'Backspace') return '\x7f';
  if (e.shiftKey) return null;
  const csi = appCursor ? `${ESC}O` : `${ESC}[`;
  switch (e.key) {
    case 'Escape': return ESC;
    case 'ArrowUp': return `${csi}A`;
    case 'ArrowDown': return `${csi}B`;
    case 'ArrowRight': return `${csi}C`;
    case 'ArrowLeft': return `${csi}D`;
    case 'Home': return `${csi}H`;
    case 'End': return `${csi}F`;
    case 'Delete': return `${ESC}[3~`;
    case 'PageUp': return `${ESC}[5~`;
    case 'PageDown': return `${ESC}[6~`;
    default: return null;
  }
}

// `text` typed with Ctrl held for its first character.
function withCtrl(text) {
  if (!text) return text;
  const arrow = /^\x1b[[O]([A-D])$/.exec(text);
  if (arrow) return `${ESC}[1;5${arrow[1]}`;
  const first = text[0] === ' ' ? '\0' : keyEventSequence({ key: text[0], ctrlKey: true }, false);
  return (first === null ? text[0] : first) + text.slice(1);
}

// What a key means to the page rather than to the program: Cmd on a Mac,
// Ctrl+Shift elsewhere (where Ctrl alone is the program's).
function commandFor(e, mac = isMac) {
  const k = e.key.toLowerCase();
  const app = mac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  if (app) {
    if (k === 'f') return 'find';
    if (k === 'arrowdown') return 'follow';
    if (!mac && k === 'c') return 'copy';
    if (!mac && k === 'v') return 'paste';
    return null;
  }
  // Ctrl+C copies when text is selected, and interrupts otherwise; Ctrl+V is
  // the browser's paste. On a Mac both are the program's.
  if (!mac && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
    if (k === 'c') return 'copy-or-interrupt';
    if (k === 'v') return 'native';
  }
  return null;
}

// ---- The connection ----

const MAX_QUEUED_SENDS = 200;
const MAX_INPUT_BYTES = 64 * 1024;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 8000;

// A terminal's output and input. It resumes after the last frame drawn, so a
// dropped connection neither repeats nor loses output. A WebSocket that never
// opens (a computer or proxy that has none) is replaced by the event stream
// and POSTs.
//
// on: { data(bytes), gap(), live(), exit(code), gone(), state(text) }
// env: { WebSocket, EventSource, setTimeout, clearTimeout } for the tests.
class Connection {
  constructor({ wsUrl, streamUrl, post, on, env = globalThis }) {
    Object.assign(this, { wsUrl, streamUrl, post, on, env });
    this.seq = 0;
    this.opened = false;
    this.ended = false;
    this.ws = null;
    this.es = null;
    this.queue = [];
    this.retry = RETRY_MIN_MS;
    this.timer = null;
    this.size = null;
    this.connect();
  }

  connect() {
    if (this.ended) return;
    this.env.clearTimeout(this.timer);
    this.timer = null;
    const ws = new this.env.WebSocket(this.wsUrl(this.seq));
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.opened = true;
      this.retry = RETRY_MIN_MS;
      this.on.state('running');
      if (this.size) ws.send(JSON.stringify(this.size));
      const queued = this.queue;
      this.queue = [];
      for (const b of queued) ws.send(b);
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data !== 'string') { this.frame(new Uint8Array(e.data)); return; }
      let m = null;
      try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.type === 'gap') this.on.gap();
      else if (m.type === 'live') this.on.live();
      else if (m.type === 'exit') this.finish(() => this.on.exit(m.code || 0));
      else if (m.type === 'gone') this.finish(() => this.on.gone());
    };
    ws.onclose = () => {
      if (ws !== this.ws || this.ended) return;
      this.ws = null;
      if (!this.opened) { this.stream(); return; }
      this.on.state('reconnecting');
      this.timer = this.env.setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, RETRY_MAX_MS);
    };
  }

  frame(b) {
    if (b.byteLength < 8) return;
    const seq = Number(new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, false));
    this.seq = seq;
    this.on.data(b.subarray(8));
  }

  // The event stream resumes on its own: the server numbers its events and the
  // browser sends the last number back.
  stream() {
    const es = new this.env.EventSource(this.streamUrl(this.seq));
    this.es = es;
    es.onopen = () => {
      this.on.state('running');
      if (this.size) this.post('resize', this.size);
      const queued = this.queue;
      this.queue = [];
      for (const b of queued) this.post('input', b);
      this.env.setTimeout(() => { if (!this.ended) this.on.live(); }, 500);
    };
    es.onerror = () => {
      if (this.ended) return;
      // CLOSED: refused (the terminal is gone); otherwise it tries again.
      if (es.readyState === 2) this.finish(() => this.on.gone());
      else this.on.state('reconnecting');
    };
    es.addEventListener('data', (e) => {
      if (this.ended) return;
      const m = JSON.parse(e.data);
      const bin = atob(m.b64);
      const b = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
      this.seq = m.seq;
      this.on.data(b);
    });
    es.addEventListener('gap', () => this.on.gap());
    es.addEventListener('exit', (e) => {
      let code = 0;
      try { code = JSON.parse(e.data).code || 0; } catch (_) {}
      this.finish(() => this.on.exit(code));
    });
  }

  finish(then) {
    if (this.ended) return;
    this.close();
    then();
  }

  // Typing while the first connection is being made waits for it; typing into
  // a lost one is dropped, so it does not arrive later in another place.
  send(bytes) {
    if (this.ended || !bytes.length) return;
    for (let i = 0; i < bytes.length; i += MAX_INPUT_BYTES) {
      const b = bytes.slice(i, i + MAX_INPUT_BYTES);
      if (this.es) this.post('input', b);
      else if (this.ws && this.ws.readyState === 1) this.ws.send(b);
      else if (this.ws && this.ws.readyState === 0) {
        this.queue.push(b);
        if (this.queue.length > MAX_QUEUED_SENDS) this.queue.shift();
      }
    }
  }

  resize(cols, rows, again = false) {
    if (!again && this.size && this.size.cols === cols && this.size.rows === rows) return;
    this.size = { type: 'resize', cols, rows };
    if (this.ended) return;
    if (this.es) this.post('resize', this.size);
    else if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(this.size));
  }

  // The page was put to sleep: a phone may have dropped the socket without a
  // word, so a new one goes on from the last frame.
  renew() {
    if (this.ended || !this.ws || !this.opened) return;
    const ws = this.ws;
    this.ws = null;
    ws.close();
    this.connect();
  }

  // The page is back (shown again, online): do not wait out the delay.
  wake() {
    if (this.timer === null || this.ended) return;
    this.retry = RETRY_MIN_MS;
    this.connect();
  }

  close() {
    this.ended = true;
    this.env.clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      // Closing one that is still connecting logs an error in the console.
      if (ws.readyState === 0) ws.onopen = () => ws.close();
      else ws.close();
    }
    if (this.es) this.es.close();
    this.es = null;
  }
}

// ---- Output, in batches ----

// The largest slice given to xterm at once: a longer one blocks the page long
// enough to lose keystrokes.
const MAX_WRITE_BYTES = 64 * 1024;
// A window that draws no frames (covered, hidden) still has to keep up.
const FLUSH_BACKSTOP_MS = 100;
// Output this long after the last write is not part of a burst.
const QUIET_MS = 16;
// Nothing is written while a write is in flight, so one that never reports
// back would stop the output for good.
const WRITE_SETTLE_TIMEOUT_MS = 2000;

class Output {
  constructor(term, onIdle) {
    this.term = term;
    this.onIdle = onIdle;
    this.chunks = [];
    this.bytes = 0;
    this.raf = 0;
    this.timer = 0;
    this.hold = 0;
    this.writing = false;
    this.closed = false;
    this.flushed = 0;
    this.guard = new RepaintGuard();
  }

  push(data) {
    this.chunks.push(data);
    this.bytes += data.byteLength;
    // The first output after a pause (a key's echo) is written now: xterm draws
    // on the next frame, and waiting for one here would show it a frame late.
    const idle = !this.raf && !this.timer && performance.now() - this.flushed > QUIET_MS;
    if ((idle || this.bytes >= MAX_WRITE_BYTES) && !this.writing) { this.flush(); return; }
    this.schedule();
  }

  schedule() {
    if (this.raf || this.timer || this.closed) return;
    const run = () => { this.unschedule(); this.flush(); };
    this.raf = requestAnimationFrame(run);
    this.timer = setTimeout(run, FLUSH_BACKSTOP_MS);
  }

  unschedule() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.raf = 0;
    this.timer = 0;
  }

  // The rows on screen, or null on the alternate screen, where the guard stays out.
  screen() {
    const b = this.term.buffer.active;
    if (b.type !== 'normal') return null;
    const rows = [];
    for (let y = b.baseY; y < b.baseY + this.term.rows; y++) rows.push(b.getLine(y)?.translateToString(true) ?? '');
    return rows;
  }

  take() {
    const parts = [];
    let n = 0;
    while (this.chunks.length && n < MAX_WRITE_BYTES) {
      const c = this.chunks[0];
      const room = MAX_WRITE_BYTES - n;
      if (c.byteLength <= room) { parts.push(c); n += c.byteLength; this.chunks.shift(); continue; }
      parts.push(c.subarray(0, room));
      this.chunks[0] = c.subarray(room);
      n += room;
    }
    this.bytes -= n;
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.byteLength; }
    return out;
  }

  flush() {
    if (this.closed || this.writing) return;
    if (!this.chunks.length && !this.guard.holding()) { this.onIdle(); return; }
    this.unschedule();
    const now = performance.now();
    this.flushed = now;
    const data = this.guard.take(this.take(), this.term.rows, () => this.screen(), now, this.guard.heldFor(now) >= REPAINT_HOLD_MS);
    if (!data.byteLength) {
      if (this.guard.holding() && !this.hold) {
        this.hold = setTimeout(() => { this.hold = 0; this.flush(); }, REPAINT_HOLD_MS);
      }
      if (this.chunks.length) this.schedule();
      return;
    }
    this.writing = true;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(late);
      this.writing = false;
      if (this.chunks.length || this.guard.holding()) this.schedule();
      else this.onIdle();
    };
    const late = setTimeout(settle, WRITE_SETTLE_TIMEOUT_MS);
    try { this.term.write(data, settle); } catch (_) { settle(); }
  }

  close() {
    this.closed = true;
    this.unschedule();
    clearTimeout(this.hold);
  }
}

// ---- Touch ----

const LONG_PRESS_MS = 450;
const TAP_SLOP_PX = 10;
// A flick goes on scrolling, and loses this much of its speed each 16 ms.
const FLICK_DECAY = 0.95;
const FLICK_MIN = 0.02; // px a ms
const LINK = /https?:\/\/[^\s"'<>`\u2500-\u257f]+/gi;

// The link in `text` that covers position `at`, or null. Closing punctuation
// belongs to the sentence, a closing bracket only if the link opened one.
function linkAt(text, at) {
  for (const m of text.matchAll(LINK)) {
    let url = m[0].replace(/[.,;:!?]+$/, '');
    while (/[)\]}]$/.test(url)) {
      const close = url[url.length - 1];
      const openers = { ')': '(', ']': '[', '}': '{' };
      if (url.split(openers[close]).length >= url.split(close).length) break;
      url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
    }
    if (at >= m.index && at < m.index + url.length) return url;
  }
  return null;
}

// The run of non-blank characters around column `at`: [start, length].
function wordAt(row, at) {
  if (at >= row.length || /\s/.test(row[at])) return [at, 1];
  let a = at;
  let b = at;
  while (a > 0 && !/\s/.test(row[a - 1])) a--;
  while (b + 1 < row.length && !/\s/.test(row[b + 1])) b++;
  return [a, b - a + 1];
}

// xterm.js neither scrolls well by touch nor selects by it, so this does: a
// drag scrolls, a long press selects a word and a drag from there or of a
// handle changes the selection, a tap opens a link or brings the keyboard. A
// program that asked for the mouse, or that has the alternate screen, gets a
// drag as a wheel and a tap as a click.
function touchControls({ term, pane, surface, listen, copy, focus, cleanups }) {
  const screen = surface.querySelector('.xterm-screen');
  const buffer = () => term.buffer.active;
  const box = () => screen.getBoundingClientRect();
  const cellH = () => box().height / term.rows || 17;
  const cellAt = (x, y) => {
    const b = box();
    const col = Math.floor((x - b.left) / (b.width / term.cols));
    const row = Math.floor((y - b.top) / cellH());
    return { col: Math.max(0, Math.min(term.cols - 1, col)), row: Math.max(0, Math.min(term.rows - 1, row)) + buffer().viewportY };
  };
  const mouse = (type, Kind, x, y, more = {}) => screen.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, ...more }));

  // One character a cell, so that a column is a place in the text.
  const rowText = (y) => {
    const line = buffer().getLine(y);
    if (!line) return '';
    let out = '';
    for (let x = 0; x < term.cols; x++) {
      const c = line.getCell(x);
      const ch = c ? c.getChars() : '';
      out += ch.length === 1 ? ch : ch ? '\u25a1' : c && c.getWidth() === 0 ? '\u25a1' : ' ';
    }
    return out;
  };
  const linkUnder = ({ col, row }) => {
    let top = row;
    while (top > 0 && buffer().getLine(top)?.isWrapped) top--;
    let text = '';
    for (let y = top; y === top || buffer().getLine(y)?.isWrapped; y++) text += rowText(y);
    return linkAt(text, (row - top) * term.cols + col);
  };

  // ---- scrolling ----
  let left = 0; // px not yet scrolled: less than a row
  let flick = 0;
  const scrollBy = (px, x, y) => {
    left += px;
    const h = cellH();
    const rows = Math.trunc(left / h);
    if (!rows) return;
    left -= rows * h;
    if (buffer().type === 'normal' && term.modes.mouseTrackingMode === 'none') { term.scrollLines(rows); return; }
    for (let i = 0; i < Math.abs(rows); i++) mouse('wheel', WheelEvent, x, y, { deltaY: Math.sign(rows), deltaMode: 1 });
  };
  const stopFlick = () => { cancelAnimationFrame(flick); flick = 0; };
  const startFlick = (v, x, y) => {
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(64, now - last);
      last = now;
      scrollBy(v * dt, x, y);
      v *= FLICK_DECAY ** (dt / 16);
      flick = Math.abs(v) > FLICK_MIN ? requestAnimationFrame(step) : 0;
    };
    flick = requestAnimationFrame(step);
  };
  cleanups.push(stopFlick);

  // ---- selecting ----
  // The first and last cell of the selection, both in it.
  let sel = null;
  const start = make('div', 'xt-handle start');
  const end = make('div', 'xt-handle end');
  const tools = make('div', 'xt-seltools');
  const tool = (label, f) => {
    const b = make('button', '', label);
    b.onclick = () => f(b);
    tools.appendChild(b);
  };
  const clear = () => { sel = null; term.clearSelection(); place(); };
  const copied = (text) => { copy(text); clear(); };
  tool('Copy', () => copied(term.getSelection()));
  tool('Copy clean', () => copied(cleanCopy(term.getSelection(), term.cols)));
  tool('All', () => { sel = { a: { col: 0, row: 0 }, b: { col: term.cols - 1, row: buffer().length - 1 } }; apply(); });
  tool('Cancel', clear);
  for (const n of [start, end, tools]) { n.hidden = true; pane.appendChild(n); }
  const before = (p, q) => p.row < q.row || (p.row === q.row && p.col <= q.col);
  const place = () => {
    // The program redrew what was selected, and xterm let go of it.
    if (sel && !term.hasSelection()) sel = null;
    if (!sel) { start.hidden = end.hidden = tools.hidden = true; return; }
    const b = box();
    const p = pane.getBoundingClientRect();
    const [w, h] = [b.width / term.cols, cellH()];
    const put = (n, cell, right) => {
      const y = cell.row - buffer().viewportY;
      n.hidden = y < 0 || y >= term.rows;
      n.style.left = `${b.left - p.left + (cell.col + right) * w}px`;
      n.style.top = `${b.top - p.top + (y + 1) * h}px`;
    };
    put(start, sel.a, 0);
    put(end, sel.b, 1);
    tools.hidden = false;
    // Out of the way of what is selected.
    tools.classList.toggle('low', sel.a.row - buffer().viewportY < 3);
  };
  const apply = () => {
    term.select(sel.a.col, sel.a.row, (sel.b.row - sel.a.row) * term.cols + sel.b.col - sel.a.col + 1);
    place();
  };
  const selectWord = (cell) => {
    const [col, n] = wordAt(rowText(cell.row), cell.col);
    sel = { a: { col, row: cell.row }, b: { col: col + n - 1, row: cell.row } };
    apply();
  };
  // Moves one end; past the other, they change places.
  const extend = (fixed, cell) => {
    sel = before(fixed, cell) ? { a: fixed, b: cell } : { a: cell, b: fixed };
    apply();
  };
  term.onRender(place);
  term.onScroll(place);

  // ---- the finger ----
  let g = null; // { mode: 'wait'|'scroll'|'select', x, y, ... }
  let press = 0;
  let edge = 0;
  const stopEdge = () => { clearInterval(edge); edge = 0; };
  const drag = () => extend(g.fixed, cellAt(g.x, g.y - (g.lift || 0)));
  // Held at the top or bottom edge, a selection goes on past it.
  const edges = () => {
    const b = box();
    const dir = g.y - (g.lift || 0) < b.top + 8 ? -1 : g.y - (g.lift || 0) > b.bottom - 8 ? 1 : 0;
    if (!dir) { stopEdge(); return; }
    if (!edge) edge = setInterval(() => { if (g && g.mode === 'select') { term.scrollLines(dir); drag(); } }, 60);
  };
  const cancel = () => { clearTimeout(press); stopEdge(); g = null; };
  cleanups.push(cancel);

  listen(pane, 'touchstart', (e) => {
    if (e.target.closest('.xt-seltools, .xt-follow, .xt-find')) return;
    const moving = flick !== 0;
    stopFlick();
    cancel();
    if (e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    g = { mode: 'wait', x, y, x0: x, y0: y, moving, points: [{ y, t: e.timeStamp }] };
    left = 0;
    const handle = e.target.closest('.xt-handle');
    if (handle && sel) {
      e.preventDefault();
      // The finger is on the handle, below the row it moves.
      const lift = handle.getBoundingClientRect().height / 2 + cellH() / 2;
      Object.assign(g, { mode: 'select', lift, fixed: handle === start ? sel.b : sel.a });
      return;
    }
    press = setTimeout(() => {
      const cell = cellAt(x, y);
      selectWord(cell);
      if (navigator.vibrate) navigator.vibrate(10);
      const word = sel;
      Object.assign(g, { mode: 'select', word, fixed: word.a });
    }, LONG_PRESS_MS);
  }, { passive: false });
  listen(pane, 'touchmove', (e) => {
    if (!g) return;
    e.preventDefault(); // the page stays where it is
    const { clientX: x, clientY: y } = e.touches[0];
    const dy = g.y - y;
    g.x = x;
    g.y = y;
    if (g.mode === 'wait') {
      if (Math.hypot(x - g.x0, y - g.y0) < TAP_SLOP_PX) return;
      clearTimeout(press);
      g.mode = 'scroll';
      scrollBy(g.y0 - y, x, y);
    } else if (g.mode === 'scroll') scrollBy(dy, x, y);
    else {
      if (g.word) {
        // From a long press, the word stays selected whichever way it goes.
        const cell = cellAt(x, y);
        if (before(g.word.a, cell) && before(cell, g.word.b)) { sel = g.word; apply(); return; }
        g.fixed = before(cell, g.word.a) ? g.word.b : g.word.a;
      }
      drag();
      edges();
    }
    g.points.push({ y, t: e.timeStamp });
    if (g.points.length > 6) g.points.shift();
  }, { passive: false });
  listen(pane, 'touchend', (e) => {
    if (!g) return;
    e.preventDefault(); // no mouse events after it: xterm would take the focus
    const was = g;
    cancel();
    if (was.mode === 'scroll') {
      const p = was.points.filter((q) => e.timeStamp - q.t < 100);
      if (p.length > 1) startFlick((p[0].y - p[p.length - 1].y) / Math.max(1, p[p.length - 1].t - p[0].t), was.x, was.y);
      return;
    }
    if (was.mode !== 'wait' || was.moving) return;
    if (sel) { clear(); return; }
    const url = linkUnder(cellAt(was.x, was.y));
    if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
    if (term.modes.mouseTrackingMode !== 'none') {
      mouse('mousedown', MouseEvent, was.x, was.y, { button: 0, buttons: 1, detail: 1 });
      mouse('mouseup', MouseEvent, was.x, was.y, { button: 0, detail: 1 });
    }
    focus();
  }, { passive: false });
  listen(pane, 'touchcancel', cancel);
  return { clear, copyAll: () => (term.hasSelection() ? term.getSelection() : visibleText(term)) };
}

// The rows on screen as text, wrapped ones joined.
function visibleText(term) {
  const b = term.buffer.active;
  let out = '';
  for (let y = b.viewportY; y < b.viewportY + term.rows; y++) {
    const line = b.getLine(y);
    if (!line) break;
    const wraps = !!b.getLine(y + 1)?.isWrapped;
    out += line.translateToString(!wraps) + (wraps ? '' : '\n');
  }
  return out.replace(/\n+$/, '');
}

// Typing on a phone: a text box of the page's own, since xterm's loses what
// input methods and autocorrection do. It always holds one space, so that
// Backspace has something to delete and is heard.
// `now()`: true when a character is wanted at once, not when a word is done.
function typeFrom(input, { listen, send, paste, key, now }) {
  const HELD = ' ';
  const reset = () => {
    input.value = HELD;
    try { input.setSelectionRange(HELD.length, HELD.length); } catch (_) { /* not shown */ }
  };
  const typed = () => {
    const v = input.value.startsWith(HELD) ? input.value.slice(HELD.length) : input.value;
    if (v) send(v.replace(/\r?\n/g, '\r'));
    reset();
  };
  let composing = false;
  listen(input, 'compositionstart', () => { composing = true; });
  listen(input, 'compositionend', () => { composing = false; typed(); });
  listen(input, 'keydown', (e) => { if (!e.isComposing && e.keyCode !== 229 && key(e)) reset(); });
  listen(input, 'beforeinput', (e) => {
    if (composing) return;
    const bytes = { deleteContentBackward: '\x7f', insertLineBreak: '\r', insertParagraph: '\r' }[e.inputType];
    if (!bytes) return;
    e.preventDefault();
    send(bytes);
    reset();
  });
  listen(input, 'input', () => {
    if (composing && !now()) return;
    if (input.value === '') { send('\x7f'); reset(); } else typed();
  });
  listen(input, 'paste', (e) => {
    const text = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!text) return;
    e.preventDefault();
    paste(text);
    reset();
  });
  reset();
  return () => { reset(); input.focus({ preventScroll: true }); };
}

// ---- The terminal ----

// CAN first: the lost bytes may have been part of an escape sequence, and it
// abandons one without touching the screen.
const GAP_NOTICE = '\x18\r\n\x1b[0m\x1b[2m[some output was skipped]\x1b[0m\r\n';
// A fit does nothing, silently, before the renderer has measured a cell or
// while its box has no size, so it is asked for until it took.
const FIT_RETRY_MS = 16;
const FIT_ATTEMPTS = 20;
// A phone hidden this long may have lost its connection without being told.
const SLEEP_MS = 10000;

const THEME = {
  background: '#0d1017', foreground: '#e6edf3', cursor: '#e6edf3', cursorAccent: '#0d1017',
  // Selected text in one colour: its own can be the selection's.
  selectionBackground: '#264f78', selectionForeground: '#f0f6fc',
  black: '#0d1017', red: '#f85149', green: '#3fb950', yellow: '#d29922',
  blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
  brightBlack: '#6e7681', brightRed: '#ff7b72', brightGreen: '#56d364', brightYellow: '#e3b341',
  brightBlue: '#79c0ff', brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
};
const SEARCH_COLORS = {
  matchBackground: '#585b70', matchBorder: '#585b70', matchOverviewRuler: '#585b70',
  activeMatchBackground: '#f9e2af', activeMatchBorder: '#f9e2af', activeMatchColorOverviewRuler: '#f9e2af',
};

function make(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  if (tag === 'button') n.type = 'button';
  return n;
}

// Opens a terminal in `host` (an empty, sized element).
//   wsUrl(seq), streamUrl(seq), post(what, body): how it is reached (Connection)
//   copy(text): puts text on the clipboard
//   onState(text), onExit(code), onGone(), onSize(cols, rows)
//   input: on a touch screen, the text box the keyboard types in
//   onCtrl(on): whether the key bar's Ctrl waits for the next key
// Returns { focus(), wake(), dispose(), term, and for the key bar:
// key(name), ctrl(), paste(), copyText() }.
function open(host, opts) {
  const pane = make('div', 'xt-pane');
  const surface = make('div', 'xt-surface');
  pane.appendChild(surface);
  host.appendChild(pane);

  const term = new Terminal({
    cursorBlink: true,
    scrollback: 10000,
    allowProposedApi: true, // the search add-on's highlights
    theme: THEME,
    // Only scrolling to the bottom, or asking for it, follows the output again.
    scrollOnUserInput: false,
    fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", Menlo, Consolas, "Courier New", monospace',
    fontSize: opts.input ? 13 : 14,
  });
  const fitter = new FitAddon.FitAddon();
  const search = new SearchAddon.SearchAddon();
  term.loadAddon(fitter);
  term.loadAddon(search);

  const encoder = new TextEncoder();
  const cleanups = [];
  const listen = (target, type, f, o) => {
    target.addEventListener(type, f, o);
    cleanups.push(() => target.removeEventListener(type, f, o));
  };
  let disposed = false;

  // Links, printed (web-links) or marked up (OSC 8), open with Cmd or Ctrl
  // held: a plain click on a terminal selects.
  let hovered = null;
  const held = (e) => (isMac ? e.metaKey : e.ctrlKey);
  const link = {
    activate: (e, uri) => { if (held(e) && /^https?:\/\//i.test(uri)) window.open(uri, '_blank', 'noopener,noreferrer'); },
    hover: (_e, uri) => { hovered = uri; },
    leave: () => { hovered = null; },
  };
  term.options.linkHandler = link;
  term.loadAddon(new WebLinksAddon.WebLinksAddon(link.activate, { hover: link.hover, leave: link.leave }));

  term.open(surface);
  try {
    const gl = new WebglAddon.WebglAddon();
    gl.onContextLoss(() => gl.dispose()); // xterm draws with the DOM again
    term.loadAddon(gl);
  } catch (_) { /* no WebGL: drawn with the DOM */ }
  // xterm's own text box would bring the keyboard, and lose what it types.
  let focusTouch = null;
  const focus = () => { if (focusTouch) focusTouch(); else term.focus(); };
  if (opts.input) {
    term.textarea.disabled = true;
    pane.classList.add('touch');
    // It never has the focus, before which xterm draws no cursor (and has no
    // option for that in 6.0.0).
    term._core.coreService.isCursorInitialized = true;
    term.options.cursorInactiveStyle = 'block';
  }

  // ---- output and input ----

  // Replayed output asks its old questions again; whatever xterm says before
  // the replay is drawn is not the person's typing.
  let replayed = false;
  let quiet = true;
  const output = new Output(term, () => { if (replayed) quiet = false; });
  const conn = new Connection({
    wsUrl: opts.wsUrl,
    streamUrl: opts.streamUrl,
    post: opts.post,
    on: {
      data: (b) => output.push(b),
      gap: () => output.push(encoder.encode(GAP_NOTICE)),
      live: () => { replayed = true; output.schedule(); },
      state: (s) => opts.onState(s),
      exit: (code) => { term.options.cursorBlink = false; opts.onExit(code); },
      gone: () => opts.onGone(),
    },
  });
  cleanups.push(() => { conn.close(); output.close(); });
  term.onData((d) => {
    if (quiet || isTerminalStatusResponse(d)) return;
    conn.send(encoder.encode(d));
  });
  term.onBinary((d) => { if (!quiet) conn.send(latin1ToBytes(d)); });

  // ---- size ----

  let fitTimer = 0;
  let placed = null;
  const settled = () => {
    if (!surface.clientWidth || !surface.clientHeight) return false;
    const want = fitter.proposeDimensions();
    return !!want && want.cols === term.cols && want.rows === term.rows;
  };
  const fitKeepingPlace = () => {
    if (!surface.clientWidth || !surface.clientHeight) return;
    // The place aimed at before counts while nothing has scrolled since: a
    // window clamped to the bottom is not one that follows the output.
    const anchor = placed && term.buffer.active.viewportY === placed.line ? placed.anchor : readAnchor(term);
    const { cols, rows } = term;
    fitter.fit();
    if (term.cols === cols && term.rows === rows) return;
    placed = { anchor, line: applyAnchor(term, anchor) };
  };
  const fit = (again = false) => {
    clearTimeout(fitTimer);
    let tries = 0;
    const attempt = () => {
      if (disposed) return;
      if (!settled()) fitKeepingPlace();
      if (settled()) {
        conn.resize(term.cols, term.rows, again);
        opts.onSize(term.cols, term.rows);
        return;
      }
      if (++tries < FIT_ATTEMPTS) fitTimer = setTimeout(attempt, FIT_RETRY_MS);
    };
    attempt();
  };
  let resizeTimer = 0;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => fit(), 100);
  });
  ro.observe(surface);
  cleanups.push(() => { ro.disconnect(); clearTimeout(resizeTimer); clearTimeout(fitTimer); });
  fit();
  // Another browser may have given the program its own size since.
  listen(window, 'focus', () => fit(true));
  listen(window, 'online', () => conn.wake());
  let hiddenAt = 0;
  listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return; }
    if (opts.input && Date.now() - hiddenAt > SLEEP_MS) conn.renew();
    conn.wake();
  });

  // ---- following the output ----

  const follow = make('button', 'xt-follow');
  follow.title = 'Follow the output again';
  follow.hidden = true;
  pane.appendChild(follow);
  const countBehind = () => {
    const b = term.buffer.active;
    const n = Math.max(0, b.baseY - b.viewportY);
    follow.hidden = n === 0;
    if (n) follow.textContent = `↓ ${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'} below`;
  };
  const toBottom = () => { term.scrollToBottom(); countBehind(); if (!opts.input) focus(); };
  follow.onclick = toBottom;
  term.onScroll(countBehind);
  // xterm reports its own scrolling, not the person's (onScroll), so both are watched.
  const behindTimer = setInterval(countBehind, 250);
  cleanups.push(() => clearInterval(behindTimer));

  // ---- find ----

  let find = null;
  const closeFind = () => {
    if (!find) return;
    find.remove();
    find = null;
    search.clearDecorations();
    focus();
  };
  const openFind = () => {
    if (find) { find.querySelector('input').select(); return; }
    find = make('div', 'xt-find');
    const input = make('input');
    input.placeholder = 'Find';
    input.setAttribute('aria-label', 'Find in terminal');
    const count = make('span', 'xt-find-count');
    const go = (back, incremental) => {
      if (!input.value) { search.clearDecorations(); count.textContent = ''; return; }
      const o = { decorations: SEARCH_COLORS, incremental };
      if (back) search.findPrevious(input.value, o); else search.findNext(input.value, o);
    };
    const prev = make('button', '', '↑');
    const next = make('button', '', '↓');
    const x = make('button', '', '×');
    prev.title = 'Previous (Shift+Enter)';
    next.title = 'Next (Enter)';
    x.title = 'Close (Esc)';
    prev.onclick = () => go(true);
    next.onclick = () => go(false);
    x.onclick = closeFind;
    input.oninput = () => go(true, true);
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
      else if (commandFor(e) === 'find') { e.preventDefault(); input.select(); }
    };
    find.append(input, count, prev, next, x);
    find.setCount = (r) => { count.textContent = input.value ? `${r.resultCount ? r.resultIndex + 1 : 0}/${r.resultCount}` : ''; };
    pane.appendChild(find);
    input.focus();
  };
  search.onDidChangeResults((r) => { if (find) find.setCount(r); });

  // ---- copy, paste, the menu ----

  const paste = async () => {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch (_) { /* refused: nothing to paste */ }
    // term.paste marks it as pasted (bracketed paste) when the program asks for
    // that, so a shell does not run its lines as they arrive.
    if (text && !disposed) term.paste(text);
    if (!disposed) focus();
  };
  let menu = null;
  const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };
  const openMenu = (e) => {
    closeMenu();
    // Read now: a press on the menu clears the selection and leaves the link.
    const selection = term.getSelection();
    const uri = hovered;
    menu = make('div', 'xt-menu');
    menu.setAttribute('role', 'menu');
    const item = (label, on, f) => {
      const b = make('button', '', label);
      b.setAttribute('role', 'menuitem');
      b.disabled = !on;
      b.onclick = () => { closeMenu(); f(); };
      menu.appendChild(b);
    };
    item('Copy', selection !== '', () => { opts.copy(selection); focus(); });
    item('Copy clean', selection !== '', () => { opts.copy(cleanCopy(selection, term.cols)); focus(); });
    if (uri) item('Copy link', true, () => { opts.copy(uri); focus(); });
    item('Paste', !!(navigator.clipboard && navigator.clipboard.readText), paste);
    item('Find', true, openFind);
    menu.style.left = '0px';
    menu.style.top = '0px';
    document.body.appendChild(menu);
    menu.style.left = `${Math.max(4, Math.min(e.clientX, window.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(e.clientY, window.innerHeight - menu.offsetHeight - 4))}px`;
  };
  cleanups.push(closeMenu);
  listen(document, 'mousedown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  listen(document, 'keydown', (e) => { if (menu && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); focus(); } }, true);
  listen(pane, 'contextmenu', (e) => {
    if (e.target.closest('.xt-find')) return;
    e.preventDefault();
    openMenu(e);
  });

  // ---- keys and presses ----

  // Keys the browser should have: xterm would send Ctrl+V to the program.
  term.attachCustomKeyEventHandler((e) => commandFor(e) !== 'native');
  listen(surface, 'keydown', (e) => {
    const take = () => { e.preventDefault(); e.stopPropagation(); };
    switch (commandFor(e)) {
      case 'find': take(); openFind(); return;
      case 'follow': take(); toBottom(); return;
      case 'paste': take(); paste(); return;
      case 'native': return;
      case 'copy':
      case 'copy-or-interrupt':
        if (term.hasSelection()) { take(); opts.copy(term.getSelection()); term.clearSelection(); focus(); return; }
        // Ctrl+Shift+C with nothing selected must not interrupt the program.
        if (e.shiftKey) { take(); return; }
        break;
      default:
    }
    const seq = keyEventSequence(e, term.modes.applicationCursorKeysMode);
    if (seq === null) return;
    take();
    conn.send(encoder.encode(seq));
  }, true);

  // A press on a link that is about to open does not start a selection.
  const screen = surface.querySelector('.xterm-screen');
  if (screen) {
    listen(screen, 'mousedown', (e) => {
      if (e.button !== 0 || !held(e) || !screen.classList.contains('xterm-cursor-pointer')) return;
      e.preventDefault();
      e.stopPropagation();
      focus();
    });
  }
  // The strip around xterm (padding, the part of a row left over) belongs to
  // the terminal: a press there is a press on the nearest cell.
  listen(pane, 'mousedown', (e) => {
    if (e.button !== 0 || !screen || !e.isTrusted || e.target.closest('.xterm, .xt-find, .xt-follow, .xt-seltools, .xt-handle')) return;
    const box = screen.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX, box.left + 1), box.right - 1);
    const y = Math.min(Math.max(e.clientY, box.top + 1), box.bottom - 1);
    e.preventDefault();
    (document.elementFromPoint(x, y) || screen).dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1, detail: e.detail,
    }));
  });

  let touch = null;
  // The key bar's Ctrl: held for the next key, then let go.
  let ctrlHeld = false;
  const type = (bytes) => {
    conn.send(encoder.encode(ctrlHeld ? withCtrl(bytes) : bytes));
    holdCtrl(false);
  };
  const holdCtrl = (on) => { if (on !== ctrlHeld) { ctrlHeld = on; opts.onCtrl(on); } };
  if (opts.input) {
    focusTouch = typeFrom(opts.input, {
      listen,
      send: type,
      now: () => ctrlHeld,
      paste: (text) => term.paste(text),
      // A keyboard connected to a tablet.
      key: (e) => {
        const c = commandFor(e);
        if (c === 'native') return false;
        if (c === 'find' || c === 'follow') { e.preventDefault(); if (c === 'find') openFind(); else toBottom(); return true; }
        const bytes = keyEventSequence(e, term.modes.applicationCursorKeysMode);
        if (bytes === null) return false;
        e.preventDefault();
        type(bytes);
        return true;
      },
    });
    touch = touchControls({ term, pane, surface, listen, copy: opts.copy, focus, cleanups });
  }

  focus();
  return {
    term,
    focus,
    key: (name) => {
      const e = { key: name, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
      if (name === 'Ctrl+C') Object.assign(e, { key: 'c', ctrlKey: true });
      if (name === 'Shift+Tab') Object.assign(e, { key: 'Tab', shiftKey: true });
      type(keyEventSequence(e, term.modes.applicationCursorKeysMode));
    },
    ctrl: () => holdCtrl(!ctrlHeld),
    paste,
    copyText: () => { const text = touch ? touch.copyAll() : term.getSelection(); if (touch) touch.clear(); return text; },
    wake: () => conn.wake(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const f of cleanups) f();
      // xterm leaves its WebGL context to the garbage collector, and a browser
      // allows a page about 16 of them.
      surface.querySelectorAll('canvas').forEach((c) => {
        const gl = c.getContext('webgl2');
        const lose = gl && gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      });
      term.dispose();
      pane.remove();
    },
  };
}

return { open, Connection, RepaintGuard, cleanCopy, withCtrl, linkAt, wordAt, keyEventSequence, commandFor, isTerminalStatusResponse };
})();
if (typeof module !== 'undefined') module.exports = HxoTerm;
