# The Web UI's remote desktop

Status: Built 2026-12-24, on the computer's own daemon and through a hub. Not
built: what is listed under Next.

A page, `/desktop`, shows a computer's screen and controls it. noVNC draws it
and speaks VNC's protocol (RFB) to the VNC server already on the computer
(macOS: Screen Sharing). The daemon passes the sign-in as it is, and then makes
a smaller picture of the server's (see How much it sends).

## Parts

| Part | Where |
| --- | --- |
| Settings `allow_remote_desktop` (false), `desktop_vnc_port` (5900) | `types.xo`, `profile_loader.xo` |
| `/desktop`, `/desktop/status`, `/desktop/ws`, and the bridge | `desktop.xo` |
| The smaller picture | `desktop_shrink.xo` |
| The page | `web/desktop.html`, `web/desktop.js` |
| noVNC 1.7.0 | `web/novnc.js` |

`web/novnc.js` is npm's `@novnc/novnc` 1.7.0, `core/rfb.js` bundled as one
module with esbuild (`--bundle --format=esm --minify --target=es2022`), the
licenses put on top. It must stay a module: noVNC awaits at its top level.

## Who can use it

- Off by default. It is turned on in the computer's `~/.hxo/config.json`, and
  is not a Web UI setting: a stolen Web UI session cannot turn it on there.
- The routes need the server's sign-in like all others; the WebSocket also
  checks its origin (`ws_same_origin`).
- The VNC server then asks for its own user name and password. hxo passes the
  exchange on and stores nothing.
- What is dialled is always `127.0.0.1` and the configured port: a request
  cannot name another address.
- An open connection ends when the setting is turned off in the running
  daemon. An edit of the file counts from the daemon's next start.

VNC itself does not encrypt the picture or the keys. Between browser and
daemon they are as safe as that connection: use https or an SSH tunnel.

## Through a hub

`/desktop?machine=ID`, or Screen on the computer's page under Machines. The bytes
go as a terminal's do ([web-ui-terminal.md](web-ui-terminal.md)): the hub sends
the computer a `desktop_ws` event, the computer opens a WebSocket to the hub, and
the hub joins the two (`relay_ws`, `tunnel_desktop` in `tunnel.xo`). A computer
says it can with `desktop_ws=1` when it connects; one that pins its hub's
certificate does not.

- **A passkey for each connection.** `POST /desktop/passkey/options` gives a
  challenge kept for that computer's screen (one for signing in does not do),
  and its answer to `POST /desktop/passkey` gives a ticket: random, 60 seconds,
  one connection, one computer. A hub with no passkey opens no screen.
- **The computer decides too:** it checks its own `allow_remote_desktop` when
  asked and all through the connection. The hub's word is not enough.
- The hub logs each opening with the computer and the address.

What this does not stop:

- A signed-in session can add a passkey in Settings and then use it. The VNC
  server's password still stands behind it.
- The hub carries the picture and the keys and serves the page, so whoever runs
  the hub could read them, and the password typed in the page.

## What was found

- macOS offers security types 30, 33, 36 and 35; noVNC takes 30 (Apple's, user
  name and password).
- **The Cmd key works as it is.** On a Mac, noVNC sends Cmd as Alt_L (keysym
  ffe9), and Apple's server holds Command for it (also for Alt_R and Super).
  Option is Meta. Read from the system's modifier flags while each was held.
- **Retina:** the server sends every pixel: 7680x3240 for a 3840x1620 point
  screen. Eight pointer moves out of eight landed where they were sent. (An
  earlier run missed some: the mouse was being moved by something else.)
- **Sizes** of the same 3840x1620 pixels, a quarter of that screen: raw
  37.4 MB, ZRLE 1.24, zlib 1.56, zlib at 16 bits a pixel 0.68.
- **What makes macOS hang up:** 8 bits a pixel, and UltraVNC's SetScale (message
  8, half size). So it does not send a smaller picture this way.

## How much it sends

macOS sends every pixel, several MB for a whole Retina screen, which took
seconds over a home's upload. So the daemon speaks VNC's protocol with both
sides (`desktop_shrink.xo`):

- It asks the VNC server for raw pixels, which never leave the computer, halves
  them (the mean of each four) when the screen is over 2560 pixels wide, and
  sends JPEG tiles, made on several cores, as Tight rectangles, which noVNC
  reads. Pointer positions are doubled on the way back.
- The page starts it with a text message, `{"type":"picture","by":2,
  "quality":70,"width":W,"height":H}`, before it first asks for a picture. Until
  then the bytes pass unread. An older daemon ignores the message and the page
  still works, with the VNC server's own pictures.
- **Pace.** The daemon asks the server for the next picture without waiting for
  the page, but keeps at most two on their way that the page has not drawn. That
  fits any line's speed and does not wait out each round trip. A hidden page
  answers for none, so nothing is sent.
- **Full detail**, a button kept in the browser: every pixel, quality 90.

Measured with a stand-in server that replays a real 7680x3240 screen, the page
in headless Chromium:

| | Same computer | 3.4 MB/s and 90 ms there and back |
| --- | --- | --- |
| First whole picture, page opening included | 0.8 s | 1.8 to 1.9 s |
| A 2400x1800 window scrolling | 9 to 10 a second | 7 to 9 a second |
| A 400x60 change (typing) | 17 to 27 a second | 12 to 15 a second |

The whole picture is about 0.7 MB, the scrolling window 125 KB each. Full detail
was 2.6 a second for the scrolling window, 540 KB each.

This took the place of a 2 MB/s pace in the page and of "Fewer colors" (16 bits a
pixel), which needed many of noVNC's inner parts.

**The pointer.** noVNC hides the browser's pointer and shows the image the server
sends. Against macOS none was seen, so when there is none, or an empty one, the
page shows an arrow (`alwaysAPointer`, which replaces noVNC's `_refreshCursor`:
check it when noVNC is updated).

## Next

1. From a second device: clicks, typing and shortcuts on a real screen.
2. The new picture and the arrow against macOS itself, then its speed through a
   hub. If it is still too slow: native capture with hardware H.264 (below).
3. Touch, and a row for special keys. (macOS shows its own notice while someone
   controls the screen.)
4. Adding a passkey when there is one already takes that one.

## Turned down for now

- **Capturing and typing natively** (ScreenCaptureKit, DXGI, PipeWire; H.264 to
  WebCodecs): much smoother, but separate code for each system, and macOS ties
  its permissions to a signature the builds do not have.
- **WebRTC**: only worth it with native capture, if a hub's detour is too slow.

## Tests

`desktop_test.xo`: the settings, bytes both ways against a stand-in VNC server,
the refusals (off, foreign origin, no token), turning it off, and through a hub
with a signed passkey: wrong challenges, and tickets that are missing, made up,
old, used, or for another computer. By
hand on 2026-12-24 in headless Chromium: picture, clicks, keys and View only
against a stand-in server. In Chromium with a window, against macOS Screen
Sharing on the same Mac: sign-in, the picture, the pointer, modifier
keys. The smaller picture: `desktop_test.xo` (the halving, and both sides of the
protocol), and the stand-in server above.
Through a real hub and daemon: headless Chromium with a virtual passkey, against
the stand-in server.
