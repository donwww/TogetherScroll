const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = name => readFileSync(path.join(__dirname,'..',name),'utf8');
function signal() {
  const listeners = [];
  return {
    addListener:fn=>listeners.push(fn),
    emit(...args) { for (const listener of listeners) listener(...args); }
  };
}
function worker(Wire) {
  const runtime = {getURL:name=>'chrome-extension://test/'+name,onMessage:signal()};
  const port = {onDisconnect:signal(),onMessage:signal(),out:[],
    postMessage(msg) { this.out.push(msg); },disconnect() {}};
  const sockets = [];
  class Socket {
    static OPEN = 1;
    constructor(url) { this.url=url; this.out=[]; sockets.push(this); }
    open() { this.readyState=1; this.onopen(); }
    send(s) { this.out.push(JSON.parse(s)); }
    receive(obj) { this.onmessage({data:JSON.stringify(obj)}); }
    close() { this.readyState=3; this.onclose(); }
  }
  const chrome = {runtime,action:{setBadgeBackgroundColor(){},setBadgeText(){}},
    tabs:{get:async id=>({active:true,url:id===1?'https://www.douyin.com/':'https://www.douyin.com.example/'}),
      connect:()=>port},scripting:{executeScript:async()=>[{documentId:'tab-document'}]}};
  const context = vm.createContext({chrome,WebSocket:Wire||Socket,URL,setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext(source('worker.js'),context);
  const ask = msg=>new Promise(resolve=>runtime.onMessage.emit(msg,{url:runtime.getURL('popup.html')},resolve));
  return {port,sockets,ask};
}
const valid = {type:'bind',tabId:1,pair:'ws://127.0.0.1:8765 1234567890',target:'测试群',
  consent:true,server:'ws://127.0.0.1:8765/'};
test('Player availability follows the page and a repeated scan preserves the pending command',async t=>{
  const {ask,sockets,port}=worker();
  t.after(()=>ask({type:'stop'}));
  await ask(valid);
  const ws=sockets[0];
  ws.open();
  ws.receive({type:'welcome',id:'bridge',room:'12345678',token:'test'});
  const scan=(video,reason)=>port.onMessage.emit({type:'video',video,reason,message:reason});
  scan('','hidden');
  assert.equal(ws.out.at(-1).reason,'hidden');
  scan('a','ready');
  ws.receive({type:'execute',id:'test',action:'down',video:'a'});
  scan('a','ready');
  assert.equal(port.out.at(-1).type,'execute');
  scan('','ambiguous');
  assert.equal(port.out.at(-1).type,'cancel');
  assert.equal(ws.out.at(-1).reason,'ambiguous');
  scan('b','ready');
  assert.equal((await ask({type:'status'})).status,'展示中');
});
test('Preview validates the target and reveals only the trusted address and recipient without connecting', async()=>{
  const {ask,sockets}=worker();
  const preview=await ask({type:'preview',pair:valid.pair+' 朋友  A 组'});
  assert.equal(preview.server,valid.server);
  assert.equal(preview.target,'朋友  A 组');
  assert.equal(preview.code,undefined);
  assert.ok((await ask({type:'preview',pair:'12345678'})).error);
  assert.ok((await ask({type:'preview',pair:valid.pair+'\n恶意附加'})).error);
  assert.equal(sockets.length,0);
});
test('Only a single explicit Douyin document with a valid room address can be bound', async t=>{
  const {ask,sockets} = worker();
  t.after(()=>ask({type:'stop'}));
  for (const request of [
    {...valid,pair:'ws://example.org 1234567890'}, {...valid,pair:'wss://example.org 1234'},
    {...valid,pair:'wss://user@server.invalid 1234567890'}, {...valid,tabId:2},
    {...valid,consent:false}, {...valid,server:'wss://wrong.invalid/'}
  ]) assert.ok((await ask(request)).error);
  assert.equal(sockets.length,0);
  assert.ok((await ask({...valid,server:'wss://server.invalid/room',pair:'wss://server.invalid/room 1234567890'})).bound);
  assert.ok((await ask(valid)).error);
  assert.equal(sockets.length,1);
});
test('One-time pairing, stale commands, recipient pinning, cancellation and resume', async t=>{
  const {ask,sockets,port} = worker();
  t.after(()=>ask({type:'stop'}));
  await ask(valid);
  const [ws] = sockets;
  ws.open();
  assert.deepEqual(ws.out[0],{type:'pair',code:'1234567890',syncTarget:true,expectedTarget:'',target:valid.target});
  ws.receive({type:'welcome',id:'bridge',room:'12345678',token:'test'});
  port.onMessage.emit({type:'video',video:'a',message:'ok'});
  assert.equal(ws.out.at(-1).video,'a');
  const cmd={type:'execute',video:'a',action:'share',id:'run',text:valid.target};
  for (const bad of [{...cmd,video:'b'},{...cmd,text:'另一个群'},{...cmd,action:'eval'}]) {
    ws.receive(bad);
    assert.equal(ws.out.at(-1).ok,false);
    assert.equal(port.out.length,0);
  }
  ws.receive(cmd);
  assert.equal(port.out[0].action,'share');
  ws.receive({type:'cancel',id:'run'});
  assert.equal(port.out.at(-1).type,'cancel');
  ws.receive(cmd);
  assert.equal(port.out.length,2);
  await ask({type:'effect',key:'speed',value:1.6});
  await ask({type:'effect',key:'size',value:0.65});
  await ask({type:'effect',key:'density',value:10000});
  ws.receive({type:'emoji',emoji:'🤣',video:'a'});
  assert.equal(port.out.at(-1).density,3);
  assert.equal(port.out.at(-1).speed,1.6);
  assert.equal(port.out.at(-1).size,0.65);
  port.onDisconnect.emit();
  assert.equal((await ask({type:'status'})).resume,true);
  await ask({...valid,resume:true});
  sockets[1].open();
  assert.deepEqual(sockets[1].out[0],{type:'resumeBridge',room:'12345678',token:'test'});
});
function fixture() {
  const nodes = {};
  const element = (attrs={})=>({
    attrs, isConnected:true, clicks:0, dataset:{}, innerText:'',
    getAttribute(key){return this.attrs[key]??null;},
    getBoundingClientRect:()=>({left:0,top:0,right:640,bottom:480,width:640,height:480}),
    closest:()=>null, matches:()=>false, contains(el){return el===this;},
    click(){ this.clicks++; }, dispatchEvent(event){this.key=event.key;}
  });
  const video = Object.assign(element(),{readyState:4,currentSrc:'blob:test-video'});
  nodes.video=[video];
  const document = {
    hidden:false,querySelectorAll(selector) {
      const entries = Object.entries(nodes).filter(([k])=>selector===k || selector.includes('"'+k+'"'));
      return entries.flatMap(entry=>entry[1]);
    },
    elementFromPoint:()=>document.front
  };
  const context = vm.createContext({document,location:{origin:'https://www.douyin.com'},innerHeight:760,
    innerWidth:1280,getComputedStyle:()=>({}),KeyboardEvent:class {constructor(type,attrs){this.key=attrs.key;}},setTimeout});
  vm.runInContext(source('douyin.js'),context);
  const {player,perform} = context.douyinDisplay;
  const command = (action,alive=()=>true)=>perform({action,video:player()?.key},alive);
  return {document,video,nodes,element,player,perform,command};
}
test('Video recognition uses a change marker and stops on hidden or ambiguous pages',async()=>{
  const {document,video,nodes,element,player,perform,command} = fixture();
  const first = player().key;
  assert.ok(!first.includes('blob:'));
  await command('down');
  assert.equal(video.key,'ArrowDown');
  video.currentSrc = 'blob:second';
  assert.notEqual(first,player().key);
  await assert.rejects(perform({action:'up',video:first},()=>true));
  await assert.rejects(command('up',()=>false));
  assert.equal(video.key,'ArrowDown');
  document.hidden=true;
  assert.equal(player(),null);
  document.hidden=false;
  nodes.video.push(Object.assign(element(),{readyState:4,currentSrc:'blob:three'}));
  assert.equal(player(),null);
});
test('Never toggles an unknown or already active state; blocks obstructed clicks',async()=>{
  const {document,nodes,element,command} = fixture();
  const button=element();
  nodes['video-player-digg']=[button];
  await assert.rejects(command('like'));
  button.attrs['aria-pressed']='true';
  await command('like');
  button.attrs['aria-pressed']='false';
  await assert.rejects(command('like'));
  assert.equal(button.clicks,0);
  document.front=button;
  button.click = ()=>{button.clicks++;button.attrs['aria-pressed']='true';};
  await command('like');
  await command('like');
  assert.equal(button.clicks,1);
});
test('desktop target from clipboard is prefilled, then only matching shares may execute',async t=>{
  const {ask,sockets,port}=worker();
  t.after(()=>ask({type:'stop'}));
  const pair=valid.pair+' 好友  A';
  await ask({...valid,pair,target:undefined});
  const ws=sockets[0];
  ws.open();
  assert.equal(ws.out[0].target,'好友  A');
  assert.equal(ws.out[0].expectedTarget,'好友  A');
  ws.receive({type:'welcome',id:'bridge',room:'12345678',token:'test',target:'好友  A'});
  assert.equal((await ask({type:'status'})).target,'好友  A');
  port.onMessage.emit({type:'video',video:'a',message:'ok'});
  const share={type:'execute',id:'1',action:'share',video:'a',text:'好友  A'};
  ws.receive(share);
  assert.equal(port.out.at(-1).text,'好友  A');
  ws.receive({type:'cancel',id:'1'});
  ws.receive({type:'recipient',target:''});
  ws.receive({...share,id:'2'});
  assert.equal(ws.out.at(-1).ok,false);
  assert.equal(port.out.at(-1).type,'cancel');
  assert.ok((await ask({type:'setRecipient',expectedTarget:'过期',target:'另一人'})).error);
});
test('Simulated Chrome port exchanges commands and completion with real local room service',async t=>{
  const {createService} = require('../../server/index.js');
  const {server,close} = createService();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url = 'ws://127.0.0.1:'+server.address().port;
  const {ask,port} = worker(WebSocket);
  const host = new WebSocket(url);
  t.after(async()=>{await ask({type:'stop'}); host.close(); close();});
  const messages=[];
  const wait = async get => {
    for(let n=0;n<100;n++){
      const found=get();
      if(found)return found;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('Timed out waiting for bridge protocol');
  };
  host.onmessage = ev=>messages.push(JSON.parse(ev.data));
  await new Promise(resolve=>host.onopen=resolve);
  host.send(JSON.stringify({type:'create',name:'测',target:''}));
  const state = await wait(()=>messages.find(m=>m.type==='state'));
  const bound=await ask({...valid,server:url+'/',pair:url+' '+state.pairCode});
  assert.ok(bound.bound);
  port.onMessage.emit({type:'video',video:'v1',message:'ok'});
  const linked=await wait(()=>messages.find(m=>m.paired && m.video==='v1'));
  assert.equal(linked.target,valid.target);
  assert.equal(linked.syncTarget,true);
  host.send(JSON.stringify({type:'set',key:'target',value:'新群聊'}));
  await wait(()=>messages.find(m=>m.target==='新群聊'));
  const waitForTarget=async target=>{
    for(let i=0;i<80;i++){
      if ((await ask({type:'status'})).target===target) return;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('Extension recipient update not received');
  };
  await waitForTarget('新群聊');
  host.send(JSON.stringify({type:'action',action:'share',text:'新群聊',round:linked.round}));
  const share=await wait(()=>port.out.find(m=>m.action==='share'));
  assert.equal(share.text,'新群聊');
  await ask({type:'setRecipient',expectedTarget:'新群聊',target:'朋友 B'});
  await wait(()=>messages.find(m=>m.target==='朋友 B' && !m.busy && m.proposals.length===0));
  await waitForTarget('朋友 B');
  assert.equal(port.out.at(-1).type,'cancel');
  host.send(JSON.stringify({type:'direct',round:linked.round,direction:'down'}));
  const cmd=await wait(()=>port.out.find(m=>m.type==='execute' && m.action==='down'));
  assert.equal(cmd.action,'down');
  port.onMessage.emit({type:'result',id:cmd.id,ok:true,message:'sent'});
  port.onMessage.emit({type:'video',video:'v2',message:'ok'});
  const moved=await wait(()=>messages.find(m=>m.video==='v2'));
  assert.ok(moved.round>linked.round && !moved.busy);
  host.send(JSON.stringify({type:'pairCode'}));
  await wait(()=>messages.find(m=>!m.paired && m.pairCode && m.pairCode!==state.pairCode));
  assert.equal((await ask({type:'status'})).bound,false);
});
