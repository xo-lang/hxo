# The desktop's video stays grainy after a big change

Observed 2026-12-24, on a Mac, H.264 with VideoToolbox's low latency rate control.

**Symptom.** After an app is maximized, parts of the picture stay grainy, though
nothing moves any more.

**Cause.** The helper sent the picture 8 more times to sharpen it. After a big
change the encoder has spent its budget, and those frames are tiny or left out:
the worst tenth of the picture stopped at about 30 dB, on any line. So small
frames do not mean that a picture is done.

**Fix.** Go on for 1.5 s at least, with 2.5 times the bit rate while the line
keeps up. Then 50 dB, and 42 dB after 0.4 to 0.9 s at 2 MB/s and more, 1.5 to 1.8 s
at 1 MB/s (simulated lines, 90 ms there and back, text pages at 3024x1594).

**What came with it.** Once a picture is sharp, the encoder makes the next change
as good: over 1 MB for the first frames, 0.3 s late on a 3.4 MB/s line. Hence the
limit on quality (`MinAllowedFrameQP`) while a big change begins.
