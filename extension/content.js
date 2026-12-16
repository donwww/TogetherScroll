(() => {
  if (globalThis.douyinListener || location.origin !== 'https://www.douyin.com') return;
  globalThis.douyinListener = true;
  const {inspectPlayer,perform} = globalThis.douyinDisplay;
  const hints = {
    ready:'已绑定当前视频。你可以随时解除绑定。',
    hidden:'抖音标签页已隐藏，请切回后继续。',
    missing:'未找到可见的短视频，请打开推荐流并放大播放器。',
    loading:'当前视频正在加载，请检查播放是否正常。',
    ambiguous:'多个播放器同时可见，请切回单个视频或关闭小窗。',
    source:'无法识别当前视频，请在抖音手动切换一条视频。',
    scan_error:'读取播放器失败，正在重试。若持续失败，请刷新网页并重新绑定。'
  };
  let bound;
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'douyin-host' || port.sender?.id !== chrome.runtime.id) return;
    if (bound) bound();
    let connected = true, reported, reason, pending, since, unstableSince, lastReport, operation, layer;
    const drops = new Set();
    function clearRain() {
      for (const drop of drops) drop.remove();
      drops.clear();
      layer?.remove();
      layer = null;
    }
    function rain({emoji,density,size,speed}) {
      if (!density || !reported || pending !== reported || document.hidden || typeof emoji !== 'string' ||
          emoji.length > 48 || !/\p{Extended_Pictographic}/u.test(emoji)) return;
      const container = document.fullscreenElement || document.body;
      if (layer?.parentElement !== container) {
        clearRain();
        layer = document.createElement('div');
        layer.setAttribute('aria-hidden','true');
        layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2147483646;user-select:none;contain:strict';
        container.append(layer);
      }
      for (let i=0; i<density && drops.size<60; i++) {
        const el = document.createElement('span');
        el.textContent = emoji;
        el.style.cssText = 'position:absolute;top:-80px;pointer-events:none;filter:drop-shadow(0 3px 6px #0004);line-height:1.2';
        el.style.fontSize = (size*(30+Math.random()*24))+'px';
        el.style.left = (6+Math.random()*70)+'%';
        layer.append(el);
        drops.add(el);
        const drift = (-30+Math.random()*60).toFixed();
        const animation = el.animate([
          {transform:'translateY(0) rotate(-12deg)'},
          {opacity:1,offset:.75},
          {transform:'translate('+drift+'px,calc(100vh + 100px)) rotate(15deg)', opacity:0}
        ],{duration:(2000+Math.random()*1500)/speed,delay:i*80,easing:'ease-in'});
        animation.onfinish = () => { drops.delete(el); el.remove(); };
      }
    }
    function scan() {
      if (!connected) return;
      let result;
      try { result = inspectPlayer(); }
      catch { result = {reason:'scan_error'}; }
      const now = performance.now();
      let key = result.key || '';
      if (key !== pending) {
        pending = key;
        since = now;
        unstableSince ??= now;
      }
      if (result.reason !== 'hidden' && now-since < (key ? 180 : 650)) {
        // A continually changing DOM must not leave the old video enabled forever.
        if (now-unstableSince < 1200) return;
        key = '';
        result = {reason:'ambiguous'};
      } else unstableSince = undefined;
      // Repeat stable reports so a lost update cannot leave the room waiting.
      // Heartbeats must not interrupt an interaction or cancel the emoji animation.
      if (reported === key && reason === result.reason && now-lastReport < 5000) return;
      try {
        port.postMessage({type:'video',video:key,reason:result.reason,message:hints[result.reason]});
      } catch { return; } // Retry on the next scan unless onDisconnect has fired.
      if (reported !== key) {
        operation = null;
        clearRain();
      }
      reported = key;
      reason = result.reason;
      lastReport = now;
    }
    const timer = setInterval(scan,200);
    const events = ['visibilitychange','fullscreenchange','playing','loadedmetadata','emptied'];
    function cleanup() {
      if (!connected) return;
      connected = false;
      bound = operation = null;
      clearInterval(timer);
      clearRain();
      for (const event of events) document.removeEventListener(event,scan,true);
      window.removeEventListener('pagehide',cleanup);
      port.disconnect();
    }
    bound = cleanup;
    port.onDisconnect.addListener(cleanup);
    for (const event of events) document.addEventListener(event,scan,true);
    window.addEventListener('pagehide',cleanup);
    port.onMessage.addListener(async cmd => {
      if (!connected) return;
      if (cmd.type === 'cancel') { operation = null; return; }
      if (cmd.type === 'emoji') { rain(cmd); return; }
      if (cmd.type !== 'execute') return;
      operation = cmd;
      let ok = false, message;
      try {
        message = await perform(cmd, () => operation === cmd && reported === cmd.video && pending === reported);
        ok = true;
      } catch (e) {
        message = /[\u4e00-\u9fff]/.test(e.message) ? e.message : '网页操作未确认，请房主核对。';
      }
      if (!connected || operation !== cmd) return;
      operation = null;
      port.postMessage({type:'result',id:cmd.id,ok,message});
    });
    scan();
  });
})();
