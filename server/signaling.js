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

// The public rendezvous service only forwards one offer and one reply per
// request. Host ownership uses a separate random secret, never the short code.
function broker() {
  const hosts = new Map();
  function release(client) {
    if (client.channels) {
      if (client.owner.current === client) {
        const entry = client.owner;
        entry.current = null;
        entry.timer = setTimeout(()=>hosts.delete(entry.code),60000).unref();
      }
      for (const guest of client.channels.values()) guest.ws.close();
    } else {
      client.host.channels.delete(client.id);
      clearTimeout(client.deadline);
    }
  }
  return (ws,msg) => {
    const reject = message => {send(ws,{type:'reject',message}); ws.close();};
    let c = ws.rendezvous;
    if (!c) {
      if (msg.type === 'signal-host') {
        if (!valid(msg.code) || typeof msg.secret !== 'string' || !/^[\w-]{32}$/.test(msg.secret)) return reject('登记无效');
        let owner = hosts.get(msg.code);
        if (owner && owner.secret !== msg.secret) return reject('短码冲突，请刷新');
        if (!owner && hosts.size >= 2000) return reject('服务繁忙，请稍后重试');
        owner ??= {code:msg.code,secret:msg.secret};
        clearTimeout(owner.timer);
        owner.current?.ws.close();
        c = owner.current = {ws,owner,channels:new Map()};
        hosts.set(msg.code,owner);
        send(ws,{type:'registered'});
      } else {
        const host = hosts.get(msg.code)?.current;
        if (msg.type !== 'signal-join' || !host || host.ws.readyState !== WebSocket.OPEN)
          return reject('短码无效或房主不在线，请核对短码和信令地址');
        if (host.channels.size >= 24) return reject('当前请求较多，请稍后再试');
        c = {ws,host,id:random(),deadline:setTimeout(()=>ws.close(),35000).unref()};
        host.channels.set(c.id,c);
        send(host.ws,{type:'request',id:c.id});
      }
      ws.rendezvous = c;
      ws.once('close',()=>release(c));
      return;
    }
    if (c.channels) {
      const guest = c.channels.get(msg.id);
      if (!guest || guest.offered) return;
      if (msg.type === 'reject') {
        send(guest.ws,{type:'reject',message:'房主暂时无法接受新连接，请检查是否锁房或已满'});
        guest.ws.close();
      } else if (msg.type === 'offer' && signal(msg.text,'YQS1-')) {
        guest.offered = true;
        send(guest.ws,{type:'offer',text:msg.text});
      }
    } else if (c.offered && msg.type === 'answer' && signal(msg.text,'YQA1-')) {
      send(c.host.ws,{type:'answer',text:msg.text,id:c.id});
      ws.close();
    } else reject('直连握手无效');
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
      send(current,host ? {type:'signal-host',code,secret} : {type:'signal-join',code});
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
          const text = await offer(msg.id);
          send(current,{type:'offer',id:msg.id,text});
        } else if (host && msg.type==='answer') {
          diagnostic('answer_received');
          await accept(msg.id,msg.text);
        } else if (!host && msg.type==='offer') {
          diagnostic('offer_received');
          const text = await answer(msg.text);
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

