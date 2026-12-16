'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once,on}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocket}=require('../server/node_modules/ws');
const {createService}=require('../server');
process.env.YQS_RTC_LOOPBACK='1';
const signaling=require('../server/signaling');

const code='12345678';
const registration={type:'signal-host',code,secret:'h'.repeat(32)};
const request=id=>({type:'signal-join',code,relayId:id});
const bind=ticket=>({type:'signal-bind',ticket});

async function setup(t,options={}) {
  const service=createService({relay:true,...options});
  t.after(()=>service.close());
  service.server.listen(0,'127.0.0.1');
  await once(service.server,'listening');
  const address='ws://127.0.0.1:'+service.server.address().port;
  async function connect(packet) {
    const socket=new WebSocket(address);
    const stream=on(socket,'message',{close:['close']});
    const closed=once(socket,'close');
    const send=msg=>socket.send(JSON.stringify(msg));
    await once(socket,'open');
    if (packet) send(packet);
    async function receive(type) {
      const {value}=await stream.next();
      assert.ok(value,'closed before '+type);
      const [data,binary]=value;
      assert.equal(binary,type==='binary');
      if (binary) return data;
      const msg=JSON.parse(data);
      assert.equal(msg.type,type);
      if (type==='reject') assert.ok(msg.message);
      return msg;
    }
    return {socket,send,receive,closed};
  }
  const host=await connect(registration);
  await host.receive('registered');
  async function negotiate(guestOpt=true,hostOpt=true) {
    const guest=await connect({type:'signal-join',code,relay:guestOpt,retry:true});
    const {id,relay,retry}=await host.receive('request');
    assert.match(id,/^[\w-]{32}$/);
    assert.equal(retry,true);
    assert.equal(relay,guestOpt && options.relay!==false);
    const text='YQS1-opaque';
    host.send({type:'offer',id,text,relay:hostOpt});
    const agreed=relay && hostOpt;
    assert.deepEqual(await guest.receive('offer'),{type:'offer',text,...(agreed?{relay:true,id}:{})});
    guest.send({type:'answer',text:'YQA1-opaque'});
    assert.deepEqual(await host.receive('answer'),{type:'answer',id,text:'YQA1-opaque',relay:agreed});
    await guest.closed;
    return id;
  }
  async function pending(id) {
    const viewer=await connect(request(id));
    const msg=await host.receive('relay-request');
    assert.equal(msg.id,id);
    assert.match(msg.ticket,/^[\w-]{32}$/);
    return {viewer,ticket:msg.ticket};
  }
  async function pair(id) {
    const {viewer,ticket}=await pending(id);
    const owner=await connect(bind(ticket));
    await Promise.all([viewer.receive('relay-ready'),owner.receive('relay-ready')]);
    return {viewer,owner,ticket};
  }
  async function rejected(packet) {
    const client=await connect(packet);
    await client.receive('reject');
    await client.closed;
  }
  return {address,connect,host,negotiate,pending,pair,rejected};
}

test('remote signaling exposes retry, agreed request id and ticket to both participants', {timeout:5000}, async t=>{
  const {address,connect}=await setup(t);
  const shared={address,code:'33445566',unavailable:message=>assert.fail(message)};
  const published=Promise.withResolvers(),accepted=Promise.withResolvers(),requested=Promise.withResolvers();
  let offer,answer;
  t.after(signaling.start({...shared,host:true,publish:published.resolve,
    offer(...args){offer=args;return 'YQS1-offer';},
    accept(...args){accepted.resolve(args);},
    relayRequest(...args){requested.resolve(args);}
  }));
  await published.promise;
  t.after(signaling.start({...shared,host:false,attempt:1,
    answer(...args){answer=args;return 'YQA1-answer';}
  }));
  const [id,text]=await accepted.promise;
  assert.deepEqual(offer,[id,true,1]);
  assert.deepEqual(answer,['YQS1-offer',id]);
  assert.equal(text,'YQA1-answer');
  const viewer=await connect({...request(id),code:shared.code});
  const [requestId,ticket]=await requested.promise;
  assert.equal(requestId,id);
  const owner=await connect(bind(ticket));
  await Promise.all([viewer.receive('relay-ready'),owner.receive('relay-ready')]);
});

test('relay binds only the original room and a single ticket, survives registration rotation', {timeout:5000}, async t=>{
  const {connect,host,negotiate,pair,rejected}=await setup(t);
  const id=await negotiate();
  const other=await connect({...registration,code:'22345678'});
  await other.receive('registered');
  await rejected({...request(id),code:'22345678'});
  const {viewer,owner,ticket}=await pair(id);
  await rejected(request(id));
  await rejected(bind(ticket));
  host.socket.close();
  await host.closed;
  const up=Buffer.alloc(8192+32,255),down=Buffer.alloc(65536+32,88);
  viewer.socket.send(up);
  owner.socket.send(down);
  assert.deepEqual(await owner.receive('binary'),up);
  assert.deepEqual(await viewer.receive('binary'),down);
  viewer.socket.close();
  await owner.closed;
});

test('relay requires both opt-ins and an answer, and can be disabled by the operator', {timeout:5000}, async t=>{
  const {connect,host,negotiate,rejected}=await setup(t);
  await rejected(request(await negotiate(false,true)));
  await rejected(request(await negotiate(true,false)));
  const guest=await connect({type:'signal-join',code,relay:true});
  const {id}=await host.receive('request');
  host.send({type:'offer',text:'YQS1-opaque',id,relay:true});
  await guest.receive('offer');
  await rejected(request(id));
  const disabled=await setup(t,{relay:false});
  await disabled.rejected(request(await disabled.negotiate()));
  await disabled.rejected(bind('x'.repeat(32)));
});

test('expired requests, abandoned guests and timeouts release pending tickets', {timeout:5000}, async t=>{
  const {negotiate,pending,rejected}=await setup(t,{relayOfferMs:250,relayBindMs:150});
  const id=await negotiate();
  await delay(300);
  await rejected(request(id));
  const a=await pending(await negotiate());
  await a.viewer.receive('reject');
  await rejected(bind(a.ticket));
  const b=await pending(await negotiate());
  b.viewer.socket.close();
  await b.viewer.closed;
  await rejected(bind(b.ticket));
});

test('pending guests cannot send room commands and lose access on host registration change', {timeout:5000}, async t=>{
  const {connect,negotiate,pending,rejected}=await setup(t);
  const a=await pending(await negotiate());
  a.viewer.send({type:'create',name:'unexpected'});
  await a.viewer.receive('reject');
  await rejected(bind(a.ticket));
  const b=await pending(await negotiate());
  const replacement=await connect(registration);
  await replacement.receive('registered');
  await b.viewer.receive('reject');
  await rejected(bind(b.ticket));
});

test('ordinary payloads stay capped, relay closes on oversized, text, excessive or idle traffic', {timeout:5000}, async t=>{
  const {connect,negotiate,pair}=await setup(t,{relayIdleMs:500});
  const normal=await connect();
  normal.socket.send(' '.repeat(8193));
  assert.equal((await normal.closed)[0],1009);
  for (const send of [
    ({viewer})=>viewer.socket.send(Buffer.alloc(8192+33)),
    ({owner})=>owner.send({type:'signal-host'}),
    ({viewer})=>{for (let i=0;i<120;i++) viewer.socket.send(Buffer.alloc(16));},
    ({owner})=>{for (let i=0;i<25;i++) owner.socket.send(Buffer.alloc(65536));},
  ]) {
    const p=await pair(await negotiate());
    send(p);
    const codes=await Promise.all([p.viewer.closed,p.owner.closed]);
    assert.ok(codes.some(([code])=>code===1008));
  }
  const p=await pair(await negotiate());
  await Promise.all([p.owner.closed,p.viewer.closed]);
});
