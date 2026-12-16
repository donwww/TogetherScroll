'use strict';
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const os = require('node:os');
const { WebSocket } = require('ws');
const loopback = process.env.YQS_RTC_LOOPBACK === '1';
const random = () => crypto.randomBytes(24).toString('base64url');
const send = (ws, packet) => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(packet));
};
const valid = code => typeof code === 'string' && /^[1-9]\d{7}$/.test(code);
const signal = (text, prefix) => typeof text === 'string' && text.length <= 6500 && text.startsWith(prefix);

const ticketId = value => typeof value==='string' && /^[\w-]{32}$/.test(value);
const reject = (ws,message) => { send(ws,{type:'reject',message}); ws.close(); };

// A paired channel is detached from the signaling registration so rotating the
// invitation cannot interrupt an existing session. Never dial an address from
// a packet. Frames can flow only between these two already-open sockets.
function linkRelay(host,guest,idleMs) {
  const idle=setTimeout(()=>{host.terminate();guest.terminate();},idleMs).unref();
  function direction(from,to,maxBytes,rate,bandwidth) {
    let last=Date.now(),frames=rate*2,bytes=bandwidth*2;
    from.relay=(data,binary,now)=>{
      const seconds=Math.max(0,now-last)/1000;
      last=now;
      frames=Math.min(rate*2,frames+seconds*rate)-1;
      bytes=Math.min(bandwidth*2,bytes+seconds*bandwidth)-data.length;
      if (!binary || !data.length || data.length>maxBytes || frames<0 || bytes<0 ||
          to.readyState!==WebSocket.OPEN || to.bufferedAmount+data.length>512*1024) {
        return from.close(1008,'Relay limit');
      }
      idle.refresh();
      to.send(data,{binary:true});
    };
    from.once('close',()=>{
      clearTimeout(idle);
      from.relay=null;
      to.close();
    });
  }
  direction(guest,host,8192+32,32,64*1024);
  direction(host,guest,65536+32,256,512*1024);
  send(host,{type:'relay-ready'});
  send(guest,{type:'relay-ready'});
}

// A fallback requires an answered offer, opt-in on both sides, possession of
// its unguessable request ID and a second one-use ticket delivered to the host.
function broker({relay=true,relayOfferMs=60000,relayBindMs=12000,relayIdleMs=60000}={}) {
  const hosts = new Map();
  const tickets=new Map();
  function remember(host,id) {
    const expiry=setTimeout(()=>host.answered.delete(id),Math.min(60000,relayOfferMs)).unref();
    host.answered.set(id,expiry);
  }
  function forget(entry) {
    clearTimeout(entry.timer);
    tickets.delete(entry.ticket);
    entry.host.pending.delete(entry.id);
    entry.guest.off('close',entry.cancel);
    entry.guest.relay=null;
  }
  function waitForHost(host,guest,id) {
    if (!ticketId(id) || !host.answered.has(id) || host.pending.size+host.active>=19)
      return reject(guest,'中继申请已过期或房间已满，请重新加入');
    clearTimeout(host.answered.get(id));
    host.answered.delete(id);
    const ticket=random();
    const entry={guest,host,id,ticket};
    entry.cancel=()=>forget(entry);
    entry.timer=setTimeout(()=>{
      forget(entry);
      reject(guest,'房主未响应中继申请');
    },relayBindMs).unref();
    guest.once('close',entry.cancel);
    guest.relay=()=>reject(guest,'中继尚未就绪');
    tickets.set(ticket,entry);
    host.pending.set(id,entry);
    send(host.ws,{type:'relay-request',id,ticket});
  }
  function bind(ws,ticket) {
    const entry=ticketId(ticket) && tickets.get(ticket);
    if (!entry) return reject(ws,'中继票据无效');
    const {host,guest}=entry;
    forget(entry);
    if (host.owner.current!==host || host.ws.readyState!==WebSocket.OPEN || guest.readyState!==WebSocket.OPEN) {
      guest.close();
      return reject(ws,'中继请求已失效');
    }
    host.active++;
    guest.once('close',()=>host.active--);
    linkRelay(ws,guest,relayIdleMs);
  }
  function release(client) {
    if (client.channels) {
      if (client.owner.current === client) {
        const entry = client.owner;
        entry.current = null;
        entry.timer = setTimeout(()=>hosts.delete(entry.code),60000).unref();
      }
      for (const guest of client.channels.values()) guest.ws.close();
      for (const expiry of client.answered.values()) clearTimeout(expiry);
      client.answered.clear();
      for (const entry of client.pending.values()) {
        forget(entry);
        reject(entry.guest,'房主已离线或更换邀请码');
      }
    } else {
      client.host.channels.delete(client.id);
      clearTimeout(client.deadline);
    }
  }
  return (ws,msg) => {
    let c = ws.rendezvous;
    if (!c) {
      if (msg.type==='signal-bind') return relay ? bind(ws,msg.ticket) : reject(ws,'服务未启用中继');
      if (msg.type === 'signal-host') {
        if (!valid(msg.code) || !ticketId(msg.secret)) return reject(ws,'登记无效');
        let owner = hosts.get(msg.code);
        if (owner && owner.secret !== msg.secret) return reject(ws,'短码冲突，请刷新');
        if (!owner && hosts.size >= 2000) return reject(ws,'服务繁忙，请稍后重试');
        owner ??= {code:msg.code,secret:msg.secret};
        clearTimeout(owner.timer);
        owner.current?.ws.close();
        c = owner.current = {ws,owner,channels:new Map(),answered:new Map(),pending:new Map(),active:0};
        hosts.set(msg.code,owner);
        send(ws,{type:'registered'});
      } else {
        const host = hosts.get(msg.code)?.current;
        if (msg.type !== 'signal-join' || !host || host.ws.readyState !== WebSocket.OPEN)
          return reject(ws,'短码无效或房主不在线，请核对短码和信令地址');
        if (Object.hasOwn(msg,'relayId')) return relay ? waitForHost(host,ws,msg.relayId) : reject(ws,'服务未启用中继');
        if (host.channels.size >= 24) return reject(ws,'当前请求较多，请稍后再试');
        c = {ws,host,id:random(),deadline:setTimeout(()=>ws.close(),35000).unref(),
          relay:relay && msg.relay===true && host.answered.size+host.channels.size<64};
        host.channels.set(c.id,c);
        send(host.ws,{type:'request',id:c.id,relay:c.relay,retry:!!msg.retry});
      }
      ws.rendezvous = c;
      ws.once('close',()=>release(c));
      return;
    }
    if (c.channels) {
      if (msg.type==='reject' && c.pending.has(msg.id)) {
        const entry=c.pending.get(msg.id);
        forget(entry);
        return reject(entry.guest,'房主暂时无法接受中继，请检查是否锁房或已满');
      }
      const guest = c.channels.get(msg.id);
      if (!guest || guest.offered) return;
      if (msg.type === 'reject') {
        send(guest.ws,{type:'reject',message:'房主暂时无法接受新连接，请检查是否锁房或已满'});
        guest.ws.close();
      } else if (msg.type === 'offer' && signal(msg.text,'YQS1-')) {
        guest.offered = true;
        guest.relay=guest.relay && msg.relay===true;
        send(guest.ws,{type:'offer',text:msg.text,...(guest.relay?{relay:true,id:guest.id}:{})});
      }
    } else if (c.offered && msg.type === 'answer' && signal(msg.text,'YQA1-')) {
      if (c.relay && c.host.owner.current===c.host) remember(c.host,c.id);
      send(c.host.ws,{type:'answer',text:msg.text,id:c.id,relay:c.relay});
      ws.close();
    } else reject(ws,'直连握手无效');
  };
}

function remote(opts) {
  const {host,address,code,publish,unavailable,offer,answer,accept,diagnostic=()=>{}} = opts;
  const u = new URL(address);
  if ((u.protocol !== 'wss:' && !(loopback && u.protocol === 'ws:' && u.hostname === '127.0.0.1')) ||
      u.username || u.password || u.search || u.hash) throw Error('信令地址需为 wss://');
  const secret = random();
  let active = true, ws, timer, retry = 1000;
  function connect() {
    diagnostic('signal_connect');
    ws = new WebSocket(u,{handshakeTimeout:7000,maxPayload:8192,perMessageDeflate:false});
    const current = ws;
    const timeout = setTimeout(()=>{diagnostic('signal_timeout'); current.terminate();},host ? 12000 : 30000);
    let heartbeat;
    ws.on('open',()=>{
      diagnostic('signal_open');
      send(current,host ? {type:'signal-host',code,secret} : {type:'signal-join',code,relay:true,retry:!!opts.attempt});
    });
    ws.on('error',()=>current.terminate());
    ws.on('close',()=>{
      clearTimeout(timeout);
      clearInterval(heartbeat);
      if (!active || current !== ws) return;
      diagnostic('signal_closed');
      unavailable(host ? '信令连接中断，正在重连，已连接的成员仍可使用' : '无法连接信令服务，请核对地址和网络',!host);
      if (host) {
        timer = setTimeout(connect,retry);
        retry = Math.min(12000,retry*2);
      }
    });
    ws.on('message',async bytes=>{
      if (!active || current !== ws) return;
      let msg;
      try {
        msg = JSON.parse(bytes);
        if (msg.type==='reject') {
          diagnostic('signal_rejected');
          active = false;
          unavailable(String(msg.message).slice(0,120));
          return current.close();
        }
        if (host && msg.type==='registered' && !heartbeat) {
          clearTimeout(timeout);
          let last = Date.now();
          current.on('pong',()=>{ last=Date.now(); });
          heartbeat = setInterval(()=>{
            if (Date.now()-last>30000) current.terminate();
            else if (current.readyState===1) current.ping();
          },12000);
          retry = 1000;
          return publish();
        }
        if (host && msg.type==='request') {
          diagnostic('join_requested');
          const text = await offer(msg.id,!!msg.relay,msg.retry===true ? 1 : 0);
          send(current,{type:'offer',id:msg.id,text,relay:!!msg.relay});
        } else if (host && msg.type==='relay-request') {
          if (!ticketId(msg.id) || !ticketId(msg.ticket)) throw Error('Invalid relay request');
          await opts.relayRequest(msg.id,msg.ticket);
        } else if (host && msg.type==='answer') {
          diagnostic('answer_received');
          await accept(msg.id,msg.text);
        } else if (!host && msg.type==='offer') {
          diagnostic('offer_received');
          if (msg.relay && !ticketId(msg.id)) throw Error('Invalid relay response');
          const text = await answer(msg.text,msg.relay?msg.id:null);
          if (!active || current !== ws || current.readyState!==WebSocket.OPEN) return;
          active = false;
          send(current,{type:'answer',text});
          diagnostic('answer_sent');
        }
      } catch {
        if (host) send(current,{type:'reject',id:msg?.id});
        else {
          active = false;
          current.close();
          unavailable('连接协商失败，请检查网络或改用固定服务器');
        }
      }
    });
  }
  connect();
  return ()=>{active=false; clearTimeout(timer); ws?.terminate();};
}

// LAN discovery advertises only fresh public keys. Offer/answer and the
// possession proof are authenticated unicast packets, not room broadcasts.
const group = '239.255.87.65';
const port = 38765;
function keyFor(pair, remote, id, code) {
  if (typeof remote !== 'string' || remote.length !== 59) throw Error();
  const publicKey = crypto.createPublicKey({key:Buffer.from(remote,'base64url'),type:'spki',format:'der'});
  const shared = crypto.diffieHellman({privateKey:pair.privateKey,publicKey});
  return crypto.hkdfSync('sha256',shared,Buffer.from(id),Buffer.from('YQS2:'+code),32);
}
function seal(key, text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm',key,iv);
  return Buffer.concat([iv,cipher.update(text),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
function open(key, data) {
  const b = Buffer.from(data,'base64url');
  const cipher = crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  cipher.setAuthTag(b.subarray(-16));
  return Buffer.concat([cipher.update(b.subarray(12,-16)),cipher.final()]).toString();
}
function lan({host,code,publish,unavailable,offer,answer,accept}) {
  const pair = crypto.generateKeyPairSync('x25519');
  const pub = pair.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  const net = Object.values(os.networkInterfaces()).flat().filter(i=>i.family==='IPv4' && !i.internal);
  const num = ip => ip.split('.').reduce((x,v)=>(x<<8)|Number(v),0);
  const socket = dgram.createSocket({type:'udp4',reuseAddr:host});
  const pool = new Map();
  let alive = true, selected, retry, timeout, limit = 120;
  const clear = setInterval(()=>{
    limit = 120;
    for (const [k,s] of pool) if (Date.now()-s.start>35000) pool.delete(k);
  },2000);
  function stop() {
    if (!alive) return;
    alive=false;
    clearInterval(clear);
    clearInterval(retry);
    clearTimeout(timeout);
    try { socket.close(); } catch {}
  }
  function emit(to,obj) {
    if (alive) socket.send(JSON.stringify({yqs:2,...obj}),to.port,to.address,()=>{});
  }
  socket.on('error',()=>{
    stop();
    unavailable('局域网发现不可用，请检查防火墙或填写信令地址');
  });
  socket.on('message',async (raw,addr)=>{
    if (raw.length>12000 || --limit<0) return;
    if (addr.address!=='127.0.0.1' && (loopback || !net.some(i=>((num(addr.address)^num(i.address)) & num(i.netmask))===0))) return;
    const tag = addr.address+':'+addr.port;
    try {
      const m = JSON.parse(raw);
      if (m.yqs!==2) return;
      let s = pool.get(tag);
      if (host && m.find && typeof m.find==='string') {
        if (s && s.find===m.find) {
          if (s.reply) emit(addr,s.reply);
          else emit(addr,{id:s.id,pub});
          return;
        }
        if (pool.size>=160) return;
        const id = random();
        s = {id,find:m.find,key:keyFor(pair,m.find,id,code),start:Date.now()};
        pool.set(tag,s);
        return emit(addr,{id,pub});
      }
      if (!host && m.pub && !selected && /^[\w-]{32}$/.test(m.id)) {
        if (pool.size>=40) return;
        const key = keyFor(pair,m.pub,m.id,code);
        pool.set(tag,{key,id:m.id,start:Date.now()});
        return emit(addr,{id:m.id,data:seal(key,'join')});
      }
      if (!s || s.id!==m.id || typeof m.data!=='string') return;
      const content = open(s.key,m.data);
      if (host && content==='join' && !s.started) {
        s.started = true;
        try {
          s.reply = {id:s.id,data:seal(s.key,await offer(s.id))};
        } catch {s.reply = {id:s.id,data:seal(s.key,'reject')};}
        emit(addr,s.reply);
      } else if (host && s.reply && !s.done && signal(content,'YQA1-')) {
        s.done=true;
        await accept(s.id,content);
      } else if (!host && !selected) {
        selected=true;
        clearInterval(retry);
        clearTimeout(timeout);
        if (content==='reject') return unavailable('房主暂时无法接受新连接，请检查是否锁房或已满');
        try {
          const reply = {id:s.id,data:seal(s.key,await answer(content))};
          for (const ms of [0,300,900]) setTimeout(()=>emit(addr,reply),ms);
          timeout = setTimeout(stop,1500);
        } catch { unavailable('局域网协商失败，请检查网络'); }
      }
    } catch { /* Ignore unrelated, invalid or unauthenticated LAN packets. */ }
  });
  socket.bind(host ? port : 0,loopback?'127.0.0.1':'0.0.0.0',()=>{
    if (!alive) return;
    if (host) {
      if (!loopback) {
        let joined = false;
        for (const i of net) {
          try {socket.addMembership(group,i.address); joined=true;} catch {}
        }
        if (!joined) {
          stop();
          return unavailable('未发现局域网连接，请联网后刷新短码');
        }
      }
      return publish();
    }
    if (!loopback) socket.setMulticastTTL(1);
    const discover = ()=>{
      if (loopback) return emit({address:'127.0.0.1',port},{find:pub});
      for (const i of net) {
        try {
          socket.setMulticastInterface(i.address);
          emit({address:group,port},{find:pub});
        } catch {}
      }
    };
    discover();
    retry=setInterval(discover,900);
    timeout=setTimeout(()=>{
      stop();
      unavailable('局域网内未找到此短码。请确认同一网络、短码及防火墙设置，异地请填写相同信令地址');
    },12000);
  });
  return stop;
}

function start(opts) {
  if (!valid(opts.code)) throw Error('请输入 8 位短码');
  if (opts.address==='peerjs') return require('./public-signal')(opts);
  return opts.address ? remote(opts) : lan(opts);
}

module.exports = {broker,start};

