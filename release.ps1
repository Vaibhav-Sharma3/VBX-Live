param([string]$Python='python')
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    & .\build.ps1
    & $Python .\installer.py
    if($LASTEXITCODE){throw 'MSI packaging failed'}
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /platform:x64 /target:winexe /win32icon:build\vbx.ico /resource:build\VBX-Live.msi,VBX-Live.msi /resource:web\vbx.png,logo.png /out:build\VBX-Live-Setup.exe /r:System.Drawing.dll /r:System.Windows.Forms.dll Setup.cs
    if($LASTEXITCODE){throw 'Wizard build failed'}
    $test=Start-Process -FilePath "$PWD\build\VBX-Live-Setup.exe" -ArgumentList '--check' -WindowStyle Hidden -PassThru -Wait
    if($test.ExitCode){throw "Setup check failed $($test.ExitCode)"}
    Write-Output 'Setup package verified.'
} finally {Pop-Location}
