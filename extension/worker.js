// Ephemeral session. No cookie permissions, persistent token storage or page message API.
let active, session;
const effects = {density:3,size:1,speed:1};
const options = {density:[0,1,3,6],size:[0.65,1,1.5],speed:[0.65,1,1.6]};
let message = '';
const actions = new Set(['up','down','like','favorite','comment','share']);

function parsePair(pair) {
  const fields = /^(\S+)\s+(\d{10})(?:\s+(.+))?$/u.exec(pair.trim());
  if (!fields || pair.length > 1024 || /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(pair.trim())) {
    throw Error('请粘贴房主端复制的完整配对信息，不能用入房码。');
  }
  let url;
  try { url = new URL(fields[1]); } catch { throw Error('服务器地址格式有误。'); }
  const local = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search ||
      !(url.protocol === 'wss:' || (local && url.protocol === 'ws:'))) {
    throw Error('请使用 wss:// 服务器或本机 ws://127.0.0.1 地址。');
  }
  const target = fields[3]?.trim() || '';
  if ([...target].length > 60) throw Error('转发名称最多 60 个字。');
  return {url:url.href, code:fields[2], target};
}
function status() {
  const online = !!active?.online;
  const name = online ? (active.video ? '展示中' : '已连接') : (active ? '连接中' : '未连接');
  return {online, ...effects, status:name, message, bound:!!active, resume:!active && !!session?.token,
    server:session?.url || '',target:session?.target || '', room:session?.room || '',
    syncTarget:online && !!session?.syncTarget};
}
function recipientName(value) {
  if (typeof value !== 'string' || [...value].length > 60 ||
      /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('请检查转发名称，最多 60 个字。');
  return value.trim();
}
function badge(text) {
  chrome.action.setBadgeBackgroundColor({color:'#158361'});
  chrome.action.setBadgeText({text});
}
function unbind(reason, remember = false) {
  const prev = active;
  active = null;
  if (!remember || !session?.token) session = null;
  clearTimeout(prev?.timer);
  clearInterval(prev?.pulse);
  prev?.socket?.close();
  prev?.port.disconnect();
  message = reason;
  badge('');
}
function send(a, msg) {
  if (a === active && a.socket?.readyState === WebSocket.OPEN) a.socket.send(JSON.stringify(msg));
}
function report(a) {
  if (a.online) send(a,{type:'video',video:a.video,reason:a.reason});
}
function updateVideo(a, video, reason, hint) {
  if (video !== a.video && a.running) {
    a.port.postMessage({type:'cancel'});
    a.running = '';
  }
  if (a.online && (a.video !== video || a.reason !== reason)) message = hint;
  a.video = video;
  a.reason = reason;
  a.hint = hint;
  report(a);
}
function connect(a) {
  if (a !== active) return;
  const ws = a.socket = new WebSocket(session.url);
  const valid = () => a === active && a.socket === ws;
  a.timer = setTimeout(() => { if (valid()) ws.close(); }, 9000);
  ws.onopen = () => send(a, session.token ?
    {type:'resumeBridge',room:session.room,token:session.token} :
    {type:'pair',code:session.code,syncTarget:true,expectedTarget:session.expectedTarget,target:session.target});
  ws.onclose = () => {
    if (!valid()) return;
    clearTimeout(a.timer);
    clearInterval(a.pulse);
    a.online = false;
    a.port.postMessage({type:'cancel'});
    a.running = '';
    if (!session.token || ++a.retries > 3) {
      unbind('连接已断开，请检查服务器和配对码后重新绑定。', true);
      return;
    }
    message = '房间连接中断，正在重连…';
    badge('…');
    a.timer = setTimeout(() => connect(a), a.retries * 1500);
  };
  ws.onmessage = event => {
    if (!valid()) return;
    let cmd;
    try { cmd = JSON.parse(event.data); } catch { return; }
    a.lastRx = Date.now();
    if (cmd?.type === 'error' && cmd.fatal) {
      unbind(String(cmd.message || '配对已失效，请重新配对。'));
      return;
    }
    if (cmd?.type === 'error') {
      message = String(cmd.message || '房间未接受操作');
      return;
    }
    if (cmd?.type === 'welcome' && !a.online && cmd.id === 'bridge' && cmd.room && cmd.token) {
      clearTimeout(a.timer);
      const syncTarget = Object.hasOwn(cmd,'target');
      let target = session.target;
      if (syncTarget) {
        try { target = recipientName(cmd.target); }
        catch { return unbind('转发对象无效，请重新绑定。'); }
        if (!session.token && target !== session.target) return unbind('转发对象已变化，请重新核对后绑定。');
      }
      session = {url:session.url,target,token:cmd.token,room:cmd.room,syncTarget};
      a.online = true;
      a.retries = 0;
      badge('ON');
      message = a.hint;
      report(a);
      a.pulse = setInterval(() => {
        if (!valid()) return;
        if (Date.now() - a.lastRx > 30000) return ws.close();
        if (Date.now() - a.lastScan > 18000 && a.reason !== 'stale') {
          updateVideo(a,'','stale','页面未响应，请切回绑定页，必要时刷新并重新绑定。');
        }
        send(a,{type:'ping'});
      }, 10000);
      return;
    }
    if (!a.online || !cmd) return;
    if (cmd.type === 'recipient' && session.syncTarget) {
      try { session.target = recipientName(cmd.target); }
      catch { return unbind('转发对象无效，请重新绑定。'); }
      return;
    }
    if (cmd.type === 'cancel' && cmd.id === a.running) {
      a.port.postMessage({type:'cancel'});
      a.running = '';
    }
    if (cmd.type === 'emoji' && a.video && cmd.video === a.video) {
      a.port.postMessage({type:'emoji',emoji:cmd.emoji,...effects});
    }
    if (cmd.type !== 'execute' || typeof cmd.id !== 'string') return;
    const {id,action,video,text} = cmd;
    const reject = reason => send(a,{type:'result',id,ok:false,message:reason});
    if (!actions.has(action) || a.running || !a.video || video !== a.video || a.seen.has(id)) {
      return reject('视频已切换、操作重复或页面忙。');
    }
    if (action === 'share' && (!session.target || text !== session.target)) {
      return reject('转发对象与扩展中绑定的名称不符，请房主核对。');
    }
    if (action === 'comment' && (typeof text !== 'string' || !text.trim() || [...text].length > 200)) {
      return reject('评论内容无效。');
    }
    a.seen.add(id);
    if (a.seen.size > 512) a.seen.delete(a.seen.values().next().value);
    a.running = id;
    a.port.postMessage({type:'execute',id,action,video,text});
  };
}
async function bind({tabId, pair, target, resume, consent, server}) {
  if (active) throw Error('请先解除当前绑定。');
  if (resume && !session?.token) throw Error('配对已过期，请重新配对。');
  const details = resume ? session : parsePair(pair);
  if (consent !== true || server !== details.url) throw Error('请核对服务器后重新授权。');
  target = resume ? details.target : recipientName(target ?? details.target);
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !tab.url?.startsWith('https://www.douyin.com/')) {
    throw Error('请先切换到 www.douyin.com 的视频标签页。');
  }
  const [injection] = await chrome.scripting.executeScript({
    target:{tabId},files:['douyin.js','content.js'],world:'ISOLATED'
  });
  if (active || !injection?.documentId) throw Error('无法绑定标签页，请刷新页面。');
  const port = chrome.tabs.connect(tabId, {documentId:injection.documentId,name:'douyin-host'});
  session = {...details,target,expectedTarget:details.target};
  const a = active = {port,video:'',reason:'loading',lastScan:Date.now(),hint:'正在识别视频…',running:'',seen:new Set(),retries:0};
  message = '正在连接房间…';
  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError) void chrome.runtime.lastError;
    if (active === a) unbind('原页面已关闭或重载。请点击扩展重新绑定。', true);
  });
  port.onMessage.addListener(m => {
    if (a !== active) return;
    if (m.type === 'video') {
      a.lastScan = Date.now();
      updateVideo(a,m.video,m.reason || (m.video ? 'ready' : 'missing'),m.message);
    } else if (m.type === 'result' && a.running && m.id === a.running) {
      a.running = '';
      message = m.message;
      if (a.online) send(a,m);
    }
  });
  connect(a);
}
chrome.runtime.onMessage.addListener((msg,sender,reply) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  if (msg.type === 'preview') {
    try {
      const {url,target} = parsePair(msg.pair);
      reply({server:url,target});
    } catch (e) { reply({error:e.message}); }
    return;
  }
  if (msg.type === 'bind') {
    bind(msg).then(() => reply(status()), e => reply({...status(),error:e.message}));
    return true;
  }
  if (msg.type === 'setRecipient') {
    try {
      if (!active?.online || !session?.syncTarget || active.socket.readyState !== WebSocket.OPEN)
        throw Error('请检查连接或升级房间服务。');
      if (session.target !== msg.expectedTarget) throw Error('转发对象已变化，请重新核对。');
      send(active,{type:'setRecipient',expectedTarget:session.target,target:recipientName(msg.target)});
    } catch (e) { reply({...status(),error:e.message}); return; }
  }
  if (msg.type === 'stop') unbind('已解除绑定。新的配对码可在房主客户端生成。');
  if (msg.type === 'effect' && Object.hasOwn(options,msg.key) && options[msg.key].includes(msg.value)) {
    effects[msg.key] = msg.value;
  }
  reply(status());
});
