# Remote desktop: Chrome on a Mac never got video

Observed: 2026-12-24

**Symptom:** the page asked for `"h264":false` and stayed on JPEG, with no
error, in a Chrome that decodes H.264 well. A headless shell without the
video hardware did get video, so tests there passed.

**Cause:** noVNC 1.7.0 decides by decoding a test picture of 32x34. Chrome
gives it to the Mac's video hardware, which cannot decode one that small
("Error during flush"; with `hardwareAcceleration: 'prefer-software'` it
works).

**Fix:** `web/desktop.js` also asks `VideoDecoder.isConfigSupported` about a
real size (3840x2160), except in Firefox, whose answer can be wrong. When
decoding fails later the page goes back to JPEG as before. Test video in the
full Chrome for Testing, not only in the headless shell.
