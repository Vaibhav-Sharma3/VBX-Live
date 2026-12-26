# Build Instructions (VBX Live 2.3.1 — Windows x64)

## Prerequisites
1. **Windows 11 x64**
2. **.NET Framework 4.x C# Compiler** (`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`)
3. **Node.js 24 LTS x64** (used for tests, bundling, and packaged into `runtime\node.exe`)
4. **PowerShell 5.1+**

No Python, WiX, Inno Setup, or external npm runtime packages are required.

## Run Automated Offline Tests
```powershell
cd "C:\path\to\VBX-Live"
node --test --test-isolation=none tests\core.test.mjs tests\integration.test.mjs
```

## Build Complete 2.3.1 Release Package
```powershell
cd "C:\path\to\VBX-Live"
powershell.exe -ExecutionPolicy Bypass -File .\native\build-release.ps1
```

### Build Outputs in `release-2.3.1/` (preserving `release/` 2.0.0 and `release-2.1.0/` untouched)
1. `VBX-Live-Setup-2.3.1.exe` — Windows x64 installation, repair, and 2.2.3->2.3.1 upgrade wizard
2. `VBX-Live-2.3.1-Portable.zip` — Portable Windows x64 bundle
3. `VBX-Live-Source-2.3.1.zip` — Clean source archive (excludes `.sqlite`, DPAPI sessions, `build/`, and probe scripts)
4. Documentation & verification reports (`README.md`, `CHANGELOG.md`, `TESTING-REPORT.md`, `PERFORMANCE-REPORT.md`, `PROVIDER-COMPATIBILITY.md`, `BUILD-INSTRUCTIONS.md`, `THIRD-PARTY-LICENSES.txt`)
5. `SHA256SUMS.txt` — SHA-256 checksums for all distributable release files
