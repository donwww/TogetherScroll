const $ = id => document.getElementById(id);
const ask = data => chrome.runtime.sendMessage(data);
const effects = ['density','size','speed'];
let state, tab, ready = false, sending = false, failure = '', preview = null;
let revision = 0;
const recent = [];
function note(event) {
  recent.push(new Date().toTimeString().slice(0,8)+'  '+event);
  if (recent.length > 16) recent.shift();
  $('events').textContent = recent.join('\n');
  $('diagnostics').hidden = false;
}
function setPreview(next) {
  preview = next;
  $('target').value = next?.target || '';
  $('share').open = false;
  $('share').hidden = !!next?.resume && !next.target;
  $('target').readOnly = !!next?.resume;
  $('target').oninput();
  $('address').textContent = next?.server || '';
}
$('target').oninput = () => {
  const target = $('target').value.trim();
  $('summary').textContent = target ? '转发给「'+target+'」' : '设置转发对象（可选）';
};
function draw(next = state) {
  if (state && next.status !== state.status) note('展示端 · '+next.status);
  if (next.bound || (preview?.resume && !next.resume)) setPreview(null);
  else if (next.resume && !preview) setPreview({server:next.server,target:next.target,resume:true});
  state = next;
  $('status').textContent = state.status;
  $('status').classList.toggle('online', state.online);
  const wrongTab = !state.bound && !ready;
  const hint = wrongTab ? '请在抖音网页版播放短视频，然后再点一次扩展图标。' :
    !state.bound && !preview ? '先在桌面端创建房间，复制配对信息后在这里粘贴。' : '';
  const message = failure || (wrongTab ? hint : preview ? '' : state.message || hint);
  $('message').textContent = message;
  $('message').hidden = !message;
  $('open').hidden = !wrongTab;
  $('new').hidden = wrongTab || state.bound || !!preview;
  $('preview').hidden = wrongTab || state.bound || !preview;
  $('reset').hidden = state.resume;
  $('submit').textContent = state.resume ? '同意并重新绑定当前页' : '同意并绑定当前页';
  $('bound').hidden = !state.bound;
  $('stop').hidden = !state.bound && !state.resume;
  $('stop').textContent = state.bound ? '解除绑定' : '清除配对，换一个房间';
  $('room').textContent = state.room || '正在配对';
  $('recipient').textContent = state.target || '未启用';
  $('recipientEdit').hidden = !state.syncTarget;
  $('legacyTarget').hidden = !state.online || !!state.syncTarget;
  if (!state.syncTarget) $('recipientEdit').open = false;
  if (!$('recipientEdit').open) $('newTarget').value = state.target || '';
  for (const key of effects) if (document.activeElement !== $(key)) $(key).value = state[key];
}
async function readPair(raw) {
  if (!ready || !state || state.bound || state.resume || sending) return;
  const seq = ++revision;
  const pair = raw.trim();
  let details;
  try { details = await ask({type:'preview',pair}); }
  catch { details = {error:'扩展未响应，请重新打开扩展后再试。'}; }
  if (seq !== revision || state.bound || state.resume) return;
  failure = details.error || '';
  note(failure ? '配对信息校验失败' : '配对信息已校验');
  setPreview(failure ? null : {...details,pair,resume:false});
  draw();
}
$('paste').onclick = async () => {
  if (!ready || sending || state.bound || state.resume || $('paste').disabled) return;
  const seq = ++revision;
  $('paste').disabled = true;
  note('点击粘贴');
  try {
    // Clipboard synchronization and popup focus can briefly lag behind a click.
    for (const delay of [0,80,180]) {
      if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
      if (seq !== revision || state.bound || state.resume) return;
      let raw;
      try { raw = await navigator.clipboard.readText(); }
      catch (e) {
        if (seq !== revision) return;
        note(e.name === 'NotAllowedError' ? '读取权限或焦点受限' : '剪贴板暂不可读');
        failure = '无法读取剪贴板，请确认已启用新版扩展的剪贴板权限，或按 Ctrl + V。';
        if (!['NotAllowedError','NotReadableError','AbortError'].includes(e.name)) break;
        continue;
      }
      if (seq !== revision) return;
      if (raw?.trim()) { note('读取成功'); return await readPair(raw); }
      note('剪贴板没有文本');
      failure = '剪贴板为空，请在桌面端重新复制配对信息，或按 Ctrl + V。';
    }
    if (seq === revision) draw();
  } finally {
    $('paste').disabled = false;
  }
};
document.addEventListener('paste',event => {
  if (!event.clipboardData || !ready) return;
  const raw = event.clipboardData.getData('text/plain');
  if (event.target === $('newTarget') || (event.target === $('target') && !/^wss?:\/\//i.test(raw.trim()))) return;
  event.preventDefault();
  note('手动粘贴');
  readPair(raw);
});
$('reset').onclick = () => {
  revision++;
  failure = '';
  setPreview(null);
  draw();
};
async function run(message) {
  if (sending) return;
  revision++;
  sending = $('submit').disabled = $('stop').disabled = $('reset').disabled = true;
  try {
    const reply = await ask(message);
    failure = reply.error || '';
    if (message.type === 'bind') note(failure ? '绑定失败' : '已发起绑定');
    if (!failure) setPreview(null);
    draw(reply);
  } catch {
    failure = '连接失败，请重新打开扩展。';
    draw();
  } finally {
    sending = $('submit').disabled = $('stop').disabled = $('reset').disabled = false;
  }
}
$('submit').onclick = () => {
  if (!ready || !preview || state.bound) return;
  run({type:'bind', tabId:tab.id, consent:true, resume:preview.resume, server:preview.server,
    pair:preview.pair, target:$('target').value.trim()});
};
$('stop').onclick = () => run({type:'stop'});
let editingTarget = '';
$('recipientEdit').ontoggle = () => {
  if ($('recipientEdit').open) editingTarget = $('newTarget').value = state.target || '';
};
$('saveTarget').onclick = async () => {
  if (sending || !state.syncTarget) return;
  await run({type:'setRecipient',expectedTarget:editingTarget,target:$('newTarget').value.trim()});
  if (!failure) $('recipientEdit').open = false;
};
for (const key of effects) {
  $(key).onchange = () => ask({type:'effect',key,value:Number($(key).value)});
}
Promise.all([chrome.tabs.query({active:true,currentWindow:true}),ask({type:'status'})]).then(([tabs,initial]) => {
  tab = tabs[0];
  ready = !!tab?.url?.startsWith('https://www.douyin.com/');
  draw(initial);
  setInterval(async () => {
    if (sending) return;
    const seq = revision;
    const next = await ask({type:'status'});
    if (!sending && seq === revision) draw(next);
  },800);
});
