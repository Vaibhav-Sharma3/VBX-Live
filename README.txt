VBX Live 1.3.1  |  Windows 11 x64  |  Independent Windows player
Based on JTV by Ayush (F-e-n-y-x) and contributors
https://github.com/F-e-n-y-x/JioTV-AndroidTV-

Start here

1. Close any older player and allow about ten seconds for it to exit.
   Run VBX-Live-Setup-1.3.1.exe and select Next. Choose a drive from the
   list or Browse to a parent folder. Setup appends VBX Live. You can also
   type the final local folder directly, for example E:\Apps\VBX Live.
   Leave the default unchanged to install in %LOCALAPPDATA%\Programs\VBX Live.
   Use a writable local folder on a drive that will stay connected.
   Confirm the destination, click Install (Update for 1.3.0), then Open VBX Live.
   Updating an installed 1.3.0 replaces that version and refreshes shortcuts.
   The installation location is for the player only. The shared profile and
   browser cache stay under %LOCALAPPDATA%\JTV Desktop for compatibility.
   To relocate after installing 1.3.1, uninstall it and rerun this wizard.
   Open VBX Live from Start or the Desktop. Run setup again to repair it.
   To remove it, choose Settings > Apps > Installed apps > VBX Live > Uninstall.
   Your old portable player and shared profile are left in place. Sign out
   in the player first if you want to remove the saved login.
   Requires your existing Node.js 24 LTS and Google Chrome or Microsoft Edge.
2. On the sign-in screen, you can try "Test video without signing in".
   The bundled four-second video shows
   a blue screen saying "Playback test" in a loop. Use Back to return.
   This checks local playback only. It does not contact Jio or test your plan.
3. For live TV, use only your own eligible Jio account. The app is an
   unofficial client. If you trust it, enter your number and choose Send OTP.
   Check the message is for the Jio sign-in you requested. Enter the OTP only
   in the app. Never share a code, login URL or session with someone else.
4. Leave "Keep me signed in on this PC" checked to remember your login.
   VBX Live reuses your saved JTV Desktop login on this Windows account. To keep
   your login, close the window with X or Alt + F4. Open this same version
   next time. The app will reuse your session while Jio accepts it.
   On a shared PC, uncheck the box before verifying the OTP.
5. Select a channel to play it. Select Guide to see programmes. Older shows
   appear only when the provider lists a replay. Use Settings to choose
   channel language, quality preference and display theme.

Keys and closing

  Up / Down     Browse or change channel
  Enter         Play the selection in the list
  /             Open search
  0-9           Type a channel number
  F             Favourite in the list or full screen while playing
  Esc / Back    Return from video
  Settings      Sign out removes this saved login from this PC
  Alt + F4      Close the window. Allow about 10 seconds before reopening.

Privacy and limits

This Windows port uses a separate Chrome or Edge app window. Its player
listens only on the laptop's loopback interface on a random port. It uses
the Android project's unofficial Jio sign-in and video service integration.
Jio may identify the login as an Android device. Only proceed if you are
comfortable with this and your service permits it. This is an unsigned
test build and has not been independently audited.

The app does not save your OTP or the phone number typed in the form.
If you keep the box checked, Windows protects the session tokens and
required account and device identifiers for your current Windows account.
The encrypted session file is %LOCALAPPDATA%\JTV Desktop\session-v1.dat.
Anyone using your unlocked Windows account can open a remembered session.
Use Settings > Sign out to forget it. A temporary connection failure
during renewal keeps the saved session. If Jio rejects or revokes it,
or if Windows cannot read it, you may need another OTP. There is no
unencrypted fallback. The app warns you if saving fails.
The browser can keep its own profile data and caches. Favourites, recent
channel IDs, language, theme and quality are shared by users of the same
Windows account in %LOCALAPPDATA%\JTV Desktop\viewing.json. The separate
browser profile lives in the same folder. No custom feeds, third-party
playlists or cloud backup of login details are included.

The live service requires internet. Availability varies with Jio access,
region, device and protected playback support. The channel catalogue may
include channels unavailable on your plan. The app does not unlock them.
Login persistence tests use simulated Jio responses and Windows encryption.
Renewal and playback with a live Jio account were not tested in this build.
When both formats are available, the player checks the first playlist and
can switch once to the other format on technical failures. Access and
licence refusals are respected. Playback requires provider authorization
and a compatible device. All listed channels may not be available.

If you need help, share just the channel name and the code in brackets.
  PLAN or CHANNEL-403     Channel access declined
  MANIFEST-404            Playlist not found
  SEGMENT-404             A piece of the video is missing
  LICENSE-403             The service declined the video licence request
  DASH-6007               Protected video licence request failed
  HLS-... or DASH-...     Player reported a stream or format error

If a window fails to connect, close it, wait for the player to exit, then
hold Shift while opening the EXE to try Microsoft Edge. Keep normal Windows
and browser security protections enabled. If only one channel fails, check
its availability in the official service. If you share an error screenshot,
hide your phone number, OTP, browser address and account details.

Source and checks

This folder contains the editable Windows client, modified server
modules, a generated local video sample, bundled media libraries, licences
and notices. About & licences in the app includes the same credits. No TV
broadcasts are bundled. licenses\CHANGES.txt lists modifications.

Developer build (Windows x64)

Requirements: Node.js 24, .NET Framework 4.x compiler and x64 CPython 3.12
with the standard msilib module. Run from this folder in PowerShell.

  .\release.ps1 -Python 'C:\path\to\python.exe'

build.ps1 compiles the app, runs its packaged self-check and the offline
test suite. installer.py creates an embedded per-user MSI. release.ps1
builds and verifies build\VBX-Live-Setup.exe without installing it.
Run python check-paths.py to check Windows Installer path resolution without
installing. The download is a renamed copy of build\VBX-Live-Setup.exe.
Keep logo.png as the 1080 x 1080 source. icon.ps1 packages it in seven sizes.
The VBX branding is supplied separately from the upstream JTV project.