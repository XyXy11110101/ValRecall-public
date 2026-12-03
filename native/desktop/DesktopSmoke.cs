using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace ValRecall.Desktop;

internal static class DesktopSmoke
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    internal static string Check(string root,FocusWindow focus)
    {
        // Exercise the same frames used by both supported browser hosts, in a fresh profile.
        JsonElement Send(object value){
            byte[] bytes=JsonSerializer.SerializeToUtf8Bytes(value);
            using var input=new MemoryStream();using var output=new MemoryStream();
            byte[] header=new byte[4];BinaryPrimitives.WriteInt32LittleEndian(header,bytes.Length);
            input.Write(header);input.Write(bytes);input.Position=0;
            CaptureInbox.Process(root,input,output);output.Position=0;output.ReadExactly(header);
            var reply=new byte[BinaryPrimitives.ReadInt32LittleEndian(header)];output.ReadExactly(reply);
            using var doc=JsonDocument.Parse(reply);return doc.RootElement.Clone();
        }
        var frame=new {version=1,type="capture",item=new {id="fixture"}};
        var id=Send(frame).GetProperty("digest").GetString();
        if(!CaptureInbox.IsDigest(id)||Send(frame).GetProperty("digest").GetString()!=id ||
           Directory.GetFiles(CaptureInbox.Folder(root),"*.json").Length!=1)throw new IOException("重复采集校验失败。");
        if(Send(new {version=1,type="status",digest=id}).GetProperty("saved").GetBoolean())throw new IOException("提前发出了入库回执。");
        var file=Path.Combine(CaptureInbox.Folder(root),id!);
        File.WriteAllText(file+".ok","1");File.Delete(file+".json");
        if(!Send(frame).GetProperty("saved").GetBoolean())throw new IOException("未识别已保存的采集。");
        var foreground=GetForegroundWindow();
        focus.UpdateSession(JsonSerializer.SerializeToElement(new {key="example:2026-12-01",title="示例工作",text="写下第一句话",image=""}));
        if(!focus.IsShown || !focus.IsPinned)throw new IOException("专注小窗未置顶显示。");
        var after=GetForegroundWindow();
        if(after==focus.Handle && after!=foreground)throw new IOException("专注小窗抢占了输入焦点。");
        focus.UpdateSession(JsonSerializer.SerializeToElement<object?>(null));
        if(focus.IsShown)throw new IOException("专注小窗没有结束。");
        const string date="2026-12-01T09:00:00.000Z";
        var item=new {id="smoke-reading",schemaVersion=4,sourceType="text",title="示例阅读",createdAt=date,itemType="Understand",
            recallPrompt="为什么？",coreLesson="示例答案",referenceAnswer="示例答案",tags=Array.Empty<string>(),
            readingSource=new {schemaVersion=1,excerpt="示例原文",bookTitle="示例书",location="第一页"},
            fsrsCard=new {due=date,stability=0,difficulty=0,elapsed_days=0,scheduled_days=0,learning_steps=0,reps=0,lapses=0,state=0}};
        var digest=Send(new {version=1,type="capture",item}).GetProperty("digest").GetString()!;
        return Path.Combine(CaptureInbox.Folder(root),digest+".ok");
    }
}
