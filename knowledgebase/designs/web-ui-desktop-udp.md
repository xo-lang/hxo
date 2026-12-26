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
- Up to 1.5 MB a second (a film is 0.6, a video of 60 pictures 1.1) all goes over UDP and
  over both TCP connections at once, and the first copy counts. When there is more and UDP
  does well, the first connection sends the page only what it does not have after two round
  trips (100 ms at least), and the second nothing. At first it was always so, and the second
  was closed: at a table with rough Wi-Fi that was worse than two connections without UDP
  (6 pauses in 2 minutes, not 1; the slowest 5% 132 ms, not 75). The hub is half as far as
  the computer, so TCP makes up for a loss sooner than UDP.
- That is three times the data, which can fill a line. When what the page confirms takes 40 ms
  longer than at best for a second and a half, even at its quickest, the copies stop for 2 minutes,
  then 4, up to an hour. In that queue all takes over 100 ms: to send everything again then
  kept it there for good, so the first connection waits twice as long as things take, and
  the second one is quiet even when UDP seems dead.
- Simulated, slowest 5% of the round trips, UDP alone before and all three now. Bursts of 5 to
  65 ms in which 70% is lost, on all alike: a film 116 to 148 ms, now 71 to 104; 60 pictures
  144 to 259, now 102 to 137. Shared 10 Mbit/s: a film 566, now 167 to 173. Shared 20 Mbit/s
  and 60 pictures: 165 to 434, now 183 to 252: no better, as the copies stop there. (The
  simulation makes two connections alone worse than they were at that table.)
- It was half a second at first: the whole first picture makes such a queue on any line, and
  in 3 of 9 simulated sessions the copies stopped right after connecting. Now in 0 of 8, and
  shared lines of 10 and 20 Mbit/s are as before.
- Tried without gain (2026-12-26): the second connection's copy 40 or 70 ms after the others,
  to miss a burst that takes all three. On the same four series of bursts, of 7500 pictures
  each, 142 came over 80 ms late at once and 143 with 40 ms; over 120 ms, 63 and 58.
- A lost packet of the internet's is no full line. SCTP slows down (by 15%, not half, and
  never under 64 KB in flight) only when the shortest round trip of half a second grew by
  60 ms, or 5% is lost. A packet counts as lost when one sent a third of a round trip
  later came; that grows when packets thought lost turn out late. Without these, a video
  of 60 pictures a second with 8 ms of jitter stood still more often than over two
  connections (`rtc/sim_test.xo`). It speeds up by an eighth each round trip: by a packet
  each, a video waited up to half a minute in the sender after the line had been full.
- When UDP ends, the second connection comes back, and UDP is tried again after 5 s,
  then more seldom. The panel's switch
  "UDP" (there when the hub has it) turns it off; "Two connections" is then as before.

**Two lines, one on each half** (2026-12-26). The page's line ends at the hub
(`serve_cross_udp`, `Crossing.fly`), and the computer has one of its own to the hub
(`rtc/pipe.xo`, `serve_own_udp`): what is lost is sent again from the near end, after 26 ms
and not 52. The hub passes each message on by all ways when the first copy is there.

- The computer's line: SCTP as to a page, without its beginning, each packet sealed with
  AES-128-GCM. The hub gives the key (32 bytes) with the request for the screen, over TLS;
  each start and each way has a key of its own from that (HMAC), and an older start or a
  number seen before is dropped.
- The hub reads what it passes on over UDP too now, as it always did on the connections.
- Both the hub and the computer stop the copies when the line is full (`Copies`).
- An older computer has only its connections to the hub; an older hub still gets the
  computer's line to the page, as described above.
- Simulated, bursts of 5 to 65 ms on both halves, a video of 60 pictures, four pairs of 50 s at
  the same time, 12600 pictures each: over 80 ms late 360 before and 46 now, over 120 ms 192
  and 3, stalls 16 and 0; the hold 177 to 191 ms before, 141 to 160 now. Shared 10 Mbit/s,
  slowest 5% of the round trips, five pairs: 233 to 288 before, 160 to 231 now.
- With the page's half alone changed, losses on the computer's half made the worst longer
  (187 ms before, 296 then): TCP was alone there.
- The hub works more: with 60 pictures a second 14% of a core of an M series Mac, 9% before.
  At first it was 22 to 27%, as each packet went through the relay's socket once more. A
  shared-cpu-1x of Fly's has 6.25% of a core for good and saves up 500 s for more
  (docs.fly.io/machines/cpu-performance): `fly_instance_cpu_throttle` tells when that is gone.
  Not measured there yet.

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
