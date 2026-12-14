using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Windows.Forms;

[assembly: AssemblyTitle("VBX Live Setup")]
[assembly: AssemblyProduct("VBX Live")]
[assembly: AssemblyVersion("1.3.1.0")]
[assembly: AssemblyDescription("VBX Live setup for Windows")]
class Setup : Form {
    const string Product="{5F648E92-7B47-44E4-8328-1D61410FCBBB}";
    const string Previous="{B13AE621-0B56-4BD7-9888-480AD37CCEBA}";
    static readonly string DefaultFolder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\VBX Live");
    string Folder=DefaultFolder;
    string Player {get{return Path.Combine(Folder,"VBX Live.exe");}}
    bool upgrade=MsiQueryProductState(Previous)==5;
    ComboBox drives;
    TextBox destination;
    Button browse,reset;
    Label driveLabel,folderLabel,hint;
    [DllImport("msi.dll",CharSet=CharSet.Unicode)] static extern uint MsiGetProductInfo(string product,string property,System.Text.StringBuilder value,ref int count);
    [DllImport("msi.dll",CharSet=CharSet.Unicode)] static extern int MsiQueryProductState(string product);
    [DllImport("msi.dll",CharSet=CharSet.Unicode)] static extern uint MsiInstallProduct(string package,string args);
    [DllImport("msi.dll")] static extern int MsiSetInternalUI(int level,IntPtr owner);
    static readonly Color Gold=Color.FromArgb(255,179,65), Dim=Color.FromArgb(188,190,197);
    int page;
    bool repair = MsiQueryProductState(Product)==5;
    Label step,title,body,note;
    Button next,back,cancel;
    ProgressBar progress;
    static Stream Asset(string id){return Assembly.GetExecutingAssembly().GetManifestResourceStream(id);}
    Label TextAt(string text,int x,int y,int w,int h,float size,Color color,bool bold){
        Label l=new Label {Text=text,Bounds=new Rectangle(x,y,w,h),Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular),
            ForeColor=color,BackColor=Color.Transparent,UseMnemonic=false};
        Controls.Add(l);return l;
    }
    Button Btn(string text,int x,int width,bool main,EventHandler click){
        Button b=new Button {Text=text,Bounds=new Rectangle(x,326,width,39),FlatStyle=FlatStyle.Flat,
            BackColor=main?Gold:Color.FromArgb(47,48,52),ForeColor=main?Color.Black:Color.White,
            Cursor=Cursors.Hand,Font=new Font("Segoe UI",10,FontStyle.Bold)};
        b.FlatAppearance.BorderSize=0;
        b.Click+=click;Controls.Add(b);return b;
    }
    static string InstalledFolder(string code) {
        var buffer=new System.Text.StringBuilder(1024);
        int size=buffer.Capacity;
        if(MsiGetProductInfo(code,"InstallLocation",buffer,ref size)==0 && size>0)
            return buffer.ToString().TrimEnd('\\');
        return null;
    }
    static string WithAppName(string parent) {
        string path=Path.GetFullPath(parent);
        if(String.Equals(Path.GetFileName(path.TrimEnd('\\')),"VBX Live",StringComparison.OrdinalIgnoreCase))
            return path.TrimEnd('\\');
        return Path.Combine(path,"VBX Live");
    }
    static string Normalize(string text){
        string path=text.Trim().Replace('/','\\');
        if(path.Length<3 || !Char.IsLetter(path[0]) || path[1]!=':' || path[2]!='\\' ||
           path.IndexOfAny(Path.GetInvalidPathChars())>=0 || path.IndexOfAny(new char[]{'*','?'})>=0 ||
           path.IndexOf(':',2)>=0)throw new ArgumentException("Enter a full local path, for example E:\\Apps\\VBX Live.");
        foreach(string part in path.Substring(3).Split('\\')){
            if(part.EndsWith(" ") || part.EndsWith(".") ||
                System.Text.RegularExpressions.Regex.IsMatch(part,@"^(?i:CON|AUX|PRN|NUL|COM[1-9]|LPT[1-9])(\.|$)"))
                throw new ArgumentException("Choose a valid Windows folder name.");
        }
        path=Path.GetFullPath(path);
        if(path==Path.GetPathRoot(path))path=WithAppName(path);
        path=path.TrimEnd('\\');
        if(path.Length>225)throw new ArgumentException("Choose a shorter path for the player.");
        return path;
    }
    static string Options(string folder,bool repair) {
        return "REBOOT=ReallySuppress INSTALLDIR=\""+Normalize(folder)+"\""+(repair?" REINSTALL=ALL REINSTALLMODE=vomus":"");
    }
    static bool Available(DriveInfo drive){
        try{return (drive.DriveType==DriveType.Fixed || drive.DriveType==DriveType.Removable) && drive.IsReady;}
        catch(IOException){return false;}catch(UnauthorizedAccessException){return false;}
    }
    void SetPath(string folder) {
        destination.Text=folder;
        destination.SelectionStart=folder.Length;destination.ScrollToCaret();
    }
    void PickFolder(object sender,EventArgs e) {
        using(var dialog=new FolderBrowserDialog()){
            dialog.Description="Choose a drive or parent folder for VBX Live. You can edit the final path before installing.";
            dialog.ShowNewFolderButton=true;
            try{
                string current=Normalize(destination.Text);
                while(!Directory.Exists(current) && Path.GetDirectoryName(current)!=null)current=Path.GetDirectoryName(current);
                if(Directory.Exists(current))dialog.SelectedPath=current;
            }catch(ArgumentException){}catch(IOException){}
            if(dialog.ShowDialog(this)==DialogResult.OK){
                try {SetPath(WithAppName(dialog.SelectedPath));}
                catch(Exception error){MessageBox.Show(this,error.Message,Text);}
            }
        }
    }
    void InitDestination(){
        driveLabel=TextAt("Drive",238,132,78,24,10,Dim,true);
        folderLabel=TextAt("Install folder",332,132,260,24,10,Dim,true);
        drives=new ComboBox {Bounds=new Rectangle(240,159,78,32),Font=new Font("Segoe UI",11),DropDownStyle=ComboBoxStyle.DropDownList};
        foreach(DriveInfo drive in DriveInfo.GetDrives())if(Available(drive))drives.Items.Add(drive.Name);
        destination=new TextBox {Bounds=new Rectangle(335,159,323,32),Font=new Font("Segoe UI",11),MaxLength=260};
        Controls.Add(drives);Controls.Add(destination);
        browse=Btn("Browse...",540,118,false,PickFolder);browse.Top=201;browse.Height=34;
        reset=Btn("Use default",240,124,false,delegate {SetPath(DefaultFolder);});reset.Top=201;reset.Height=34;
        hint=TextAt("",238,252,420,62,9.5f,Dim,false);
        destination.TextChanged+=delegate{
            string value=destination.Text.Trim().Replace('/','\\');
            drives.SelectedIndex=value.Length>=3?drives.FindStringExact(value.Substring(0,3)):-1;
        };
        drives.SelectionChangeCommitted+=delegate{
            if(drives.SelectedItem!=null)SetPath(WithAppName((string)drives.SelectedItem));
        };
        SetPath(Folder);
    }
    void ChooseVisibility(bool show){
        foreach(Control c in new Control[]{driveLabel,folderLabel,drives,destination,browse,reset,hint})c.Visible=show;
        drives.Enabled=browse.Enabled=reset.Enabled=!repair;
        destination.ReadOnly=repair;
        body.Visible=note.Visible=!show;
    }
    bool ConfirmPath(){
        try{
            string path=Normalize(destination.Text);
            var drive=new DriveInfo(Path.GetPathRoot(path));
            if(!Available(drive))throw new IOException("Choose a connected local drive.");
            if(File.Exists(path) || Directory.Exists(Path.Combine(path,"VBX Live.exe")))
                throw new IOException("This path is already in use. Please choose another folder.");
            string exe=Path.Combine(path,"VBX Live.exe");
            bool previous=upgrade && String.Equals(path,DefaultFolder,StringComparison.OrdinalIgnoreCase);
            if(!repair && !previous && File.Exists(exe))
                throw new IOException("A VBX Live.exe file already exists here. Choose a different folder.");
            if((repair||upgrade) && Process.GetProcessesByName("VBX Live").Length!=0)
                throw new IOException("Close VBX Live first and try again.");
            if(repair && !String.Equals(path,Folder,StringComparison.OrdinalIgnoreCase))
                throw new IOException("Repair uses your existing installation location.");
            Folder=path;SetPath(path);return true;
        }catch(Exception error){MessageBox.Show(this,error.Message,Text,MessageBoxButtons.OK,MessageBoxIcon.Information);return false;}
    }
    Setup(){
        SuspendLayout();
        Text="VBX Live Setup";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font=new Font("Segoe UI",10);
        AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
        ClientSize=new Size(690,390);
        StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false;
        BackColor=Color.FromArgb(24,25,28);
        Panel left=new Panel {Bounds=new Rectangle(0,0,208,390),BackColor=Color.FromArgb(14,15,17)};
        Controls.Add(left);
        using(var stream=Asset("logo.png"))
        using(var image=Image.FromStream(stream)){
            left.Controls.Add(new PictureBox {Image=new Bitmap(image),SizeMode=PictureBoxSizeMode.Zoom,Bounds=new Rectangle(28,96,152,152)});
        }
        left.Controls.Add(new Label {Text="VBX Live",Bounds=new Rectangle(0,256,208,30),TextAlign=ContentAlignment.MiddleCenter,Font=new Font("Segoe UI",15,FontStyle.Bold),ForeColor=Color.White});
        left.Controls.Add(new Label {Text="Version 1.3.1",Bounds=new Rectangle(0,290,208,22),TextAlign=ContentAlignment.MiddleCenter,ForeColor=Dim});
        step=TextAt("",238,35,420,26,9,Gold,true);
        title=TextAt("",236,73,436,55,20,Color.White,true);
        body=TextAt("",238,144,420,80,11,Color.White,false);
        note=TextAt("",238,228,420,79,9.5f,Dim,false);
        progress=new ProgressBar{Bounds=new Rectangle(240,235,418,6),Style=ProgressBarStyle.Marquee,Visible=false};
        Controls.Add(progress);
        back=Btn("Back",238,81,false,delegate {ShowStep(0);});
        cancel=Btn("Cancel",414,95,false,delegate {Close();});
        next=Btn("Next",521,138,true,delegate {Next();});
        AcceptButton=next;CancelButton=cancel;
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(page==2)e.Cancel=true;};
        if(repair) Folder=InstalledFolder(Product)??DefaultFolder;
        InitDestination();
        ShowStep(0);ResumeLayout(true);
    }
    void ShowStep(int p){
        page=p;ChooseVisibility(p==1);progress.Visible=p==2;
        back.Visible=p==1;cancel.Visible=p!=2;next.Enabled=p!=2;
        cancel.Text=p==3?"Finish":"Cancel";
        switch(p){
            case 0:
                step.Text="WINDOWS SETUP    /    1 OF 2";
                title.Text=repair?"Repair VBX Live":upgrade?"Update VBX Live":"Welcome to VBX Live";
                body.Text=upgrade?"Update your existing player and choose where to install the new version. Your old shortcuts will be updated.":"Watch live TV, browse the programme guide and return to your favourite channels.";
                note.Text="Setup uses Node.js 24 and Google Chrome or Microsoft Edge on this PC. Your saved sign-in and favourites will be kept.";
                next.Text="Next";break;
            case 1:
                step.Text="WINDOWS SETUP    /    2 OF 2";
                title.Text=repair?"Repair location":"Choose install location";
                hint.Text=repair?"To move this version, uninstall it from Windows Settings and run setup again. Your profile is kept.":upgrade?"Updating 1.3.0 will replace the old app. Your sign-in and favourites stay in your Windows profile.":"Setup adds Desktop and Start menu shortcuts. Your sign-in and favourites stay in your Windows profile.";
                next.Text=repair?"Repair":upgrade?"Update":"Install";break;
            case 2:
                step.Text="WINDOWS INSTALLER";title.Text="Setting up VBX Live";
                body.Text="Windows is installing the player and creating your shortcuts.";
                note.Text="";next.Text="Please wait";break;
            case 3:
                step.Text="SETUP COMPLETE";title.Text="VBX Live is installed";
                body.Text="Open VBX Live from your Desktop or search for it in the Start menu.";
                note.Text="To uninstall later, open Windows Settings, then Apps and Installed apps.";
                next.Text="Open VBX Live";break;
        }
        if(next.Enabled)next.Focus();
    }
    static bool Identical(Stream a,Stream b){
        using(var sha=SHA256.Create())return Convert.ToBase64String(sha.ComputeHash(a))==Convert.ToBase64String(sha.ComputeHash(b));
    }
    string Install(bool repair){
        string tmp=Path.Combine(Path.GetTempPath(),"VBX-"+Guid.NewGuid().ToString("N"));
        string path=Path.Combine(tmp,"VBX-Live.msi");
        Directory.CreateDirectory(tmp);
        try{
            using(var src=Asset("VBX-Live.msi"))
            using(var dst=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None))src.CopyTo(dst);
            using(var hold=File.OpenRead(path)){
                using(var src=Asset("VBX-Live.msi"))if(!Identical(hold,src))return "Setup package verification failed.";
                int old=MsiSetInternalUI(2,IntPtr.Zero);
                uint code;
                try{code=MsiInstallProduct(path,Options(Folder,repair));}
                finally{MsiSetInternalUI(old,IntPtr.Zero);}
                if(code==1603 || code==1303)return "Windows could not install the app here. Close the player and choose a local folder you can write to (error "+code+").";
                if(code!=0)return "Windows Installer ("+code+"). "+new Win32Exception((int)code).Message;
            }
            if(MsiQueryProductState(Product)!=5||!File.Exists(Player)||!String.Equals(InstalledFolder(Product),Folder,StringComparison.OrdinalIgnoreCase))return "Windows did not confirm the installation.";
            return null;
        }finally{
            try{File.Delete(path);Directory.Delete(tmp,false);}catch(IOException){}catch(UnauthorizedAccessException){}
        }
    }
    void Next(){
        if(page==0){ShowStep(1);return;}
        if(page==3){
            try{Process.Start(new ProcessStartInfo(Player){WorkingDirectory=Folder,UseShellExecute=false});Close();}
            catch(Exception ex){MessageBox.Show(this,ex.Message,Text);}
            return;
        }
        if(page!=1)return;
        if(!ConfirmPath())return;
        ShowStep(2);
        var task=new BackgroundWorker();
        task.DoWork+=delegate(object sender,DoWorkEventArgs e){e.Result=Install(repair);};
        task.RunWorkerCompleted+=delegate(object sender,RunWorkerCompletedEventArgs e){
            string error=e.Error!=null?e.Error.Message:(string)e.Result;
            if(error!=null){MessageBox.Show(this,error,Text,MessageBoxButtons.OK,MessageBoxIcon.Error);repair=MsiQueryProductState(Product)==5;if(repair){Folder=InstalledFolder(Product)??Folder;SetPath(Folder);}ShowStep(1);}
            else ShowStep(3);
        };
        task.RunWorkerAsync();
    }
    [STAThread] static int Main(string[] args){
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var wizard=new Setup()){
            if(args.Length==1&&args[0]=="--check"){
                string folder=Path.GetDirectoryName(Application.ExecutablePath);
                using(var file=File.OpenRead(Path.Combine(folder,"VBX-Live.msi")))
                using(var src=Asset("VBX-Live.msi"))if(!Identical(file,src))return 1;
                if(Normalize(@"E:\")!=@"E:\VBX Live" || WithAppName(@"D:\Shows\VBX Live")!=@"D:\Shows\VBX Live" ||
                   WithAppName(@"F:\My TV")!=@"F:\My TV\VBX Live" || Normalize(@"D:\Media\Custom\")!=@"D:\Media\Custom" ||
                   Options(@"E:\My TV\VBX Live",false)!="REBOOT=ReallySuppress INSTALLDIR=\"E:\\My TV\\VBX Live\"")return 2;
                foreach(string bad in new string[]{"", "D:", "C:apps", @"\\share\dir", @"F:\a\..\bad", @"D:\NUL", "D:\\bad\" TEST=1"}){
                    try{Normalize(bad);return 3;}catch(ArgumentException){}
                }
                wizard.repair=wizard.upgrade=false;
                wizard.SetPath(@"E:\Apps\VBX Live");
                wizard.ShowInTaskbar=false;wizard.Opacity=0;wizard.StartPosition=FormStartPosition.Manual;wizard.Location=new Point(-15000,-15000);wizard.Show();foreach(int p in new int[]{0,1,3}){
                    wizard.ShowStep(p);Application.DoEvents();
                    if(p==1 && (!wizard.browse.Visible || !wizard.destination.Enabled || wizard.destination.Text!=@"E:\Apps\VBX Live"))return 4;
                    using(var img=new Bitmap(wizard.Width,wizard.Height)){
                        wizard.DrawToBitmap(img,new Rectangle(Point.Empty,img.Size));
                        img.Save(Path.Combine(folder,"wizard-"+p+".png"),System.Drawing.Imaging.ImageFormat.Png);
                    }
                }
                return 0;
            }
            Application.Run(wizard);
        }
        return 0;
    }
}