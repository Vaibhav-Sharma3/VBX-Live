# VBX Live 2.3.0 performance
Two completed runs on 2.2.3 and three on 2.3.0 settings, six alternating OTT / channel starts each. Local Edge headless, fresh browser profiles, mock tune response, one bundled four-second HLS segment, 250 ms between rendered frame and next switch. The first two 2.3 runs preceded a pause-handler refinement. The last run used the final player. Initial browser harness attempts without a completed sequence were excluded.

| Version | Time to first rendered frame in ms | Segment HTTP requests |
|---|---|---|
| 2.2.3 | 155,179,175,66,93,171 / 150,172,166,211,181,180 | 19 for 12 starts |
| 2.3.0 | 151,66,174,49,154,161 / 262,203,176,66,168,159 / 171,187,185,167,184,170 | 18 for 18 starts |

No consistent speed gain established. The final run used one segment request per start. These are renderer tests. They exclude provider authorization, external network, DRM and long playback. Real startup and rebuffer rates are unmeasured.

For field tests compare the same channel and episode on the same connection. Separate cold and warm runs. Export after each start. firstFrameMs includes tuning, tuneMs ends at the response, stalls counts waiting events after first frame, and stallMs totals completed waits. Seeking can cause waiting events.
