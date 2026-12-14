$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    & .\icon.ps1
    node pack.mjs
    if ($LASTEXITCODE) { throw 'Could not package the player' }
    node --check build/desktop.mjs
    if ($LASTEXITCODE) { throw 'Invalid player bundle' }
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /platform:x64 /target:winexe /win32icon:build\vbx.ico /resource:build\player.gz,player.gz '/out:build\VBX Live.exe' /r:System.Windows.Forms.dll /r:System.Security.dll Desktop.cs
    if ($LASTEXITCODE) { throw 'Windows compilation failed' }
    $test=Start-Process -FilePath "$PWD\build\VBX Live.exe" -ArgumentList '--check' -WindowStyle Hidden -PassThru -Wait
    if ($test.ExitCode -ne 0) { throw 'EXE self-check failed' }
    Write-Output 'Compiled. Packaged player self-check passed.'
    node --test --test-isolation=none checks.mjs session-checks.mjs playback-checks.mjs
    if ($LASTEXITCODE) { throw 'Offline tests failed' }
} finally { Pop-Location }
