using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32;

namespace ValRecall.Desktop;

internal sealed class FocusWindow : Form
{
    readonly Label step=new(){AutoEllipsis=true,Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleLeft};
    readonly PictureBox portrait=new(){Width=54,Dock=DockStyle.Left,SizeMode=PictureBoxSizeMode.Zoom};
    readonly Label clock=new(){Width=64,Dock=DockStyle.Right,TextAlign=ContentAlignment.MiddleCenter};
    readonly FlowLayoutPanel actions=new(){Dock=DockStyle.Bottom,Height=34,WrapContents=false};
    readonly Button pause=new(){Text="暂停",AutoSize=true};
    readonly Stopwatch watch=new();
    readonly System.Windows.Forms.Timer timer=new(){Interval=1000};
    readonly Action<string,string> action;
    readonly string file;
    string key="", lastImage="";
    long seconds;
    long lastCheckpoint;
    readonly Ambience ambience=new();
    bool audible;
    int volume=35;
    bool compact;
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int command);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window,int index);
    internal bool IsShown => IsHandleCreated && IsWindowVisible(Handle);
    internal bool IsPinned => IsHandleCreated && (GetWindowLongPtr(Handle,-20).ToInt64()&8)!=0;
    protected override bool ShowWithoutActivation=>true;
    protected override void WndProc(ref Message message){
        if(message.Msg==0x21){message.Result=new IntPtr(3);return;} // WM_MOUSEACTIVATE / MA_NOACTIVATE
        base.WndProc(ref message);
    }
    void Present(){
        // Form.Show can select its first button during initial layout even with WS_EX_NOACTIVATE.
        // Initialize child handles, then expose the HWND through the non-activating Win32 path.
        static void Prepare(Control control){
            _=control.Handle;
            foreach(Control child in control.Controls)Prepare(child);
        }
        Enabled=false;
        try {
            Prepare(this);
            ShowWindow(Handle,4); // SW_SHOWNOACTIVATE
            SetWindowPos(Handle,new IntPtr(-1),0,0,0,0,0x0013); // TOPMOST, NOMOVE, NOSIZE, NOACTIVATE
        } finally {Enabled=true;}
    }
    void Conceal(){if(IsHandleCreated)ShowWindow(Handle,0);}
    protected override CreateParams CreateParams {get {var cp=base.CreateParams;cp.ExStyle |= 0x08000000;return cp;}}
    public FocusWindow(string root,Action<string,string> action){
        this.action=action;file=Path.Combine(root,"focus.json");
        Text="工作中";ShowInTaskbar=false;FormBorderStyle=FormBorderStyle.FixedToolWindow;
        BackColor=Color.FloralWhite;Padding=new Padding(8);ClientSize=new Size(340,92);
        StartPosition=FormStartPosition.Manual;
        var work=Screen.PrimaryScreen!.WorkingArea; Location=new Point(work.Right-Width-18,work.Bottom-Height-18);
        try{if(File.Exists(file)){using var d=JsonDocument.Parse(File.ReadAllText(file));var r=d.RootElement;
            key=r.GetProperty("key").GetString()??"";seconds=r.GetProperty("seconds").GetInt64();
            var p=new Point(r.GetProperty("x").GetInt32(),r.GetProperty("y").GetInt32());
            if(Screen.AllScreens.Any(s=>s.WorkingArea.Contains(new Rectangle(p,Size))))Location=p;}}
        catch(Exception ex) when(ex is IOException or JsonException or InvalidOperationException or KeyNotFoundException){}
        Controls.Add(step);Controls.Add(portrait);Controls.Add(clock);Controls.Add(actions);
        pause.Click+=(_,_)=>{if(watch.IsRunning)Pause();else{watch.Start();if(audible)ambience.Play(volume);}RefreshTime();};actions.Controls.Add(pause);
        foreach(var (text,cmd) in new[]{("完成","finish"),("先放下","release")}){var b=new Button{Text=text,AutoSize=true};b.Click+=(_,_)=>action(cmd,key);actions.Controls.Add(b);}
        portrait.Click+=(_,_)=>{compact=!compact;ClientSize=compact?new Size(72,62):new Size(340,92);actions.Visible=step.Visible=clock.Visible=!compact;};
        var menu=new ContextMenuStrip();
        var sound=new ToolStripMenuItem("环境声") { CheckOnClick=true };
        var quiet=new ToolStripMenuItem("降低音量");var loud=new ToolStripMenuItem("提高音量");
        sound.Click+=(_,_)=>{audible=sound.Checked;if(audible && watch.IsRunning)ambience.Play(volume);else ambience.Stop();};
        quiet.Click+=(_,_)=>{volume=Math.Max(5,volume-10);if(audible&&watch.IsRunning)ambience.Play(volume);};
        loud.Click+=(_,_)=>{volume=Math.Min(100,volume+10);if(audible&&watch.IsRunning)ambience.Play(volume);};
        menu.Items.AddRange(new ToolStripItem[]{sound,quiet,loud});var options=new Button{Text="···",Width=38};
        options.Click+=(_,_)=>menu.Show(options,0,options.Height);actions.Controls.Add(options);
        ResizeEnd+=(_,_)=>Save();
        FormClosing+=(_,e)=>{if(e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Conceal();Save();}};
        timer.Tick+=(_,_)=>{RefreshTime();
            if(watch.IsRunning && IsShown && SystemInformation.IsMenuAnimationEnabled)portrait.Padding=new Padding(0,(int)(Total%6<=3?Total%6:6-Total%6),0,0);
            if(watch.IsRunning && Total-lastCheckpoint>=15){lastCheckpoint=Total;Save();}};
        timer.Start();SystemEvents.SessionSwitch+=OnSession;SystemEvents.PowerModeChanged+=OnPower;
    }
    long Total=>seconds+(long)watch.Elapsed.TotalSeconds;
    void RefreshTime(){clock.Text=TimeSpan.FromSeconds(Total).ToString(Total>=3600?@"h\:mm\:ss":@"mm\:ss");pause.Text=watch.IsRunning?"暂停":"继续";}
    void Pause(){ambience.Stop();seconds=Total;watch.Reset();RefreshTime();Save();}
    void OnSession(object sender,SessionSwitchEventArgs e){if(e.Reason==SessionSwitchReason.SessionLock && IsHandleCreated)BeginInvoke(Pause);}
    void OnPower(object sender,PowerModeChangedEventArgs e){if(e.Mode==PowerModes.Suspend && IsHandleCreated)BeginInvoke(Pause);}
    void Save(){var tmp=file+".tmp";File.WriteAllText(tmp,JsonSerializer.Serialize(new {key,seconds=Total,x=Left,y=Top}));File.Move(tmp,file,true);}
    public void Reveal(){if(key!="")Present();}
    public void UpdateSession(JsonElement state){
        if(state.ValueKind==JsonValueKind.Null){if(key=="")return;key="";seconds=0;watch.Reset();ambience.Stop();Conceal();Save();return;}
        var next=state.GetProperty("key").GetString()??"";
        if(next=="")return;
        bool changed=next!=key;
        if(changed){key=next;lastCheckpoint=seconds=0;watch.Restart();if(audible)ambience.Play(volume);Present();}
        step.Text=state.GetProperty("text").GetString();Text=state.GetProperty("title").GetString();
        var image=state.GetProperty("image").GetString()??"";
        if(image!=lastImage){lastImage=image;var old=portrait.Image;portrait.Image=null;
            if(image.StartsWith("data:image/png;base64,") && image.Length<1200000){
                try {using var stream=new MemoryStream(Convert.FromBase64String(image[22..]));using var bmp=Image.FromStream(stream);if(bmp.Width<=128 && bmp.Height<=128)portrait.Image=new Bitmap(bmp);}
                catch(Exception ex) when(ex is ArgumentException or FormatException or OutOfMemoryException){} }
            old?.Dispose();}
        RefreshTime();Save();
    }
    protected override void Dispose(bool disposing){if(disposing){Pause();timer.Dispose();SystemEvents.SessionSwitch-=OnSession;SystemEvents.PowerModeChanged-=OnPower;portrait.Image?.Dispose();}base.Dispose(disposing);}
}
