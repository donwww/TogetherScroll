'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {JSDOM} = require('./dom/node_modules/jsdom');
const source = name => readFileSync(join(__dirname,'..','extension',name+'.js'),'utf8');

function fixture(t) {
  const {window:w} = new JSDOM('<!doctype html><body></body>',{
    url:'https://www.douyin.com/',pretendToBeVisual:true,runScripts:'outside-only'
  });
  t.after(()=>w.close());
  const d=w.document;
  function video(name,playing=true,parent=d.body) {
    const v=d.createElement('video');
    parent.append(v);
    Object.defineProperties(v,{
      readyState:{value:4,writable:true},paused:{value:!playing,writable:true},
      currentSrc:{value:name?'blob:'+name:'',writable:true}
    });
    v.getBoundingClientRect=()=>({left:0,top:0,right:500,bottom:600,width:500,height:600});
    return v;
  }
  w.eval(source('douyin'));
  const {inspectPlayer,perform}=w.douyinDisplay;
  return {w,d,video,inspectPlayer,perform};
}

test('Stacked buffers have one active player, side-by-side players stay ambiguous',async t=>{
  const {video,inspectPlayer,perform}=fixture(t);
  const main=video('main'), buffer=video('buffer',false);
  const current=inspectPlayer();
  assert.equal(current.video,main);
  await assert.rejects(perform({action:'comment',video:current.key,text:'test'},()=>true),/多个播放器/);
  buffer.paused=false;
  assert.equal(inspectPlayer().reason,'ambiguous');
  buffer.paused=true;
  buffer.getBoundingClientRect=()=>({left:510,top:0,right:1010,bottom:600,width:500,height:600});
  assert.equal(inspectPlayer().reason,'ambiguous');
  buffer.getBoundingClientRect=()=>({left:510,top:0,right:650,bottom:200,width:140,height:200});
  assert.equal(inspectPlayer().video,main);
});

test('Loading active video does not select a playing neighbour, srcObject changes rotate keys',t=>{
  const {d,video,inspectPlayer}=fixture(t);
  assert.equal(inspectPlayer().reason,'missing');
  const root=d.createElement('main');
  root.dataset.e2e='feed-active-video';
  d.body.append(root);
  video('other');
  const main=video('',false,root);
  main.readyState=0;
  assert.equal(inspectPlayer().reason,'loading');
  main.readyState=4;
  assert.equal(inspectPlayer().reason,'source');
  main.srcObject={};
  const key=inspectPlayer().key;
  assert.ok(key);
  assert.equal(inspectPlayer().key,key);
  main.srcObject={};
  assert.notEqual(inspectPlayer().key,key);
});

test('Refuses a comment editor attached to another feed item',async t=>{
  const {d,video,inspectPlayer,perform}=fixture(t);
  d.body.innerHTML='<main data-e2e="feed-active-video"></main><aside data-e2e="feed-video"><textarea data-e2e="comment-input"></textarea></aside>';
  video('main',true,d.querySelector('main'));
  const box=d.querySelector('textarea');
  box.getBoundingClientRect=()=>({left:0,top:0,right:90,bottom:40,width:90,height:40});
  await assert.rejects(perform({action:'comment',video:inspectPlayer().key,text:'test'},()=>true),/评论区/);
  assert.equal(box.value,'');
});

test('Content reports stable changes, recovers after visibility, scan and port errors, stops on disconnect',t=>{
  const {w,d,video}=fixture(t);
  const main=video('one');
  let now=0, scan, connect, disconnect, failed=false;
  const reports=[];
  w.performance.now=()=>now;
  w.setInterval=fn=>{scan=fn;return 1;};
  w.clearInterval=()=>{scan=null;};
  w.chrome={runtime:{id:'fixture',onConnect:{addListener(fn){connect=fn;}}}};
  w.eval(source('content'));
  connect({name:'douyin-host',sender:{id:'fixture'},onDisconnect:{addListener(fn){disconnect=fn;}},
    onMessage:{addListener(){}},disconnect(){},
    postMessage(m){if (!failed) {failed=true;throw Error('temporary');} reports.push(m);}});
  const tick=ms=>{now+=ms;scan();};
  tick(200);
  assert.equal(reports.length,0);
  tick(200);
  assert.equal(reports[0].reason,'ready');
  tick(4900);
  assert.equal(reports.length,1);
  tick(200);
  assert.equal(reports[1].video,reports[0].video);
  Object.defineProperty(d,'hidden',{value:true,writable:true});
  d.dispatchEvent(new w.Event('visibilitychange'));
  assert.equal(reports.at(-1).reason,'hidden');
  assert.equal(reports.at(-1).video,'');
  d.hidden=false;
  d.dispatchEvent(new w.Event('visibilitychange'));
  tick(200);
  assert.equal(reports.at(-1).reason,'ready');
  main.checkVisibility=()=>{throw Error('layout');};
  tick(200);tick(800);
  assert.equal(reports.at(-1).reason,'scan_error');
  main.remove();
  const next=video('two');
  tick(200);tick(200);
  assert.equal(reports.at(-1).reason,'ready');
  assert.notEqual(reports.at(-1).video,reports[0].video);
  for(let i=0;i<8;i++) {
    next.currentSrc='blob:changing-'+i;
    tick(200);
  }
  assert.equal(reports.at(-1).reason,'ambiguous');
  assert.equal(reports.at(-1).video,'');
  tick(200);
  assert.equal(reports.at(-1).reason,'ready');
  disconnect();
  assert.equal(scan,null);
});
