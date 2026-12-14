using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Windows.Forms;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
[assembly:AssemblyTitle("VBX Live")]
[assembly:AssemblyProduct("VBX Live")]
[assembly:AssemblyDescription("VBX Live - Independent Windows player")]
[assembly:AssemblyVersion("1.3.1.0")]
static class Desktop {
  // Only transform the input pipe. This helper never opens the user's session file.
  static int SessionCodec(bool protect) {
    byte[] input=new byte[131073], payload=null, result=null;
    try{
      if(!Console.IsInputRedirected || !Console.IsOutputRedirected)return 10;
      int length=0;
      using(var stream=Console.OpenStandardInput()){
        while(length<input.Length){
          int n=stream.Read(input,length,input.Length-length);
          if(n==0)break;
          length+=n;
        }
      }
      if(length==0 || length>=input.Length)return 11;
      payload=new byte[length];
      Buffer.BlockCopy(input,0,payload,0,length);
      byte[] purpose=Encoding.UTF8.GetBytes("JTV Desktop / remembered session / v1");
      result=protect
        ? ProtectedData.Protect(payload,purpose,DataProtectionScope.CurrentUser)
        : ProtectedData.Unprotect(payload,purpose,DataProtectionScope.CurrentUser);
      using(var output=Console.OpenStandardOutput()){
        output.Write(result,0,result.Length);
        output.Flush();
      }
      return 0;
    } catch(CryptographicException) { return 12; }
      catch(Exception) { return 13; }
    finally {
      Array.Clear(input,0,input.Length);
      if(payload!=null)Array.Clear(payload,0,payload.Length);
      if(result!=null)Array.Clear(result,0,result.Length);
    }
  }
  static string FindNode() {
    string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    var install=Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Node.js","InstallPath",null) as string;
    if(!String.IsNullOrWhiteSpace(install) && Path.IsPathRooted(install) && !install.StartsWith(@"\\")){
      var installed=Path.Combine(install,"node.exe");
      if(File.Exists(installed))return installed;
    }
    string[] candidates = { Path.Combine(pf,@"nodejs\node.exe"), Path.Combine(local,@"Programs\nodejs\node.exe") };
    foreach (string c in candidates) if(File.Exists(c))return c;
    return null;
  }
  static int Error(string text, bool test) {
    if(!test)MessageBox.Show(text,"VBX Live",MessageBoxButtons.OK,MessageBoxIcon.Information);
    return 1;
  }
  [STAThread]
  static int Main(string[] args){
    if(args.Length==1 && args[0]=="--protect-session")return SessionCodec(true);
    if(args.Length==1 && args[0]=="--unprotect-session")return SessionCodec(false);
    bool test=args.Length==1 && args[0]=="--check";
    bool acquired;
    using(var guard=new Mutex(true,@"Local\JTVDesktop_1064440"+(test?"_check":""),out acquired)){
      if(!acquired)return Error("VBX Live is already open. Switch to its window or wait a few seconds if you just closed it.",test);
      try{
        string node=FindNode();
        if(node==null)return Error("VBX Live needs Node.js 24 LTS in the standard Windows installation folder.",test);
        var info=new ProcessStartInfo(node,"--input-type=module -"+(test?" --check":""));
        info.WorkingDirectory=Environment.GetFolderPath(Environment.SpecialFolder.System);
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardInput=true;info.RedirectStandardOutput=true;info.RedirectStandardError=true;
        foreach(var name in new string[]{"NODE_OPTIONS","NODE_PATH","NODE_TLS_REJECT_UNAUTHORIZED","NODE_DEBUG","SSLKEYLOGFILE","NODE_EXTRA_CA_CERTS","NODE_USE_ENV_PROXY"})info.EnvironmentVariables.Remove(name);
        info.EnvironmentVariables["JTV_EDGE"]=!test && (Control.ModifierKeys & Keys.Shift)!=0 ? "1" : "0";
        info.EnvironmentVariables["JTV_LAUNCHER"]=Assembly.GetExecutingAssembly().Location;
        using(var process=Process.Start(info)){
          process.ErrorDataReceived += (sender,data)=>{};
          process.BeginErrorReadLine();
          using(var resource=Assembly.GetExecutingAssembly().GetManifestResourceStream("player.gz"))
          using(var gz=new GZipStream(resource,CompressionMode.Decompress))
          using(var output=process.StandardInput.BaseStream){gz.CopyTo(output);}
          var status=process.StandardOutput.ReadToEnd();
          process.WaitForExit();
          if(process.ExitCode==4)return Error("The player window could not connect to this PC. Close it, wait 10 seconds and open VBX Live again. Hold Shift while opening to try Microsoft Edge.",test);
          if(process.ExitCode==3)return Error("VBX Live could not start a player window. Chrome or Microsoft Edge is required.",test);
          if(process.ExitCode!=0||test&&!status.Contains("READY"))return Error("VBX Live could not start. Check that Node.js 24 LTS is installed, then reopen the app.",test);
          return 0;
        }
      }catch(Exception){return Error("Could not start the local player. Check that Node.js 24 LTS is available.",test);}
      finally{guard.ReleaseMutex();}
    }
  }
}
