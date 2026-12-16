using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace Together
{
    internal sealed class Updates
    {
        internal const string Releases = "https://github.com/donwww/TogetherScroll/releases/";
        internal const string Manifest = Releases + "latest/download/update.txt";
        internal Version Version;
        internal int Size;
        internal string Hash;
        internal string Installer { get { return Releases+"download/v"+Version.ToString(3)+"/TogetherScroll-Setup.exe"; } }

        internal static Updates Verify(string text) {
            var parts=text.Split('|');
            if(parts.Length!=5 || parts[0]!="TogetherScroll" ||
               !Regex.IsMatch(parts[1],@"\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z") ||
               !Regex.IsMatch(parts[2],@"\A[1-9][0-9]{0,8}\z") ||
               !Regex.IsMatch(parts[3],@"\A[A-F0-9]{64}\z") ||
               !Regex.IsMatch(parts[4],@"\A[A-Za-z0-9+/]{512}\z")) throw new InvalidDataException();
            byte[] payload=Encoding.ASCII.GetBytes(string.Join("|",parts,0,4));
            using(var key=new RSACryptoServiceProvider(new CspParameters(24){Flags=CspProviderFlags.CreateEphemeralKey}))
            using(var reader=new StreamReader(typeof(Updates).Assembly.GetManifestResourceStream("publisher.xml"))) {
                key.FromXmlString(reader.ReadToEnd());
                if(!key.VerifyData(payload,"SHA256",Convert.FromBase64String(parts[4]))) throw new CryptographicException();
            }
            int size=int.Parse(parts[2]);
            if(size>180*1024*1024) throw new InvalidDataException();
            return new Updates{Version=new Version(parts[1]+".0"),Size=size,Hash=parts[3]};
        }
        static async Task Fetch(string url,Stream dest,int limit,CancellationToken token) {
            using(var handler=new HttpClientHandler {AllowAutoRedirect=false,UseCookies=false})
            using(var http=new HttpClient(handler)) {
                http.DefaultRequestHeaders.UserAgent.ParseAdd("TogetherScroll-Updater/1");
                var uri=new Uri(url);
                for(int hop=0;hop<5;hop++) {
                    if(uri.Scheme!="https" || !uri.IsDefaultPort || uri.UserInfo!="" ||
                      (uri.Host!="github.com" && uri.Host!="release-assets.githubusercontent.com" &&
                       uri.Host!="objects.githubusercontent.com")) throw new InvalidDataException();
                    using(var response=await http.GetAsync(uri,HttpCompletionOption.ResponseHeadersRead,token)) {
                        if((int)response.StatusCode>=300 && (int)response.StatusCode<=399 && response.Headers.Location!=null) {
                            uri=new Uri(uri,response.Headers.Location);
                            continue;
                        }
                        if(response.StatusCode!=HttpStatusCode.OK) throw new HttpRequestException();
                        if(response.Content.Headers.ContentLength>limit) throw new InvalidDataException();
                        using(var stream=await response.Content.ReadAsStreamAsync())
                        using(token.Register(stream.Dispose)) {
                            var buf=new byte[65536];
                            int n;
                            while((n=await stream.ReadAsync(buf,0,buf.Length,token))!=0) {
                                if(dest.Length+n>limit) throw new InvalidDataException();
                                await dest.WriteAsync(buf,0,n,token);
                            }
                        }
                        return;
                    }
                }
                throw new InvalidDataException();
            }
        }
        internal static async Task<Updates> Check(CancellationToken stop) {
            using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(stop))
            using(var buffer=new MemoryStream()) {
                deadline.CancelAfter(20000);
                await Fetch(Manifest,buffer,2048,deadline.Token);
                return Verify(Encoding.ASCII.GetString(buffer.ToArray()));
            }
        }
        internal void Validate(Stream input) {
            if(input.Length!=Size) throw new InvalidDataException();
            input.Position=0;
            using(var sha=SHA256.Create())
                if(BitConverter.ToString(sha.ComputeHash(input)).Replace("-","")!=Hash) throw new CryptographicException();
        }
        internal async Task<string> Download(string folder,CancellationToken stop) {
            Directory.CreateDirectory(folder);
            var path=Path.Combine(folder,Hash+".exe");
            if(File.Exists(path)) {
                try { using(var file=File.OpenRead(path)) Validate(file); return path; }
                catch(InvalidDataException) { File.Delete(path); }
                catch(CryptographicException) { File.Delete(path); }
            }
            string tmp=path+"."+Guid.NewGuid().ToString("N")+".part";
            try {
                using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(stop))
                using(var file=new FileStream(tmp,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None)) {
                    deadline.CancelAfter(TimeSpan.FromMinutes(8));
                    await Fetch(Installer,file,Size,deadline.Token);
                    Validate(file);
                }
                File.Move(tmp,path);
                return path;
            } finally { if(File.Exists(tmp)) File.Delete(tmp); }
        }
        internal void Launch(string path) {
            string handshake="TogetherScroll-"+Guid.NewGuid().ToString("N");
            using(var ready=new EventWaitHandle(false,EventResetMode.AutoReset,handshake))
            using(var file=File.OpenRead(path)) {
                Validate(file);
                using(var self=Process.GetCurrentProcess())
                using(var helper=Process.Start(new ProcessStartInfo(path,"--update "+self.Id+" "+handshake){
                    UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(path)
                })) {
                    if(!ready.WaitOne(12000)) throw new IOException();
                }
            }
        }
    }
}
