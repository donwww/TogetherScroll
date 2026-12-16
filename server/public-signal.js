'use strict';
// The public PeerServer routes standard WebRTC offers and answers only.
// Application state, credentials and the signed room identity travel over DTLS.
const crypto = require('node:crypto');
const WebSocket = require('ws');
const endpoint = 'wss://0.peerjs.com/peerjs';
const hex = bytes => crypto.randomBytes(bytes).toString('hex');
function same(a,b) {
  return typeof b==='string' && /^[0-9a-f]{64}$/.test(b) &&
    crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
function cloud(opts,Socket=WebSocket) {
  const {host,code,publish,unavailable,initiateCloud,answerCloud,finishCloud,diagnostic=()=>{}}=opts;
  const secret=crypto.scryptSync(code,'TogetherScroll/public/1',64);
  // Never send the raw invitation or use the rendezvous identifier as a password.
  const destination='yqs-h-'+secret.subarray(0,20).toString('hex');
  const pass=secret.subarray(32);
  const self=host?destination:'yqs-g-'+hex(20);
  const token=hex(24), request=hex(16);
  const seen=new Map();
  let socket,stopped=false,retry,backoff=1200,openedOnce=false;
  const mac=(...parts)=>crypto.createHmac('sha256',pass).update(JSON.stringify(parts)).digest('hex');
  function proof(src,id) {
    const tag=txt=>mac('owner',src,id,txt);
    return {
      wrap(txt){return tag(txt)+txt;},
      verify(packet){
        const txt=packet.slice(64);
        if(!same(tag(txt),packet.slice(0,64))) throw Error('host proof failed');
        return txt;
      }
    };
  }
  function stop() {
    stopped=true;
    clearTimeout(retry);
    seen.clear();
    socket?.close();
  }
  function fail(message,transient=false) {
    if(stopped) return;
    stop();
    unavailable(message,transient);
  }
  function connect() {
    if(stopped) return;
    diagnostic('signal_connect');
    const url=new URL(endpoint);
    url.search=new URLSearchParams({key:'peerjs',id:self,token}).toString();
    const ws=socket=new Socket(url.href,{handshakeTimeout:10000,perMessageDeflate:false,maxPayload:32768});
    const current=()=>!stopped && ws===socket;
    let ready=false,lastPong=Date.now(),heartbeat,handshake,answered=false;
    const timer=setTimeout(()=>{diagnostic('signal_timeout');ws.terminate();},12000);
    const send=message=>{
      if(current() && ws.readyState===1) ws.send(JSON.stringify(message));
    };
    ws.on('error',()=>ws.terminate());
    ws.on('pong',()=>{lastPong=Date.now();});
    ws.on('close',()=>{
      clearTimeout(timer);
      clearTimeout(handshake);
      clearInterval(heartbeat);
      if(!current() || answered) return;
      diagnostic('signal_closed');
      if(!host) return fail('公共信令连接中断，请稍后重试或更换网络。',true);
      unavailable('公共信令暂时中断，正在自动重连。已连上的成员仍可使用。');
      retry=setTimeout(connect,backoff);
      backoff=Math.min(30000,backoff*2);
    });
    ws.on('message',async raw=>{
      if(!current()) return;
      let m;
      try {m=JSON.parse(raw);} catch {return;}
      if(!m || typeof m!=='object') return;
      if(m.type==='OPEN' && !ready) {
        diagnostic('signal_open');
        ready=openedOnce=true;
        clearTimeout(timer);
        backoff=1200;
        lastPong=Date.now();
        heartbeat=setInterval(()=>{
          const now=Date.now();
          for(const [id,at] of seen) if(now-at>90000) seen.delete(id);
          if(now-lastPong>30000) return ws.terminate();
          if(ws.readyState===1) {send({type:'HEARTBEAT'});ws.ping();}
        },5000);
        if(host) return publish();
        handshake=setTimeout(()=>{
          diagnostic('signal_timeout');
          fail('没有收到房主的响应，请确认双方均选了「异地免配置」并核对直连码。',true);
        },18000);
        try {
          const sdp=await initiateCloud(request,proof(self,request));
          if(!current()) return;
          const metadata={protocol:'yqs-v1',proof:mac('guest',self,request,sdp),retry:!!opts.attempt};
          send({type:'OFFER',dst:destination,payload:{type:'data',connectionId:'dc_'+request,
            sdp:{type:'offer',sdp},metadata,label:'YQS1',serialization:'raw',reliable:true,browser:'werift'}});
          diagnostic('offer_sent');
        } catch {fail('未能准备直连，请检查网络。',true);}
        return;
      }
      if(m.type==='ID-TAKEN') {
        if(host && openedOnce) return ws.terminate();
        return fail(host?'该直连码已被占用，请点击「换码」。':'连接标识冲突，请重新加入。');
      }
      if(m.type==='ERROR' || m.type==='INVALID-KEY') return fail('公共信令服务未接受连接，请稍后重试。');
      if(!ready) return;
      if(!host && !answered && m.type==='EXPIRE') {
        diagnostic('host_not_found');
        return fail('找不到房主，请确认双方都选了「异地免配置」且直连码正确。',true);
      }
      if(!host && !answered && m.type==='LEAVE' && m.src===destination) {
        diagnostic('host_unavailable');
        return fail('房主离线、已锁房或人数已满，请联系房主。');
      }
      const {src,type,payload:p}=m;
      if(!p || p.type!=='data' || (m.dst && m.dst!==self)) return;
      const cid=p.connectionId;
      if(typeof cid!=='string' || !/^dc_[a-f0-9]{32}$/.test(cid)) return;
      const id=cid.slice(3);
      const sdp=p.sdp?.sdp;
      if(typeof sdp!=='string' || sdp.length>16000) return;
      if(host && type==='OFFER' && p.sdp.type==='offer') {
        if(typeof src!=='string' || !/^yqs-g-[a-f0-9]{40}$/.test(src) ||
           seen.has(id) || seen.size>=128 || p.metadata?.protocol!=='yqs-v1' ||
           !same(mac('guest',src,id,sdp),p.metadata.proof)) return;
        seen.set(id,Date.now());
        diagnostic('offer_received');
        try {
          const reply=await answerCloud(id,sdp,proof(src,id),p.metadata.retry===true?1:0);
          send({type:'ANSWER',dst:src,payload:{type:'data',connectionId:cid,
            sdp:{type:'answer',sdp:reply},browser:'werift'}});
          diagnostic('answer_sent');
        } catch {diagnostic('offer_rejected');send({type:'LEAVE',dst:src});}
      } else if(!host && !answered && type==='ANSWER' && p.sdp.type==='answer' &&
                src===destination && id===request) {
        answered=true;
        diagnostic('answer_received');
        clearTimeout(handshake);
        try {await finishCloud(id,sdp);stop();}
        catch {fail('无法建立直连，请核对房间信息或检查网络。');}
      }
    });
  }
  connect();
  return stop;
}
module.exports=cloud;
