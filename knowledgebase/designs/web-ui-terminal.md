# The Web UI's terminal

Status: Built 2026-12-23; the terminal host on Windows 2026-12-24.

A terminal in the Web UI is a shell on a computer, opened under Machines.
xterm.js draws it, over a WebSocket, straight or through a hub, and its shell
outlives the daemon's restarts. Much of it is ported from Crosswalk (same author), which learned the
fixes over months; they are published here under this repository's license.

## Parts

| Part | Where |
| --- | --- |
| The PTY, the last 1 MB of output as numbered frames, serving a viewer | `terminal.xo` (`TermRing`, `serve_terminal_ws`) |
| Routes: `/terminals/{id}/ws`, `/stream`, `/input`, `/resize` | `daemon.xo` |
| Through a hub | `tunnel.xo` (`relay_terminal`, `tunnel_terminal`, `join_ws`) |
| The process that owns the shells | `terminal_host.xo` (`hxo term-host`) |
| The terminal in the page | `web/term.js`, loaded with `web/xterm.js` and `web/xterm.css` when a terminal is first opened (`loadTermAssets`, `web/app.js`) |
| Touch screens | `touchControls` and `typeFrom` in `web/term.js`; the key bar, `bindTermBar` in `web/app.js` |

## The connection

- `GET /terminals/{id}/ws?created=MS&seq=N[&machine=ID]`. The messages are
  listed at `serve_terminal_ws`: binary is output (an 8 byte frame number,
  then bytes) or input; text is JSON (`resize`; `gap`, `live`, `exit`, `gone`).
- **Resume.** The browser asks for what follows the last frame it drew, so a
  dropped connection neither repeats nor loses output. `gap` says the ring had
  let go of some.
- **`created`** names the terminal: ids start again at `term-1` with the host.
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

## The terminal host

The daemon restarts for every update, and took the shells with it. Now
`hxo term-host DIR` owns them. The daemon starts it with the first terminal,
apart from its own process group (launchd ends that with the job), and on
Linux under systemd in a scope of its own.

- **How they talk.** The host listens on a loopback port and wants the token
  in `~/.hxo/term-host.json` (mode 600). It is the daemon's own terminal code
  (`TerminalManager`, `serve_terminal_ws`) behind a few routes.
- **The daemon keeps a copy** of each terminal's ring under the host's frame
  numbers (one frame a message), so viewers, the hub and the fallback are
  served as before, and a browser resumes across a restart. A new daemon takes
  the terminals on before it listens, so nobody is told they are gone.
- **An old host serves newer daemons** until its last shell ends: what is
  between them only gains optional parts. A change that breaks it takes a new
  `TERM_HOST_PROTO`, and shells of the old host are then out of reach.
- **Its end.** By itself after a minute with no running shell and no request;
  `hxo daemon uninstall` ends it and its shells. `hxo daemon stop` does not,
  and says how many go on.
- **No host** (it did not start, `HXO_TERM_HOST=off`): the shell runs
  in the daemon and ends with it. `ends_with_us` counts those, and an update's
  restart waits for them as it does for a turn; `/health` counts them as busy.

On Windows a running binary can be renamed but not deleted or replaced, which an
update has to do, so the host runs from a copy of its own (`term_host_exe`). It
has its own log too: cmd.exe does not share the one it appends to.

## Touch

xterm.js 6.0.0 cannot select by touch (xtermjs/xterm.js#3727) and scrolls
badly by it (#5489), so `touchControls` takes every touch: a drag scrolls and a
flick goes on, a long press selects a word, handles change the selection, a tap
opens a link or brings the keyboard. A program that has the mouse or the
alternate screen gets a drag as a wheel and a tap as a click.

Typing goes to a text box of the page's own (`typeFrom`), which always holds a
space so Backspace is heard; xterm's is disabled, or it would take the focus. The
key bar's Ctrl is held for the next key, however that key arrives (`type`). A
page hidden for 10 s opens a new connection when it is back (`renew`): a phone
drops sockets without a word.

`MiniTerm`, the terminal emulator that served phones before, is gone.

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
- **One size owner among viewers** (Crosswalk). Here the browser window focused
  last sets the size.

## Tests

`terminal_test.xo` (the ring; a WebSocket straight and through a hub: replay,
key order, resume, a foreign origin), `scripts/term_test.js` (keys, links, the
repaint guard, reconnecting, the fallback), `scripts/term_host_test.js` (a
daemon stopped and killed under a running shell). Not covered by an automated
test: drawing and touch. Checked by hand on 2026-12-23 in Chromium (straight, through
a local hub, an emulated phone with touch) and WebKit (desktop, an emulated
iPhone). An emulated 3x screen in Chromium draws the text three times too big:
[terminal-emulated-phone-draws-too-big.md](../gotchas/terminal-emulated-phone-draws-too-big.md).
