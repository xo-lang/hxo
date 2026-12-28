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
| Video on a Mac | `desktop_video.xo`, `helpers/screen/`, `scripts/build_screen.sh`; installed from the releases by `screen_install.xo` |
| The page | `web/desktop.html`, `web/desktop.js` |
| noVNC 1.7.0 | `web/novnc.js` |

`web/novnc.js` is npm's `@novnc/novnc` 1.7.0, `core/rfb.js` bundled as one
module with esbuild (`--bundle --format=esm --minify --target=es2022`), the
licenses put on top. It must stay a module: noVNC awaits at its top level.

## Who can use it

- Off by default. It is turned on in the computer's `~/.hxo/config.json`, and
  is not a Web UI setting: a stolen Web UI session cannot turn it on there.
  A project's file can only turn it off, and does not name the port.
  The user's own file counts in full also when the workspace is the home folder
  (`HxoProfileDoc.user_file`).
- The routes need the server's sign-in like all others; the WebSocket also
  checks its origin (`ws_same_origin`).
- The VNC server then asks for its own user name and password. hxo passes the
  exchange on and stores nothing.
- A locked Mac has a second lock, its lock screen. With "Also unlock it with this
  password" ticked (off by default, only the tick is kept in the browser) the page types the
  same password there and forgets it. It asks first (`desktop_unlock.xo`): the helper
  says yes only when the screen of the user it runs as is locked and the name signed in with
  is that user's, and the daemon asks it only after the sign-in. Without a yes, or in View
  only, nothing is typed: the password could go into any window. It travels as keys, as
  when it is typed by hand, so a hub could read it, as it could then; the sign-in itself is
  encrypted from the page to the VNC server. If the Mac is still locked 3 s later the page
  says so and does not try again. In one go, macOS
  logged no attempt at all; key by key it works. It took 8 s from the sign-in, mostly our
  own waiting, so the first try is quick (15 ms a key, right after the display has its size)
  and only if the Mac is still locked there is a second, slow one: Command+A, 1.5 s, asked
  again, 40 ms a key. Two at most: the password was taken a moment before by the same Mac. A
  key pressed by the person meanwhile ends it.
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
- A fault while a screen is served ends that screen, not the daemon
  (`contain_desktop`).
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

## Video on a Mac

JPEG from the VNC server's raw pixels came to about 10 pictures a second for a
scrolling window even with no network between. So a helper, `Hxo Screen.app`,
captures the screen (ScreenCaptureKit), encodes it as H.264 on the video hardware
and writes the frames to the daemon, which sends each as one VNC rectangle
(encoding 50). noVNC decodes that by itself, with the browser's WebCodecs, so it
is one connection, through a hub as well. The VNC server keeps the sign-in, the
pointer and the keys.

- **When.** The page says `"h264":true` in its picture message when its browser
  decodes it (WebCodecs needs https or localhost). The daemon looks for the helper
  in `~/Applications` (`HXO_SCREEN_HELPER` names another). JPEG comes first and
  stays until the first frame, comes back when the helper ends for any reason, and
  is what Full detail uses.
- **Only after a sign-in.** The video does not come from the VNC server, so the
  daemon reads from the connection's start that the server accepted the sign-in
  (`signed_in`); a way to sign in that it cannot measure gets no video. It cannot
  read who signed in: on a Mac with several users, one with another account's
  password sees the screen of the user hxo runs as.
- **Which screen.** Only when the Mac has one screen, of the VNC server's size.
- **Size.** No more than the browser's own pixels for the picture (`fit_width`,
  `fit_height` in the picture message; `video_size`), in the screen's shape, and
  no more than the encoder takes (4096x2304). The page asks again when its window has rested
  at another size. The daemon tells noVNC the video's size and scales the pointer
  back (`on_server`). Encoding a frame took 12 to 13 ms at 3840x1620, 8 to 9 at
  3024x1276 and 4 to 8 at 1920x810 on a load of 20 to 30, but 67 to 82, 16 to 19
  and 4 to 5 while the encoder was slower for a reason not found. On a screen
  change to the browser's canvas, three runs each: 56 to 76 ms at 3840, 46 to 59
  at 3024.
- **Fit display** (a switch, on unless the person turned it off in that browser). The computer's own display in
  the window's shape: `{"type":"display","on":true,"width":W,"height":H}`, in
  points, again whenever the window has another size. `hxo-screen display W H`
  makes a virtual display of just that size, with two pixels to a point, which the
  real one mirrors, so nothing is scaled and no bars are left. The daemon holds
  one process for the connection (`hold_display`), after a sign-in only, and tells
  it other sizes on its stdin. The helper says "locked", "changing" and "fit W H" on
  its stdout; at the last the video starts again (`new_size`), as macOS's VNC server
  tells a new size only 1.5 s after the last change. The page gets
  `{"type":"display","state":"waiting|changing|shown|failed"}` and shows that the
  resolution is changing until a picture of the new size is there.
  macOS puts the old state back when that process is gone, killed or not.
  - **While the Mac is locked**: macOS's VNC server tells no changes of a virtual
    display's lock screen ([gotcha](../gotchas/mac-vnc-server-size-changes.md)), but
    sends a fresh whole picture when asked for one. So the daemon asks four times a
    second, every 2 s once nothing happens, and passes on only the parts that are new
    (`poll_locked`, `is_new`). With `?fitlocked=0` in the page's address the helper
    waits for the unlocking instead.
  - After each new size the VNC server is asked for a whole picture until all of its
    pixels have come (`lacks`, `whole_or_again`).
  - A video whose display changed under it gets no more frames, also when the pixels
    are as many: the helper ends with 4 and the daemon starts it again.
  - `CGVirtualDisplay` is in no public header (`helpers/screen/display.h`; linked
    weakly). Without it the helper picks the real display's best sharp mode, which
    can leave bars: a 21:9 one had none in 16:10 above 960x600.
  - The order matters:
    [the gotcha](../gotchas/mac-virtual-display-modes-and-sleep.md).
  - **Zoom** (75 to 200%, kept in the browser): the window's size divided by it, so
    bigger is also less to encode: 14 ms a frame at 3456x2234, 10 at 2764x1786, 7 at
    2304x1490, 5 at 1728x1116 (a load of 16).
  - By hand on 2026-12-24: 1.6 to 2.3 s to switch, 0.6 s for another size, 0.5 to 1.1 more for the video,
    no window moved afterwards (three did with the fallback). macOS's own VNC
    server gave the virtual display's size. Only with one screen; of two
    viewers the one who asked last has it (`take_display`).
- **Pace.** The page's request for the next picture says that one was read, and the one before it drawn; the
  daemon passes it on ("a"). The helper keeps 3 to 12 frames on their way, by the
  line's delay, and skips what changed in between before encoding. When frames
  take 120 ms longer than the quickest, it lowers the bit rate (12 Mbit/s, at
  least 2) and raises it again later.
- **A film gets less.** After 3 s of changes that follow each other the limit is 5 Mbit/s
  instead of 12: 0.61 MB/s instead of 1.0 for a film at 3386x1744, with as many pictures.
  Two connections double it. In use at 2.0 to 2.5 MB/s in all, the line stalled 6.6 times
  a minute and the round trip rose from 56 to 72 ms, while tests ran on that Mac. With one
  connection right after, so half the data and no tests, it was worse: 15 a minute, 88 ms,
  the slowest 5% 457 ms. So the second connection is not what fills the line.
- **Sharp at rest.** After the last change it sends the same picture again every
  25 ms (first after 150 ms where the last six changes came within 0.6 s: a video has 24
  to 30 pictures a second, and a copy went between every two, 36 a second instead of 28,
  in an uneven rhythm), with more bit rate while the line keeps up, for 1.5 s and until five
  frames in a row are small (4 s at most). A big change begins at a lower quality
  (`MinAllowedFrameQP` 34 for half a second). Why:
  [the gotcha](../gotchas/web-desktop-video-stays-grainy.md).
- **Locked.** macOS gives no frames of a locked Mac, nor of a sleeping screen. The
  helper says so with an empty frame and the VNC server's pictures, which do show
  the lock screen, take over until it is unlocked. It wakes a sleeping screen when
  it starts and keeps it awake.
- **Not allowed.** Without the Screen Recording permission the helper ends with 3 and the
  daemon tells the page `{"type":"video","state":"denied"}`, then `"shown"` at the first
  video after that. The page says on which Mac to turn it on, and Try again asks for the
  video, and then the sound, without a new sign-in.
- **From the releases.** A daemon installs the helper of its own release, by the signed
  manifest's SHA-256, only with `allow_remote_desktop` on in the user's own file. The
  signature keeps its identity, so macOS keeps the permission. `HXO_SCREEN_HELPER` turns
  this off, and a local build of hxo, newer than any release, leaves the app as it is.
- **Its own program, signed.** macOS ties Screen Recording to a signature, and
  hxo's changes with each update. It starts itself again as its own "responsible"
  process (`responsibility_spawnattrs_setdisclaim`, a private call), or macOS
  would look at the daemon's permission.

Capture and encoding alone, measured on that Mac at 3840x1620 with a load of 30:
55 frames a second, 13 to 15 ms each (22 for the slowest 5%), 1 MB/s at 8 Mbit/s
and 1.7 at 20 for a scrolling 1600x900 point window. HEVC was no smaller.

## The clipboard

One clipboard, as text up to 200 KB, on by default (`desktop_clipboard.xo`, the
helper's `clipboard` mode). VNC's own message holds Latin-1 only, so the text goes
in WebSocket text messages beside the binary ones. A paste is waited for before
the next key is passed on, so Cmd+V there finds it.

- **To the computer:** the page leaves Cmd+V (Ctrl+V outside macOS) to the
  browser, whose paste event brings the text without a permission, then sends the
  key. With the browser's permission to read, it also sends the text when the
  window gets the focus, for a paste from a menu there.
- **From it:** the helper looks at the pasteboard's count every 80 ms and reads
  once it has rested: programs clear, write and mark it in steps. What password
  managers mark as concealed is not sent, only that something was copied, so that
  an older text here does not replace it. A browser that refuses the write gets
  it again at the next key or click.
- Only after a sign-in, and nothing to the computer with View only. Without the
  helper: VNC's message.

## The sound

On by default (`desktop_audio.xo`, the helper's `audio` mode): ScreenCaptureKit gives
what the Mac plays under the same permission as the video, Opus at 128 kbit/s in
packets of 20 ms, base64 in WebSocket text messages, and none while it is silent. The
page decodes with WebCodecs and plays 120 ms behind, to cover late packets; what would
be 300 ms behind is left out. A capture ends when the displays change, so the helper
begins another. It goes on playing at the Mac too. A page open on the very computer it
shows would hear itself.

## The controls

A panel over the picture, at the bottom right until it is dragged elsewhere,
which collapses to a round button; the browser keeps both. Its place is a share
of the free room, so it stays in its corner when the window or the panel changes
size. It collapses when the picture comes, and opens by itself when there is something to answer. The picture always
fits the window.

## The pointer

The browser's own, by name (`desktop_pointer.xo`): the helper's `pointer` mode looks 60
times a second at the pointer the Mac's programs set (`NSCursor.currentSystem`) and
tells each change, as a CSS name when its image is one of the usual ones (text, hand,
resizing), else as an image, which is zoomed as the rest is. macOS's VNC server sends
the shape only with a picture, and is asked for none while a video plays, so without
the helper the shape stays the same. Then the page shows what the server sent, or an
arrow when that is none or empty (`alwaysAPointer`, which replaces noVNC's
`_refreshCursor`: check it when noVNC is updated). macOS sends it in points (28x40 for
the arrow, `CGSGetGlobalCursorData`) also when the display has two pixels to one.

**Scrolling.** noVNC sends one click of a wheel for each event, however far that went,
and a Mac scrolls a line for each click. The page sends a click for every 10 pixels
instead, times the panel's scroll speed (`_handleWheel`, replaced on the class, as each connection binds it when made).

**Shortcuts.** In a window a browser keeps Cmd+Q, W, T and N, and no page gets them. On
the full screen Chrome and Edge give all to a page that asks (`navigator.keyboard.lock`);
holding Esc leaves. Chrome keeps Cmd+Q even then; its source reserves nothing in a page
installed as an app (`IsReservedCommandOrKey`). Elsewhere the panel's buttons send some.

The keys go to the picture whenever nothing else on the page takes them (`elsewhere`).
The mouse works without the focus and the keys do not, so after a sign-in nobody could
type until a click on a switch gave the focus back. When the browser's window has no
focus, the page says to click.

## Dragging a window: where the time goes

Measured 2026-12-24 with a window of text moved in a circle, 3764x1940 pixels: from the
screen to the encoder nothing to speak of, encoding 13 ms at 3386x1744, 8 at 2540x1308,
5 at 1694x872. A frame weighs 27 to 30 KB at each of these, as the encoder spends its
budget, so a smaller picture in motion saves 5 to 8 ms and is not made. The rest is
the way: about 20 ms there and back from the Mac to the hub, and as much again from the
hub to the browser. Straight to the computer was tried on 2026-12-24 (a WebRTC data
channel, branch `desktop-direct`, not merged): from another network 42 ms there and back
against about 54 through the hub, too little for what it adds.

## Delay and stalls

`desktop_timing.xo`, "Connection" in the panel. Four times a second the page asks the hub
and the computer, in text messages on the pictures' own connection, so that an answer
waits where a picture would. An answer 100 ms later than the usual one (the median of the
last two minutes) is a stall; late ones in a row are one. Whose it is, in this order:

1. **this browser**: the page's own 50 ms timer stood still meanwhile;
2. **you to hub**: the hub's answer was late too;
3. **the Mac**: the answer waited for its turn to be written, or the daemon's own
   loop came late (a busy Mac). With what it was: "busy", or whose message kept the others
   waiting ("video", "screen server", "sound"), as one is written at a time (`Gate`);
4. **hub to Mac**: what is left. Another cause seen in the same stall wins, as
   the hub may have answered just before its line stood still. Over UDP this is **on the
   way**: the hub itself still answers over TCP, which does not tell the two halves apart.

The daemon writes what took 100 ms or more in its log, 200 lines a connection at most, with
UTC: "desktop: held up at 05:32:06 UTC: hxo ran 156 ms late". Nothing of the screen is in it.

A message of the VNC server's that comes beside a video is kept until all of it is here, and
only then takes its turn: before, the video and the answers waited while that server was slow.
One that began before the video still goes first, as RFB messages cannot be mixed.

"Copy the numbers" gives them as text with the time of each stall. Nothing is sent
anywhere or kept. With an older hub or daemon there are no answers, and the panel says
"measuring".

Checked in Chrome on a busy Mac with a stand-in hub and 400 ms stops, 32 in two runs: 30
had the right cause, one was laid on another and one ran into the stall before it. Decoding and
drawing took 3 ms at 2400 pixels across.

What cannot be tuned: the hub's TCP. Fly's proxy ends the connections from outside, so the
hub's own settings (BBR is on) reach only as far as that proxy.

What stalls are, measured on 2026-12-24 over the internet: lost packets. While video ran, a
Mac on a cable sent about 0.1% of its data again, and a laptop lost 3 of 300 pings to the hub.
TCP gives nothing after a gap until it is filled, so one lost packet holds up pictures,
sound and keys together. Tried without gain: smaller pictures from the encoder (they queue
34 ms at most), and spreading a picture out over time (as many pictures lost a packet).

## Two connections

Where the hub has UDP, that takes the second one's place:
[web-ui-desktop-udp.md](web-ui-desktop-udp.md).

`desktop_lanes.xo` and `Lanes` in `web/desktop.js`, through a hub only; "Two connections" in
the panel, on by default. Everything is numbered and sent over two WebSockets the whole way,
and the first copy counts, in order. A browser opens a TCP connection for each: Fly's proxy
does not offer WebSockets inside HTTP/2 (its SETTINGS lack `ENABLE_CONNECT_PROTOCOL`), which
would put both on one.

- The page asks with `pair=1`, and only where `/desktop/status` said `pair`, so an older page,
  hub or computer has one plain connection.
- The hub makes a key, tells the page on the first connection and the computer in its event.
  The key opens a second connection to that computer while the first one is open. It takes no
  passkey of its own: only the page that gave one was told the key.
- The hub passes on the first copy of each message at once, over both connections to the
  other side (`desktop_cross.xo`), so a stall takes a loss on both in the same half of the
  way. The messages stay as they came: neither end knows. With 0.4% loss, 100 s each: 8
  stalls on the way instead of 19.
- The first connection carries the desktop and ends it. The second is opened again when lost.
- A connection that is behind leaves out what the page has by the other one (each message of
  the page's says how far it has got).
- Twice the data can be too much. A line with 0.7 MB/s to spare took 113 ms there and back
  with two against 72 with one, and carried a third fewer pictures. So when the usual time
  of the last twenty seconds is 30 ms over the best seen, the page pauses the second one.
  If ten seconds without it are no quicker, the line is slow by itself, and it comes back at
  once; else after 20 seconds, and twice as long each time after that. (At first any ten
  slow seconds paused it for a minute: on a real line most stalls then came in the pause.)
- It cannot help when the whole line pauses, as Wi-Fi does: both wait.

Measured with a real hub, daemon and browser on one Mac, each TCP connection by itself 13 ms
long and losing 0.4% of its packets (far more than was seen), 140 s each way in all: 86
stalls with one, 34 with two (without those of the busy browser itself: 61 and 26). On two
connections from the Mac to the real hub at once, answers more than 50 ms late: about 23 on
each, 4 on the first of both.

In use, a laptop on Wi-Fi to the same Mac, by the panel: 82 stalls in 14 minutes with one
(5.9 a minute, 455 ms at most), 11 in 5 with two (2.2 a minute, 191 ms at most).

## Keys

A key goes as one message, down and up (`tapKeys` in `web/desktop.js`), and again with each
repeat of the browser's. macOS repeats what is down for 225 ms by default, and with down and
up in two messages a stall between them doubled letters. What it costs: a program there never
sees a key held, so no menu of accents, and Space held to drag a canvas does not work.
Shift, Control, Option and Command are held as before.

## An even pace for video

`Pace` in `web/desktop.js`, through a hub only; "Even video" in the panel, on by default.
A picture used to be drawn the moment it came, so a video jumped with every uneven trip,
far below the 100 ms that count as a stall. Now:

- The helper says when each picture was on the Mac's screen (ScreenCaptureKit's display
  time). At first the daemon took the time it got a picture, which kept what the capture
  adds: macOS hands pictures over late and in bunches when the Mac is busy (half of them 1 ms
  off in an Interactive job with a quiet screen, 22 ms with a video in an ordinary process).
  The daemon writes it into the spare bits of the rectangle's flags (bit 2 says so, bits 8 to 31 are ms). noVNC reads the two lowest bits,
  so an older page does not mind.
- The page keeps the trips of the last 60 s. The quickest is the measure, as the clocks
  differ. Each picture is held until the same time after it was made, as long as the slowest
  of them took, 70 ms at least and 160 at most (and a few for the decoder). It was 99% of
  30 s: the one in a hundred that came later was a pause every 20 s or so. In Chrome, 75 s of
  30 pictures a second with Wi-Fi rests of 30 to 90 ms: 3.2 pauses a minute (over 25 ms)
  before, 0.8 after; held 61 ms before, 165 after. The panel counts them ("Pauses seen").
- A shorter hold was tried for UDP with both connections (2026-12-26) and dropped: arrivals
  recorded in Chrome on six simulated lines, 150 s each, replayed through `Pace` with 18
  rules. With a burst of 5 to 65 ms every 2 to 12 s, a film of 30: as it is 0 pauses a minute,
  held 174 ms; 10 ms less 0.4; the last 20 s, not 60, 0.7 (153 ms); the second slowest 1.0
  (146 ms); the third 2.4 (133 ms); a limit of 120 0.6 (144 ms), but 16.5 on rougher Wi-Fi
  with 60 pictures. Half the pictures come within 11 ms of the quickest and 99% within 30,
  so the hold is all for the few that take 100 to 160: a shorter one needs those to come
  sooner. It costs no control and no lip sync (below).
- The hold grows by 3 ms a picture at most and shrinks by 0.1. Before that it was
  10 s, 98%, 80 ms and 1 ms: on a rough line the hold went up and down all the time, and each
  change is an uneven step. A higher limit alone changed nothing (simulated, 30 pictures a
  second: 5.5% of the steps off with 80 ms, 5.8% with 160, 1.9% with all of it).
- `Film`: at 60 Hz the Mac shows a film of 24 pictures a second for 2 and for 3 refreshes in
  turn (33 and 50 ms; measured: 108 and 109 of 217), and the page kept to that faithfully:
  "seen uneven by 1 ms", and it still judders. When 48 pictures in a row are near a straight
  line of 28 to 46 ms a step, each is due on that line, up to 13 ms earlier or later than it
  was made, and all are held 9 ms longer. Only on a viewing screen quicker than about 83 Hz:
  one of 60 Hz can do no better. The panel says "evened to 24.0/s". Simulated at 120 Hz: 99% of the
  pictures stay for 5 refreshes (before: half 4, half 6), 94% with strays in between.
- Sound waits as long as the pictures (`play`), and gets there by playing 2% slower or faster.
- Only while 15 or more pictures a second come, and not within a second of a key, a button
  or the wheel: control is as quick as before. Moving the pointer alone does not count.
- Text messages (pings, pointer, clipboard, sound) are not held.
- `Beat`: each picture goes on the canvas with a refresh of the viewer's screen, not
  whenever it is decoded, or some stay a refresh longer than others. noVNC draws behind the
  canvas and copies that over in `flip`; only `flip` waits, for `requestAnimationFrame`. The
  refresh is as long after the last picture's as the two are apart at the Mac, and is found
  anew when that is 3/4 of a refresh off. So a picture leaves for the decoder that much
  earlier (too late, and 30 pictures a second took 1 and 3 refreshes in turn), one at a
  time. This holds a film 10 to 16 ms longer.
- The panel's "came uneven by" and "seen uneven by" are how much the time between two
  pictures differs from that at the Mac, for the worst 5%; "This screen" is its refresh rate.

In Chrome with a hub, a daemon and a film of 24 pictures a second, over a line that wobbles by
25 ms each way: shown uneven by 2 ms instead of 7 (median) and 6 instead of 23 (worst 5%),
held 41 ms. What is left is the Mac's own: 24 pictures a second on a 60 Hz display.

With `Beat`, by the refresh each picture was seen on (Chrome, 60 Hz, 15 ms of wobble): 60 a
second, 100% of the steps as on the Mac instead of 55%, and none drawn over another (it was
189 of 840); 30 and 24 a second 100% instead of 98 and 99%. A made-up 120 Hz screen: 100%.

## Next

1. From a second device: clicks, typing and shortcuts on a real screen.
2. The video's speed and delay in a browser with a GPU, then through a hub, and
   how sharp scrolling text is at 8, 12 and 20 Mbit/s.
3. If a hub's detour is what is left: WebRTC, straight to the computer.
4. Touch, and a row for special keys. (macOS shows its own notice while someone
   controls the screen.)
5. Adding a passkey when there is one already takes that one.

## Turned down for now

- **Typing natively**, and capturing on Windows and Linux (DXGI, PipeWire):
  separate code for each system.
- **WebRTC**: only worth it if a hub's detour is too slow.

## Tests

`desktop_test.xo`: the settings, bytes both ways against a stand-in VNC server,
the refusals (off, foreign origin, no token), turning it off, and through a hub
with a signed passkey: wrong challenges, and tickets that are missing, made up,
old, used, or for another computer; the same for the key to a second connection.
`desktop_lanes_test.xo`: the numbering. By hand in Chrome with a stand-in Mac, the lock
screen: typed when ticked and locked, twice at most; not when open, not ticked, another user's or View
only. By
hand on 2026-12-24 in headless Chromium: picture, clicks, keys and View only
against a stand-in server. In Chromium with a window, against macOS Screen
Sharing on the same Mac: sign-in, the picture, the pointer, modifier
keys. The smaller picture: `desktop_test.xo` (the halving, both sides of the
protocol, which sign-ins count, and video from a stand-in helper with its pause
and end, its size, and the display held and let go), and the stand-in server above.
Through a real hub and daemon: headless Chromium with a virtual passkey, against
the stand-in server.
