# 2.3.1 Live TV comparison build

Settings → Live TV Stream → Classic (1.3.1) prefers the original result fields for live channels. Standard remains the default. Reopen the channel after switching. Auto shows the highest track reported by the current player. The badge shows current playback. No live HD or speed gain has been verified. Earlier measurements apply only to their original versions.

# 2.3.0 verification
15 offline Node tests passed. Coverage includes account isolation, provider fixtures, OTT and live manifest handling, Chrome handoff validation, download permissions, shared image cancellation, image preference persistence, cache paths, stream replacement and immediate catalogue pause reset. See PERFORMANCE-REPORT.md for the Edge renderer smoke test.

Pending field verification covers live provider sessions, physical Hindi output, multi-minute buffering, reconnect across real outages, metered usage and an in-place upgrade. Test on a separate Windows profile before public distribution.
