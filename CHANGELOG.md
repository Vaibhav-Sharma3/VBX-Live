# 2.3.1 Live TV comparison build

Settings → Live TV Stream → Classic (1.3.1) prefers the original result fields for live channels. Standard remains the default. Reopen the channel after switching. Auto shows the highest track reported by the current player. The badge shows current playback. No live HD or speed gain has been verified. Earlier measurements apply only to their original versions.

# VBX Live 2.3.0
- Start the selected single-source manifest while the player attaches. Cancel superseded stream requests and serialize player teardown.
- Avoid duplicate early HLS fragment requests. Adjust buffering for slow networks and allow a bounded retry after a network outage.
- Defer provider logos until near the viewport. Cancel unused artwork downloads, share concurrent requests, and use asynchronous disk reads and writes for image data.
- Add Data Saver, Balanced and High Quality artwork settings, an image-only cache control and playback timing diagnostics.
- Release the catalogue pause deadline on stop and validate filenames in the artwork cache index.
- Existing episode countdown, audio and subtitle selection, browser handoff and download eligibility rules remain available.
