using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace ValRecall.Desktop;

internal static class Program
{
    internal static readonly string EditionHome=File.ReadAllText(Path.Combine(AppContext.BaseDirectory,"edition.txt")).Trim()=="public"?"Desktop-Public":"Desktop";
    internal static string InstanceId => Environment.UserName+"."+EditionHome;
    [STAThread] static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        bool smoke = args.Contains("--smoke-test");
        var root = smoke ? Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "smoke-profiles", Guid.NewGuid().ToString("N"))) :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ValRecall", EditionHome);
        if(args.Length>0 && args[0].StartsWith("chrome-extension://",StringComparison.Ordinal)){CaptureInbox.BrowserRequest(root);return;}
        using var mutex = new Mutex(true, @"Local\ValRecall.Desktop." + (smoke ? Guid.NewGuid().ToString() : Program.InstanceId), out var first);
        if (!first) { if(EventWaitHandle.TryOpenExisting(@"Local\ValRecall.Show." + Program.InstanceId,out var signal)){using(signal)signal.Set();}return; }
        Directory.CreateDirectory(root);
        using var window = new MainWindow(root, smoke);
        Application.Run(window);
    }
}

internal sealed class MainWindow : Form
{
    const string Origin = "https://valrecall.local";
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly Icon appIcon = new(Path.Combine(AppContext.BaseDirectory, "ValRecall.ico"));
    readonly NotifyIcon tray = new() { Text = "ValRecall" };
    readonly System.Windows.Forms.Timer tick = new() { Interval = 1000 };
    readonly Dictionary<string,long> alarms = new();
    readonly string root;
    readonly bool smoke;
    readonly FocusWindow focus;
    readonly EventWaitHandle? showSignal;
    HelperPort? helper;
    long helperGeneration;
    string? notification;
    bool exiting;
    public MainWindow(string root, bool smoke)
    {
        this.root = root; this.smoke = smoke;
        Text = "ValRecall"; Width = 1180; Height = 820; MinimumSize = new Size(580,420);
        Controls.Add(web);
        focus = new FocusWindow(root, (command, key) => Send("focusCommand",new {command,key}));
        Icon = appIcon;
        focus.Icon = appIcon;
        tray.Icon = appIcon;
        Disposed += (_,_) => appIcon.Dispose();
        if (!smoke) showSignal = new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\ValRecall.Show." + Program.InstanceId);
        tray.ContextMenuStrip = new ContextMenuStrip();
        tray.ContextMenuStrip.Items.Add("打开 ValRecall", null, (_,_) => Reveal());
        tray.ContextMenuStrip.Items.Add("显示专注小窗", null, (_,_) => focus.Reveal());
        var startup = new ToolStripMenuItem("登录时启动") { CheckOnClick=true };
        using(var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
            startup.Checked = run?.GetValue("ValRecall Desktop") != null;
        startup.Click += (_,_) => { using var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"); if(startup.Checked) run.SetValue("ValRecall Desktop", "\"" + Environment.ProcessPath + "\""); else run.DeleteValue("ValRecall Desktop", false); };
        tray.ContextMenuStrip.Items.Add(startup);
        tray.ContextMenuStrip.Items.Add("退出",null,(_,_)=> { exiting=true; Close(); });
        tray.DoubleClick += (_,_)=>Reveal();
        tray.BalloonTipClicked += (_,_)=>{Reveal(); if(notification!=null) Send("notification",notification);};
        tray.Visible = !smoke;
        tick.Tick += (_,_) => {
            if(showSignal?.WaitOne(0)==true) Reveal();
            var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            foreach(var name in alarms.Where(x=>x.Value<=now).Select(x=>x.Key).ToList()) { alarms.Remove(name);Send("alarm",name); }
        };
        Shown += async (_,_)=> {try {await Initialize();}catch(Exception e){if(smoke) File.WriteAllText(Path.Combine(root,"failure.txt"),e.Message);else MessageBox.Show("无法启动 ValRecall。\n"+e.Message);Environment.ExitCode=1;exiting=true;Close();}};
        FormClosing += (_,e)=>{ if(!exiting && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();} };
        FormClosed += (_,_)=>{tick.Dispose(); tray.Dispose();helper?.Dispose();focus.Dispose();showSignal?.Dispose();};
    }
    void Reveal(){Show();WindowState=FormWindowState.Normal;Activate();}
    void Send(string kind, object? value){if(!IsDisposed && web.CoreWebView2!=null)web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new {kind,value}));}
    async Task Initialize(){
        var pageDir=Path.Combine(AppContext.BaseDirectory,"web");
        if(!File.Exists(Path.Combine(pageDir,"dashboard.html")))throw new IOException("找不到桌面界面文件。");
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(root,"web-profile"));
        await web.EnsureCoreWebView2Async(env);
        var core=web.CoreWebView2;
        core.Settings.AreHostObjectsAllowed=false;core.Settings.AreDevToolsEnabled=false;core.Settings.IsStatusBarEnabled=false;
        core.SetVirtualHostNameToFolderMapping("valrecall.local",pageDir,CoreWebView2HostResourceAccessKind.DenyCors);
        core.NavigationStarting+=(_,e)=>{if(!IsDashboard(e.Uri))e.Cancel=true;};
        core.FrameNavigationStarting+=(_,e)=>e.Cancel=true;
        core.NewWindowRequested+=(_,e)=>{e.Handled=true;if(e.IsUserInitiated)OpenExternal(e.Uri);};
        core.PermissionRequested+=(_,e)=>e.State=CoreWebView2PermissionState.Deny;
        core.WebMessageReceived+=(_,e)=>{if(!IsDashboard(e.Source))return;try{OnWebMessage(e.WebMessageAsJson);}catch(Exception ex) when(ex is JsonException or InvalidOperationException or IOException or ArgumentException or System.ComponentModel.Win32Exception){Send("error","桌面操作失败，请重试。");}};
        var version=typeof(Program).Assembly.GetName().Version!.ToString(3);
        var platform=File.ReadAllText(Path.Combine(AppContext.BaseDirectory,"platform.js"));
        await core.AddScriptToExecuteOnDocumentCreatedAsync(platform.Replace("__VALRECALL_DESKTOP_VERSION__",version));
        core.Navigate(Origin+"/dashboard.html");tick.Start();
        if(smoke){for(int i=0;i<120;i++){await Task.Delay(250);if(await core.ExecuteScriptAsync("!!document.querySelector('#root button')")=="true"){
            if(await core.ExecuteScriptAsync("chrome.runtime.getManifest().version")!=JsonSerializer.Serialize(version))throw new IOException("桌面设置中的版本号不符。");
            var receipt=DesktopSmoke.Check(root,focus);
            await core.ExecuteScriptAsync("window.valRecallDesktop.next()");
            for(int attempt=0;attempt<100&&!File.Exists(receipt);attempt++)await Task.Delay(100);
            if(!File.Exists(receipt))throw new IOException("示例摘录没有通过桌面入库确认。");
            await core.ExecuteScriptAsync("chrome.storage.local.set({'smoke.pref':true}).then(()=>chrome.storage.local.get('smoke.pref')).then(r=>window.smokeStorage=r['smoke.pref']===true);");
            bool stored=false;
            for(int probe=0;probe<30&&!stored;probe++){await Task.Delay(100);stored=await core.ExecuteScriptAsync("window.smokeStorage===true")=="true";}
            if(!stored)throw new IOException("桌面设置读写未通过。");
            File.WriteAllText(Path.Combine(root,"rendered.txt"), await core.ExecuteScriptAsync("document.title")); exiting=true;Close();return;
        }}throw new TimeoutException("主界面没有渲染。");}
    }
    static bool IsDashboard(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var u) && u.GetLeftPart(UriPartial.Authority)==Origin && u.AbsolutePath=="/dashboard.html";
    static void OpenExternal(string? link){if(Uri.TryCreate(link,UriKind.Absolute,out var u) && (u.Scheme=="https" || u.Scheme=="http"))Process.Start(new ProcessStartInfo(u.AbsoluteUri){UseShellExecute=true});}
    void OnWebMessage(string json){
        using var doc=JsonDocument.Parse(json);var obj=doc.RootElement;
        var kind=obj.GetProperty("kind").GetString();var v=obj.GetProperty("value");
        switch(kind){
          case "inboxNext":{
            var dir=CaptureInbox.Folder(root);var next=Directory.EnumerateFiles(dir,"*.json").Order().FirstOrDefault();
            if(next!=null && CaptureInbox.IsDigest(Path.GetFileNameWithoutExtension(next))){
                try{using var entry=JsonDocument.Parse(File.ReadAllBytes(next));Send("inboxItem",new {digest=Path.GetFileNameWithoutExtension(next),body=entry.RootElement});}
                catch(JsonException){File.Move(next,Path.ChangeExtension(next,".invalid"),true);}
            }break;}
          case "inboxSaved":case "inboxRejected":{
            var digest=v.GetString();if(!CaptureInbox.IsDigest(digest))break;
            var path=Path.Combine(CaptureInbox.Folder(root),digest!);if(kind=="inboxSaved"){File.WriteAllText(path+".ok","1");File.Delete(path+".json");}
            else if(File.Exists(path+".json"))File.Move(path+".json",path+".invalid",true);break;}
          case "open":OpenExternal(v.GetString());break;
          case "alarm": alarms[v.GetProperty("name").GetString()!]=v.GetProperty("when").GetInt64();break;
          case "clearAlarm":alarms.Remove(v.GetString()!);break;
          case "notify":notification=v.GetProperty("id").GetString();tray.ShowBalloonTip(6000,v.GetProperty("title").GetString()??"ValRecall",v.GetProperty("message").GetString()??"",ToolTipIcon.Info);break;
          case "clearNotification":if(notification==v.GetString())notification=null;break;
          case "focus":focus.UpdateSession(v);break;
          case "syncOpen":{
            var generation=++helperGeneration;
            helper?.Dispose();
            helper=new HelperPort((type,payload)=>{if(!IsDisposed && IsHandleCreated) BeginInvoke(()=>{if(generation==helperGeneration)Send(type,payload);});});
            break;}
          case "syncPost": helper?.Post(v);break;
          case "syncClose":helperGeneration++;helper?.Dispose();helper=null;break;
        }
    }
}
