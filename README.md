<p align="center">
  <img src="./web/vbx.png" width="84" height="84" alt="VBX">
</p>

<h1 align="center">VBX Live</h1>

<p align="center">
  <strong>Live TV on Windows, one keystroke away.</strong><br>
  An independent, open-source JioTV client for Windows 11.
</p>

<p align="center">
  <a href="https://github.com/Vaibhav-Sharma3/VBX-Live/releases"><img alt="Windows x64 installer in Releases" src="https://img.shields.io/badge/Windows_x64-Get_installer-FFB13B?style=for-the-badge&amp;logo=github&amp;logoColor=white&amp;labelColor=19191D"></a>
  <a href="#installation"><img alt="Installation guide" src="https://img.shields.io/badge/Installation_guide-34343D?style=for-the-badge"></a>
</p>

<p align="center">
  <img alt="Version 1.3.1" src="https://img.shields.io/badge/version-1.3.1-6775CE?style=flat-square">
  <a href="./LICENSE"><img alt="Apache License 2.0" src="https://img.shields.io/badge/license-Apache_2.0-177D72?style=flat-square"></a>
  <a href="https://github.com/Vaibhav-Sharma3/VBX-Live/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Vaibhav-Sharma3/VBX-Live?style=flat-square&amp;color=F5A52E&amp;label=stars"></a>
  <a href="https://github.com/Vaibhav-Sharma3/VBX-Live/releases"><img alt="Release asset downloads" src="https://img.shields.io/github/downloads/Vaibhav-Sharma3/VBX-Live/total?style=flat-square&amp;color=3876AE&amp;label=downloads"></a>
</p>

<p align="center">
  <a href="#watch">Features</a> &nbsp; · &nbsp;
  <a href="#shortcuts">Shortcuts</a> &nbsp; · &nbsp;
  <a href="#privacy">Privacy</a> &nbsp; · &nbsp;
  <a href="#help">Help</a> &nbsp; · &nbsp;
  <a href="#build">Build from source</a>
</p>

![VBX Live in dark mode with a channel list, favourites and the evening programme guide](./docs/vbx/live.png)

<p align="center"><em>Live TV in dark mode. The channels and programmes shown here are fictional demo data.</em></p>

## Watch

Press <kbd>/</kbd>, type a channel name and hit <kbd>Enter</kbd>. If you already know the channel number, just type it. While you watch, use <kbd>↑</kbd> and <kbd>↓</kbd> to switch channels without returning to the list.

| Find a channel | Make it yours | Keep watching |
| --- | --- | --- |
| Search by name, number, category or language. Check what's on now and what's coming up in **Guide**. | Star channels with **F**, revisit **Recent**, and switch between light and dark themes. | Go full screen or use **PiP** while you work, where supported. Choose a quality level or audio track when the stream offers it. |

**Missed the start?** Open **Guide**, select the channel and look for a programme marked **Replay**. Replay depends on availability from the provider.

<details>
<summary><strong>See the light theme, sign-in screen and Windows installer</strong></summary>

| TV guide · Light mode | Sign in · Dark mode |
| :---: | :---: |
| [![Light theme with a sample TV guide](./docs/vbx/guide.png)](./docs/vbx/guide.png) | [![Sign-in screen with the offline test option](./docs/vbx/signin.png)](./docs/vbx/signin.png) |

<p align="center">
  <img src="./docs/vbx/setup.png" width="630" alt="VBX Live setup with the drive selector, folder field and Browse button">
</p>

</details>

## Installation

**Windows 11 x64** &nbsp; · &nbsp; [Node.js 24 LTS](https://nodejs.org/en/download) &nbsp; · &nbsp; **Google Chrome or Microsoft Edge**

VBX Live opens in its own window using your installed browser. Setup uses your existing Node.js and browser installations. You don't need Python or a compiler to watch.

1. Close any older VBX Live or JTV Desktop window. Allow about 10 seconds for it to exit.
2. Open [Releases](https://github.com/Vaibhav-Sharma3/VBX-Live/releases) and look under **Assets** for `VBX-Live-Setup-1.3.1.exe`. The installer is unsigned. Review the source and verify the file before running it.
3. Choose **Next**. Pick a drive, click **Browse**, or type a folder such as `E:\Apps\VBX Live`. Check the final path.
4. Choose **Install** or **Update**, then **Open VBX Live**. You can launch it later from the Desktop or Start menu.

<details>
<summary><strong>Verify the v1.3.1 installer with PowerShell</strong></summary>

Run this in the folder containing the downloaded installer.

```powershell
Get-FileHash -LiteralPath '.\VBX-Live-Setup-1.3.1.exe' -Algorithm SHA256
```

The SHA-256 hash of the original v1.3.1 build is

```text
87DE1E86E553A04A82F940FE632B737A06DB1B0A1D1395EA5AB7FA3D0D7DB7FE
```

If the values differ, stop and check the release. This checksum identifies the file. It does not verify the publisher.

</details>

<details>
<summary><strong>Update, move, repair or uninstall</strong></summary>

- **Upgrade from 1.3.0** — Choose the destination in the new wizard and select **Update**.
- **Repair 1.3.1** — Run the same installer again. Repair uses your current location.
- **Move 1.3.1** — Uninstall the app, then run setup and choose the new drive.
- **Uninstall** — Open **Windows Settings → Apps → Installed apps → VBX Live → Uninstall**. Sign out first if you want to remove the remembered session. Uninstalling leaves your viewing profile in place.

</details>

### First launch

**Try it without an account.** Select **Test video without signing in**. A blue four-second clip loops until you go back. This checks local playback only.

**Watch live TV.** Use your own eligible Jio number, select **Send OTP** and enter the code in the app. On a shared PC, clear **Keep me signed in on this PC** before verifying the code.

> [!IMPORTANT]
> VBX Live is an unofficial client. An internet connection and eligible Jio account are required for live TV. Your plan, location, device and protected playback support determine what plays. A channel can appear in the guide even if playback is unavailable.

## Shortcuts

| Key | In the channel list | While watching |
| --- | --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> | Move the selection | Change channel |
| <kbd>F</kbd> | Add or remove a favourite | Toggle full screen |
| <kbd>0</kbd>–<kbd>9</kbd> | Tune by number | Tune by number |
| <kbd>/</kbd> | Search | — |
| <kbd>Enter</kbd> | Play the selection | — |
| <kbd>Space</kbd> | — | Play or pause |
| <kbd>Esc</kbd> | Leave search or the guide | Back to the list |

## Privacy

- The Windows launcher starts a local player service and uses a dedicated Chrome or Edge profile. The service listens on the PC's loopback interface. Sign-in and live streams still use the internet.
- The app sends your number and OTP to Jio for sign-in. It uses the upstream project's unofficial integration, so Jio may identify the session as an Android device. Use it only where your service terms permit.
- With remembered sign-in enabled, Windows protects the saved session for your Windows account. Anyone using that unlocked account may be able to watch. **Settings → Sign out** removes the saved session.
- Your session, viewing preferences and browser profile stay under `%LOCALAPPDATA%\JTV Desktop` for compatibility with earlier versions, even if you install the player on another drive.

**Never post an OTP, phone number, login URL, session file or browser profile in an issue.**

## Help

<details>
<summary><strong>The installer is missing from Releases</strong></summary>

Look for the Windows `.exe` under **Assets**. If only source archives are listed, a Windows installer has not been attached to that release. You can [build from source](#build) instead.

</details>

<details>
<summary><strong>The app will not open or the player cannot connect</strong></summary>

Check that Node.js 24 and Chrome or Edge are installed. Close the player, wait 10 seconds and reopen it. Hold **Shift** while launching VBX Live to try Edge. Keep browser and Windows security protections enabled.

</details>

<details>
<summary><strong>Some channels work, but another channel will not play</strong></summary>

Try the same channel in the official service. Record the error code if VBX Live shows one.

| Code | What it means |
| --- | --- |
| `PLAN` or `CHANNEL-403` | The service declined channel access. |
| `MANIFEST-404` or `SEGMENT-404` | The playlist or part of the stream could not be found. |
| `LICENSE-403` or `DASH-6007` | The protected video licence request was declined or failed. |

A successful offline test cannot confirm live channel access.

</details>

<details>
<summary><strong>Why am I being asked for another OTP?</strong></summary>

Check that you selected **Keep me signed in on this PC** and reopened the app under the same Windows account. Closing the window keeps an eligible session. Signing out removes it. Jio can also expire or revoke a session.

</details>

## Build

Developers need Windows x64, Node.js 24, the 64-bit .NET Framework 4.x C# compiler and **64-bit CPython 3.12** with `msilib`. Run PowerShell in the repository root.

```powershell
# Build the player and run the offline tests
.\build.ps1

# Build the player, MSI and setup wizard with your Python 3.12 executable
.\release.ps1 -Python 'C:\Path\To\Python312\python.exe'
```

The build produces `build\VBX Live.exe` and `build\VBX-Live-Setup.exe`. The release installer has the version added to its filename. See the [build notes](./README.txt) for more detail.

<details>
<summary><strong>Project map and test coverage</strong></summary>

| Component | Source |
| --- | --- |
| Windows launcher and saved-session protection | [Desktop.cs](./Desktop.cs) |
| Browser window and local service | [desktop.mjs](./desktop.mjs) · [server.mjs](./server.mjs) |
| Player, guide and keyboard controls | [web](./web) |
| Adapted JTV modules | [adapted](./adapted) |
| Session persistence | [session-store.mjs](./session-store.mjs) |
| Setup wizard and MSI | [Setup.cs](./Setup.cs) · [installer.py](./installer.py) |

The v1.3.1 build passed **22 offline tests**. [Player checks](./checks.mjs), [session checks](./session-checks.mjs) and [playback checks](./playback-checks.mjs) cover local behaviour with test data. [Installer path checks](./check-paths.py) verify path resolution without installing the app. These checks do not certify live channels or a fresh Windows install.

</details>

## Contribute

[Report a bug](https://github.com/Vaibhav-Sharma3/VBX-Live/issues/new) with the app version, Windows version, browser, steps to reproduce and any error code. Crop private details from screenshots. For a code change, open a focused pull request and include the checks you ran.

## Credits & licence

**Windows port and VBX Live branding** by [Vaibhav Sharma](https://github.com/Vaibhav-Sharma3). Based on [JTV for Android TV](https://github.com/F-e-n-y-x/JioTV-AndroidTV-) by **Ayush (F-e-n-y-x) and JTV contributors**.

The project uses [hls.js](https://github.com/video-dev/hls.js), [Shaka Player](https://github.com/shaka-project/shaka-player) and [Anek](https://github.com/EkType/Anek). Third-party components retain their respective licences.

[Apache License 2.0](./LICENSE) &nbsp; · &nbsp; [Original notices](./licenses/NOTICE) &nbsp; · &nbsp; [Changes from upstream](./licenses/CHANGES.txt) &nbsp; · &nbsp; [Bundled licences](./licenses)

VBX Live is independent of Reliance and Jio. It does not host or redistribute TV broadcasts. All trademarks belong to their respective owners.
