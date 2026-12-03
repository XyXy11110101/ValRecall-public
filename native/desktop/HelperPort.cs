using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

namespace ValRecall.Desktop;

internal sealed class HelperPort : IDisposable
{
    readonly Process process;
    readonly CancellationTokenSource closing = new();
    readonly Channel<byte[]> queue = Channel.CreateBounded<byte[]>(32);
    public HelperPort(Action<string,object?> notify){
        process=Process.Start(new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory,"helper","ValRecall.SyncHost.exe")){
            UseShellExecute=false, RedirectStandardInput=true, RedirectStandardOutput=true, CreateNoWindow=true
        }) ?? throw new IOException("无法启动同步助手。");
        _=Run(notify);
    }
    public void Post(JsonElement value){
        var bytes=Encoding.UTF8.GetBytes(value.GetRawText());
        if(bytes.Length>1024*1024 || !queue.Writer.TryWrite(bytes)) throw new IOException("同步通道已满。");
    }
    async Task Run(Action<string,object?> notify){
        try { await await Task.WhenAny(Read(notify), Write()); }
        catch(Exception e) when(e is IOException or OperationCanceledException or ObjectDisposedException or JsonException) {}
        finally {if(!closing.IsCancellationRequested){notify("syncDisconnected",null);Dispose();}}
    }
    async Task Read(Action<string,object?> notify){
        var stream=process.StandardOutput.BaseStream;var header=new byte[4];
        while(true){await stream.ReadExactlyAsync(header,closing.Token);var length=BinaryPrimitives.ReadInt32LittleEndian(header);
            if(length<=0 || length>1024*1024)throw new IOException("无效消息长度");
            var bytes=new byte[length];await stream.ReadExactlyAsync(bytes,closing.Token);
            using var doc=JsonDocument.Parse(bytes);notify("syncMessage",doc.RootElement.Clone());}
    }
    async Task Write(){
        var stream=process.StandardInput.BaseStream;
        await foreach(var bytes in queue.Reader.ReadAllAsync(closing.Token)){
            var header=new byte[4];BinaryPrimitives.WriteInt32LittleEndian(header,bytes.Length);
            await stream.WriteAsync(header,closing.Token);await stream.WriteAsync(bytes,closing.Token);await stream.FlushAsync(closing.Token);}
    }
    public void Dispose(){if(closing.IsCancellationRequested)return;closing.Cancel();queue.Writer.TryComplete();try{process.StandardInput.Close();}catch(IOException){}}
}
