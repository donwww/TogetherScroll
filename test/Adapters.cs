using System;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using Together;

static class Adapters
{
    static void Check(bool ok) { if(!ok) throw new Exception("Adapter selection regression"); }
    static void Main() {
        foreach (var type in new[]{NetworkInterfaceType.Wireless80211,NetworkInterfaceType.Ethernet}) {
            Check(PeerAdapters.IsPhysicalCandidate(type,"无线网络 Intel(R) Wi-Fi 6E",true));
            Check(!PeerAdapters.IsPhysicalCandidate(type,"Ethernet",false));
            foreach (var label in new[]{"Clash Verge","Mihomo","TAP-Windows","TUN0","WireGuard","vEthernet","VMware","VirtualBox","ZeroTier","Tailscale","Wintun","OpenVPN","Cloudflare WARP","sing-box"}) {
                Check(PeerAdapters.IsVirtual(type,label));
                Check(!PeerAdapters.IsPhysicalCandidate(type,label,true));
            }
        }
        Check(!PeerAdapters.IsPhysicalCandidate(NetworkInterfaceType.Tunnel,"unknown",true));
        Check(!PeerAdapters.IsPhysicalCandidate(NetworkInterfaceType.Loopback,"unknown",true));
        foreach (var ip in new[]{"127.0.0.1","0.0.0.0","169.254.9.2","239.0.0.2","255.255.255.255","198.18.0.1","::","::1","fe80::1","ff02::1","::ffff:10.0.0.1"})
            Check(!PeerAdapters.IsUnicast(IPAddress.Parse(ip)));
        foreach (var ip in new[]{"192.168.1.2","10.0.0.1","100.64.0.1","fd00::2","240e::1"})
            Check(PeerAdapters.IsUnicast(IPAddress.Parse(ip)));
        var info=new ProcessStartInfo();
        var env=info.EnvironmentVariables;
        env["YQS_PHYSICAL_IPS"]="untrusted";
        env["YQS_PROXY_HINT"]=env["YQS_VIRTUAL_HINT"]="1";
        PeerAdapters.Configure(info,true);
        Check(env["YQS_PHYSICAL_IPS"]=="" && env["YQS_PROXY_HINT"]=="0" && env["YQS_VIRTUAL_HINT"]=="0");
        Console.WriteLine("OK physical adapter, proxy and unicast filters, loopback isolation");
    }
}
