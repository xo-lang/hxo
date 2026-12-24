# The Web UI's remote desktop

Status: Accepted 2026-12-24. Built: a prototype on the computer's own daemon.
Not built: through a hub, and what is listed under Next.

A page, `/desktop`, shows a computer's screen and controls it. noVNC draws it
and speaks VNC's protocol (RFB) to the VNC server already on the computer
(macOS: Screen Sharing). The daemon only passes the bytes.

## Parts

| Part | Where |
| --- | --- |
| Settings `allow_remote_desktop` (false), `desktop_vnc_port` (5900) | `types.xo`, `profile_loader.xo` |
| `/desktop`, `/desktop/status`, `/desktop/ws`, and the bridge | `desktop.xo` |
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

## What was found

- macOS offers security types 30, 33, 36 and 35; noVNC takes 30 (Apple's, user
  name and password).
- **The Cmd key works as it is.** On a Mac, noVNC sends Cmd as Alt_L (keysym
  ffe9), and Apple's server holds Command for it (also for Alt_R and Super).
  Option is Meta. Read from the system's modifier flags while each was held.
- **Retina:** the server sends every pixel: 7680x3240 for a 3840x1620 point
  screen. Positions map right: where the pointer went, it was within 0.001 of
  the screen's size.
- **Not explained:** in 3 of 5 moves the pointer was not where it was sent, but
  near the test's own window. The Mac was looking at itself, and another hand
  or device on the mouse is not ruled out. To be repeated from a second device.
- **It is heavy:** 26 MB in the first 3 seconds, then 8 MB/s, on that screen.
  A screen that shows itself changes all the time, so this is a high figure,
  but a hub would have to carry it.

## Next

1. From a second device: the pointer, clicks and typing, and the bytes a second
   of a screen that does not show itself.
2. Through a hub: a second kind of stream beside `term_ws` (`tunnel.xo`), which
   a computer announces with `desktop_ws=1`. The hub could then read the
   screen and the keys, so it wants a fresh passkey check for each connection.
3. A notice on the computer while someone looks, an entry under Machines,
   touch, and a row for special keys.

## Turned down for now

- **Capturing and typing natively** (ScreenCaptureKit, DXGI, PipeWire; H.264 to
  WebCodecs): much smoother, but separate code for each system, and macOS ties
  its permissions to a signature the builds do not have.
- **WebRTC**: only worth it with native capture, if a hub's detour is too slow.

## Tests

`desktop_test.xo`: the settings, bytes both ways against a stand-in VNC server,
the refusals (off, foreign origin, no token, a hub), and turning it off. By
hand on 2026-12-24 in headless Chromium: picture, clicks, keys and View only
against a stand-in server. In Chromium with a window, against macOS Screen
Sharing on the same Mac: sign-in, the picture, the pointer and modifier keys.
