import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const SESSION_FIELDS = [
  'ssoToken',
  'authToken',
  'refreshToken',
  'crmid',
  'uniqueId',
  'deviceId',
  'userId',
  'displayName',
  'lastAuthRefreshSec',
  'lastSsoRefreshSec'
];

export function sanitizeSessionRecord(record) {
  if (typeof record?.ssoToken !== 'string' || !record.ssoToken.trim()) {
    throw new Error('Missing ssoToken in session');
  }
  const safe = {};
  for (const field of SESSION_FIELDS) {
    const val = record[field] ?? '';
    if (typeof val !== 'string' && typeof val !== 'number') {
      throw new Error(`Invalid session field: ${field}`);
    }
    const str = String(val);
    if (/[\r\n\0]/.test(str)) throw new Error(`Invalid characters in ${field}`);
    safe[field] = field.endsWith('Sec') ? Number(str) || 0 : str;
  }
  return safe;
}

/**
 * Protects/unprotects bytes with Windows DPAPI (CurrentUser scope).
 * Prefers the signed/compiled native launcher (--protect-session / --unprotect-session)
 * and falls back to Windows PowerShell ProtectedData only in dev mode.
 */
function runDpapiTransform(operation, inputBuffer, launcherPath) {
  if (launcherPath && path.isAbsolute(launcherPath) && fs.existsSync(launcherPath)) {
    const out = execFileSync(launcherPath, [operation], {
      input: inputBuffer,
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 256 * 1024,
      stdio: ['pipe', 'pipe', 'ignore']
    });
    if (!out.length) throw new Error('DPAPI transform produced empty output');
    return out;
  }

  // Dev-mode DPAPI using built-in Windows .NET ProtectedData via PowerShell stdin/stdout
  const mode = operation === '--protect-session' ? 'Protect' : 'Unprotect';
  const psScript = [
    'Add-Type -AssemblyName System.Security',
    '$in = [Console]::OpenStandardInput()',
    '$ms = New-Object System.IO.MemoryStream',
    '$in.CopyTo($ms)',
    '$bytes = $ms.ToArray()',
    '$entropy = [Text.Encoding]::UTF8.GetBytes("VBX Live / remembered session / v2")',
    `$res = [Security.Cryptography.ProtectedData]::${mode}($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '$out = [Console]::OpenStandardOutput()',
    '$out.Write($res, 0, $res.Length)',
    '$out.Flush()'
  ].join('; ');

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      input: inputBuffer,
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 256 * 1024,
      stdio: ['pipe', 'pipe', 'ignore']
    }
  );
  if (!out.length) throw new Error('Windows DPAPI protection failed');
  return out;
}

export function createSessionVault(directory, launcherPath = '') {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'session-v2.dat');

  return {
    load() {
      let stat;
      try {
        stat = fs.lstatSync(file);
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
      if (!stat.isFile() || stat.size === 0 || stat.size > 262144) {
        throw new Error('Invalid saved session file');
      }
      const sealed = fs.readFileSync(file);
      const plain = runDpapiTransform('--unprotect-session', sealed, launcherPath);
      try {
        const parsed = JSON.parse(plain.toString('utf8'));
        if (parsed.version !== 2 && parsed.version !== 1) throw new Error('Unsupported session version');
        return sanitizeSessionRecord(parsed.account);
      } finally {
        plain.fill(0);
      }
    },

    save(account) {
      const clean = sanitizeSessionRecord(account);
      const plain = Buffer.from(JSON.stringify({ version: 2, account: clean }), 'utf8');
      let sealed;
      try {
        if (plain.length > 131072) throw new Error('Session payload too large');
        sealed = runDpapiTransform('--protect-session', plain, launcherPath);
      } finally {
        plain.fill(0);
      }
      const tmp = `${file}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(tmp, sealed, { mode: 0o600, flag: 'wx', flush: true });
        fs.renameSync(tmp, file);
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch {}
      }
    },

    clear() {
      try {
        fs.unlinkSync(file);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  };
}
