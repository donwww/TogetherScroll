'use strict';

const dgram = require('node:dgram');
const { lookup } = require('node:dns/promises');
const { randomBytes } = require('node:crypto');
const { isIP } = require('node:net');
const { networkInterfaces } = require('node:os');

const domestic = ['stun:stun.miwifi.com:3478','stun:stun.chat.bilibili.com:3478'];
const backup = 'stun:stun.cloudflare.com:3478';
const cookie = 0x2112a442;
let cache;
const preferred = () => process.env.YQS_PREFER_DIRECT!=='0';

function settings() {
  const value = process.env.YQS_STUN;
  if (value === undefined) return preferred() ? {servers:domestic, fallback:backup}
    : {servers:[backup],fallback:domestic[0]};
  if (/^(off|0|false|)$/i.test(value.trim())) return {servers:[]};
  const servers = [...new Set(value.trim().toLowerCase().split(/[\s,;]+/))];
  if (servers.length > 4 || servers.some(s => {
    const m = /^stun:([a-z0-9.-]+):([0-9]{1,5})$/.exec(s);
    return !m || +m[2] < 1 || +m[2] > 65535;
  })) throw Error('YQS_STUN 配置无效');
  return {servers};
}

function physical() {
  if (!preferred()) return;
  const local = new Set(Object.values(networkInterfaces()).flat().filter(n=>n && !n.internal).map(n=>n.address));
  const result = {};
  for (const ip of (process.env.YQS_PHYSICAL_IPS || '').split(',')) {
    const family = isIP(ip);
    if (family && local.has(ip) && !/^(?:0\.|127\.|169\.254\.|::|fe[89ab]|ff)/i.test(ip))
      result['udp'+family] ??= ip;
  }
  return result.udp4 || result.udp6 ? result : undefined;
}

// RFC 8489 Binding success. Ignore unsolicited responses and compare the
// XOR-MAPPED-ADDRESS only in memory, never include it in events or logs.
function mapping(packet) {
  const length = packet.readUInt16BE(2);
  if (packet.readUInt16BE(0)!==0x0101 || packet.readUInt32BE(4)!==cookie ||
      length+20!==packet.length || length%4) return;
  for (let i=20;i+4<=packet.length;) {
    const type=packet.readUInt16BE(i), size=packet.readUInt16BE(i+2);
    if (i+4+size>packet.length) return;
    if (type===0x20 && size===8 && packet[i+5]===1) {
      const port=packet.readUInt16BE(i+6) ^ (cookie>>>16);
      const address=(packet.readUInt32BE(i+8)^cookie)>>>0;
      if (port && address) return address+':'+port;
    }
    i+=4+((size+3)&~3);
  }
}

// Compare two binding replies on one IPv4 socket. This is a mapping
// observation only; it does not establish the NAT's filtering behaviour.
function probe({servers,fallback},bind) {
  return new Promise(resolve=>{
    const socket=dgram.createSocket('udp4');
    const pending=new Map(), observed=new Map();
    let stopped=false, timer;
    function finish() {
      if (stopped) return;
      stopped=true;
      clearTimeout(timer);
      try {socket.close();} catch {}
      const endpoints=[...observed.values()];
      const distinct=new Set(endpoints.map(item=>item.host));
      const mapped=new Set(endpoints.map(item=>item.mapping));
      const chosen=servers.filter(url=>observed.has(url));
      const urls=chosen.length ? chosen : fallback ? [fallback] : servers;
      const status=!endpoints.length ? 'stun_unreachable' : !fallback ? 'stun_custom' :
        urls[0]===backup ? 'stun_backup' : 'stun_domestic';
      resolve({urls,status,nat:distinct.size<2 ? 'nat_mapping_unknown' :
        mapped.size===1 ? 'nat_mapping_stable' : 'nat_mapping_varies'});
    }
    async function query(url) {
      const [,name,port]=url.split(':');
      try {
        const {address}=await lookup(name,{family:4});
        if (stopped) return;
        const request=randomBytes(20);
        request.writeUInt16BE(1,0);
        request.writeUInt16BE(0,2);
        request.writeUInt32BE(cookie,4);
        pending.set(request.toString('hex',8),{url,address,port:+port});
        socket.send(request,+port,address,()=>{});
      } catch { /* DNS failure is bounded by the phase deadline. */ }
    }
    socket.on('message',(packet,source)=>{
      if (stopped || packet.length<20 || packet.length>2048) return;
      const id=packet.toString('hex',8,20), target=pending.get(id);
      if (!target || source.address!==target.address || source.port!==target.port) return;
      const result=mapping(packet);
      if (!result) return;
      pending.delete(id);
      observed.set(target.url,{host:source.address,mapping:result});
      if (observed.size===servers.length || target.url===fallback) finish();
    });
    socket.once('error',finish);
    timer=setTimeout(()=>{
      if (!fallback || observed.size) return finish();
      timer=setTimeout(finish,950);
      query(fallback);
    },900);
    socket.bind(0,bind || '0.0.0.0',()=>{if (!stopped) servers.forEach(query);});
  });
}

async function select(bind,diagnostic) {
  const config=settings();
  if (!config.servers.length) {
    diagnostic('stun_disabled');
    diagnostic('nat_mapping_unknown');
    return [];
  }
  const key=JSON.stringify([config,bind]);
  // Share one bounded probe among simultaneous join requests.
  if (cache?.key!==key || Date.now()>=cache.expires) {
    cache={key,expires:Date.now()+30000,probe:probe(config,bind)};
  }
  const {status,nat,urls}=await cache.probe;
  diagnostic(status);
  diagnostic(nat);
  return urls.map(url=>({urls:url}));
}

function hints(diagnostic) {
  if (process.env.YQS_PROXY_HINT==='1') diagnostic('proxy_detected');
  if (process.env.YQS_VIRTUAL_HINT==='1') diagnostic('virtual_detected');
}

async function diagnose(diagnostic) {
  if (process.env.YQS_RTC_LOOPBACK==='1') return;
  hints(diagnostic);
  const primary=physical();
  diagnostic(primary ? 'physical_preferred':'adapters_auto');
  await select(primary?.udp4,diagnostic);
}

async function plan({lan,testOnly,attempt=0,diagnostic=()=>{}}) {
  const offline=testOnly || process.env.YQS_RTC_LOOPBACK==='1';
  const interfaces=offline ? {udp4:'127.0.0.1'} : (lan || attempt ? undefined : physical());
  if (!offline && !lan) {
    hints(diagnostic);
    diagnostic(interfaces ? 'physical_preferred':'adapters_auto');
  }
  const iceServers=offline || lan ? [] : await select(interfaces?.udp4,diagnostic);
  return {
    iceServers,iceUseDefaultStunServer:false,iceStunGatherTimeout:2,
    iceGatheringCompletion:'blocking',iceUseTcp:false,iceTcpPassive:false,
    iceUseIpv6:!offline,iceInterfaceAddresses:interfaces,
    dtlsHandshakeValidation:'standard',certificateScope:'standard'
  };
}

module.exports={plan,diagnose};
