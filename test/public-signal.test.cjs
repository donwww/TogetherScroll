'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const cloud=require('../server/public-signal');
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(t) {
  const sockets=new Map(),packets=[],issues=[],clients=[];
  class Fake extends EventEmitter {
    constructor(url) {
      super();
      const address=new URL(url);
      this.id=address.searchParams.get('id');
      assert.equal(address.origin,'wss://0.peerjs.com');
      sockets.set(this.id,this);
      this.readyState=1;
      queueMicrotask(()=>this.receive({type:'OPEN'}));
    }
    send(packet) { packets.push({...JSON.parse(packet),src:this.id}); }
    receive(body){ this.emit('message',JSON.stringify(body)); }
    close() { if(this.readyState!==1)return;this.readyState=3;sockets.delete(this.id);this.emit('close'); }
    ping() { this.emit('pong'); }
  }
  const create=(host,opts={})=>{
    const stop=cloud({
      host,code:'61234456',publish:()=>{},unavailable:message=>issues.push(message),
      initiateCloud:async()=>'offerSDP',answerCloud:async()=>'answerSDP',finishCloud:async()=>{},...opts
    },Fake);
    clients.push(stop);
    return stop;
  };
  t.after(()=>clients.forEach(stop=>stop()));
  const relay=async packet=>{
    sockets.get(packet.dst).receive(packet);
    await tick();
  };
  return {create,issues,packets,relay,sockets};
}
test('PeerJS uses distinct opaque IDs, rejects invalid proof and binds the host hello to the guest request',async t=>{
  const {create,packets,relay,issues}=fixture(t);
  let offers=0,guest,owner,completed=false;
  create(true,{answerCloud:async(id,raw,proof)=>{offers++;owner=proof;return 'answerSDP';}});
  create(false,{
    initiateCloud:async(id,proof)=>{guest=proof;return 'offerSDP';},
    finishCloud:async(id,raw)=>{completed=raw==='answerSDP';}
  });
  await tick();
  const request=packets.shift();
  assert.equal(request.type,'OFFER');
  assert.match(request.dst,/^yqs-h-[0-9a-f]{40}$/);
  assert.match(request.src,/^yqs-g-[0-9a-f]{40}$/);
  const changed=structuredClone(request);
  changed.payload.sdp.sdp+='x';
  await relay(changed);
  assert.equal(offers,0);
  await relay(request); await relay(request);
  assert.equal(offers,1);
  const reply=packets.shift();
  assert.equal(reply.type,'ANSWER');
  await relay({...reply,src:'wrong'});
  assert.equal(completed,false);
  await relay(reply);
  assert.ok(completed);
  const hello=owner.wrap('signed identity');
  assert.equal(guest.verify(hello),'signed identity');
  assert.throws(()=>guest.verify(hello+'x'));
  assert.deepEqual(issues,[]);
});
test('PeerJS reports a missing host and discards the old socket',async t=>{
  const {create,issues,sockets}=fixture(t);
  create(false);await tick();
  const [socket]=sockets.values();
  socket.receive({type:'EXPIRE'});
  assert.match(issues[0],/找不到房主/);
  assert.equal(sockets.size,0);
});
test('PeerJS guest requests fresh negotiation after post-OPEN interruption, never after a definite rejection',async t=>{
  const {create,sockets,packets}=fixture(t);
  const events=[],errors=[];
  const opts={diagnostic:e=>events.push(e),unavailable:(why,retry)=>errors.push(retry)};
  create(false,opts);await tick();
  const [old]=sockets.values();
  old.close();
  assert.deepEqual(errors,[true]);
  assert.deepEqual(events,['signal_connect','signal_open','offer_sent','signal_closed']);
  create(false,opts);await tick();
  const [next]=sockets.values();
  assert.notEqual(packets[0].src,packets[1].src);
  assert.notEqual(packets[0].payload.connectionId,packets[1].payload.connectionId);
  old.receive({type:'EXPIRE'});
  next.receive({type:'LEAVE',src:packets[1].dst});
  assert.deepEqual(errors,[true,false]);
});
test('an unanswered PeerJS offer times out once and requests a new handshake',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {create,sockets}=fixture(t);
  const events=[],errors=[];
  create(false,{diagnostic:e=>events.push(e),unavailable:(why,retry)=>errors.push(retry)});
  await tick();
  t.mock.timers.tick(18000);
  t.mock.timers.tick(18000);
  assert.equal(events.at(-1),'signal_timeout');
  assert.deepEqual(errors,[true]);
  assert.equal(sockets.size,0);
});
test('PeerJS ignores an unsolicited answer after the guest cancels',async t=>{
  const {create,packets,sockets,issues}=fixture(t);
  let completed=false;
  const stop=create(false,{finishCloud:async()=>{completed=true;}});
  await tick();
  const offer=packets.shift();
  const [socket]=sockets.values();
  stop();
  socket.receive({type:'ANSWER',src:offer.dst,payload:{type:'data',connectionId:offer.payload.connectionId,sdp:{type:'answer',sdp:'fake'}}});
  assert.equal(completed,false);
  assert.deepEqual(issues,[]);
});
