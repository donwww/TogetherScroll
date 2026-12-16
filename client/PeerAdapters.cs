using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Together
{
    // Hints for the P2P child only. Never change Windows routes or record adapter
    // names, IP addresses, proxy endpoints or proxy credentials in the log.
    internal static class PeerAdapters
    {
        static readonly Regex Virtual = new Regex(
            @"virtual|vEthernet|Hyper-V|VMware|vpn|wintun|wireguard|tailscale|zerotier|hamachi|clash|mihomo|sing[- ]?box|v2ray|hiddify|anyconnect|netbird|radmin|fortinet|easyconnect|teredo|\b(?:tun(?:nel)?|tap|warp|utun)\d*\b",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        internal static bool IsVirtual(NetworkInterfaceType type, string label)
        {
            return type == NetworkInterfaceType.Tunnel || Virtual.IsMatch(label ?? "");
        }

        internal static bool IsPhysicalCandidate(NetworkInterfaceType type, string label, bool hasGateway)
        {
            if (!hasGateway || IsVirtual(type,label)) return false;
            return type == NetworkInterfaceType.Ethernet || type == NetworkInterfaceType.Wireless80211 ||
                type == NetworkInterfaceType.FastEthernetFx || type == NetworkInterfaceType.FastEthernetT ||
                type == NetworkInterfaceType.GigabitEthernet || type == NetworkInterfaceType.Ethernet3Megabit;
        }

        internal static bool IsUnicast(IPAddress address)
        {
            if (address == null || IPAddress.IsLoopback(address)) return false;
            var bytes=address.GetAddressBytes();
            if (address.AddressFamily == AddressFamily.InterNetwork) {
                return bytes[0]!=0 && bytes[0]<224 && !(bytes[0]==169 && bytes[1]==254) &&
                    !(bytes[0]==198 && (bytes[1]==18 || bytes[1]==19)); // synthetic proxy address range
            }
            // IPv6 global unicast or unique-local, excluding link-local and mapped addresses.
            return address.AddressFamily == AddressFamily.InterNetworkV6 &&
                ((bytes[0]&0xe0)==0x20 || (bytes[0]&0xfe)==0xfc);
        }

        static bool HasProxy(ProcessStartInfo info)
        {
            foreach (string key in new[]{"ALL_PROXY","HTTPS_PROXY","HTTP_PROXY"})
                if (!string.IsNullOrWhiteSpace(info.EnvironmentVariables[key])) return true;
            try {
                using (var settings=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings",false)) {
                    return settings!=null && (object.Equals(settings.GetValue("ProxyEnable"),1) ||
                        !string.IsNullOrWhiteSpace(settings.GetValue("AutoConfigURL") as string));
                }
            } catch (UnauthorizedAccessException) {} catch (SecurityException) {} catch (System.IO.IOException) {}
            return false;
        }

        internal static void Configure(ProcessStartInfo info, bool loopbackTest)
        {
            var env=info.EnvironmentVariables;
            env["YQS_PHYSICAL_IPS"]="";
            env["YQS_PROXY_HINT"]="0";
            env["YQS_VIRTUAL_HINT"]="0";
            if (loopbackTest) return;
            if (HasProxy(info)) env["YQS_PROXY_HINT"]="1";
            var addresses=new List<string>();
            try {
                foreach (var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                    try {
                        if (nic.OperationalStatus!=OperationalStatus.Up) continue;
                        string label=nic.Name+" "+nic.Description;
                        if (IsVirtual(nic.NetworkInterfaceType,label)) {
                            env["YQS_VIRTUAL_HINT"]="1";
                            continue;
                        }
                        var properties=nic.GetIPProperties();
                        bool gateway=false;
                        foreach (var entry in properties.GatewayAddresses) {
                            // IPv6 routers commonly advertise a link-local next hop.
                            if (IsUnicast(entry.Address) || entry.Address.IsIPv6LinkLocal) { gateway=true; break; }
                        }
                        if (!IsPhysicalCandidate(nic.NetworkInterfaceType,label,gateway)) continue;
                        foreach (var ip in properties.UnicastAddresses) {
                            if (!IsUnicast(ip.Address) || ip.DuplicateAddressDetectionState!=DuplicateAddressDetectionState.Preferred) continue;
                            string value=ip.Address.ToString();
                            if (!addresses.Contains(value)) addresses.Add(value);
                        }
                    } catch (NetworkInformationException) {} catch (NotSupportedException) {}
                }
            } catch (NetworkInformationException) {} catch (SecurityException) {} catch (NotSupportedException) {}
            env["YQS_PHYSICAL_IPS"]=string.Join(",",addresses);
        }
    }
}
