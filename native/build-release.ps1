$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $root

try {
  $build = Join-Path $root 'build'
  $release = Join-Path $root 'release-2.3.1'
  New-Item -ItemType Directory -Path $build, $release -Force | Out-Null

  # 1. Generate icons & bundle JS/assets
  Write-Host '[1/7] Generating icons and bundling player...'
  & powershell.exe -ExecutionPolicy Bypass -File "$PSScriptRoot\icon.ps1"
  if ($LASTEXITCODE) { throw 'icon.ps1 failed' }

  & node "$PSScriptRoot\pack.mjs"
  if ($LASTEXITCODE) { throw 'pack.mjs failed' }

  & node --check "$build\desktop.mjs"
  if ($LASTEXITCODE) { throw 'desktop.mjs syntax check failed' }

  # 2. Run offline unit & integration tests
  Write-Host '[2/7] Running offline test suite...'
  & node --test --test-isolation=none "$root\tests\core.test.mjs" "$root\tests\integration.test.mjs"
  if ($LASTEXITCODE) { throw 'Offline tests failed' }

  # 3. Compile x64 VBX Live.exe & VBX Live Uninstall.exe
  $csc = "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
  Write-Host '[3/7] Compiling VBX Live.exe and VBX Live Uninstall.exe...'
  & $csc /nologo /optimize+ /platform:x64 /target:winexe /win32icon:build\vbx.ico /resource:build\player.gz,player.gz "/out:build\VBX Live.exe" /r:System.Windows.Forms.dll /r:System.Security.dll native\Desktop.cs
  if ($LASTEXITCODE) { throw 'Desktop.cs compilation failed' }

  & $csc /nologo /optimize+ /platform:x64 /target:winexe /win32icon:build\vbx.ico "/out:build\VBX Live Uninstall.exe" /r:System.Drawing.dll /r:System.Windows.Forms.dll native\Uninstall.cs
  if ($LASTEXITCODE) { throw 'Uninstall.cs compilation failed' }

  $chkExe = Start-Process -FilePath "$build\VBX Live.exe" -ArgumentList '--check' -WindowStyle Hidden -PassThru -Wait
  if ($chkExe.ExitCode -ne 0) { throw "VBX Live.exe --check failed with $($chkExe.ExitCode)" }

  # 4. Stage payload (including bundled Node.js x64 runtime)
  Write-Host '[4/7] Staging payload with bundled Node.js runtime...'
  $nodePath = (Get-Command node.exe).Source
  $stage = Join-Path $build 'stage'
  if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
  New-Item -ItemType Directory -Path "$stage\runtime" -Force | Out-Null
  Copy-Item "$build\VBX Live.exe" "$stage\VBX Live.exe" -Force
  Copy-Item $nodePath "$stage\runtime\node.exe" -Force
  Copy-Item "$root\README.md" "$stage\README.md" -Force
  Copy-Item "$root\THIRD-PARTY-LICENSES.txt" "$stage\THIRD-PARTY-LICENSES.txt" -Force

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $payloadZip = Join-Path $build 'payload.zip'
  if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  # 5. Compile VBX-Live-Setup-2.3.1.exe
  Write-Host '[5/7] Compiling VBX-Live-Setup-2.3.1.exe...'
  $setupOut = Join-Path $release 'VBX-Live-Setup-2.3.1.exe'
  & $csc /nologo /optimize+ /platform:x64 /target:winexe /win32icon:build\vbx.ico "/resource:$payloadZip,payload.zip" "/resource:$build\VBX Live Uninstall.exe,VBX-Uninstall.exe" "/resource:native\logo.png,logo.png" "/out:$setupOut" /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll native\Setup.cs
  if ($LASTEXITCODE) { throw 'Setup.cs compilation failed' }

  $chkSetup = Start-Process -FilePath $setupOut -ArgumentList '--check' -WindowStyle Hidden -PassThru -Wait
  if ($chkSetup.ExitCode -ne 0) { throw "Setup.exe --check failed with $($chkSetup.ExitCode)" }

  # 6. Create Portable ZIP and clean Source ZIP
  Write-Host '[6/7] Creating Portable ZIP and clean Source ZIP...'
  $portableZip = Join-Path $release 'VBX-Live-2.3.1-Portable.zip'
  if (Test-Path $portableZip) { Remove-Item $portableZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $portableZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  $srcStage = Join-Path $build 'src-stage'
  if (Test-Path $srcStage) { Remove-Item $srcStage -Recurse -Force }
  New-Item -ItemType Directory -Path $srcStage -Force | Out-Null
  foreach ($dirName in @('src', 'web', 'native', 'tests', 'licenses')) {
    Copy-Item (Join-Path $root $dirName) (Join-Path $srcStage $dirName) -Recurse -Force
  }
  foreach ($fileName in @('package.json', 'README.md', 'CHANGELOG.md', 'TESTING-REPORT.md', 'PRIVACY-REPORT.md', 'PERFORMANCE-REPORT.md', 'PROVIDER-COMPATIBILITY.md', 'BUILD-INSTRUCTIONS.md', 'THIRD-PARTY-LICENSES.txt')) {
    if (Test-Path (Join-Path $root $fileName)) {
      Copy-Item (Join-Path $root $fileName) (Join-Path $srcStage $fileName) -Force
    }
  }
  $sourceZip = Join-Path $release 'VBX-Live-Source-2.3.1.zip'
  if (Test-Path $sourceZip) { Remove-Item $sourceZip -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory($srcStage, $sourceZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  # 7. Copy docs to release-2.3.1/ and write SHA256SUMS.txt
  Write-Host '[7/7] Finalizing release docs and SHA256SUMS.txt...'
  foreach ($doc in @('README.md', 'CHANGELOG.md', 'TESTING-REPORT.md', 'PRIVACY-REPORT.md', 'PERFORMANCE-REPORT.md', 'PROVIDER-COMPATIBILITY.md', 'BUILD-INSTRUCTIONS.md', 'THIRD-PARTY-LICENSES.txt')) {
    if (Test-Path (Join-Path $root $doc)) {
      Copy-Item (Join-Path $root $doc) (Join-Path $release $doc) -Force
    }
  }

  $sumLines = @()
  foreach ($f in (Get-ChildItem $release -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name)) {
    $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $sumLines += "$hash  $($f.Name)"
  }
  Set-Content -Path (Join-Path $release 'SHA256SUMS.txt') -Value $sumLines -Encoding UTF8

  Get-ChildItem $release | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,2)}}
} finally {
  Pop-Location
}
