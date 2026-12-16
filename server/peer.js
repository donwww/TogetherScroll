'use strict';

// Private desktop subprocess. The only WS sockets listen on loopback.
// Shared room codes resolve via LAN discovery or an optional WSS rendezvous.
const { randomBytes, randomInt, generateKeyPairSync, createHash, sign, verify } = require('node:crypto');
const { isIP } = require('node:net');
const { deflateRawSync, inflateRawSync } = require('node:zlib');
const { createInterface } = require('node:readline');
const { WebSocket, WebSocketServer } = require('ws');
const { RTCPeerConnection } = require('../rtc/node_modules/werift');
const { createService } = require('./index');
const signaling = require('./signaling');
const direct = require('./direct');
const relay = require('./relay');

const host = process.argv[2] === 'host';
// A stable room-owner identity binds a rejoin ticket to this process even
// though each invitation negotiates a fresh certificate and ICE credentials.
const owner = host ? generateKeyPairSync('ed25519') : null;
const publicKey = owner?.publicKey.export({format:'der',type:'spki'});
const identifier = key => createHash('sha256').update(key).digest('hex').slice(0,24);
const hostId = host ? identifier(publicKey) : '';
const payload = data => Buffer.from(JSON.stringify([data.room,data.id,data.sdp,...(data.relayKey?[data.relayKey]:[])]));
const local = '127.0.0.1';
const testOnly = process.env.YQS_RTC_LOOPBACK === '1';
let diagnosed=false;
const output = packet => process.stdout.write(JSON.stringify(packet) + '\n');
// Emit only predefined stage names. SDP, addresses, codes and identities never enter the log.
const diagnostic = event => output({type:'diagnostic',event});
const error = message => output({type:'error', message});
const peers = new Set();
const allowed = ['ping','leave','direct','vote','rate','emoji','action'];
let url, pending, service, publication;
class BadInput extends Error {}
function check(ok, why = '连接码无效，请完整复制对方发来的连接码') {
  if (!ok) throw new BadInput(why);
}
function send(ws, data) {
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 262144) ws.terminate();
  else ws.send(data);
}
function acceptable(line) {
  const parts = line.split(' ');
  const ip = parts[4];
  if (parts[1] !== '1' || parts[2]?.toLowerCase() !== 'udp' ||
      !isIP(ip) || !/^\d{1,5}$/.test(parts[5]) || +parts[5] < 1024 ||
      +parts[5] > 65535 || parts[6] !== 'typ' || !['srflx','host'].includes(parts[7])) return false;
  if (testOnly) return ip === local;
  if (isIP(ip) === 4) return !/^(0\.|127\.|169\.254\.)/.test(ip) && +ip.split('.')[0] < 224;
  return !/^(:|fe[89ab]|ff)/i.test(ip);
}
function localSDP(p) {
  const lines = p.pc.localDescription.sdp.split('\r\n');
  const candidates = lines.filter(l => l.startsWith('a=candidate:') && acceptable(l));
  diagnostic(!candidates.length ? 'ice_no_candidate' :
    candidates.some(c=>c.includes('typ srflx')) ? 'ice_public' : 'ice_local_only');
  check(candidates.length, '没有可用的网络地址，请检查网络或使用固定服务器');
  const keep = new Set(candidates.sort((a,b) => Number(b.includes('typ srflx')) - Number(a.includes('typ srflx'))).slice(0,20));
  return lines.filter(l => !l.startsWith('a=candidate:') || keep.has(l)).join('\r\n');
}
function encode(p) {
  // The proof must sign exactly the SDP sent via signaling. Never reconstruct
  // it from a potentially updated ICE description after the channel opens.
  const sdp=p.answerSDP || localSDP(p);
  const signal = {room:p.room,id:p.id,sdp,hostId:p.hostId};
  if (p.exchange) signal.relayKey=p.exchange.key;
  if (host) {
    signal.key = publicKey.toString('base64url');
    signal.signature = sign(null,payload(signal),owner.privateKey).toString('base64url');
  }
  return (host ? 'YQS1-' : 'YQA1-') + deflateRawSync(JSON.stringify(signal)).toString('base64url');
}
function decode(raw) {
  check(typeof raw === 'string' && raw.length <= 16384);
  const signal = raw.trim();
  check(signal.startsWith(host ? 'YQA1-' : 'YQS1-') && /^[\w-]+$/.test(signal));
  const bytes = Buffer.from(signal.slice(5), 'base64url');
  const data = JSON.parse(inflateRawSync(bytes,{maxOutputLength:16384}).toString());
  const {room,id,sdp} = data;
  check(data.relayKey===undefined || (typeof data.relayKey==='string' && /^[\w-]{59}$/.test(data.relayKey)));
  check(typeof data.hostId === 'string' && /^[a-f0-9]{24}$/.test(data.hostId) && (!host || data.hostId === hostId));
  check(typeof room==='string' && /^\d{8}$/.test(room) && typeof id==='string' && /^[0-9a-f]{32}$/.test(id));
  check(typeof sdp === 'string' && /^[\x20-\x7e\r\n]+$/.test(sdp));
  if (!host) {
    check(typeof data.key === 'string' && typeof data.signature === 'string');
    const key = Buffer.from(data.key,'base64url');
    check(key.length === 44 && identifier(key) === data.hostId);
    check(verify(null,payload(data),{key,type:'spki',format:'der'},Buffer.from(data.signature,'base64url')));
  }
  validateSDP(sdp);
  return data;
}
function validateSDP(sdp) {
  check(typeof sdp==='string' && sdp.length<=16000 && /^[\x20-\x7e\r\n]+$/.test(sdp));
  const lines = sdp.split('\r\n');
  check(lines.length < 64 && lines.every(l=>l.length < 512 && !/[\r\n]/.test(l)));
  const media = lines.filter(l=>l.startsWith('m='));
  check(media.length === 1 && media[0] === 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel');
  const candidates = lines.filter(l=>l.startsWith('a=candidate:'));
  check(candidates.length && candidates.length <= 20 && candidates.every(acceptable));
  check(lines.some(l=>/^a=fingerprint:sha-256 ([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(l)));
}

function drop(p, notify = true, transient = false) {
  if (!peers.delete(p)) return;
  if (pending === p) pending = null;
  clearTimeout(p.timer);
  clearTimeout(p.grace);
  clearTimeout(p.relayWait);
  clearInterval(p.pulse);
  p.relay?.close();
  p.socket?.terminate();
  p.pc.close().catch(()=>{});
  if (p.linked) metrics();
  if (!notify) return;
  if (!p.linked && transient && p.retry?.()) return;
  if (p.linked) output({type:'lost',room:p.room});
  else if (host) {
    if (!p.cloud || ![...peers].some(other=>other.linked))
      error('一次连接协商未成功，原邀请码仍可使用。');
  } else error(p.relay ? '直连与中继均未成功，请检查自建服务或改用公网房间。' :
    '直连未成功，原邀请码仍可使用。也可双方改用配置好服务的「直连+中继」重新开房。');
}
function prepareRelay(p,remote,request) {
  p.fallback={address:publication.address,code:publication.code,request,
    cipher:relay.codec(p.exchange,remote,p.id,host)};
}
function beginRelay(p,ticket) {
  if (!peers.has(p) || p.linked || p.relay || !p.fallback) return;
  diagnostic('relay_start');
  clearTimeout(p.grace);
  clearTimeout(p.relayWait);
  try { p.relay=relay.open(p.fallback,ticket); }
  catch {return drop(p,true,true);}
  p.channel=null;
  p.pc.close().catch(()=>{});
  attach(p,p.relay);
}
function iceLost(p) {
  if (!peers.has(p) || p.relay) return;
  if (!p.linked && p.fallback) {
    // Only the guest initiates fallback. Keep the matching host offer alive.
    if (!host) beginRelay(p);
    return;
  }
  drop(p,true,true);
}
function transmit(p, data) {
  if (!peers.has(p) || p.channel?.readyState !== 'open') return;
  try {
    if (p.channel.bufferedAmount > 262144) return drop(p);
    p.channel.send(data);
  } catch { drop(p); }
}
function disconnect(p) {
  const socket = p.socket;
  p.socket = null;
  if (socket?.readyState === WebSocket.CONNECTING) socket.terminate();
  else socket?.close();
}
function deny(p, message, fatal) {
  transmit(p, JSON.stringify({type:'error',message,fatal}));
  if (fatal) {
    disconnect(p);
    transmit(p, '#close');
  }
}

// Host only. No forwarding to caller-supplied addresses. The first packet
// opens a room connection only for the guest authorized by this invitation.
function forward(p, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return deny(p,'无效的房间消息',true); }
  if (p.socket) {
    if (!allowed.includes(msg?.type)) return deny(p,'直连成员只能参与投票及控制',false);
    if (p.socket.readyState === WebSocket.OPEN) send(p.socket,raw);
    return;
  }
  const resume = msg?.type === 'resume' && p.token && msg.token === p.token;
  const join = msg?.type === 'join' && (!p.token || msg.token === p.token);
  if (msg?.room !== p.room || !(resume || join)) return deny(p,'请以受邀成员身份加入本房间',true);
  const ws = p.socket = new WebSocket(url,{perMessageDeflate:false,maxPayload:65536});
  ws.on('error',()=>ws.terminate());
  ws.on('open',()=>send(ws,raw));
  ws.on('message', bytes=>{
    if (p.socket !== ws) return;
    const packet = JSON.parse(bytes.toString());
    if (packet.type === 'welcome') p.token = packet.token;
    transmit(p,bytes.toString());
  });
  ws.on('close',()=>{
    if (p.socket !== ws) return;
    p.socket = null;
    transmit(p,'#close');
  });
}
function metrics() {
  if (process.env.YQS_METRICS!=='1') return;
  const active=[...peers].filter(p=>p.linked);
  const samples=active.flatMap(p=>p.samples);
  const ok=samples.filter(n=>n>=0);
  const count=active.filter(p=>p.relay).length;
  output({type:'network',direct:active.length-count,relay:count,total:samples.length,miss:samples.length-ok.length,
    ms:ok.length?Math.round(ok.reduce((a,b)=>a+b,0)/ok.length):-1});
}
function sample(p,ms) {
  p.samples.push(ms);
  if (p.samples.length>12) p.samples.shift();
  metrics();
}
function probe(p) {
  if (process.env.YQS_METRICS!=='1') return transmit(p,'#pulse');
  if (p.probe) sample(p,-1);
  p.probe=randomBytes(8).toString('hex');
  p.started=performance.now();
  transmit(p,JSON.stringify({type:'ping',probe:p.probe}));
}
function linked(p) {
  if (p.linked || !peers.has(p)) return;
  p.linked = true;
  clearTimeout(p.relayWait);
  p.samples=[];
  p.fallback=p.exchange=null;
  if (p.relay) diagnostic('relay_connected');
  diagnostic('peer_linked');
  clearTimeout(p.timer);
  if (pending === p) pending = null;
  output({type:'linked',room:p.room,route:p.relay?'relay':'direct'});
  metrics();
  p.lastSeen = Date.now();
  p.pulse = setInterval(()=>{
    if (Date.now() - p.lastSeen > 20000) {
      diagnostic('pulse_timeout');
      return drop(p);
    }
    probe(p);
  },5000);
}
function attach(p, channel) {
  if (p.channel || channel.label !== 'YQS1' || (p.relay && channel!==p.relay)) return channel.close();
  p.channel = channel;
  channel.onclose = channel.onerror = ()=>{
    if (channel!==p.channel) return;
    if (p.relay) drop(p,true,true); else iceLost(p);
  };
  function opened() {
    if (channel!==p.channel || !peers.has(p)) return;
    if(p.cloud && !host) return; // wait for proof over the actual DTLS channel
    if(p.cloud && !p.linked) transmit(p,p.cloud.wrap(encode(p)));
    linked(p);
  }
  channel.onopen = opened;
  channel.onmessage = ({data})=>{
    if (!peers.has(p) || channel!==p.channel) return;
    if (typeof data !== 'string' || Buffer.byteLength(data) > (host ? 8192 : 65536)) return drop(p);
    if(p.cloud && !p.linked && !host) {
      try {
        const hello=decode(p.cloud.verify(data));
        check(hello.id===p.id && hello.sdp===p.remoteSDP);
        p.room=hello.room;
        p.hostId=hello.hostId;
        output({type:'answer',room:p.room,hostId:p.hostId,text:''});
        linked(p);
      } catch {diagnostic('proof_invalid');drop(p);}
      return;
    }
    p.lastSeen = Date.now();
    if (data === '#pulse') return;
    if (data.length<100 && data.includes('"probe"')) {
      let msg;
      try {msg=JSON.parse(data);} catch {}
      if (typeof msg?.probe==='string' && /^[a-f0-9]{16}$/.test(msg.probe)) {
        if (msg.type==='ping') return transmit(p,JSON.stringify({type:'pong',probe:msg.probe}));
        if (msg.type==='pong' && msg.probe===p.probe) {
          p.probe=null;
          return sample(p,performance.now()-p.started);
        }
      }
    }
    if (data === '#close') return disconnect(p);
    if (host) forward(p,data);
    else send(p.socket, data);
  };
  if (channel.readyState === 'open') opened();
}
async function makePeer(room, id, issuer = hostId, request = '', cloud=null, attempt=0) {
  check((cloud && !host) || (typeof room==='string' && /^\d{8}$/.test(room)), '请先创建房间');
  const owner=publication;
  const config=await direct.plan({lan:!!(request && !owner?.address),testOnly,attempt,diagnostic});
  check(owner===publication && !owner?.restart);
  if (!request && pending) drop(pending,false);
  check(peers.size < (host ? 19 : 1), host ? '房间已满' : '已有直连，请先退出');
  const pc = new RTCPeerConnection(config);
  const p = {pc,room,id,hostId:issuer,request,cloud,retry:request && !host ? publication?.retry : undefined};
  if (!request) pending = p;
  peers.add(p);
  // The timer applies to an individual negotiation only, never the invitation.
  if (request) p.timer = setTimeout(()=>{
    diagnostic('peer_timeout');
    drop(p,true,true);
  },testOnly && process.env.YQS_TEST_TIMEOUT ? Number(process.env.YQS_TEST_TIMEOUT) : 45000);
  pc.onconnectionstatechange = ()=>{
    if (!peers.has(p) || p.relay) return;
    if (pc.connectionState==='disconnected') {
      diagnostic('ice_disconnected');
      p.grace ??= setTimeout(()=>iceLost(p),7000);
    } else if (pc.connectionState==='connected' && p.grace) {
      clearTimeout(p.grace);
      p.grace=null;
      diagnostic('ice_recovered');
    } else if (pc.connectionState==='failed' || pc.connectionState==='closed') {
      diagnostic(pc.connectionState==='failed'?'ice_failed':'ice_closed');
      iceLost(p);
    }
  };
  pc.onicecandidateerror = ()=>{if(peers.has(p)) diagnostic('ice_gather_error');};
  if (cloud ? !host : host) attach(p,pc.createDataChannel('YQS1',{ordered:true}));
  else pc.ondatachannel = event=>attach(p,event.channel);
  return p;
}

function unpublish(room) {
  if (!publication || (room && publication.room !== room)) return;
  clearTimeout(publication.restart);
  publication.stop?.();
  publication = null;
  for (const p of peers) if (p.request && !p.linked) drop(p,false);
}
function auto(msg, attempt = 0) {
  const address = msg.signal || '';
  const room = msg.room;
  check(!host || /^\d{8}$/.test(room),'请先创建房间');
  const existing = publication;
  if (host && existing && !msg.refresh && address===existing.address && room===existing.room) {
    if (existing.live) output({type:'published',code:existing.code});
    else output({type:'unavailable',message:'信令服务正在重连'});
    return;
  }
  unpublish();
  let code = msg.code;
  if (host) {
    do {code=randomInt(10000000,100000000).toString();} while (code===room || code===existing?.code);
  }
  const owner = publication = {room,code,address};
  if (address && !testOnly && !diagnosed) {
    diagnosed=true;
    direct.diagnose(diagnostic).catch(()=>diagnostic('stun_unreachable'));
  }
  const current = () => owner===publication && !owner.restart;
  // One fresh handshake only, never a reconnect after a room login. Tear down
  // the old request before resubmitting so delayed callbacks cannot win.
  owner.retry = () => {
    if (host || !address || attempt || !current() || [...peers].some(p=>p.linked)) return false;
    diagnostic('join_retry');
    owner.restart=setTimeout(()=>{if(publication===owner) auto(msg,attempt+1);},1500);
    owner.stop?.();
    for (const p of peers) if(p.request && !p.linked) drop(p,false);
    return true;
  };
  const opts = {
    host,code,address,diagnostic,attempt,
    relayRequest(request,ticket) {
      check(current() && host && service.canJoin(room));
      const p=[...peers].find(x=>x.request===request && x.fallback && !x.linked);
      check(p);
      beginRelay(p,ticket);
    },
    async initiateCloud(id,proof) {
      check(current() && !host);
      const p=await makePeer('',id,'',id,proof,attempt);
      try {
        await p.pc.setLocalDescription(await p.pc.createOffer());
        check(current() && peers.has(p));
        return localSDP(p);
      } catch(e) {drop(p,false);throw e;}
    },
    async answerCloud(id,raw,proof,retry=0) {
      check(current() && host && service.canJoin(room));
      validateSDP(raw);
      const p=await makePeer(room,id,hostId,id,proof,retry);
      try {
        await p.pc.setRemoteDescription({type:'offer',sdp:raw});
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        check(current() && peers.has(p) && service.canJoin(room));
        p.answerSDP=localSDP(p);
        return p.answerSDP;
      } catch(e) {drop(p,false);throw e;}
    },
    async finishCloud(id,raw) {
      check(current() && !host);
      validateSDP(raw);
      const p=[...peers].find(x=>x.id===id && x.cloud && !x.remoteSDP);
      check(p);
      p.remoteSDP=raw;
      try {
        if (!testOnly) {
          clearTimeout(p.timer);
          p.timer=setTimeout(()=>{diagnostic('peer_timeout');drop(p,true,true);},attempt?24000:12000);
        }
        await p.pc.setRemoteDescription({type:'answer',sdp:raw});
      }
      catch(e) {drop(p,false);throw e;}
    },
    publish(){
      if (!current()) return;
      owner.live = true;
      output({type:'published',code});
    },
    unavailable(message,transient=false){
      if (!current()) return;
      if(transient && owner.retry()) return;
      owner.live = false;
      if (host) output({type:'unavailable',message});
      else error(message);
    },
    async offer(request,useRelay=false,retry=0){
      check(current() && service.canJoin(room));
      check(typeof request==='string' && /^[\w-]{32}$/.test(request));
      const p = await makePeer(room,randomBytes(16).toString('hex'),hostId,request,null,retry);
      try {
        if (useRelay) p.exchange=relay.exchange();
        await p.pc.setLocalDescription(await p.pc.createOffer());
        check(current() && peers.has(p));
        return encode(p);
      } catch (e) {drop(p,false);throw e;}
    },
    async accept(request,raw){
      check(current());
      const {room:dest,id,sdp,relayKey} = decode(raw);
      const p = [...peers].find(i=>i.request===request && i.id===id && i.room===dest && !i.answered);
      check(p && service.canJoin(room));
      p.answered = true;
      try {
        if (p.exchange && relayKey) prepareRelay(p,relayKey,request);
        if (testOnly && process.env.YQS_TEST_NO_UDP==='1') return;
        await p.pc.setRemoteDescription({type:'answer',sdp});
      }
      catch (e) {drop(p,false);throw e;}
    },
    async answer(raw,request){
      check(current());
      const {room,id,sdp,hostId:issuer,relayKey} = decode(raw);
      const p = await makePeer(room,id,issuer,'guest',null,attempt);
      try {
        if (request && relayKey) {
          p.exchange=relay.exchange();
          prepareRelay(p,relayKey,request);
        } else if (address) diagnostic('relay_unavailable');
        await p.pc.setRemoteDescription({type:'offer',sdp});
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        check(current() && peers.has(p));
        const text = encode(p);
        if (p.fallback) p.relayWait=setTimeout(()=>beginRelay(p),testOnly?1200:10000);
        output({type:'answer',room,hostId:issuer,text:''});
        return text;
      } catch (e) {drop(p,false);throw e;}
    }
  };
  try {owner.stop = signaling.start(opts);}
  catch { opts.unavailable(host ? '请检查信令服务地址' : '请检查邀请码和信令服务地址'); }
}

async function command(msg) {
  let p;
  try {
    if (msg.type === (host ? "publish" : "join")) return auto(msg);
    if (host && msg.type === 'offer') {
      p = await makePeer(msg.room,randomBytes(16).toString('hex'));
      await p.pc.setLocalDescription(await p.pc.createOffer());
      if (pending === p) output({type:'offer',text:encode(p)});
    } else {
      check(msg.type === 'accept');
      const {room,id,sdp,hostId:issuer} = decode(msg.text);
      if (host) {
        check(pending && pending.id === id && pending.room === room && !pending.answered,
          '回执与当前邀请不匹配，请使用最新邀请');
        p = pending;
        p.answered = true;
        await p.pc.setRemoteDescription({type:'answer',sdp});
        if (pending === p) {
          clearTimeout(p.timer);
          p.timer = setTimeout(()=>drop(p),45000);
        }
      } else {
        p = await makePeer(room,id,issuer);
        await p.pc.setRemoteDescription({type:'offer',sdp});
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        if (pending === p) output({type:'answer',text:encode(p),room,hostId:issuer});
      }
    }
  } catch (e) {
    if (p) drop(p,false);
    error(e instanceof BadInput ? e.message : '连接码无效或网络不可用，请重试');
  }
}

function guestProxy() {
  const server = new WebSocketServer({host:local,port:0,maxPayload:8192,perMessageDeflate:false,
    verifyClient:info=>info.origin === undefined && info.req.url === '/'});
  server.on('connection',ws=>{
    ws.on('error',()=>ws.terminate());
    const p = [...peers].find(entry=>entry.linked);
    if (!p || p.socket) return ws.close();
    p.socket = ws;
    ws.on('message',(data,binary)=>{
      if (p.socket !== ws) return;
      if (binary || data[0] !== 123) return ws.close();
      transmit(p,data.toString());
    });
    ws.on('close',()=>{
      if (p.socket !== ws) return;
      p.socket = null;
      transmit(p,'#close');
    });
  });
  return {server, close:()=>server.close()};
}
function shutdown() {
  unpublish();
  for (const p of peers) drop(p,false);
  service?.close();
  setTimeout(()=>process.exit(0),200).unref();
}
if (!['host','guest'].includes(process.argv[2])) process.exit(1);
service = host ? createService({onEnd:unpublish}) : guestProxy();
if (host) service.server.listen(0,local);
service.server.once('listening',()=>{
  url = 'ws://' + local + ':' + service.server.address().port;
  output({type:'ready',url});
  let chain = Promise.resolve();
  const input = createInterface({input:process.stdin,crlfDelay:Infinity});
  input.on('line',line=>{
    if (line.length > 20000) return error('连接码过长');
    let msg;
    try { msg = JSON.parse(line.replace(/^\uFEFF/,'')); }
    catch { return error('命令格式无效'); }
    chain = chain.then(()=>command(msg));
  });
  input.on('close',shutdown);
});
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);

