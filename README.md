# VBX Live for Windows

**Live TV, catch-up and OTT in one Windows 11 player.** Find a channel by number, pick an episode or resume a show from Continue Watching.

[**Download Windows setup**](https://github.com/Vaibhav-Sharma3/VBX-Live/releases/download/v2.3.1/VBX-Live-Setup-2.3.1.exe) · [Portable ZIP](https://github.com/Vaibhav-Sharma3/VBX-Live/releases/download/v2.3.1/VBX-Live-2.3.1-Portable.zip) · [All releases](https://github.com/Vaibhav-Sharma3/VBX-Live/releases) · [Build from source](BUILD-INSTRUCTIONS.md)

![VBX Live channel browser with fictional programme listings](docs/vbx/live.png)

*Channel browser from v1.3.1 with demo listings. The current interface also includes OTT browsing.*

## What's new since v1.3.1

| Feature | How to use it |
| --- | --- |
| Movies and web series | Browse by provider, search titles and pick a season or episode. |
| Live TV stream selection | Open Settings → Live TV Stream. Standard is the default. Classic restores the original preference for live stream URLs. Reopen the channel to compare. |
| Picture quality | Auto shows the highest track the player detects. The playback badge shows the current resolution. HD channel names do not guarantee 1080p. |
| Audio and subtitles | Choose from available tracks and set preferred languages. |
| Artwork data usage | Choose Data Saver in poster and logo settings to request smaller images where supported. |
| Chrome playback | Open supported episodes in Chrome or copy a private, single-use playback link. Keep VBX running on the same PC and open the link within 60 seconds. |
| Downloads | Queue and resume eligible files. Streaming-only titles still require a connection. |

Playback startup now overlaps stream requests with player cleanup and cancels stale requests on channel changes. Actual speed depends on the network, device and provider. See [measurements](PERFORMANCE-REPORT.md) for earlier local tests.

## Install and watch

1. On Windows 11 x64, install Chrome or Edge and close any running copy of VBX Live.
2. Run the installer or extract the entire portable ZIP and open **VBX Live.exe**. The Node.js runtime is included. The installer is unsigned.
3. Try the bundled sample without an account. For online viewing, sign in with your own eligible Jio account. Availability depends on your plan, region and device.
4. Open Live TV and search by name or number. Use the guide to find replayable programmes. For variable connections, leave Default Picture Quality on Auto.

To check the download, run `Get-FileHash .\VBX-Live-Setup-2.3.1.exe -Algorithm SHA256` in PowerShell and compare it with the release checksum file.

## Privacy and support

VBX uses a local player service. Saved login sessions use Windows DPAPI. History and preferences can remain on the PC, including when using the portable build. Sign out on shared computers. [Privacy notes](PRIVACY-REPORT.md) · [Provider limitations](PROVIDER-COMPATIBILITY.md)

[Report a playback issue](https://github.com/Vaibhav-Sharma3/VBX-Live/issues/new) with the version, channel name, stream mode, highest available quality and steps to reproduce. Never share phone numbers, OTPs, playback links, session files or unredacted logs.

If VBX Live helps you watch on Windows, a GitHub star helps others find it.

## Development

Run `node --test --test-isolation=none tests/core.test.mjs tests/integration.test.mjs` with Node.js 24. [Change history](CHANGELOG.md) · [Test notes](TESTING-REPORT.md) · [Third-party licences](THIRD-PARTY-LICENSES.txt)

## Credits & licence

**Windows port and VBX Live branding** by [Vaibhav Sharma](https://github.com/Vaibhav-Sharma3). Based on [JTV for Android TV](https://github.com/F-e-n-y-x/JioTV-AndroidTV-) by **Ayush (F-e-n-y-x) and JTV contributors**.

The project uses [hls.js](https://github.com/video-dev/hls.js), [Shaka Player](https://github.com/shaka-project/shaka-player) and [Anek](https://github.com/EkType/Anek). Third-party components retain their respective licences.

[Apache License 2.0](./LICENSE) &nbsp; ┬╖ &nbsp; [Original notices](./licenses/NOTICE) &nbsp; ┬╖ &nbsp; [Changes from upstream](./licenses/CHANGES.txt) &nbsp; ┬╖ &nbsp; [Bundled licences](./licenses)

VBX Live is independent of Reliance and Jio. It does not host or redistribute TV broadcasts. All trademarks belong to their respective owners.
Additional adaptations include JioTV-Go. See the bundled [notices](licenses/NOTICE).
