using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("VBX Live Setup")]
[assembly: AssemblyProduct("VBX Live")]
[assembly: AssemblyCompany("VBX")]
[assembly: AssemblyVersion("2.3.1.0")]
[assembly: AssemblyDescription("VBX Live 2.3.1 Setup for Windows x64")]

class Setup : Form {
  const string Msi131 = "{5F648E92-7B47-44E4-8328-1D61410FCBBB}";
  const string Msi130 = "{B13AE621-0B56-4BD7-9888-480AD37CCEBA}";
  static readonly string DefaultFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\VBX Live");
  string Folder = DefaultFolder;
  string Player { get { return Path.Combine(Folder, "VBX Live.exe"); } }

  [DllImport("msi.dll", CharSet = CharSet.Unicode)] static extern int MsiQueryProductState(string product);
  [DllImport("msi.dll", CharSet = CharSet.Unicode)] static extern uint MsiConfigureProduct(string product, int level, int state);

  static readonly Color Gold = Color.FromArgb(245, 165, 46), Dim = Color.FromArgb(184, 190, 202);
  int page;
  bool hasOldMsi = MsiQueryProductState(Msi131) == 5 || MsiQueryProductState(Msi130) == 5;
  bool isRepair = false;
  bool isUpgrade = false;

  ComboBox drives;
  TextBox destination;
  Button browse, reset, next, back, cancel;
  Label driveLabel, folderLabel, hint, step, title, body, note;
  CheckBox chkDesktop, chkStartMenu;
  ProgressBar progress;

  static Stream Asset(string id) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(id); }

  Label TextAt(string text, int x, int y, int w, int h, float size, Color color, bool bold) {
    var l = new Label {
      Text = text,
      Bounds = new Rectangle(x, y, w, h),
      Font = new Font("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular),
      ForeColor = color,
      BackColor = Color.Transparent,
      UseMnemonic = false
    };
    Controls.Add(l);
    return l;
  }

  Button Btn(string text, int x, int width, bool main, EventHandler click) {
    var b = new Button {
      Text = text,
      Bounds = new Rectangle(x, 342, width, 38),
      FlatStyle = FlatStyle.Flat,
      BackColor = main ? Gold : Color.FromArgb(47, 50, 60),
      ForeColor = main ? Color.Black : Color.White,
      Cursor = Cursors.Hand,
      Font = new Font("Segoe UI", 10, FontStyle.Bold)
    };
    b.FlatAppearance.BorderSize = 0;
    b.Click += click;
    Controls.Add(b);
    return b;
  }

  static string GetSavedInstallDir() {
    try {
      var val = Registry.GetValue(@"HKEY_CURRENT_USER\Software\VBX\Live", "InstallDir", null) as string;
      if (!String.IsNullOrWhiteSpace(val)) return val.TrimEnd('\\');
      var uval = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\VBXLive", "InstallLocation", null) as string;
      if (!String.IsNullOrWhiteSpace(uval)) return uval.TrimEnd('\\');
    } catch {}
    return null;
  }

  static string GetInstalledVersion() {
    try {
      return (Registry.GetValue(@"HKEY_CURRENT_USER\Software\VBX\Live", "Version", null) as string) ?? "";
    } catch { return ""; }
  }

  static string WithAppName(string parent) {
    string path = Path.GetFullPath(parent);
    if (String.Equals(Path.GetFileName(path.TrimEnd('\\')), "VBX Live", StringComparison.OrdinalIgnoreCase))
      return path.TrimEnd('\\');
    return Path.Combine(path, "VBX Live");
  }

  public static string Normalize(string text) {
    string path = text.Trim().Replace('/', '\\');
    if (path.Length < 3 || !Char.IsLetter(path[0]) || path[1] != ':' || path[2] != '\\' ||
        path.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || path.IndexOfAny(new char[] { '*', '?' }) >= 0 ||
        path.IndexOf(':', 2) >= 0)
      throw new ArgumentException("Enter a full local path, for example E:\\Apps\\VBX Live.");
    foreach (string part in path.Substring(3).Split('\\')) {
      if (part.EndsWith(" ") || part.EndsWith(".") ||
          System.Text.RegularExpressions.Regex.IsMatch(part, @"^(?i:CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(\.|$)"))
        throw new ArgumentException("Choose a valid Windows folder name.");
    }
    path = Path.GetFullPath(path);
    if (path == Path.GetPathRoot(path)) path = WithAppName(path);
    path = path.TrimEnd('\\');
    if (path.Length > 225) throw new ArgumentException("Choose a shorter folder path.");
    return path;
  }

  static bool Available(DriveInfo drive) {
    try { return (drive.DriveType == DriveType.Fixed || drive.DriveType == DriveType.Removable) && drive.IsReady; }
    catch { return false; }
  }

  void SetPath(string folder) {
    destination.Text = folder;
    destination.SelectionStart = folder.Length;
    destination.ScrollToCaret();
  }

  void PickFolder(object sender, EventArgs e) {
    using (var dialog = new FolderBrowserDialog()) {
      dialog.Description = "Choose a drive or folder for VBX Live 2.3.";
      dialog.ShowNewFolderButton = true;
      try {
        string cur = Normalize(destination.Text);
        while (!Directory.Exists(cur) && Path.GetDirectoryName(cur) != null) cur = Path.GetDirectoryName(cur);
        if (Directory.Exists(cur)) dialog.SelectedPath = cur;
      } catch {}
      if (dialog.ShowDialog(this) == DialogResult.OK) {
        try { SetPath(WithAppName(dialog.SelectedPath)); }
        catch (Exception err) { MessageBox.Show(this, err.Message, Text); }
      }
    }
  }

  void InitDestination() {
    driveLabel = TextAt("Drive", 238, 126, 78, 22, 10, Dim, true);
    folderLabel = TextAt("Install folder", 332, 126, 260, 22, 10, Dim, true);
    drives = new ComboBox { Bounds = new Rectangle(240, 150, 78, 30), Font = new Font("Segoe UI", 10.5f), DropDownStyle = ComboBoxStyle.DropDownList };
    foreach (DriveInfo d in DriveInfo.GetDrives()) if (Available(d)) drives.Items.Add(d.Name);
    destination = new TextBox { Bounds = new Rectangle(334, 150, 326, 30), Font = new Font("Segoe UI", 10.5f), MaxLength = 260 };
    Controls.Add(drives);
    Controls.Add(destination);

    browse = Btn("Browse...", 542, 118, false, PickFolder); browse.Top = 188; browse.Height = 32;
    reset = Btn("Use default", 240, 120, false, delegate { SetPath(DefaultFolder); }); reset.Top = 188; reset.Height = 32;

    chkDesktop = new CheckBox { Text = "Create Desktop shortcut", Bounds = new Rectangle(240, 232, 210, 24), Checked = true, ForeColor = Color.White };
    chkStartMenu = new CheckBox { Text = "Create Start Menu shortcut", Bounds = new Rectangle(456, 232, 210, 24), Checked = true, ForeColor = Color.White };
    Controls.Add(chkDesktop);
    Controls.Add(chkStartMenu);

    hint = TextAt("", 240, 264, 420, 62, 9.2f, Dim, false);
    destination.TextChanged += delegate {
      string v = destination.Text.Trim().Replace('/', '\\');
      drives.SelectedIndex = v.Length >= 3 ? drives.FindStringExact(v.Substring(0, 3)) : -1;
    };
    drives.SelectionChangeCommitted += delegate {
      if (drives.SelectedItem != null) SetPath(WithAppName((string)drives.SelectedItem));
    };
    SetPath(Folder);
  }

  void ChooseVisibility(bool show) {
    foreach (Control c in new Control[] { driveLabel, folderLabel, drives, destination, browse, reset, chkDesktop, chkStartMenu, hint }) c.Visible = show;
    drives.Enabled = browse.Enabled = reset.Enabled = !isRepair;
    destination.ReadOnly = isRepair;
    body.Visible = note.Visible = !show;
  }

  bool ConfirmPath() {
    try {
      string path = Normalize(destination.Text);
      var drive = new DriveInfo(Path.GetPathRoot(path));
      if (!Available(drive)) throw new IOException("Choose a connected local drive.");
      if (File.Exists(path) || Directory.Exists(Path.Combine(path, "VBX Live.exe"))) {
        throw new IOException("This path is invalid or blocked by a folder named VBX Live.exe.");
      }
      if (Process.GetProcessesByName("VBX Live").Length != 0) {
        throw new IOException("Close VBX Live first and try again.");
      }
      Folder = path;
      SetPath(path);
      return true;
    } catch (Exception err) {
      MessageBox.Show(this, err.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
      return false;
    }
  }

  Setup() {
    SuspendLayout();
    Text = "VBX Live 2.3 Setup";
    Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    Font = new Font("Segoe UI", 10);
    AutoScaleDimensions = new SizeF(96, 96);
    AutoScaleMode = AutoScaleMode.Dpi;
    ClientSize = new Size(700, 405);
    StartPosition = FormStartPosition.CenterScreen;
    FormBorderStyle = FormBorderStyle.FixedDialog;
    MaximizeBox = false;
    BackColor = Color.FromArgb(20, 22, 28);

    var left = new Panel { Bounds = new Rectangle(0, 0, 210, 405), BackColor = Color.FromArgb(13, 14, 18) };
    Controls.Add(left);
    using (var stream = Asset("logo.png"))
    using (var image = Image.FromStream(stream)) {
      left.Controls.Add(new PictureBox { Image = new Bitmap(image), SizeMode = PictureBoxSizeMode.Zoom, Bounds = new Rectangle(29, 92, 152, 152) });
    }
    left.Controls.Add(new Label { Text = "VBX Live", Bounds = new Rectangle(0, 254, 210, 30), TextAlign = ContentAlignment.MiddleCenter, Font = new Font("Segoe UI", 15, FontStyle.Bold), ForeColor = Color.White });
    left.Controls.Add(new Label { Text = "Version 2.3.1", Bounds = new Rectangle(0, 288, 210, 22), TextAlign = ContentAlignment.MiddleCenter, ForeColor = Dim });

    step = TextAt("", 238, 32, 420, 24, 9, Gold, true);
    title = TextAt("", 236, 64, 440, 52, 19, Color.White, true);
    body = TextAt("", 238, 134, 425, 86, 10.5f, Color.White, false);
    note = TextAt("", 238, 226, 425, 80, 9.5f, Dim, false);
    progress = new ProgressBar { Bounds = new Rectangle(240, 240, 420, 8), Style = ProgressBarStyle.Marquee, Visible = false };
    Controls.Add(progress);

    back = Btn("Back", 238, 84, false, delegate { ShowStep(0); });
    cancel = Btn("Cancel", 422, 95, false, delegate { Close(); });
    next = Btn("Next", 529, 132, true, delegate { Next(); });
    AcceptButton = next;
    CancelButton = cancel;
    FormClosing += delegate(object s, FormClosingEventArgs e) { if (page == 2) e.Cancel = true; };

    string saved = GetSavedInstallDir();
    string ver = GetInstalledVersion();
    if (!String.IsNullOrEmpty(saved) && File.Exists(Path.Combine(saved, "VBX Live.exe"))) {
      Folder = saved;
      if (ver == "2.3.1") isRepair = true;
      else isUpgrade = true;
    } else if (hasOldMsi) {
      isUpgrade = true;
    }

    InitDestination();
    ShowStep(0);
    ResumeLayout(true);
  }

  void ShowStep(int p) {
    page = p;
    ChooseVisibility(p == 1);
    progress.Visible = p == 2;
    back.Visible = p == 1;
    cancel.Visible = p != 2;
    next.Enabled = p != 2;
    cancel.Text = p == 3 ? "Finish" : "Cancel";
    switch (p) {
      case 0:
        step.Text = "WINDOWS SETUP  /  1 OF 2";
        title.Text = isRepair ? "Repair VBX Live 2.3" : isUpgrade ? "Upgrade to VBX Live 2.3" : "Welcome to VBX Live 2.3";
        body.Text = isUpgrade
          ? "Upgrade your existing VBX Live installation to version 2.3.1 with image data controls, playback recovery and improved channel switching."
          : "Stream Live TV, 7-day TV Guide, and eligible Jio OTT add-ons in one standalone Windows 11 x64 application.";
        note.Text = "All required media and runtime components are included automatically. Your saved sign-in session, database, downloaded media, and preferences are preserved.";
        next.Text = "Next";
        break;
      case 1:
        step.Text = "WINDOWS SETUP  /  2 OF 2";
        title.Text = isRepair ? "Repair destination" : "Choose install location";
        hint.Text = isRepair
          ? "Repair refreshes VBX Live 2.3 files and shortcuts in your current folder."
          : "Choose any local drive (C:, D:, E:, F:, or custom folder). Registered cleanly in Windows Installed Apps.";
        next.Text = isRepair ? "Repair" : isUpgrade ? "Upgrade" : "Install";
        break;
      case 2:
        step.Text = "INSTALLING";
        title.Text = "Installing VBX Live 2.3";
        body.Text = "Extracting application binaries, bundled runtime, and registering shortcuts…";
        note.Text = "";
        next.Text = "Please wait";
        break;
      case 3:
        step.Text = "COMPLETE";
        title.Text = "VBX Live 2.3 is ready";
        body.Text = "Installed to:\n" + Folder;
        note.Text = "Uninstall anytime from Windows Settings > Apps > Installed apps.";
        next.Text = "Launch VBX Live";
        break;
    }
    if (next.Enabled) next.Focus();
  }

  static void CreateShortcut(string shortcutPath, string targetPath, string workDir, string args, string desc) {
    Type shellType = Type.GetTypeFromProgID("WScript.Shell");
    if (shellType == null) return;
    dynamic shell = Activator.CreateInstance(shellType);
    dynamic sc = shell.CreateShortcut(shortcutPath);
    sc.TargetPath = targetPath;
    sc.WorkingDirectory = workDir;
    if (!String.IsNullOrEmpty(args)) sc.Arguments = args;
    sc.Description = desc;
    sc.IconLocation = targetPath + ",0";
    sc.Save();
  }

  string PerformInstall(bool makeDesktop, bool makeStartMenu) {
    try {
      // If upgrading from old 1.3.x MSI, uninstall old MSI cleanly without touching user profile
      foreach (string oldCode in new string[] { Msi131, Msi130 }) {
        if (MsiQueryProductState(oldCode) == 5) {
          try { MsiConfigureProduct(oldCode, 2, 2); } catch {}
        }
      }

      Directory.CreateDirectory(Folder);
      Directory.CreateDirectory(Path.Combine(Folder, "runtime"));

      string payloadTmp = Path.Combine(Path.GetTempPath(), "vbx-payload-" + Guid.NewGuid().ToString("N") + ".zip");
      try {
        using (var src = Asset("payload.zip"))
        using (var dst = File.Create(payloadTmp)) src.CopyTo(dst);

        using (var archive = ZipFile.OpenRead(payloadTmp)) {
          foreach (var entry in archive.Entries) {
            if (String.IsNullOrEmpty(entry.Name)) continue;
            string destPath = Path.Combine(Folder, entry.FullName.Replace('/', '\\'));
            Directory.CreateDirectory(Path.GetDirectoryName(destPath));
            entry.ExtractToFile(destPath, true);
          }
        }
      } finally {
        try { if (File.Exists(payloadTmp)) File.Delete(payloadTmp); } catch {}
      }

      string uninstallerPath = Path.Combine(Folder, "VBX Live Uninstall.exe");
      using (var src = Asset("VBX-Uninstall.exe"))
      using (var dst = File.Create(uninstallerPath)) src.CopyTo(dst);

      if (!File.Exists(Player) || !File.Exists(Path.Combine(Folder, @"runtime\node.exe"))) {
        return "Installation verification failed: core files missing.";
      }

      if (makeDesktop) {
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        CreateShortcut(Path.Combine(desktop, "VBX Live.lnk"), Player, Folder, "", "VBX Live 2.3");
      }
      if (makeStartMenu) {
        string startDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "VBX Live");
        Directory.CreateDirectory(startDir);
        CreateShortcut(Path.Combine(startDir, "VBX Live.lnk"), Player, Folder, "", "VBX Live 2.3");
        CreateShortcut(Path.Combine(startDir, "Uninstall VBX Live.lnk"), uninstallerPath, Folder, "", "Uninstall VBX Live");
      }

      long totalBytes = new DirectoryInfo(Folder).GetFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
      int sizeKb = (int)Math.Max(1024, totalBytes / 1024);

      using (var key = Registry.CurrentUser.CreateSubKey(@"Software\VBX\Live")) {
        key.SetValue("Version", "2.3.1");
        key.SetValue("InstallDir", Folder);
        key.SetValue("DesktopShortcut", makeDesktop ? 1 : 0, RegistryValueKind.DWord);
        key.SetValue("StartMenuShortcut", makeStartMenu ? 1 : 0, RegistryValueKind.DWord);
      }
      using (var arp = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\VBXLive")) {
        arp.SetValue("DisplayName", "VBX Live");
        arp.SetValue("DisplayVersion", "2.3.1");
        arp.SetValue("Publisher", "VBX");
        arp.SetValue("DisplayIcon", Player + ",0");
        arp.SetValue("InstallLocation", Folder);
        arp.SetValue("UninstallString", "\"" + uninstallerPath + "\"");
        arp.SetValue("QuietUninstallString", "\"" + uninstallerPath + "\" /silent");
        arp.SetValue("ModifyPath", "\"" + Application.ExecutablePath + "\"");
        arp.SetValue("EstimatedSize", sizeKb, RegistryValueKind.DWord);
        arp.SetValue("NoModify", 0, RegistryValueKind.DWord);
        arp.SetValue("NoRepair", 0, RegistryValueKind.DWord);
      }

      return null;
    } catch (Exception ex) {
      return ex.Message;
    }
  }

  void Next() {
    if (page == 0) { ShowStep(1); return; }
    if (page == 3) {
      try {
        Process.Start(new ProcessStartInfo(Player) { WorkingDirectory = Folder, UseShellExecute = false });
        Close();
      } catch (Exception ex) { MessageBox.Show(this, ex.Message, Text); }
      return;
    }
    if (page != 1 || !ConfirmPath()) return;
    bool mkD = chkDesktop.Checked, mkS = chkStartMenu.Checked;
    ShowStep(2);
    var bw = new BackgroundWorker();
    bw.DoWork += (s, e) => { e.Result = PerformInstall(mkD, mkS); };
    bw.RunWorkerCompleted += (s, e) => {
      string err = e.Error != null ? e.Error.Message : (string)e.Result;
      if (err != null) {
        MessageBox.Show(this, err, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        ShowStep(1);
      } else {
        ShowStep(3);
      }
    };
    bw.RunWorkerAsync();
  }

  [STAThread]
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == "--check") {
      if (Normalize(@"E:\") != @"E:\VBX Live" || WithAppName(@"D:\Shows\VBX Live") != @"D:\Shows\VBX Live" ||
          WithAppName(@"F:\My TV") != @"F:\My TV\VBX Live" || Normalize(@"D:\Media\Custom Folder\") != @"D:\Media\Custom Folder")
        return 2;
      foreach (string bad in new string[] { "", "D:", "C:apps", @"\\share\dir", @"D:\NUL" }) {
        try { Normalize(bad); return 3; } catch (ArgumentException) {}
      }
      if (Asset("payload.zip") == null || Asset("VBX-Uninstall.exe") == null || Asset("logo.png") == null) return 4;
      return 0;
    }
    if (args.Length >= 2 && args[0] == "--silent-install") {
      Application.EnableVisualStyles();
      using (var s = new Setup()) {
        s.Folder = Normalize(args[1]);
        bool noShortcut = args.Any(a => a == "--no-shortcuts");
        string err = s.PerformInstall(!noShortcut, !noShortcut);
        if (err != null) { Console.Error.WriteLine(err); return 5; }
        return 0;
      }
    }
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new Setup());
    return 0;
  }
}
