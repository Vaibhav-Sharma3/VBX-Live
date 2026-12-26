using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("VBX Live")]
[assembly: AssemblyProduct("VBX Live")]
[assembly: AssemblyCompany("VBX")]
[assembly: AssemblyDescription("VBX Live 2.3.1 - Independent Windows Live TV & OTT Player")]
[assembly: AssemblyVersion("2.3.1.0")]
[assembly: AssemblyFileVersion("2.3.1.0")]

static class Desktop {
  static int SessionCodec(bool protect) {
    byte[] input = new byte[262145], payload = null, result = null;
    try {
      if (!Console.IsInputRedirected || !Console.IsOutputRedirected) return 10;
      int length = 0;
      using (var stream = Console.OpenStandardInput()) {
        while (length < input.Length) {
          int n = stream.Read(input, length, input.Length - length);
          if (n == 0) break;
          length += n;
        }
      }
      if (length == 0 || length >= input.Length) return 11;
      payload = new byte[length];
      Buffer.BlockCopy(input, 0, payload, 0, length);
      byte[] purpose = Encoding.UTF8.GetBytes("VBX Live / remembered session / v2");
      result = protect
        ? ProtectedData.Protect(payload, purpose, DataProtectionScope.CurrentUser)
        : ProtectedData.Unprotect(payload, purpose, DataProtectionScope.CurrentUser);
      using (var output = Console.OpenStandardOutput()) {
        output.Write(result, 0, result.Length);
        output.Flush();
      }
      return 0;
    } catch (CryptographicException) {
      return 12;
    } catch (Exception) {
      return 13;
    } finally {
      Array.Clear(input, 0, input.Length);
      if (payload != null) Array.Clear(payload, 0, payload.Length);
      if (result != null) Array.Clear(result, 0, result.Length);
    }
  }

  static string FindNode() {
    string exeDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? "";
    string bundled1 = Path.Combine(exeDir, @"runtime\node.exe");
    if (File.Exists(bundled1)) return bundled1;
    string bundled2 = Path.Combine(exeDir, "node.exe");
    if (File.Exists(bundled2)) return bundled2;

    var install = Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Node.js", "InstallPath", null) as string;
    if (!String.IsNullOrWhiteSpace(install) && Path.IsPathRooted(install) && !install.StartsWith(@"\\")) {
      var installed = Path.Combine(install, "node.exe");
      if (File.Exists(installed)) return installed;
    }
    string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string[] candidates = {
      Path.Combine(pf, @"nodejs\node.exe"),
      Path.Combine(local, @"Programs\nodejs\node.exe")
    };
    foreach (string c in candidates) {
      if (File.Exists(c)) return c;
    }
    string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
    foreach (string dir in pathEnv.Split(';')) {
      if (String.IsNullOrWhiteSpace(dir)) continue;
      try {
        string p = Path.Combine(dir.Trim(), "node.exe");
        if (File.Exists(p)) return p;
      } catch {}
    }
    return null;
  }

  static int Error(string text, bool test) {
    if (!test) MessageBox.Show(text, "VBX Live", MessageBoxButtons.OK, MessageBoxIcon.Information);
    return 1;
  }

  [STAThread]
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == "--protect-session") return SessionCodec(true);
    if (args.Length == 1 && args[0] == "--unprotect-session") return SessionCodec(false);
    bool test = args.Length == 1 && args[0] == "--check";
    bool acquired;
    using (var guard = new Mutex(true, @"Local\VBXLive20_" + (test ? "check" : "app"), out acquired)) {
      if (!acquired) {
        return Error("VBX Live is already open. Switch to its window or wait a few seconds if you just closed it.", test);
      }
      try {
        string node = FindNode();
        if (node == null) {
          return Error("VBX Live runtime component (node.exe) was not found. Reinstall VBX Live to repair.", test);
        }
        var info = new ProcessStartInfo(node, "--input-type=module -" + (test ? " --check" : ""));
        info.WorkingDirectory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? Environment.GetFolderPath(Environment.SpecialFolder.System);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        foreach (var name in new string[] { "NODE_OPTIONS", "NODE_PATH", "NODE_TLS_REJECT_UNAUTHORIZED", "NODE_DEBUG", "SSLKEYLOGFILE", "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY" }) {
          info.EnvironmentVariables.Remove(name);
        }
        info.EnvironmentVariables["VBX_EDGE"] = !test && (Control.ModifierKeys & Keys.Shift) != 0 ? "1" : "0";
        info.EnvironmentVariables["VBX_LAUNCHER"] = Assembly.GetExecutingAssembly().Location;

        using (var process = Process.Start(info)) {
          process.ErrorDataReceived += (sender, data) => {};
          process.BeginErrorReadLine();
          using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("player.gz"))
          using (var gz = new GZipStream(resource, CompressionMode.Decompress))
          using (var output = process.StandardInput.BaseStream) {
            gz.CopyTo(output);
          }
          var status = process.StandardOutput.ReadToEnd();
          process.WaitForExit();
          if (process.ExitCode == 4) return Error("The player window could not connect. Wait 10 seconds and reopen VBX Live. Hold Shift while opening to try Microsoft Edge.", test);
          if (process.ExitCode == 3) return Error("VBX Live requires Google Chrome or Microsoft Edge on Windows 11.", test);
          if (process.ExitCode != 0 || (test && !status.Contains("READY"))) {
            return Error("VBX Live could not start cleanly. Try reinstalling or repairing VBX Live.", test);
          }
          return 0;
        }
      } catch (Exception) {
        return Error("Could not start VBX Live.", test);
      } finally {
        guard.ReleaseMutex();
      }
    }
  }
}
