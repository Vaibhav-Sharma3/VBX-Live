using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("VBX Live Uninstaller")]
[assembly: AssemblyProduct("VBX Live")]
[assembly: AssemblyCompany("VBX")]
[assembly: AssemblyVersion("2.3.1.0")]

class Uninstall : Form {
  static readonly Color Bg = Color.FromArgb(20, 22, 28), Gold = Color.FromArgb(245, 165, 46), Dim = Color.FromArgb(175, 182, 196);
  CheckBox removeData;
  Button uninstallBtn, cancelBtn;
  string installDir;

  Uninstall(string dir) {
    installDir = dir;
    Text = "Uninstall VBX Live";
    Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    FormBorderStyle = FormBorderStyle.FixedDialog;
    MaximizeBox = false;
    StartPosition = FormStartPosition.CenterScreen;
    ClientSize = new Size(480, 250);
    BackColor = Bg;
    ForeColor = Color.White;
    Font = new Font("Segoe UI", 10);

    Controls.Add(new Label {
      Text = "Uninstall VBX Live 2.3.1",
      Bounds = new Rectangle(24, 22, 430, 30),
      Font = new Font("Segoe UI", 15, FontStyle.Bold),
      ForeColor = Color.White
    });
    Controls.Add(new Label {
      Text = "This will remove VBX Live application binaries, bundled runtime, and shortcuts from:\n" + installDir,
      Bounds = new Rectangle(24, 62, 430, 48),
      ForeColor = Dim
    });

    removeData = new CheckBox {
      Text = "Also remove saved Jio session & database (user download folders are preserved)",
      Bounds = new Rectangle(24, 124, 430, 26),
      ForeColor = Color.White,
      Checked = false
    };
    Controls.Add(removeData);

    cancelBtn = new Button {
      Text = "Cancel",
      Bounds = new Rectangle(240, 186, 100, 36),
      FlatStyle = FlatStyle.Flat,
      BackColor = Color.FromArgb(45, 48, 58),
      ForeColor = Color.White
    };
    cancelBtn.FlatAppearance.BorderSize = 0;
    cancelBtn.Click += (s, e) => Close();

    uninstallBtn = new Button {
      Text = "Uninstall",
      Bounds = new Rectangle(352, 186, 104, 36),
      FlatStyle = FlatStyle.Flat,
      BackColor = Gold,
      ForeColor = Color.Black,
      Font = new Font("Segoe UI", 10, FontStyle.Bold)
    };
    uninstallBtn.FlatAppearance.BorderSize = 0;
    uninstallBtn.Click += (s, e) => {
      if (PerformUninstall(installDir, removeData.Checked)) {
        MessageBox.Show(this, "VBX Live has been uninstalled.", "VBX Live", MessageBoxButtons.OK, MessageBoxIcon.Information);
        Close();
      }
    };

    Controls.Add(cancelBtn);
    Controls.Add(uninstallBtn);
  }

  static void TryDeleteFile(string path) {
    try { if (File.Exists(path)) File.Delete(path); } catch {}
  }

  static void RemoveShortcuts() {
    string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    string startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "VBX Live");
    TryDeleteFile(Path.Combine(desktop, "VBX Live.lnk"));
    TryDeleteFile(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "VBX Live.lnk"));
    try {
      if (Directory.Exists(startMenu)) {
        TryDeleteFile(Path.Combine(startMenu, "VBX Live.lnk"));
        TryDeleteFile(Path.Combine(startMenu, "Uninstall VBX Live.lnk"));
        if (!Directory.EnumerateFileSystemEntries(startMenu).Any()) Directory.Delete(startMenu, false);
      }
    } catch {}
  }

  public static bool PerformUninstall(string dir, bool purgeUserData) {
    foreach (var p in Process.GetProcessesByName("VBX Live")) {
      try { p.Kill(); p.WaitForExit(3000); } catch {}
    }

    string[] ownedFiles = {
      "VBX Live.exe",
      @"runtime\node.exe",
      "README.md",
      "THIRD-PARTY-LICENSES.txt",
      "install-manifest.txt"
    };
    foreach (string rel in ownedFiles) {
      TryDeleteFile(Path.Combine(dir, rel));
    }
    try {
      string rt = Path.Combine(dir, "runtime");
      if (Directory.Exists(rt) && !Directory.EnumerateFileSystemEntries(rt).Any()) Directory.Delete(rt, false);
    } catch {}

    RemoveShortcuts();

    try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\VBX\Live", false); } catch {}
    try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\VBXLive", false); } catch {}

    if (purgeUserData) {
      string userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "VBX Live 2.0");
      try { if (Directory.Exists(userData)) Directory.Delete(userData, true); } catch {}
    }

    // Schedule self-delete of uninstaller and removal of empty install directory only
    string self = Assembly.GetExecutingAssembly().Location;
    try {
      var psi = new ProcessStartInfo("cmd.exe", "/c ping -n 2 127.0.0.1 >nul & del /f /q \"" + self + "\" & rmdir \"" + dir + "\" 2>nul") {
        CreateNoWindow = true,
        UseShellExecute = false
      };
      Process.Start(psi);
    } catch {}

    return true;
  }

  [STAThread]
  static int Main(string[] args) {
    string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? "";
    if (args.Any(a => a.Equals("/silent", StringComparison.OrdinalIgnoreCase) || a.Equals("--silent", StringComparison.OrdinalIgnoreCase))) {
      bool purge = args.Any(a => a.Equals("/removedata", StringComparison.OrdinalIgnoreCase) || a.Equals("--removedata", StringComparison.OrdinalIgnoreCase));
      PerformUninstall(dir, purge);
      return 0;
    }
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new Uninstall(dir));
    return 0;
  }
}
