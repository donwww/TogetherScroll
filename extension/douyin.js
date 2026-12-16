// This file runs in an isolated world. No selectors, code, URLs or keys are accepted from the network.
(() => {
  if (globalThis.douyinDisplay) return;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const error = reason => { throw Error(reason); };
  const visible = el => {
    if (!el?.isConnected || el.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 &&
      r.top < innerHeight && r.left < innerWidth && style.visibility !== 'hidden' &&
      style.display !== 'none' && style.opacity !== '0';
  };
  const all = (root,selector) => [...root.querySelectorAll(selector)].filter(visible);
  const feed = '[data-e2e="feed-active-video"],[data-e2e="video-detail"],[data-e2e="feed-video"]';
  const livePanel = '[data-e2e="live-player"],[data-e2e*="live-preview"],[data-e2e*="live-card"],[data-e2e*="live-popup"],[data-e2e*="live-recommend"],[data-e2e*="live-room"],[aria-label*="直播预览"],[aria-label*="直播推荐"]';
  // A small secondary live preview can itself be marked as a dialog and include
  // a playing video, navigation, a chat editor and its own set of social buttons.
  function liveSide(el) {
    if (!el) return false;
    if (el.closest(livePanel)) return true;
    for (let panel=el; panel && panel !== document.body; panel=panel.parentElement) {
      if (panel.matches('[data-e2e="feed-active-video"],[data-e2e="feed-item"]')) break;
      const r=panel.getBoundingClientRect();
      if (r.left < innerWidth*.48 || r.width > innerWidth*.48 || r.width < 100 || r.height < 60) continue;
      if (panel.matches('[aria-modal="true"]') || panel.querySelector('[data-e2e="feed-active-video"]')) continue;
      if (panel.querySelector(livePanel+',a[href^="https://live.douyin.com/"],a[href^="//live.douyin.com/"]') ||
          (panel.querySelector('video') && /直播中|正在直播|进入直播间|直播推荐|看直播/.test(panel.innerText || '')) ||
          (panel.matches('aside,[role="dialog"],[class*="live" i]') && panel.querySelector('video') &&
           panel.querySelector('a[href*="/live/"]'))) return true;
    }
    return false;
  }
  function one(root,selector,match=()=>true) {
    const matches = all(root,selector).filter(el=>!liveSide(el) && match(el));
    // Some controls have both an accessible label and a nested data-e2e icon.
    const tops = matches.filter(el => !matches.some(other => other !== el && other.contains(el)));
    if (tops.length > 1) error('页面有多个相似控件，请房主手动操作。');
    return tops[0];
  }
  function hit(el) {
    if (!visible(el) || liveSide(el) || el.matches(':disabled,[aria-disabled="true"]') ||
        getComputedStyle(el).pointerEvents === 'none') error('未找到可用的页面按钮。');
    const r = el.getBoundingClientRect();
    const icon = el.querySelector?.('svg')?.getBoundingClientRect();
    const points = [[r.left+r.width/2,r.top+r.height/2]];
    if (icon?.width && icon.height) points.unshift([icon.left+icon.width/2,icon.top+icon.height/2]);
    let live=false;
    for (const [x,y] of points) {
      const front=document.elementFromPoint(x,y);
      if (front && el.contains(front) && !liveSide(front)) return front;
      if (liveSide(front)) live=true;
    }
    if (live) error('直播小窗挡住了按钮，请房主收起小窗。');
    error('按钮被遮挡，请房主先关闭弹窗。');
  }
  function click(el) {
    const front=hit(el);
    if (front.closest('a[href]') && !el.matches('a[href]')) error('按钮包含其他链接，已停止操作。');
    if (typeof front.click==='function') front.click();
    else front.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}));
  }
  const objectKeys = new WeakMap();
  function inspectPlayer() {
    if (location.origin !== 'https://www.douyin.com' || document.hidden) return {reason:'hidden'};
    const current = [];
    for (const video of all(document,'video')) {
      if (liveSide(video) ||
          video.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true}) === false) continue;
      const r = video.getBoundingClientRect();
      const left = Math.max(0,r.left), top = Math.max(0,r.top);
      const width = Math.min(innerWidth,r.right)-left, height = Math.min(innerHeight,r.bottom)-top;
      if (height < Math.min(180,innerHeight*.55) || width < Math.min(130,innerWidth*.4)) continue;
      current.push({video,left,top,width,height,area:width*height,
        active:!!video.closest('[data-e2e="feed-active-video"]'),
        playing:video.readyState >= 2 && video.paused === false && !video.ended});
    }
    if (!current.length) return {reason:'missing'};
    // Do not fall through to a preloaded neighbour while the active video is loading.
    const active = current.filter(v => v.active);
    const pool = active.length ? active : current;
    let candidate = pool[0];
    if (pool.length > 1) {
      // Two equal-sized players can be stacked while buffering. Require one
      // playing video and either overlapping previews or much smaller neighbours.
      const playing = pool.filter(v => v.playing);
      if (playing.length !== 1) return {reason:'ambiguous'};
      candidate = playing[0];
      const {left,top,width,height,area} = candidate;
      for (const other of pool) {
        if (candidate === other || area >= other.area*2) continue;
        const overlapWidth = Math.min(left+width,other.left+other.width)-Math.max(left,other.left);
        const overlapHeight = Math.min(top+height,other.top+other.height)-Math.max(top,other.top);
        if (Math.max(0,overlapWidth)*Math.max(0,overlapHeight) < .85*Math.max(area,other.area))
          return {reason:'ambiguous'};
      }
    }
    const {video} = candidate;
    if (video.readyState < 1 || video.error) return {reason:'loading'};
    const root = video.closest(feed) || document;
    const uid = video.closest('[data-aweme-id],[data-item-id]')?.dataset;
    const numeric = [uid?.awemeId,uid?.itemId,root.dataset?.awemeId,root.dataset?.itemId]
      .find(id => /^\d{8,24}$/.test(id));
    const source = video.currentSrc || video.src || '';
    // A media URL can contain signed parameters. Only a local change marker leaves this page.
    let key = numeric;
    if (!key && source) {
      let a = 2166136261, b = 5381;
      for (const c of source) {
        a = Math.imul(a ^ c.charCodeAt(0),16777619);
        b = Math.imul(b,33) ^ c.charCodeAt(0);
      }
      key = 'v' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
    }
    // A MediaSourceHandle or stream can play with currentSrc and src both empty.
    // Use object identity rather than the DOM element, which the feed may reuse.
    if (!key && video.srcObject) {
      if (!objectKeys.has(video.srcObject)) objectKeys.set(video.srcObject,'m'+crypto.randomUUID());
      key = objectKeys.get(video.srcObject);
    }
    return key ? {reason:'ready',key,root,video,multiple:current.length > 1} : {reason:'source'};
  }
  function player() {
    const result = inspectPlayer();
    return result.key ? result : null;
  }
  const controls = {
    up:'[data-e2e="feed-switch-prev"],[data-e2e="video-switch-prev-arrow"],[data-e2e="video-switch-prev"],[aria-label="上一个视频"],[aria-label="上一条"],[title="上一个视频"]',
    down:'[data-e2e="feed-switch-next"],[data-e2e="video-switch-next-arrow"],[data-e2e="video-switch-next"],[aria-label="下一个视频"],[aria-label="下一条"],[title="下一个视频"]',
    like:'[data-e2e="video-player-digg"],[data-e2e="video-like"],[aria-label="点赞"],[aria-label="取消点赞"]',
    favorite:'[data-e2e="video-player-collect"],[data-e2e="video-collect"],[aria-label="收藏"],[aria-label="取消收藏"]',
    comment:'[data-e2e="feed-comment-icon"],[data-e2e="video-player-comment"],[data-e2e="video-comment"],[aria-label="评论"]',
    share:'[data-e2e="video-player-share"],[data-e2e="video-share"],[aria-label="分享"]'
  };
  function button(p,action) {
    const sel = controls[action];
    const belongs = el => {
      const owner = el.closest(feed);
      return (!owner || owner===p.root) && !el.closest('[data-e2e="comment-item"],[data-e2e="comment-list"],[data-e2e="video-share-container"]');
    };
    const local = one(p.root,sel,belongs);
    if (local || p.root === document) return local;
    return one(document,sel,belongs);
  }
  function selected(el,action) {
    if (!el) return null;
    const attr = key => el.getAttribute(key);
    const flag = attr('data-e2e-state');
    if (flag) {
      const states = action === 'like' ? ['digged','digg','liked','like'] : ['collect','collected','favorite'];
      if (states.some(s=>flag==='video-player-no-'+s)) return false;
      if (states.some(s=>flag==='video-player-'+s)) return true;
    }
    const label = [attr('aria-label'),attr('title'),el.innerText].filter(Boolean).join(' ');
    const word = action === 'like' ? '点赞' : '收藏';
    if (label.includes('取消'+word) || label.includes('已'+word)) return true;
    const state = attr('aria-pressed') ?? attr('aria-checked') ?? attr('data-active');
    if (state === 'true' || state === '1') return true;
    if (state === 'false' || state === '0') return false;
    if (attr('aria-label') === word || attr('title') === word) return false;
    return null;
  }
  const toast = () => all(document,'[role="status"],[role="alert"],[class*="toast"],[class*="Toast"]')
    .map(el => el.innerText?.trim() || '').filter(Boolean);
  const dialog = '[data-e2e="share-panel"],[data-e2e="share-popover"],[data-e2e="share-dialog"],[role="dialog"]';
  function recipient(panel,text) {
    // Recommendation feed: the action is a div labelled 分享, adjacent to
    // an avatar and a name/metadata column. Never match badges or descriptions.
    const quick = all(panel,'[data-userid]').filter(el=>!liveSide(el) && !el.children.length &&
      /^(分享|发送|已分享|已发送)$/.test(el.innerText?.trim()));
    if (quick.length) {
      const matches = quick.filter(el=>{
        const row=el.parentElement, info=el.previousElementSibling;
        if (!info || !row?.querySelector('img') || row.querySelectorAll('[data-userid]').length!==1) return false;
        const name=info.firstElementChild?.firstElementChild || info.firstElementChild;
        return name && (name.title || name.innerText || '').trim()===text;
      });
      return matches.length===1 && /^(分享|发送)$/.test(matches[0].innerText.trim()) ? matches[0] : null;
    }
    const rows = all(panel,'[data-e2e="share-user-item"],[data-e2e="share-friend-item"],[role="listitem"],li');
    const hits = new Set();
    for (const row of rows) {
      const names = all(row,'[data-e2e="user-name"],[data-e2e="share-user-name"],[data-e2e="share-friend-name"],[data-e2e="share-group-name"]');
      if (names.length === 1 && (names[0].title || names[0].innerText)?.trim() === text) hits.add(row);
    }
    if (hits.size !== 1) return null;
    const [row] = hits;
    const send = all(row,'button,[role="button"],[data-e2e="share-send"]')
      .filter(el => /^(发送|分享)$/.test(el.innerText?.trim()));
    return send.length === 1 ? send[0] : null;
  }
  const commentArea = '.comment-input-container,[data-e2e="comment-input"]';
  const commentInput = ':is('+commentArea+') :is([contenteditable="true"],textarea),[data-e2e="comment-input"][contenteditable="true"],textarea[data-e2e="comment-input"]';
  function sendButton(box,lookup) {
    const area=box.closest(commentArea);
    const send=lookup('[data-e2e="comment-publish"],[data-e2e="comment-send"]');
    if (send) return send;
    if (!area) return null;
    const labeled=one(area,'button,[role="button"],[aria-label="发送"],[aria-label="发布"]',
      el=>/^(发送|发布|发表评论)$/.test((el.getAttribute('aria-label')||el.innerText||'').trim()));
    if (labeled) return labeled;
    // The feed's submit arrow is hidden until Draft.js contains text.
    // Require its two identifying paths, never the index of a toolbar icon.
    return one(area,'.commentInput-right-ct span',el=>{
      const svg=el.querySelector('svg[viewBox="0 0 36 36"]');
      return !!svg?.querySelector('path[d^="M17.5 30C"]') && !!svg.querySelector('path[d^="M12.34 16.117"]');
    });
  }
  const valueOf = el => (el.value ?? el.innerText ?? '').trim();
  async function write(el,text) {
    const placeholder=el.closest(commentArea)?.querySelector('.public-DraftEditorPlaceholder-root')?.innerText;
    if (valueOf(el) || el.closest('[data-e2e="comment-item"]') ||
        /回复/.test([placeholder,el.placeholder,el.dataset.placeholder,el.getAttribute('aria-label')].join(' '))) {
      error('有未发送的草稿或正在回复他人，请先处理。');
    }
    el.focus({preventScroll:true});
    if (document.activeElement !== el) error('无法聚焦评论输入框。');
    if (el instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,text);
      el.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}));
    } else {
      if (!el.isContentEditable) error('页面编辑器不支持自动输入，请房主手动评论。');
      // Let Draft.js build its own editor state. This data object contains only
      // the approved text and never reads or modifies the system clipboard.
      if (el.matches('.public-DraftEditor-content') && typeof DataTransfer==='function' &&
          typeof ClipboardEvent==='function') {
        const data=new DataTransfer();
        data.setData('text/plain',text);
        const unhandled=el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
        if (!unhandled || valueOf(el)) return;
      }
      if (!document.execCommand('insertText',false,text)) error('页面编辑器不支持自动输入，请房主手动评论。');
    }
  }
  async function perform(cmd,alive) {
    const {action,text,video} = cmd;
    const p = player();
    const guard = () => {
      const now = player();
      if (!alive() || !p || p.key !== video || now?.key !== video || p.video !== now.video || p.root !== now.root) {
        error('操作已取消或视频发生变化。');
      }
      if (action !== 'up' && action !== 'down' && now.multiple && now.root === document)
        error('多个播放器无法区分互动按钮，请房主切到单个视频。');
      if (all(document,'[data-e2e="login-modal"],[data-e2e="login-mask"],[aria-modal="true"][aria-label*="登录"]').length)
        error('请房主先登录抖音。');
    };
    const waitFor = async (test,why,ms=2000) => {
      const until = Date.now()+ms;
      do {
        guard();
        const found = test();
        if (found) return found;
        await sleep(110);
      } while (Date.now() < until);
      error(why);
    };
    guard();
    const focus=document.activeElement;
    if (focus?.matches('input,textarea,[contenteditable="true"],[role="textbox"]') &&
        !(action==='comment' && focus.matches(commentInput) && !valueOf(focus)))
      error('房主正在输入文字，请稍后操作。');
    if (action === 'up' || action === 'down') {
      if (all(document,'[role="dialog"],[aria-modal="true"]').some(el => !el.contains(p.video) && !liveSide(el)))
        error('请关闭对话框后再切换。');
      const arrow = button(p,action);
      const rect=arrow?.getBoundingClientRect();
      if (arrow && !liveSide(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))) click(arrow);
      else {
        const key = action === 'up' ? 'ArrowUp' : 'ArrowDown';
        const code = action === 'up' ? 38 : 40;
        p.video.dispatchEvent(new KeyboardEvent('keydown',{
          key,code:key,keyCode:code,which:code,bubbles:true,cancelable:true,composed:true
        }));
      }
      // Acknowledges dispatch only. The room keeps the switch lock until a new video is reported.
      return '已请求切换，等待视频更新。';
    }
    if (action === 'like' || action === 'favorite') {
      const el = button(p,action), state = selected(el,action);
      const label = action === 'like' ? '点赞' : '收藏';
      if (!el) error('未找到'+label+'按钮，请退出清屏模式。');
      if (state == null) error('无法识别'+label+'状态，请房主手动操作。');
      if (!state) {
        click(el);
        await waitFor(() => selected(button(p,action),action),label+'结果未确认，请房主核对。');
      }
      return '已'+label;
    }
    const old = new Set(toast());
    const confirm = async (word,pattern,verified=()=>false) => {
      await waitFor(() => verified() || toast().some(msg => !old.has(msg) && pattern.test(msg)),
        word+'结果不明，可能已发出，请房主核对，勿重复发送。',3000);
      return word+'成功';
    };
    if (action === 'comment') {
      const commentControl = selector => {
        const el = one(document,selector);
        const owner = el?.closest(feed);
        if (owner && owner !== p.root) error('评论区与当前视频不匹配，请房主检查。');
        return el;
      };
      const folded='.comment-input-inner-container';
      if (!commentControl(commentInput) && !commentControl(folded)) {
        const open=button(p,'comment');
        if (!open) error('未找到评论入口，请检查该视频是否允许评论。');
        click(open);
      }
      const editor=await waitFor(()=>commentControl(commentInput) || commentControl(folded),'评论区未打开。',3000);
      if (!editor.matches(commentInput)) {
        const prompt=one(editor,'span',el=>/^(留下你的精彩评论吧|说点什么.*|发条评论.*|写下你的评论.*)$/.test(el.innerText?.trim()));
        if (!prompt || editor.closest('[data-e2e="comment-item"]')) error('评论框存在草稿或正在回复，请房主检查。');
        click(prompt);
      }
      const box = await waitFor(() => commentControl(commentInput),'未找到评论输入框。');
      guard();
      await write(box,text);
      try {
        await sleep(200);
        guard();
        if (commentControl(commentInput) !== box || valueOf(box) !== text || document.activeElement !== box) {
          error('输入内容与投票不符，请房主核对草稿。');
        }
        const send = await waitFor(()=>sendButton(box,commentControl),'未找到评论发布按钮，已保留草稿，请房主核对。',1000);
        guard();
        if (commentControl(commentInput)!==box || valueOf(box)!==text || document.activeElement!==box ||
            sendButton(box,commentControl)!==send) error('评论框或内容已改变，已停止发布。');
        const entries=()=>all(document,'[data-e2e="comment-list"] [data-e2e="comment-item"]');
        const previous=new Set(entries());
        click(send);
        return await confirm('评论',/评论成功|评论发布成功|评论已发送|评论已发布/,()=>
          (!box.isConnected || !valueOf(box)) && entries().some(row=>!previous.has(row) &&
            [...row.querySelectorAll('span,[data-e2e="comment-content"]')].some(el=>el.innerText?.trim()===text)));
      } finally {
        if (document.activeElement === box && !valueOf(box)) box.blur();
      }
    }
    if (action === 'share') {
      if (!text) error('尚未设置转发对象。');
      const panels = () => {
        // The same share surface can have a dialog wrapper and a nested share-panel.
        const native = all(p.root,'[data-e2e="video-share-container"] > *').filter(el=>!liveSide(el));
        if (native.length) return native;
        const visiblePanels = all(document,dialog).filter(el => !el.contains(p.video) && !liveSide(el));
        return visiblePanels.filter(el => !visiblePanels.some(outer => outer !== el && outer.contains(el)));
      };
      const share=button(p,'share');
      if (!share) error('未找到当前视频的分享入口。');
      const nativeOpen=()=>p.root.querySelector?.('[data-e2e="video-share-container"] > *');
      if (panels().length && !nativeOpen()) error('请先关闭已有弹窗。');
      if (!nativeOpen() && share.tagName==='BUTTON') click(share);
      else if (!nativeOpen()) {
        const front=hit(share);
        const rect=front.getBoundingClientRect();
        const args={bubbles:true,view:window,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2};
        if (typeof PointerEvent!=='undefined') front.dispatchEvent(new PointerEvent('pointerover',args));
        front.dispatchEvent(new MouseEvent('mouseover',args));
        share.dispatchEvent(new MouseEvent('mouseenter',{...args,bubbles:false}));
      }
      const find = () => {
        const list = panels();
        return list.length === 1 && recipient(list[0],text);
      };
      await waitFor(find,'未找到唯一匹配的好友和分享按钮，请检查好友全名及分享列表。',3500);
      await sleep(300);
      guard();
      const send = find();
      if (!send) error('转发对象已变化或有重名，未转发。');
      click(send);
      return confirm('转发',/转发成功|分享成功|发送成功|已分享/,()=>visible(send) && /^(已分享|已发送)$/.test(send.innerText?.trim()));
    }
    error('不支持此操作。');
  }
  globalThis.douyinDisplay = {player,inspectPlayer,perform};
})();
