using System.Media;
namespace ValRecall.Desktop;

// A short, seamless low-pass noise loop is generated locally. No media or network permission needed.
internal sealed class Ambience : IDisposable
{
    MemoryStream? wave;
    SoundPlayer? player;
    public void Play(int volume){
        Stop();
        const int rate=16000, frames=rate*4;
        wave=new MemoryStream();
        using(var w=new BinaryWriter(wave,System.Text.Encoding.ASCII,true)){
            w.Write("RIFF"u8);w.Write(36+frames*2);w.Write("WAVEfmt "u8);w.Write(16);
            w.Write((short)1);w.Write((short)1);w.Write(rate);w.Write(rate*2);w.Write((short)2);w.Write((short)16);
            w.Write("data"u8);w.Write(frames*2);
            var random=new Random(183);double last=0;
            for(int i=0;i<frames;i++){last=.96*last+.04*(random.NextDouble()*2-1);
                var edge=Math.Min(1,Math.Min(i,frames-1-i)/160.0);
                w.Write((short)(last*edge*volume*36));}
        }
        wave.Position=0;player=new SoundPlayer(wave);player.PlayLooping();
    }
    public void Stop(){player?.Stop();player?.Dispose();wave?.Dispose();player=null;wave=null;}
    public void Dispose()=>Stop();
}
