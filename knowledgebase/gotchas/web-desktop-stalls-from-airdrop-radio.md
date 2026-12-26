# The remote desktop stalls on a Mac's Wi-Fi: Handoff and AirDrop

Observed: 2026-12-25, viewing from a MacBook on Wi-Fi.

**Symptom.** Stalls of 100 to 250 ms and pictures that come 40 ms uneven, with one
connection, with two and over UDP alike. "Slowest 5%" in the panel stays near 120 ms. Over
UDP the panel says "on the way", which is either half.

**Cause.** AWDL, the radio link of AirDrop, Handoff and AirPlay, takes the Wi-Fi off its
channel again and again. Nothing is lost, so neither a second connection nor spare packets help.

**Check.** On the viewing Mac, ping the hub for a minute (`ping -c 300 -i 0.2 HOST`), then
again while `sudo ifconfig awdl0 down` runs every second (macOS turns it on again).
`sudo ifconfig awdl0 up` at the end. Seen: 32 of 300 answers over 60 ms, then 2 of 299.

**Fix.** Handoff off on the viewing Mac (System Settings, General, AirDrop & Handoff) was
enough: no stall in 4 minutes, slowest 5% 77 ms instead of 106 to 120, pictures held 55 ms instead of
114 to 128. Else AirDrop and AirPlay Receiver too, a cable, or the Wi-Fi on AWDL's own
channel (not tried).
