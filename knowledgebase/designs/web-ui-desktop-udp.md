# The remote desktop over UDP, through the hub

Status: Built. Last verified: 2026-12-25 (with simulated loss, and through a hub on Fly to a
laptop on Wi-Fi: 98 to 100% of the messages came by UDP first).

**Why.** With two connections ([web-ui-desktop.md](web-ui-desktop.md)) and an even pace,
what is left are stalls of 100 to 250 ms, longer than the page holds a picture: TCP gives
nothing after a gap until the lost packet was sent again. Over UDP each packet is for
itself.

**What.** A third way beside the first connection and in place of the second one, with
the same numbered messages (`desktop_lanes.xo`): the first copy counts, so nothing
depends on UDP getting through.

- The page and the computer make a WebRTC data channel, unordered. ICE, DTLS 1.2 and
  SCTP on the computer's side are in `rtc/`. Offer and answer go as messages over the
  first connection (`desktop_udp.xo`).
- The hub passes the packets on (`rtc/relay.xo`). They are encrypted between the two
  ends.
- Each message goes in packets of 1100 bytes, with one spare packet (XOR) for every 8
  (`rtc/mend.xo`, `Mend` in `web/desktop.js`). Neighbours are in different groups. One lost
  packet a group is made up for at once; else SCTP sends it again.
- While UDP does well the first connection sends the page only what it does not have
  after two round trips (100 ms at least). So there is no second full copy.
- A lost packet of the internet's is no full line. SCTP slows down (by 15%, not half, and
  never under 64 KB in flight) only when the shortest round trip of half a second grew by
  60 ms, or 5% is lost. A packet counts as lost when one sent a third of a round trip
  later came; that grows when packets thought lost turn out late. Without these, a video
  of 60 pictures a second with 8 ms of jitter stood still more often than over two
  connections (`rtc/sim_test.xo`).
- When UDP ends, the second connection comes back, and UDP is tried again after 5 s,
  then more seldom. The panel's switch
  "UDP" (there when the hub has it) turns it off; "Two connections" is then as before.

**The hub's setting.** `HXO_UDP=LISTEN,IP:PORT`; without it there is no UDP. On Fly it is
`fly-global-services:PORT,A.B.C.D:PORT`, with a `[[services]]` entry for UDP and the same
port inside and outside; it works only over an IPv4 address of the app's own.
`scripts/deploy_fly.sh` sets all this (port 3478) when the app has such an address
(`flyctl ips allocate-v4`, billed by Fly).

**Who gets through.**

- A session is made with the desktop's first connection, after the passkey, and ends with
  it. Its name (8 random bytes) goes to the page in the answer, its key (32) to the
  computer.
- The computer says where it is with an HMAC over a time that only grows: a copy of an
  old one does nothing.
- A page's address is taken in by a STUN check with the session's name, the latest 8. The
  computer then checks the password of each, and DTLS the certificate named in the offer.
- The relay sends one packet for one packet, no longer than what came but for 7 bytes, and
  only to the two ends of a session. A stranger's packet gets no answer.
- This keeps out the network, not the hub: offer and answer go through it, and it sees the
  same messages on the first connection, as before.
- A fault in the relay turns UDP off and leaves the hub running; one in a line leaves the
  daemon running.
- Somebody on the way who sees and alters packets can stop UDP or have the encrypted
  packets sent elsewhere for up to 5 s. They can read and change nothing, and the first
  connection goes on.
- A computer approved by the owner that can also fake its senders' addresses could have the
  hub pass packets to an address of its choice, one for one. Accepted.
- `allow_remote_desktop` is checked as before: UDP ends with the first connection.

**Measured** (13 ms each way on both halves, 0.4% of packets lost, a screen that never
rests, 30 s): two connections 4 to 6 stalls, slowest 5% of round trips 123 to 151 ms, 59 MB;
UDP no stall, 58 ms, 24 MB. Losses in rows of six: the same. Video of 60 pictures a second with 8 ms of
jitter, 20 s: 14 stalls against 1. The daemon takes 8% of a core for
it instead of 4.

**Limits.** IPv4 only. A network that blocks UDP stays on two connections.
