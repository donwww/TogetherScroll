using System;
using System.IO;
using System.Net;
using System.Threading;
using System.Security.Cryptography;
using Together;

static class UpdateTest {
    static void MustReject(Action check) {
        try { check(); }
        catch(CryptographicException) { return; }
        catch(InvalidDataException) { return; }
        throw new Exception("Invalid update was accepted");
    }
    static void Bundle(string path,string version) {
        Directory.CreateDirectory(path);
        foreach(var name in new[]{"extension","rtc","server"}) {
            var dir=Directory.CreateDirectory(Path.Combine(path,name));
            File.WriteAllText(Path.Combine(dir.FullName,"sample"),version);
        }
        File.WriteAllText(Path.Combine(path,"一起刷.exe"),version);
        File.WriteAllText(Path.Combine(path,"使用说明.txt"),version);
    }
    static void CheckBundle(string path,string version) {
        foreach(string entry in new[]{"extension/sample","rtc/sample","server/sample","一起刷.exe","使用说明.txt"})
            if(File.ReadAllText(Path.Combine(path,entry))!=version) throw new Exception("Incorrect bundle after replacement");
    }
    public static void Main(string[] args) {
        ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
        string text=File.ReadAllText("dist/update.txt");
        var release=Updates.Verify(text);
        using(var file=File.OpenRead("dist/TogetherScroll-Setup.exe")) release.Validate(file);
        MustReject(()=>Updates.Verify(text.Replace("TogetherScroll|","TogetherScroll|99.")));
        MustReject(()=>Updates.Verify(text.Replace(release.Version.ToString(3),"99.1.1")));
        MustReject(()=>Updates.Verify(text+"extra"));
        var tampered=File.ReadAllBytes("dist/TogetherScroll-Setup.exe");
        tampered[32]^=1;
        MustReject(()=>release.Validate(new MemoryStream(tampered)));
        Console.WriteLine("OK signed manifest and setup digest, tamper rejection");
        string work=Path.GetFullPath("build/test-"+Guid.NewGuid().ToString("N"));
        string root=Path.Combine(work,"portable"),stage=Path.Combine(work,"stage");
        Bundle(root,"old"); Bundle(stage,"new");
        File.WriteAllText(Path.Combine(root,"keep.txt"),"untouched");
        bool failed=false;
        using(var locked=File.OpenRead(Path.Combine(root,"一起刷.exe"))) {
            try { Setup.ReplaceBundle(root,stage,Path.Combine(work,"partial")); }
            catch(IOException) { failed=true; }
        }
        if(!failed) throw new Exception("Expected a sharing violation");
        CheckBundle(root,"old"); CheckBundle(stage,"new");
        Setup.ReplaceBundle(root,stage,Path.Combine(work,"backup"));
        CheckBundle(root,"new"); CheckBundle(Path.Combine(work,"backup"),"old");
        if(File.ReadAllText(Path.Combine(root,"keep.txt"))!="untouched") throw new Exception("Unrelated file changed");
        Console.WriteLine("OK forced rollback, portable upgrade, backup, unrelated files");
        if(args.Length!=0 && args[0]=="--online") {
            var actual=Updates.Check(CancellationToken.None).GetAwaiter().GetResult();
            if(actual.Hash!=release.Hash || actual.Version!=release.Version) throw new Exception("Different published version");
            var path=actual.Download(Path.Combine(work,"cache"),CancellationToken.None).GetAwaiter().GetResult();
            using(var file=File.OpenRead(path)) actual.Validate(file);
            Console.WriteLine("OK download and verification from GitHub "+actual.Version);
        }
    }
}
