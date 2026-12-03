using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ValRecall.Desktop;

internal static class CaptureInbox
{
    const int Limit=16*1024*1024;
    internal static string Folder(string root)=>Directory.CreateDirectory(Path.Combine(root,"inbox")).FullName;
    internal static bool IsDigest(string? value)=>value!=null && Regex.IsMatch(value,"\\A[a-f0-9]{64}\\z");
    public static void BrowserRequest(string root){
        using var input=Console.OpenStandardInput();using var output=Console.OpenStandardOutput();
        Process(root,input,output);
    }
    internal static void Process(string root,Stream input,Stream output){
        var header=new byte[4];object reply;
        try{input.ReadExactly(header);var length=BinaryPrimitives.ReadInt32LittleEndian(header);if(length<1||length>Limit)throw new InvalidDataException();
            var body=new byte[length];input.ReadExactly(body);using var doc=JsonDocument.Parse(body);var obj=doc.RootElement;
            if(obj.GetProperty("version").GetInt32()!=1)throw new InvalidDataException();
            var dir=Folder(root);
            if(obj.GetProperty("type").GetString()=="status"){
                var id=obj.GetProperty("digest").GetString();if(!IsDigest(id))throw new InvalidDataException();
                reply=new {ok=true,saved=File.Exists(Path.Combine(dir,id+".ok")),pending=File.Exists(Path.Combine(dir,id+".json")),rejected=File.Exists(Path.Combine(dir,id+".invalid"))};
            }else if(obj.GetProperty("type").GetString()=="capture"){
                if(obj.GetProperty("item").ValueKind!=JsonValueKind.Object)throw new InvalidDataException();
                var digest=Convert.ToHexStringLower(SHA256.HashData(body));var destination=Path.Combine(dir,digest+".json");
                var saved=File.Exists(Path.Combine(dir,digest+".ok"));
                if(!saved&&!File.Exists(destination)){var temp=Path.Combine(dir,Guid.NewGuid()+".tmp");try{File.WriteAllBytes(temp,body);try{File.Move(temp,destination);}catch(IOException)when(File.Exists(destination)){} }finally{File.Delete(temp);}}
                reply=new {ok=true,digest,saved};
            }else throw new InvalidDataException();
        }catch(Exception e) when(e is IOException or InvalidDataException or JsonException or KeyNotFoundException or InvalidOperationException){reply=new {ok=false};}
        var encoded=JsonSerializer.SerializeToUtf8Bytes(reply);BinaryPrimitives.WriteInt32LittleEndian(header,encoded.Length);output.Write(header);output.Write(encoded);output.Flush();
    }
}
