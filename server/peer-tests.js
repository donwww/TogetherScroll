'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once, on} = require('node:events');
const {WebSocket} = require('ws');

function peer(t,role,extra={}) {
  const child = spawn(process.execPath,[require.resolve('./peer'),role], {
    windowsHide:true,
    env:{...process.env,YQS_STUN:'off',YQS_RTC_LOOPBACK:'1',...extra},
    stdio:['pipe','pipe','inherit']
  });
  t.after(()=>child.kill());
  const events = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const diagnostics = [];
  return {
    diagnostics,
    send:msg=>child.stdin.write(JSON.stringify(msg)+'\n'),
    async next(type) {
      let msg;
      do {
        const {value} = await events.next();
        assert.ok(value,role+' unexpected EOF');
        msg = JSON.parse(value);
        if (msg.type==='diagnostic') {
          assert.deepEqual(Object.keys(msg),['type','event']);
          assert.match(msg.event,/^[a-z_]{2,48}$/);
          diagnostics.push(msg.event);
        }
      } while (msg.type==='diagnostic');
      assert.equal(msg.type,type,role+' expected '+type+' got '+msg.type+' '+(msg.message||''));
      return msg;
    }
  };
}
async function client(t,url) {
  const ws = new WebSocket(url);
  t.after(()=>ws.terminate());
  const events = on(ws,'message');
  await once(ws,'open');
  return {
    ws,send:msg=>ws.send(JSON.stringify(msg)),
    async next(type,predicate=()=>true) {
      for (;;) {
        const {value} = await events.next();
        const msg = JSON.parse(value[0]);
        if (type!=='error' && msg.type==='error') assert.fail(msg.message);
        if (msg.type===type && predicate(msg)) return msg;
      }
    }
  };
}

test('offline two-process WebRTC invitation, room permissions, votes and bridge events',{timeout:30000},async t=>{
  const host = peer(t,'host');
  const guest = peer(t,'guest');
  const hostUrl = (await host.next('ready')).url;
  const guestUrl = (await guest.next('ready')).url;
  const h = await client(t,hostUrl);
  h.send({type:'create',name:'房主'});
  const {room} = await h.next('welcome');
  const {pairCode} = await h.next('state');
  const ext = await client(t,hostUrl);
  ext.send({type:'pair',code:pairCode});
  await ext.next('welcome');
  ext.send({type:'video',video:'test'});
  const {round} = await h.next('state',s=>s.video==='test');
  host.send({type:'offer',room});
  const {text} = await host.next('offer');
  assert.ok(text.startsWith('YQS1-'));
  guest.send({type:'accept',text});
  const answer = await guest.next('answer');
  assert.match(answer.hostId,/^[0-9a-f]{24}$/);
  assert.equal(answer.room,room);
  assert.ok(answer.text.startsWith('YQA1-'));
  host.send({type:'accept',text:answer.text});
  await Promise.all([host.next('linked'),guest.next('linked')]);
  const g = await client(t,guestUrl);
  g.send({type:'join',room,name:'朋友'});
  const {id,token} = await g.next('welcome');
  assert.equal((await g.next('state')).pairCode,'');
  g.send({type:'set',key:'direct',value:false});
  assert.equal((await g.next('error')).fatal,false);
  h.send({type:'member',id,direct:false});
  await g.next('state',s=>s.members.some(m=>m.id===id&&!m.direct));
  g.send({type:'direct',direction:'down',round});
  assert.match((await g.next('error')).message,/直切/);
  g.send({type:'rate',rating:'bad',round});
  await h.next('state',s=>s.bad===1);
  g.send({type:'emoji',emoji:'😄',round});
  assert.equal((await ext.next('emoji')).emoji,'😄');
  g.send({type:'vote',direction:'up',round});
  await h.next('state',s=>s.up===1);
  h.send({type:'vote',direction:'up',round});
  assert.equal((await ext.next('execute')).action,'up');
  g.ws.terminate();
  await h.next('state',s=>s.members.some(m=>m.id===id&&!m.online));
  const resumed = await client(t,guestUrl);
  resumed.send({type:'resume',token,room});
  assert.equal((await resumed.next('welcome')).id,id);
  const state = await resumed.next('state');
  assert.equal(state.members.find(m=>m.id===id).direct,false);
  h.send({type:'leave'});
  assert.equal((await resumed.next('error')).fatal,true);
});

test('reject modified or replaced invitations, join two separate guests and reject a host token',{timeout:20000},async t=>{
  const {inflateRawSync,deflateRawSync} = require('node:zlib');
  const host = peer(t,'host'), first = peer(t,'guest'), second = peer(t,'guest');
  const h = await client(t,(await host.next('ready')).url);
  const [firstReady,secondReady] = await Promise.all([first.next('ready'),second.next('ready')]);
  h.send({type:'create',name:'房主'});
  const {room,token} = await h.next('welcome');
  const offer = async ()=>{
    host.send({type:'offer',room});
    return (await host.next('offer')).text;
  };
  const code = await offer();
  const modified = JSON.parse(inflateRawSync(Buffer.from(code.slice(5),'base64url')));
  modified.room = room === '98765432' ? '87654321' : '98765432';
  const wrong = 'YQS1-' + deflateRawSync(JSON.stringify(modified)).toString('base64url');
  first.send({type:'accept',text:wrong});
  await first.next('error');
  first.send({type:'accept',text:code});
  const old = await first.next('answer');
  const code2 = await offer();
  host.send({type:'accept',text:old.text});
  await host.next('error');
  const link = async (guest, invitation, expectedId)=>{
    guest.send({type:'accept',text:invitation});
    const answer = await guest.next('answer');
    assert.equal(answer.hostId,expectedId);
    host.send({type:'accept',text:answer.text});
    await Promise.all([host.next('linked'),guest.next('linked')]);
  };
  await link(first,code2,old.hostId);
  const fake = await client(t,firstReady.url);
  fake.send({type:'resume',room,token});
  assert.equal((await fake.next('error')).fatal,true);
  await once(fake.ws,'close');
  const guest = await client(t,firstReady.url);
  guest.send({type:'join',name:'one',room});
  const one = await guest.next('welcome');
  await link(second,await offer(),old.hostId);
  const other = await client(t,secondReady.url);
  other.send({type:'join',name:'two',room});
  const two = await other.next('welcome');
  assert.notEqual(one.id,two.id);
  const state = await h.next('state',s=>s.members.length===3);
  assert.equal(state.need,2);
  h.send({type:'kick',id:one.id});
  assert.equal((await guest.next('error')).fatal,true);
  await other.next('state',s=>!s.members.some(m=>m.id===one.id));
});

const {createService} = require('./index');
if(process.env.YQS_PUBLIC_TEST==='1') test('live PeerServer rendezvous between isolated loopback WebRTC clients',{timeout:65000},async t=>{
  const {host,h,code,join,hostUrl}=await establish(t,'peerjs');
  assert.match(code,/^[1-9][0-9]{7}$/);
  const g=await join('测试成员');
  const state=await h.next('state',s=>s.members.length===2);
  const ext=await client(t,hostUrl);
  ext.send({type:'pair',code:state.pairCode});
  await ext.next('welcome');
  ext.send({type:'video',video:'test-only'});
  const {round}=await g.next('state',s=>s.video==='test-only');
  g.send({type:'vote',direction:'down',round});
  await h.next('state',s=>s.down===1);
  h.send({type:'vote',direction:'down',round});
  assert.equal((await ext.next('execute')).action,'down');
  h.send({type:'leave'});
  await g.next('error');
});
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function server(t,port=0) {
  const s = createService();
  s.server.listen(port,'127.0.0.1');
  await once(s.server,'listening');
  let open=true;
  const stop=()=>{if(open){open=false;s.close();}};
  t.after(stop);
  return {url:'ws://127.0.0.1:'+s.server.address().port,stop};
}
async function establish(t,signal,extra) {
  const host = peer(t,'host',extra);
  const h = await client(t,(await host.next('ready')).url);
  h.send({type:'create',name:'房主'});
  const {room} = await h.next('welcome');
  const publish = refresh=>host.send({type:'publish',room,signal,refresh});
  publish(false);
  const {code} = await host.next('published');
  assert.match(code,/^\d{8}$/);
  assert.notEqual(code,room);
  async function join(name,current=code) {
    const p=peer(t,'guest',extra);
    const {url}=await p.next('ready');
    p.send({type:'join',code:current,signal});
    if (!name) return p.next('error');
    const answer = await p.next('answer');
    assert.equal(answer.room,room);
    assert.equal(answer.text,'');
    const [a,b]=await Promise.all([host.next('linked'),p.next('linked')]);
    const route=extra?.YQS_TEST_NO_UDP==='1'?'relay':'direct';
    assert.equal(a.route,route);
    assert.equal(b.route,route);
    const g=await client(t,url);
    g.send({type:'join',room,name});
    await g.next('welcome');
    return g;
  }
  return {host,h,code,publish,join,hostUrl:h.ws.url};
}
test('blocked UDP falls back to encrypted relay and stays connected on code change',{timeout:15000},async t=>{
  const {host,join,publish,code,h}=await establish(t,(await server(t)).url,{YQS_TEST_NO_UDP:'1'});
  const g=await join('朋友');
  assert.ok(host.diagnostics.includes('relay_connected'));
  await h.next('state',s=>s.members.length===2);
  publish(true);
  assert.notEqual((await host.next('published')).code,code);
  g.send({type:'ping'});
  await g.next('pong');
  g.send({type:'create',name:'forbidden'});
  assert.match((await g.next('error')).message,/只能/);
});
for (const transport of ['LAN','WSS']) {
  test('reusable '+transport+' code joins two guests; refresh preserves active peers',{timeout:22000},async t=>{
    const signal=transport==='LAN' ? '' : (await server(t)).url;
    const {host,h,code,publish,join} = await establish(t,signal);
    const first=await join('第一位');
    publish(false);
    assert.equal((await host.next('published')).code,code);
    const second=await join('第二位');
    await h.next('state',s=>s.members.length===3);
    publish(true);
    const fresh=(await host.next('published')).code;
    assert.notEqual(fresh,code);
    for (const c of [first,second]) {
      c.send({type:'ping'});
      await c.next('pong');
    }
    if (signal) assert.match((await join(null)).message,/短码/);
    await join('第三位',fresh);
    await h.next('state',s=>s.members.length===4);
  });
}
test('simultaneous guests share one code and retain independent votes',{timeout:45000},async t=>{
  const n = process.env.YQS_FULL_ROOM==='1' ? 19 : 4;
  const svc=await server(t);
  const {host,h,code,join,hostUrl}=await establish(t,svc.url);
  const guests=await Promise.all(Array.from({length:n},(_,i)=>join('在线成员'+(i+1))));
  const state=await h.next('state',s=>s.members.length===n+1);
  assert.equal(state.need,Math.floor((n+1)/2)+1);
  assert.equal(new Set(state.members.map(m=>m.id)).size,n+1);
  host.send({type:'publish',room:state.room,signal:svc.url});
  assert.equal((await host.next('published')).code,code);
  for(const guest of guests) guest.send({type:'ping'});
  await Promise.all(guests.map(g=>g.next('pong')));
  const ext=await client(t,hostUrl);
  ext.send({type:'pair',code:state.pairCode});
  await ext.next('welcome');
  ext.send({type:'video',video:'test-video'});
  const {round}=await h.next('state',s=>s.video==='test-video');
  const vote={type:'vote',direction:'down',round};
  for(const g of guests.slice(0,state.need-1)) g.send(vote);
  const below=await h.next('state',s=>s.down===state.need-1);
  assert.equal(below.busy,false);
  guests[state.need-1].send(vote);
  assert.equal((await ext.next('execute')).action,'down');
  if(n===19) assert.match((await join(null)).message,/暂时无法接受/);
});

test('signaling outage restores same invitation; room data travels directly',{timeout:15000},async t=>{
  const svc=await server(t);
  const {host,join,h,code}=await establish(t,svc.url);
  const first=await join('first');
  svc.stop();
  await host.next('unavailable');
  first.send({type:'ping'});
  await first.next('pong');
  await server(t,+new URL(svc.url).port);
  assert.equal((await host.next('published')).code,code);
  await join('second');
  h.send({type:'leave'});
  await first.next('error');
  assert.match((await join(null)).message,/短码/);
});
test('guest retries a transient signaling failure once with a fresh handshake',{timeout:12000},async t=>{
  const svc=await server(t);
  const {code,host,h}=await establish(t,svc.url);
  const port=+new URL(svc.url).port;
  const p=peer(t,'guest');
  const {url}=await p.next('ready');
  svc.stop();
  await host.next('unavailable');
  p.send({type:'join',code,signal:svc.url});
  await delay(450);
  await server(t,port);
  assert.equal((await host.next('published')).code,code);
  const {room}=await p.next('answer');
  await p.next('linked');
  assert.equal(p.diagnostics.filter(x=>x==='join_retry').length,1);
  assert.ok(p.diagnostics.includes('ice_local_only'));
  const guest=await client(t,url);
  guest.send({type:'join',room,name:'一次加入'});
  await guest.next('welcome');
  await h.next('state',s=>s.members.length===2);
});
test('unavailable service exhausts exactly one retry',{timeout:8000},async t=>{
  const svc=await server(t);
  const p=peer(t,'guest');
  await p.next('ready');
  svc.stop();
  p.send({type:'join',code:'12345678',signal:svc.url});
  await p.next('error');
  assert.equal(p.diagnostics.filter(x=>x==='join_retry').length,1);
  assert.equal(p.diagnostics.filter(x=>x==='signal_connect').length,2);
});
test('a timed out guest and a canceled negotiation do not expire the published code',{timeout:12000},async t=>{
  const svc=await server(t);
  const {host,code,publish,join}=await establish(t,svc.url,{YQS_TEST_TIMEOUT:'1700'});
  const abandoned=await client(t,svc.url);
  abandoned.send({type:'signal-join',code});
  await abandoned.next('offer');
  assert.match((await host.next('error')).message,/仍可使用/);
  publish(false);
  assert.equal((await host.next('published')).code,code);
  const stale=await client(t,svc.url);
  stale.send({type:'signal-join',code});
  await stale.next('offer');
  publish(true);
  const fresh=(await host.next('published')).code;
  await delay(1800);
  publish(false);
  assert.equal((await host.next('published')).code,fresh);
  await join('迟到的参与者',fresh);
});



