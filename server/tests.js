'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {once, on} = require('node:events');
const {WebSocket} = require('ws');
const {createService} = require('./index');

async function setup(t, options) {
  const service = createService(options);
  t.after(() => service.close());
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const url = 'ws://127.0.0.1:' + service.server.address().port;
  async function connect(data, origin) {
    const socket = new WebSocket(url, {origin});
    const stream = on(socket, 'message');
    await once(socket, 'open');
    const client = {
      socket, log:[],
      send: packet => socket.send(JSON.stringify(packet)),
      async wait(type, predicate = () => true) {
        const timer = setTimeout(() => socket.emit('error', new Error('timed out waiting for ' + type)), 2000);
        try {
          for (;;) {
            const result = await stream.next();
            const event = JSON.parse(result.value[0]);
            client.log.push(event);
            if (event.type === type && predicate(event)) return event;
          }
        } finally { clearTimeout(timer); }
      },
      state(predicate) {return client.wait('state', predicate);},
      async error(packet, fatal = false) {
        if (packet) client.send(packet);
        const err = await client.wait('error');
        assert.equal(err.fatal, fatal);
        return err;
      }
    };
    client.send(data);
    return client;
  }
  const host = await connect({type:'create',name:'host',target:'群组'});
  const hello = await host.wait('welcome');
  const room = hello.room;
  const {pairCode} = await host.state();
  const join = async (name, token) => {
    const c = await connect({type:'join',room,name,token});
    Object.assign(c, await c.wait('welcome'));
    const state = await c.state();
    assert.equal(state.pairCode, '');
    assert.equal(JSON.stringify(state).includes(hello.token), false);
    return c;
  };
  const bind = async () => {
    const bridge = await connect({type:'pair',code:pairCode}, 'chrome-extension://'+'a'.repeat(32));
    Object.assign(bridge, await bridge.wait('welcome'));
    bridge.send({type:'video',video:'v1'});
    const {round,commentRevision} = await host.state(s => s.video === 'v1');
    return {bridge,round,commentRevision};
  };
  return {host,hello,connect,join,bind,url,room,pairCode};
}

test('switch votes are local to a room, bounded, and only configurable by its host', async t => {
  const {connect,host,join} = await setup(t);
  const guest = await join('guest');
  assert.equal((await host.state(s=>s.members.length===2)).switchVotes,0);
  const pick = value => ({type:'set',key:'switchVotes',value});
  await guest.error(pick(1));
  for (const value of [-1,21,1.2,'3',true,null]) await host.error(pick(value));
  await (await connect({type:'create',name:'bad',switchVotes:21})).error(null,true);
  host.send(pick(20));
  await guest.state(s=>s.switchVotes===20);
  const other = await connect({type:'create',name:'second',switchVotes:2});
  assert.equal((await other.state()).switchVotes,2);
  const fresh = await connect({type:'create',name:'third'});
  assert.equal((await fresh.state()).switchVotes,0);
  host.send(pick(0));
  await guest.state(s=>s.switchVotes===0);
});

test('fixed navigation thresholds do not weaken action votes or carry old votes across edits', async t => {
  const {host,join,bind} = await setup(t);
  const a=await join('a'), b=await join('b'), c=await join('c');
  const {bridge,round}=await bind();
  const pick = value => host.send({type:'set',key:'switchVotes',value});
  const down={type:'vote',round,direction:'down'};
  const like={type:'action',round,action:'like',text:''};
  a.send(down);
  b.send({...down,direction:'up'});
  c.send({type:'rate',round,rating:'good'});
  host.send(like);
  await host.state(s=>s.down===1 && s.up===1 && s.good===1 && s.proposals.length===1);
  pick(1);
  const next=await a.state(s=>s.switchVotes===1);
  assert.equal(next.down+next.up,0);
  assert.equal(next.myVote,'');
  assert.equal(next.busy,false);
  assert.equal(next.good,1);
  assert.equal(next.need,3);
  await a.error({...down,switchVotes:0});
  a.send(like);
  await host.state(s=>s.proposals[0]?.count===2 && !s.busy);
  pick(2);
  await a.state(s=>s.switchVotes===2);
  a.send({...down,switchVotes:2});
  await host.state(s=>s.down===1 && !s.busy);
  b.send(down);
  assert.equal((await bridge.wait('execute')).action,'down');
  bridge.send({type:'video',video:'v2'});
  await host.state(s=>s.video==='v2' && s.switchVotes===2);
  pick(1);
  const state=await c.state(s=>s.switchVotes===1 && s.video==='v2');
  c.send({type:'vote',direction:'up',round:state.round});
  assert.equal((await bridge.wait('execute')).action,'up');
});

test('fixed votes stay fixed above online count and when someone leaves',async t=>{
  const {host,join,bind}=await setup(t);
  const guest=await join('guest');
  const {round}=await bind();
  host.send({type:'set',key:'switchVotes',value:3});
  await guest.state(s=>s.switchVotes===3);
  const vote={type:'vote',round,direction:'up'};
  host.send(vote);
  guest.send(vote);
  await host.state(s=>s.up===2 && !s.busy);
  guest.send({type:'leave'});
  const remaining=await host.state(s=>s.need===1 && s.up===1);
  assert.equal(remaining.switchVotes,3);
  assert.equal(remaining.busy,false);
  host.send({type:'set',key:'switchVotes',value:0});
  await host.state(s=>!s.switchVotes && !s.busy && !s.up);
  host.send(vote);
  await host.state(s=>s.busy);
});

test('recipient sync rejects stale pairing, guest changes and stale saves, cancels previous votes', async t => {
  const {host,connect,pairCode,join,room}=await setup(t);
  const guest=await join('guest');
  const pair={type:'pair',code:pairCode,syncTarget:true,expectedTarget:'群组',target:'群组'};
  await (await connect({...pair,expectedTarget:''})).error(null,true);
  await (await connect({...pair,target:'bad\nname'})).error(null,true);
  const bridge=await connect(pair);
  const welcome=await bridge.wait('welcome');
  assert.equal(welcome.target,'群组');
  bridge.send({type:'video',video:'clip'});
  const {round,syncTarget}=await host.state(s=>s.video==='clip');
  assert.equal(syncTarget,true);
  const oldVote={type:'action',round,action:'share',text:'群组'};
  guest.send(oldVote);
  await host.state(s=>s.proposals.length===1);
  const edit={type:'setRecipient',expectedTarget:'群组',target:'好友 A'};
  await guest.error(edit);
  await guest.error({type:'set',key:'target',value:'好友 A'});
  bridge.send(edit);
  assert.equal((await bridge.wait('recipient')).target,'好友 A');
  const updated=await guest.state(s=>s.target==='好友 A');
  assert.equal(updated.proposals.length,0);
  await host.error({...oldVote});
  await bridge.error({...edit,target:'朋友 B'});
  await host.error({type:'set',key:'target',value:'其他',expectedTarget:'群组'});
  bridge.socket.close();
  await host.state(s=>!s.paired);
  host.send({type:'set',key:'target',value:'新群'});
  await host.state(s=>s.target==='新群');
  const resume=await connect({type:'resumeBridge',token:welcome.token,room});
  assert.equal((await resume.wait('welcome')).target,'新群');
  resume.send({type:'setRecipient',expectedTarget:'新群',target:''});
  await host.state(s=>s.target==='');
  assert.equal((await resume.wait('recipient')).target,'');
});

test('health check, origin, room lock, pairing, role isolation and heartbeat', async t => {
  const {host,connect,join,bind,url,room,pairCode} = await setup(t);
  const resp = await fetch(url.replace('ws:', 'http:')+'/health');
  assert.deepEqual(await resp.json(), {ok:true, service:'together-scroll'});
  await assert.rejects(connect({type:'create', name:'x'}, 'https://invalid.example'));
  const guest = await join('guest');
  await guest.error({type:'vote',round:0,direction:'up'});
  await guest.error({type:'set', key:'direct',value:false});
  host.send({type:'set', key:'locked',value:true});
  await host.state(s=>s.locked);
  await (await connect({type:'join',room,name:'next'})).error(null,true);
  const {bridge} = await bind();
  await (await connect({type:'pair',code:pairCode})).error(null,true);
  await guest.error({type:'video',video:'fake'});
  await bridge.error({type:'set',key:'locked',value:false});
  guest.send({type:'ping'});
  await guest.wait('pong');
  host.send({type:'pairCode'});
  await bridge.error(null,true);
  const next = await host.state(s=>!s.paired && s.pairCode);
  assert.notEqual(next.pairCode,pairCode);
  await (await connect({type:'resumeBridge',room,token:bridge.token})).error(null,true);
});

for (const size of [1,2,3,4,20]) {
  test('strict majority and single command for ' + size + ' participants', async t => {
    const {host,join,bind,connect,room} = await setup(t);
    const {round,bridge} = await bind();
    const players = [host];
    for (let i=1; i<size; i++) players.push(await join('p'+i));
    if (size===20) await (await connect({type:'join',room,name:'excess'})).error(null,true);
    const need = Math.floor(size / 2) + 1;
    for (let i=0; i<need; i++) {
      players[i].send({type:'vote',round,direction:'up'});
      const current = await host.state(s => s.busy || s.up === i+1);
      assert.equal(current.need, need);
      assert.equal(current.busy, i === need-1);
    }
    const cmd = await bridge.wait('execute');
    assert.equal(cmd.action,'up');
    bridge.send({type:'result',id:cmd.id,ok:true});
    await host.error({type:'direct',round,direction:'down'});
    bridge.send({type:'video',video:'v2'});
    const next = await host.state(s => s.video === 'v2');
    assert.equal(next.round,round+1);
    assert.equal(next.busy,false);
    assert.equal(next.up,0);
    await players[0].error({type:'vote',round,direction:'up'});
    bridge.send({type:'ping'});
    await bridge.wait('pong');
    assert.equal(bridge.log.filter(x=>x.type==='execute').length,1);
  });
}

test('change and withdraw votes, ratings survive returning to a video, emoji delivery', async t => {
  const {host,join,bind} = await setup(t);
  const guest = await join('guest');
  const {bridge,round} = await bind();
  const vote = direction => guest.send({type:'vote',round,direction});
  vote('up');
  await guest.state(s=>s.up===1);
  vote('down');
  await guest.state(s=>s.down===1 && s.up===0);
  vote('down');
  await guest.state(s=>s.down===0 && !s.myVote);
  guest.send({type:'rate',round,rating:'good'});
  await guest.state(s=>s.good===1 && s.myRating==='good');
  guest.send({type:'rate',round,rating:'bad'});
  await guest.state(s=>s.bad===1 && s.good===0);
  host.send({type:'rate',round,rating:'good'});
  await host.state(s=>s.good===1 && s.bad===1);
  await guest.error({type:'emoji',round,emoji:'hello'});
  guest.send({type:'emoji',round,emoji:'❤️'});
  assert.deepEqual(await bridge.wait('emoji'),{type:'emoji',emoji:'❤️',video:'v1'});
  bridge.send({type:'video',video:'v2'});
  await host.state(s=>s.video==='v2' && !s.good && !s.bad);
  bridge.send({type:'video',video:'v1'});
  await host.state(s=>s.round===round+2 && s.good===1 && s.bad===1);
});

test('individual permissions including default, global, resume, rename and kick', async t => {
  const {host,join,connect,room,bind} = await setup(t);
  const {round,bridge} = await bind();
  const guest = await join('guest');
  const other = await join('other');
  const direct = {type:'direct',round,direction:'down'};
  const member = {type:'member',id:guest.id,direct:false};
  await guest.error(member);
  host.send(member);
  await guest.state(s=>!s.members.find(m=>m.id===guest.id).direct);
  await guest.error(direct);
  host.send({type:'set',key:'direct',value:false});
  await other.state(s=>!s.direct);
  await other.error(direct);
  host.send({type:'set',key:'direct',value:true});
  await other.state(s=>s.direct);
  guest.socket.terminate();
  await host.state(s=>s.members.some(m=>m.id===guest.id&&!m.online));
  await (await connect({type:'join',room,name:'guest'})).error(null,true);
  const resume = {type:'resume',room,token:guest.token};
  const restored = await connect(resume);
  await restored.wait('welcome');
  await restored.error(direct);
  restored.send({type:'leave'});
  await host.state(s=>s.members.some(m=>m.id===guest.id&&m.online));
  await host.state(s=>s.members.some(m=>m.id===guest.id&&!m.online));
  const renamed = await join('new',guest.token);
  assert.equal(renamed.id,guest.id);
  await renamed.error(direct);
  host.send({type:'set',key:'defaultDirect',value:false});
  await host.state(s=>!s.defaultDirect);
  const newcomer = await join('late');
  await newcomer.error(direct);
  renamed.send({type:'vote',round,direction:'up'});
  await host.state(s=>s.up===1);
  host.send({type:'kick',id:guest.id});
  await renamed.error(null,true);
  await host.state(s=>!s.members.some(m=>m.id===guest.id) && s.up===0);
  await (await connect(resume)).error(null,true);
  other.send(direct);
  assert.equal((await bridge.wait('execute')).action,'down');
});

test('automatic and manual approvals, exact text, edit resets votes, one execution', async t => {
  const {host,join,bind} = await setup(t);
  const guest = await join('guest');
  const {round,bridge,commentRevision} = await bind();
  const comment = {type:'action',round,action:'comment',text:'好看',intent:'create',commentRevision};
  guest.send(comment);
  const first = await guest.state(s=>s.proposals[0]?.mine);
  assert.equal(first.proposals[0].canEdit,true);
  guest.send({...comment, text:'更正',intent:'edit',commentRevision:first.commentRevision});
  const second = await guest.state(s=>s.proposals[0]?.text==='更正' && s.proposals[0].count===1);
  host.send({...comment, text:'更正',intent:'vote',commentRevision:second.commentRevision});
  const cmd = await bridge.wait('execute');
  assert.equal(cmd.text,'更正');
  bridge.send({type:'result',id:cmd.id,ok:true});
  await host.state(s=>s.proposals[0]?.status==='done');
  await host.error(comment);
  const share = {type:'action',round,action:'share',text:'群组'};
  await guest.error({...share,text:'other'});
  host.send({type:'set',key:'share',value:'confirm'});
  await guest.state(s=>s.modes.share==='confirm');
  guest.send(share);
  await host.state(s=>s.proposals.length===2);
  host.send(share);
  await host.state(s=>s.proposals[1]?.status==='pending');
  const approve = {...share,type:'decide',accept:true};
  await guest.error(approve);
  await host.error({...approve,text:undefined});
  await host.error({...approve,text:'wrong'});
  const third = await join('three');
  await join('four');
  await host.state(s=>s.need===3&&s.proposals[1]?.status==='voting');
  await host.error(approve);
  third.send(share);
  await host.state(s=>s.proposals[1]?.status==='pending');
  host.send(approve);
  const cmd2 = await bridge.wait('execute');
  assert.equal(cmd2.text,'群组');
  host.send({type:'set',key:'target',value:''});
  assert.equal((await bridge.wait('cancel')).id,cmd2.id);
  await guest.error(share);
  bridge.send({type:'result',id:cmd2.id,ok:true});
  host.send({type:'set',key:'favorite',value:'off'});
  await host.state(s=>s.modes.favorite==='off' && !s.busy);
  await host.error({type:'action',action:'favorite',round});
});

test('pause cancels requests; host connection drop freezes; bridge disconnect clears video', async t => {
  const {host,hello,join,connect,room,bind} = await setup(t);
  const {round,bridge} = await bind();
  const guest = await join('guest');
  const direct = {type:'direct',round,direction:'down'};
  guest.send(direct);
  const cmd = await bridge.wait('execute');
  host.send({type:'set',key:'paused',value:true});
  assert.equal((await bridge.wait('cancel')).id,cmd.id);
  await guest.error(direct);
  host.send({type:'set',key:'paused',value:false});
  const fresh = await guest.state(s=>!s.paused && s.round>round);
  await guest.error(direct);
  host.socket.terminate();
  await guest.state(s=>s.paused);
  await guest.error({...direct,round:fresh.round});
  const restored = await connect({type:'resume',room,token:hello.token});
  await restored.state(s=>!s.paused);
  bridge.socket.terminate();
  await restored.state(s=>!s.paired && !s.video);
  const extension = await connect({type:'resumeBridge',room,token:bridge.token});
  extension.send({type:'video',video:'v9'});
  await restored.state(s=>s.paired && s.video==='v9');
  restored.send({type:'leave'});
  await guest.error(null,true);
  await extension.error(null,true);
});

test('timeout never retries an interaction or direction', async t => {
  const {host,bind} = await setup(t, {navMs:40, actionMs:40});
  const {round,bridge} = await bind();
  for (const request of [{type:'direct',round,direction:'up'},{type:'action',round,action:'like'}]) {
    host.send(request);
    const cmd = await bridge.wait('execute');
    assert.equal((await bridge.wait('cancel')).id,cmd.id);
    await host.wait('notice');
    await host.state(s=>!s.busy);
  }
  assert.equal(bridge.log.filter(s=>s.type==='execute').length,2);
});

test('only the comment author can revise voting and pending text, stale votes and decisions fail', async t => {
  const {host,bind,join} = await setup(t);
  const author = await join('author'), other = await join('other');
  const {round,bridge,commentRevision} = await bind();
  host.send({type:'set',key:'comment',value:'confirm'});
  await author.state(s=>s.modes.comment==='confirm');
  const create = {type:'action',round,action:'comment',intent:'create',text:'原文',commentRevision};
  await host.error({...create,commentRevision:undefined});
  author.send(create);
  const initial = await author.state(s=>s.proposals[0]?.mine);
  const v1 = initial.commentRevision;
  for(const c of [host,other]) {
    const p = (await c.state(s=>s.commentRevision===v1)).proposals[0];
    assert.equal(p.author,author.id);
    assert.equal(p.canEdit,false);
    await c.error({...create,intent:'edit',text:'冒用',commentRevision:v1});
    await c.error({...create,intent:'vote',text:'冒用',commentRevision:v1});
  }
  const vote={...create,intent:'vote',commentRevision:v1};
  other.send(vote);
  const pending=await author.state(s=>s.proposals[0]?.status==='pending');
  assert.equal(pending.proposals[0].canEdit,true);
  const edit={...vote,intent:'edit',text:'修改'};
  author.send(edit);
  const revised=await host.state(s=>s.proposals[0]?.text==='修改');
  assert.equal(revised.proposals[0].status,'voting');
  assert.equal(revised.proposals[0].count,1);
  assert.equal(revised.proposals[0].author,author.id);
  await author.error({...edit,text:'迟到的修改'});
  await other.error(vote);
  author.send({...edit,text:'原文',commentRevision:revised.commentRevision});
  const v3=(await other.state(s=>s.proposals[0]?.text==='原文' && s.commentRevision!==v1)).commentRevision;
  await other.error(vote);
  other.send({...vote,commentRevision:v3});
  await host.state(s=>s.commentRevision===v3 && s.proposals[0]?.status==='pending');
  const decide={type:'decide',round,action:'comment',text:'原文',accept:true};
  await host.error({...decide,commentRevision:v1});
  host.send({...decide,commentRevision:v3});
  const cmd=await bridge.wait('execute');
  assert.equal(cmd.text,'原文');
  await author.error({...edit,commentRevision:v3});
  bridge.send({type:'result',id:cmd.id,ok:true});
  const done=await author.state(s=>s.proposals[0]?.status==='done');
  assert.equal(done.proposals[0].canEdit,false);
  await author.error({...edit,commentRevision:v3});
});

test('simultaneous identical comments do not cast votes for one another or transfer ownership', async t=>{
  const {host,hello,bind,join} = await setup(t);
  const guest=await join('guest');
  const {round,commentRevision} = await bind();
  const create={type:'action',round,action:'comment',text:'相同',intent:'create',commentRevision};
  host.send(create);
  guest.send(create);
  const first=await host.state(s=>s.proposals.length===1);
  const p=first.proposals[0];
  const [author,loser]=p.author===hello.id?[host,guest]:[guest,host];
  await loser.error();
  assert.equal(p.count,1);
  assert.equal(first.busy,false);
  const withdraw={...create,commentRevision:first.commentRevision,intent:'withdraw'};
  author.send(withdraw);
  await host.state(s=>s.commentRevision===first.commentRevision && !s.proposals.length);
  await author.error(withdraw);
  await loser.error({...withdraw,intent:'vote'});
  loser.send({...create,commentRevision:first.commentRevision});
  const second=await loser.state(s=>s.proposals[0]?.mine);
  assert.equal(second.proposals[0].canEdit,true);
  assert.notEqual(second.proposals[0].author,p.author);
  await author.error({...withdraw,intent:'edit',text:'迟到的修改'});
});

test('an offline member changes quorum but never triggers navigation or auto-posting', async t => {
  const {host,bind,join} = await setup(t);
  const {round,bridge,commentRevision} = await bind();
  const [guest, other] = [await join('guest'), await join('other')];
  const absent = await join('absent');
  for (const c of [host,guest]) c.send({type:'vote',round,direction:'up'});
  const request={type:'action',round,action:'comment',text:'测试',intent:'create',commentRevision};
  host.send(request);
  const initial=await guest.state(s=>s.proposals.length===1);
  guest.send({...request,intent:'vote',commentRevision:initial.commentRevision});
  await host.state(s=>s.up===2 && s.proposals[0]?.count===2);
  absent.socket.terminate();
  await host.state(s=>s.need===2 && s.proposals[0]?.count===2 && s.up===2 && !s.busy);
  bridge.send({type:'ping'});
  await bridge.wait('pong');
  assert.equal(bridge.log.some(s=>s.type==='execute'),false);
  other.send({type:'vote',round,direction:'up'});
  assert.equal((await bridge.wait('execute')).action,'up');
});

