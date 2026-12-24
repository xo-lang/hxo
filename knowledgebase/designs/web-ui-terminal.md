# The Web UI's terminal

Status: Built 2026-12-23 for desktop browsers. Proposed: phones, and terminals
that survive a daemon restart (both at the end).

A terminal in the Web UI is a shell on a computer, opened under Machines. On
desktop browsers xterm.js draws it, over a WebSocket, straight or through a
hub. Much of it is ported from Crosswalk (same author), which learned the
fixes over months; they are published here under this repository's license.

## Parts

| Part | Where |
| --- | --- |
| The PTY, the last 1 MB of output as numbered frames, serving a viewer | `terminal.xo` (`TermRing`, `serve_terminal_ws`) |
| Routes: `/terminals/{id}/ws`, `/stream`, `/input`, `/resize` | `daemon.xo` |
| Through a hub | `tunnel.xo` (`relay_terminal`, `tunnel_terminal`, `join_ws`) |
| The desktop terminal | `web/term.js`, loaded with `web/xterm.js` and `web/xterm.css` when a terminal is first opened (`loadTermAssets`, `web/app.js`) |
| Phones | `MiniTerm`, `web/app.js` |

`localStorage` `hxo-term` = `xterm` or `mini` picks the other one, for trying it.

## The connection

- `GET /terminals/{id}/ws?created=MS&seq=N[&machine=ID]`. The messages are
  listed at `serve_terminal_ws`: binary is output (an 8 byte frame number,
  then bytes) or input; text is JSON (`resize`; `gap`, `live`, `exit`, `gone`).
- **Resume.** The browser asks for what follows the last frame it drew, so a
  dropped connection neither repeats nor loses output. `gap` says the ring had
  let go of some.
- **`created`** names the terminal: ids start again at `term-1` with the daemon.
- **The ring is the record.** A viewer's channel only wakes it (it holds one
  wake-up); it then reads what it has not sent. A slow viewer falls behind in
  the ring and holds up nobody. (Crosswalk queues frames per viewer and fills
  the holes from its ring.)
- **Pings** every 20 s, and a side silent for 60 s is given up on.
- **Origin.** `auth_middleware` checks the origin of requests that change
  something, and a WebSocket starts as a GET: `websocket.upgrade` checks it,
  and `ws_same_origin` before a hub asks the computer.

## Through a hub

The tunnel carries requests and answers, not a two-way stream. So the hub
sends the computer a `term_ws` event with a random id, used once; the computer
opens `GET /tunnel/{key}/terminal/{id}` to the hub as a WebSocket, signed as
its other requests are, and serves the terminal on it; the hub joins the two.
The computer still takes no connection. The hub gives the id only to the
connection it asked, and answers the browser once the computer is there.

A computer says it can (`term_ws=1` when it connects). One that is older, or
that pins its hub's self-signed certificate (`websocket.dial` cannot check a
pin), does not, and the hub answers 501.

**Fallback.** A WebSocket that never opens is replaced by the event stream and
POSTs, which resume by the event's id. POSTs go one at a time for each
terminal, so keys keep their order.

## What looks needless in web/term.js

- One write to xterm in flight, 64 KB at most, one batch a frame: otherwise
  typing lags while output streams. Output after a pause is written at once:
  waiting for a frame would show every key a frame late.
- Keys are read before xterm sees them: its `onData` loses keystrokes while it
  draws a backlog. Keys it encodes better (Alt, arrows with a modifier,
  function keys) are left to it.
- xterm's answers to programs' questions are dropped, and everything it says
  during a replay: a replayed question would be answered into the shell.
- A fit is repeated until it took, and a size is sent only once measured.
- `RepaintGuard` keeps the rows a Claude Code repaint would erase.
- The WebGL add-on is patched (`scripts/xterm-webgl.patch`): a merged glyph
  atlas page could carry an old page's version, and letters were then drawn
  from the wrong page.

## Turned down

- **Output and input over the event stream only.** A key would wait for the
  one before it to be acknowledged by a far hub, and each piece of output is a
  POST from the computer.
- **xterm.js on phones now.** 6.0.0 cannot select text by touch
  (xtermjs/xterm.js#3727) and its touch scrolling is broken (#5489, fixed after
  it). MiniTerm's text is plain HTML.
- **One size owner among viewers** (Crosswalk). Here the browser window focused
  last sets the size.

## Not built

1. Phones: xterm.js under the existing key bar and input box, with its own
   touch scrolling and selection; then MiniTerm goes.
2. A host process that owns the PTYs, so terminals outlive the daemon's
   restarts and updates.

## Tests

`terminal_test.xo` (the ring; a WebSocket straight and through a hub: replay,
key order, resume, a foreign origin), `scripts/term_test.js` (keys, the repaint
guard, reconnecting, the fallback). Not covered by an automated test: drawing.
Checked by hand in Chromium on 2026-12-23, straight and through a local hub.
