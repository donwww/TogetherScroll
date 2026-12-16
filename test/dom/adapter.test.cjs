'use strict';
// Script-only DOM fixtures. No resources or real accounts: JSDOM does not load
// subresources by default, and all controls below only mutate this document.
const {JSDOM} = require('jsdom');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const adapter = readFileSync(join(__dirname,'../../extension/douyin.js'),'utf8');

function fixture(t, controls) {
  const {window:w} = new JSDOM(
    '<!doctype html><main data-e2e="feed-active-video" data-aweme-id="123456789"><video></video>'+
    controls+'</main><aside role="status"></aside>',
    {url:'https://www.douyin.com/',pretendToBeVisual:true,runScripts:'outside-only'}
  );
  t.after(()=>w.close());
  const d=w.document, $=sel=>d.querySelector(sel);
  Object.defineProperty($('video'),'readyState',{value:4});
  // jsdom has DOM events and selectors but no layout engine or rendered innerText.
  Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
  w.Element.prototype.getBoundingClientRect=function(){
    if (this.tagName==='VIDEO') return {left:0,top:0,right:640,bottom:480,width:640,height:480};
    const left=10+50*[...d.querySelectorAll('*')].indexOf(this);
    return {left,top:10,right:left+40,bottom:50,width:40,height:40};
  };
  d.elementFromPoint=x=>[...d.querySelectorAll('*')].find(e=>e.getBoundingClientRect().left+20===x);
  w.eval(adapter);
  const {player,perform}=w.douyinDisplay;
  const run=(action,text='',alive=()=>true)=>perform({action,text,video:player().key},alive);
  return {d,$,run,player};
}
test('DOM switch uses a visible arrow once and recognizes a new video',async t=>{
  const {$,run,player,d}=fixture(t,'<button data-e2e="feed-switch-next">下一条</button>');
  let keys=0,clicks=0;
  d.addEventListener('keydown',()=>keys++);
  $('button').onclick=()=>{clicks++;$('main').dataset.awemeId='123456790';};
  await run('down');
  assert.equal(player().key,'123456790');
  assert.equal(clicks,1);
  assert.equal(keys,0);
  await run('up');
  assert.equal(keys,1);
});
test('DOM favorite adds only, and ignores a second button belonging to another video',async t=>{
  const {$,run,d}=fixture(t,'<button data-e2e="video-player-collect" aria-pressed="false">收藏</button>');
  d.body.insertAdjacentHTML('beforeend','<main data-e2e="feed-video"><button aria-label="收藏"></button></main>');
  let clicks=0;
  $('button').onclick=()=>{clicks++; $('button').setAttribute('aria-pressed','true');};
  assert.equal(await run('favorite'),'已收藏');
  assert.equal(await run('favorite'),'已收藏');
  assert.equal(clicks,1);
});
for (const [action,control,flag] of [['like','digg','digged'],['favorite','collect','collect']]) {
  test('Recommendation feed reads data-e2e-state and clicks the nested '+control+' icon only once',async t=>{
    const {$,run}=fixture(t,'<div data-e2e="video-player-'+control+'" data-e2e-state="video-player-no-'+flag+'"><div><span role="img"><svg></svg></span></div></div>');
    const button=$('[data-e2e-state]');
    let clicks=0;
    $('[role="img"]').onclick=()=>{ clicks++;button.dataset.e2eState='video-player-'+flag; };
    await run(action);
    await run(action);
    assert.equal(clicks,1);
  });
}
test('Right-hand live preview cannot take over the video, buttons or dialogs',async t=>{
  const {$,run,d,player}=fixture(t,'<button data-e2e="feed-switch-next">切换</button><aside role="dialog">直播中<video></video><button data-e2e="feed-switch-next">直播</button></aside>');
  const sidebar=$('main aside'), live=$('main aside video');
  for(const el of [sidebar,live]) el.getBoundingClientRect=()=>({left:705,top:45,right:1005,bottom:455,width:300,height:410});
  Object.defineProperties(live,{readyState:{value:4},paused:{value:false}});
  let n=0;
  $('button').onclick=()=>n++;
  $('main aside button').onclick=()=>assert.fail('live button clicked');
  assert.equal(player().video,$('video'));
  assert.equal(player().multiple,false);
  await run('down');
  assert.equal(n,1);
  sidebar.firstChild.textContent='确定退出？';
  live.remove();
  await assert.rejects(run('down'),/对话框/);
  assert.equal(n,1);
});
test('A live overlay covering the arrow uses navigation on the main video only',async t=>{
  const {d,$,run}=fixture(t,'<button data-e2e="feed-switch-next">切换</button><aside data-e2e="live-preview"></aside>');
  let keys=[];
  d.elementFromPoint=()=>$('main aside');
  $('video').onkeydown=e=>keys.push(e.key);
  $('button').onclick=()=>assert.fail('clicked through overlay');
  await run('up');
  await run('down');
  assert.deepEqual(keys,['ArrowUp','ArrowDown']);
});
test('Recommendation feed expands a folded Draft.js input, verifies text and finds only the submit arrow',async t=>{
  const {d,$,run}=fixture(t,'<div data-e2e="feed-comment-icon">评论</div>');
  const sent=[];
  $('[data-e2e="feed-comment-icon"]').onclick=()=>{
    $('main').insertAdjacentHTML('beforeend','<div class="comment-input-container"><div class="comment-input-inner-container"><span>留下你的精彩评论吧</span></div></div>');
    $('.comment-input-inner-container span').onclick=()=>{
      $('.comment-input-inner-container').innerHTML='<div class="public-DraftEditor-content" role="combobox" tabindex="0" contenteditable="true"></div>';
      const editor=$('[contenteditable]');
      Object.defineProperty(editor,'isContentEditable',{value:true});
      d.defaultView.DataTransfer=class {setData(type,value){this[type]=value;}getData(type){return this[type];}};
      d.defaultView.ClipboardEvent=class extends d.defaultView.Event {
        constructor(type,init){super(type,init);this.clipboardData=init.clipboardData;}
      };
      editor.addEventListener('paste',event=>{
        event.preventDefault();
        editor.textContent=event.clipboardData.getData('text/plain');
        $('.comment-input-container').insertAdjacentHTML('beforeend','<div class="commentInput-right-ct"><span>上传</span><span><svg viewBox="0 0 36 36"><path d="M17.5 30C23 30"/><path d="M12.34 16.117a1"/></svg></span></div>');
        $('.commentInput-right-ct span').onclick=()=>assert.fail('upload clicked');
        $('.commentInput-right-ct span:last-child').onclick=()=>{
          sent.push(editor.textContent);
          editor.textContent='';
          $('aside').textContent='评论已发布';
        };
      });
    };
  };
  await run('comment','测试文字');
  assert.deepEqual(sent,['测试文字']);
});
test('Recommendation share uses hover, zero-height portal, unique name and the visible 分享 action',async t=>{
  const {d,$,run}=fixture(t,'<div data-e2e="video-player-share"><span>分享</span></div><aside data-e2e="live-popup" role="dialog">正在直播</aside>');
  // The synthetic layout assigns 50 px per DOM node, including nested labels.
  Object.defineProperty(d.defaultView,'innerWidth',{value:2560});
  const sent=[];
  $('[data-e2e="video-player-share"]').onclick=()=>assert.fail('unexpected copy-link click');
  $('[data-e2e="video-player-share"]').onmouseover=()=>{
    $('main').insertAdjacentHTML('beforeend','<div data-e2e="video-share-container"><section></section></div>');
    $('[data-e2e="video-share-container"]').getBoundingClientRect=()=>({height:0,width:50});
    for(const name of ['群聊','群聊 1']) {
      const row=d.createElement('div');
      row.innerHTML='<div><img></div><div><div><span></span><div>群聊</div></div></div><div data-userid="mock">分享</div>';
      row.querySelector('span').textContent=name;
      const action=row.lastElementChild;
      action.onclick=()=>{sent.push(name);action.textContent='已分享';};
      $('section').append(row);
    }
  };
  assert.equal(await run('share','群聊 1'),'转发成功');
  assert.deepEqual(sent,['群聊 1']);
});
function comments(t) {
  const f=fixture(t,'<button data-e2e="video-player-comment">评论</button>');
  const {$}=f, sent=[];
  $('button').onclick=()=>{
    $('main').insertAdjacentHTML('beforeend','<textarea data-e2e="comment-input"></textarea><button data-e2e="comment-publish">发送</button>');
    $('[data-e2e="comment-publish"]').onclick=()=>{
      sent.push($('textarea').value);
      $('textarea').value='';
      $('aside').textContent='评论成功';
    };
  };
  return {...f,sent};
}
test('DOM comments post the exact text only after UI confirmation',async t=>{
  const {run,sent,$}=comments(t);
  const text='今天 也 很好 <b>👏</b>';
  assert.equal(await run('comment',text),'评论成功');
  assert.deepEqual(sent,[text]);
  assert.equal($('b'),null);
});
test('DOM comment protects drafts and cancels if the video changes',async t=>{
  const {run,sent,$}=comments(t);
  $('button').click();
  $('textarea').value='房主草稿';
  await assert.rejects(run('comment','替换'),/草稿/);
  assert.equal($('textarea').value,'房主草稿');
  $('textarea').value='';
  $('textarea').oninput=()=>{$('main').dataset.awemeId='123456790';};
  await assert.rejects(run('comment','测试'),/视频/);
  assert.deepEqual(sent,[]);
});
function sharing(t) {
  const f=fixture(t,'<button data-e2e="video-player-share">分享</button>');
  const {d,$}=f, sent=[];
  $('button').onclick=()=>{
    d.body.insertAdjacentHTML('beforeend','<section role="dialog"><ul data-e2e="share-panel"></ul></section>');
    for (const name of ['群聊 A1','群聊 A']) {
      const row=d.createElement('li');
      row.innerHTML='<span data-e2e="share-group-name"></span><button>发送</button>';
      row.querySelector('span').textContent=name;
      row.querySelector('button').onclick=()=>{sent.push(name);$('aside').textContent='分享成功';};
      $('ul').append(row);
    }
  };
  return {...f,sent};
}
test('DOM share targets a unique exact recipient inside a nested panel',async t=>{
  const {run,sent}=sharing(t);
  assert.equal(await run('share','群聊 A'),'转发成功');
  assert.deepEqual(sent,['群聊 A']);
});
test('DOM share rechecks recipient if a duplicate appears after the menu opens',async t=>{
  const {run,sent,$}=sharing(t);
  const attempt=run('share','群聊 A');
  $('span').textContent='群聊 A';
  await assert.rejects(attempt,/重名/);
  assert.deepEqual(sent,[]);
});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function popup(t,url='https://www.douyin.com/') {
  const file=name=>readFileSync(join(__dirname,'../../extension',name),'utf8');
  const {window:w}=new JSDOM(file('popup.html'),{runScripts:'outside-only'});
  t.after(()=>w.close());
  const $=id=>w.document.getElementById(id);
  const calls=[];
  const state={bound:false,online:false,resume:false,status:'未连接',message:''};
  w.chrome={tabs:{query:async()=>[{url,id:2}]},runtime:{sendMessage:async m=>{
    calls.push(m);
    if(m.type==='preview')return {target:'群聊 1',server:'ws://127.0.0.1:8765/'};
    if(m.type==='bind')return Object.assign(state,{bound:true,online:true,syncTarget:true,target:m.target});
    if(m.type==='setRecipient')return Object.assign(state,{target:m.target});
    return state;
  }}};
  w.navigator.clipboard={readText:async()=>{calls.push({type:'clipboard'});return 'ws://127.0.0.1:8765 1234567890 群聊 1';}};
  w.eval(file('popup.js'));
  await tick();
  return {w,$,calls};
}
test('DOM extension waits for a paste click and consent, prefills the visible recipient',async t=>{
  const {$,calls}=await popup(t);
  assert.deepEqual(calls.map(m=>m.type),['status']);
  $('paste').click();
  await tick();
  assert.deepEqual(calls.map(m=>m.type),['status','clipboard','preview']);
  assert.equal($('preview').hidden,false);
  assert.equal($('share').open,false);
  assert.equal($('share').hidden,false);
  assert.equal($('summary').textContent,'转发给「群聊 1」');
  assert.equal($('target').value,'群聊 1');
  assert.equal($('address').textContent,'ws://127.0.0.1:8765/');
  $('submit').click();
  await tick();
  assert.equal(calls.at(-1).type,'bind');
  assert.equal(calls.at(-1).target,'群聊 1');
  assert.equal(calls.at(-1).consent,true);
  assert.equal($('bound').hidden,false);
  assert.equal($('recipient').textContent,'群聊 1');
  assert.equal($('recipientEdit').hidden,false);
  $('recipientEdit').open=true;
  $('recipientEdit').ontoggle();
  $('newTarget').value=' 好友 A ';
  $('saveTarget').click();
  await tick();
  assert.equal(calls.at(-1).type,'setRecipient');
  assert.equal(calls.at(-1).expectedTarget,'群聊 1');
  assert.equal(calls.at(-1).target,'好友 A');
  assert.equal($('recipient').textContent,'好友 A');
  assert.equal($('recipientEdit').open,false);
});
test('DOM extension skips clipboard on unrelated pages and supports Ctrl+V after denial',async t=>{
  const blocked=await popup(t,'https://www.douyin.com.example/');
  assert.equal(blocked.$('new').hidden,true);
  assert.equal(blocked.$('open').hidden,false);
  const {w,$,calls}=await popup(t);
  w.navigator.clipboard.readText=async()=>{throw Error('denied');};
  $('paste').click();
  await tick();
  assert.match($('message').textContent,/Ctrl/);
  const event=new w.Event('paste');
  event.clipboardData={getData:()=> 'ws://127.0.0.1:8765 1234567890 群聊 1'};
  w.document.dispatchEvent(event);
  await tick();
  assert.equal(calls.at(-1).type,'preview');
  assert.equal($('preview').hidden,false);
});
test('Popup retries a temporarily busy clipboard without binding or duplicating the preview',async t=>{
  const {w,$,calls}=await popup(t);
  const read=w.navigator.clipboard.readText;
  let attempts=0;
  w.navigator.clipboard.readText=async()=>{
    if (++attempts===1) throw new w.DOMException('busy','NotReadableError');
    return read();
  };
  $('paste').click();
  $('paste').click();
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(attempts,2);
  assert.equal(calls.filter(c=>c.type==='preview').length,1);
  assert.equal(calls.some(c=>c.type==='bind'),false);
  assert.equal($('preview').hidden,false);
  assert.match($('events').textContent,/读取成功/);
  assert.doesNotMatch($('events').textContent,/群聊|127\.0\.0\.1|1234567890/);
});
test('A keyboard paste supersedes a delayed button read',async t=>{
  const {w,$,calls}=await popup(t);
  let finish;
  w.navigator.clipboard.readText=()=>new Promise(resolve=>{finish=resolve;});
  $('paste').click();
  const event=new w.Event('paste');
  event.clipboardData={getData:()=> 'ws://127.0.0.1:8765 1234567890'};
  w.document.dispatchEvent(event);
  finish('stale');
  await tick();
  assert.equal(calls.filter(c=>c.type==='preview').length,1);
  assert.equal(calls.at(-1).pair,event.clipboardData.getData());
  assert.equal($('preview').hidden,false);
});
