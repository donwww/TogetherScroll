'use strict';

const http = require('node:http');
const { randomBytes, randomInt } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const actions = ['like', 'favorite', 'share', 'comment'];
const directions = ['up', 'down'];
const videoIssues = new Set(['hidden','missing','loading','ambiguous','source','scan_error','stale']);
const modes = ['auto', 'confirm', 'off'];
const segmenter = new Intl.Segmenter('zh', {granularity: 'grapheme'});
const token = () => randomBytes(32).toString('base64url');
const id = () => randomBytes(12).toString('hex');
const digits = n => randomInt(10 ** (n - 1), 10 ** n).toString();
const count = (iterable, value) => [...iterable].filter(x => x === value).length;
const maxMembers = 20;

class UserError extends Error {}
function check(condition, message = '请求格式不正确') {
  if (!condition) throw new UserError(message);
}
function checkSwitchVotes(value) {
  check(Number.isInteger(value) && value >= 0 && value <= maxMembers,
    '切换票数须为 1 至 20 的整数，或选用在线过半');
}
function text(input, max, allowEmpty = false) {
  check(typeof input === 'string' && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(input), '含无效字符');
  const value = input.trim();
  check(allowEmpty || value.length > 0, '内容不能为空');
  check([...value].length <= max, '最多允许 ' + max + ' 个字符');
  return value;
}
function send(socket, data) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 256 * 1024) return socket.terminate();
  socket.send(JSON.stringify(data));
}
function fail(socket, message, fatal = false) {
  send(socket, {type: 'error', message, fatal});
  if (fatal) socket.close(4001, 'Session ended');
}

// Session credentials only travel in private welcome messages. The room's
// public state is built from an allowlist and never includes a session token.
class Room {
  constructor(service, code, target, switchVotes = 0) {
    checkSwitchVotes(switchVotes);
    this.switchVotes = switchVotes;
    this.service = service;
    this.code = code;
    this.members = new Map();
    this.bridge = null;
    this.videoReason = '';
    this.video = '';
    this.round = 0;
    this.direct = true;
    this.defaultDirect = true;
    this.paused = false;
    this.locked = false;
    this.target = target;
    this.modes = Object.fromEntries(actions.map(a => [a, 'auto']));
    this.votes = new Map();
    this.ratings = new Map();
    this.proposals = new Map();
    this.commentRevision = id();
    this.busy = null;
    this.pairCode = '';
    this.newCode();
  }
  get online() { return [...this.members.values()].filter(m => m.socket); }
  get need() { return Math.floor(this.online.length / 2) + 1; }

  newCode() {
    this.service.codes.delete(this.pairCode);
    do { this.pairCode = digits(10); } while (this.service.codes.has(this.pairCode));
    this.service.codes.set(this.pairCode, this);
    this.expires = Date.now() + this.service.pairMs;
  }
  add(socket, input, credential) {
    const previous = credential ? [...this.members.values()].find(m => m.token === credential) : null;
    if (credential) check(previous && previous !== this.host && !previous.socket, '成员身份已失效或已在线');
    check(!this.locked || previous, '房间已锁定');
    const name = text(input, 20);
    check(![...this.members.values()].some(m => m !== previous && m.name === name), '该昵称已被使用，请换个昵称');
    check(!this.host || this.host.socket, '房主暂时离线');
    const member = previous || {id:id(), name, token:token(), direct:this.defaultDirect};
    this.host ??= member;
    this.connect(socket, member, name);
  }
  connect(socket, member, name = member.name) {
    const bridge = member === this.bridge;
    if (!bridge && !member.socket) {
      check(this.online.length + (!this.host.socket && member !== this.host ? 1 : 0) < maxMembers, '房间已满');
      member.name = name;
      // Bound the number of resumable identities without ever evicting the host.
      if (!this.members.has(member.id) && this.members.size >= 200) {
        const old = [...this.members.values()].find(m => !m.socket && m !== this.host);
        this.members.delete(old.id);
      }
      this.members.set(member.id, member);
    }
    if (member.socket) {
      fail(member.socket, '该会话已在其他连接恢复', true);
      if (bridge || member === this.host) this.reset(bridge ? '' : this.video);
    }
    if (bridge) this.videoReason = '';
    member.socket = socket;
    for (const p of this.proposals.values()) {
      if (p.status === 'pending' && p.votes.size < this.need) p.status = 'voting';
    }
    socket.session = {room:this, member};
    send(socket, {type:'welcome', room:this.code, token:member.token, id:member.id,
      ...(bridge && member.syncTarget ? {target:this.target} : {})});
    this.sync();
  }
  pair(socket, msg) {
    check(this.expires > Date.now() && this.host.socket && !this.bridge, '配对码已失效');
    const syncTarget = msg.syncTarget === true;
    if (syncTarget) {
      // Only accept the popup's explicit selection against the copied snapshot.
      // A stale clipboard must never overwrite a change made in the desktop.
      check(msg.expectedTarget === this.target, '转发对象已更改，请重新复制配对信息。');
      this.target = text(msg.target, 60, true);
    }
    this.service.codes.delete(this.pairCode);
    this.pairCode = '';
    this.bridge = {id:'bridge', token:token(), syncTarget};
    this.connect(socket, this.bridge);
  }
  leave(member) {
    // Keep the identity resumable across disconnects. A new socket may have
    // taken over this session before the previous socket's close event.
    member.socket = null;
    if (member === this.bridge) this.reset('');
    else if (member === this.host) {
      this.absentSince = Date.now();
      this.reset(this.video);
    } else {
      this.votes.delete(member.id);
      for (const [key, p] of this.proposals) {
        p.votes.delete(member.id);
        if (p.status === 'pending' && p.votes.size < this.need) p.status = 'voting';
        if (p.status === 'voting' && !p.votes.size) this.proposals.delete(key);
      }
    }
    this.sync();
  }
  end() {
    this.service.rooms.delete(this.code);
    this.service.onEnd?.(this.code);
    this.service.codes.delete(this.pairCode);
    this.reset('');
    for (const m of [...this.members.values(), this.bridge]) {
      if (m?.socket) fail(m.socket, '房间已解散', true);
    }
  }
  notify(message) {
    for (const {socket} of this.online) send(socket, {type:'notice', message});
  }
  sync() {
    const members = [...this.members.values()].map(m => ({
      id:m.id, name:m.name, online:!!m.socket, direct:m.direct
    }));
    const ratings = this.ratings.get(this.video) || new Map();
    const state = {
      type:'state', room:this.code, host:this.host.id,
      paused:this.paused || !this.host.socket, locked:this.locked,
      direct:this.direct, defaultDirect:this.defaultDirect,
      paired:!!this.bridge?.socket, target:this.target, video:this.video,
      videoReason:this.bridge?.socket ? this.videoReason : '',
      round:this.round, commentRevision:this.commentRevision, busy:!!this.busy, members, modes:this.modes,
      up:count(this.votes.values(),'up'), down:count(this.votes.values(),'down'),
      need:this.need, switchVotes:this.switchVotes,
      good:count(ratings.values(),'good'), bad:count(ratings.values(),'bad')
    };
    for (const m of this.online) {
      send(m.socket, {...state, me:m.id, myVote:this.votes.get(m.id) || '',
        ...(m === this.host ? {syncTarget: !this.bridge || this.bridge.syncTarget} : {}),
        myRating:ratings.get(m.id) || '',
        pairCode:m === this.host && this.expires > Date.now() ? this.pairCode : '',
        proposals:[...this.proposals.values()].map(p => ({
          action:p.action, text:p.text, count:p.votes.size, mine:p.votes.has(m.id), status:p.status,
          ...(p.action === 'comment' ? {author:p.author} : {}),
          canEdit:p.action === 'comment' && ['voting','pending'].includes(p.status) && p.author === m.id
        }))
      });
    }
  }
  stopCommand(cancel = true) {
    if (!this.busy) return;
    clearTimeout(this.busy.timer);
    if (cancel) send(this.bridge?.socket, {type:'cancel', id:this.busy.id});
    this.busy = null;
  }
  reset(video) {
    this.stopCommand();
    this.round++;
    this.votes.clear();
    for (const [action,p] of this.proposals) {
      if (this.video !== video || p.status !== 'done') this.proposals.delete(action);
    }
    this.video = video;
  }
  execute(action, text = '') {
    const nav = directions.includes(action);
    if (nav) this.votes.clear();
    else this.proposals.get(action).status = 'busy';
    const command = {type:'execute', id:id(), video:this.video, action, text};
    send(this.bridge.socket, command);
    this.busy = {
      id:command.id, action, nav,
      timer:setTimeout(() => {
        if (this.busy?.id !== command.id) return;
        this.stopCommand();
        this.proposals.delete(action);
        this.notify(nav ? '未检测到视频切换，请检查页面' : '结果未确认，请房主检查页面，不会自动重试');
        this.sync();
      }, nav ? this.service.navMs : this.service.actionMs).unref()
    };
  }
  handleBridge(msg) {
    if (msg.type === 'setRecipient') {
      check(this.host.socket && this.bridge.syncTarget, '请房主重新连接后再设置转发对象。');
      check(msg.expectedTarget === this.target, '转发对象已变化，请核对后再保存。');
      this.configure({type:'set', key:'target', value:msg.target});
      this.sync();
      return;
    }
    if (msg.type === 'video') {
      const next = text(msg.video, 512, true);
      const reason = next ? 'ready' : videoIssues.has(msg.reason) ? msg.reason : '';
      // The extension periodically announces the current player after page wakeups.
      // A duplicate must not restart a vote or rebuild every desktop control.
      if (next === this.video && reason === this.videoReason) return;
      this.videoReason = reason;
      if (next !== this.video) this.reset(next);
      this.sync();
      return;
    }
    check(msg.type === 'result' && typeof msg.ok === 'boolean');
    if (!this.busy || this.busy.id !== msg.id) return;
    if (msg.ok && this.busy.nav) return; // wait for the page to confirm the new video
    const action = this.busy.action;
    this.stopCommand(false);
    if (msg.ok) this.proposals.get(action).status = 'done';
    else this.proposals.delete(action);
    const note = typeof msg.message === 'string' && msg.message.trim();
    this.notify(note ? msg.message.slice(0, 200) : msg.ok ? '操作已完成' : '操作未完成，请检查页面');
    this.sync();
  }
  configure(msg) {
    if (msg.type === 'pairCode') {
      this.reset('');
      if (this.bridge?.socket) fail(this.bridge.socket, '房主已解除配对', true);
      this.bridge = null;
      this.newCode();
    } else if (msg.type === 'kick' || msg.type === 'member') {
      const m = this.members.get(msg.id);
      check(m, '成员不存在');
      if (msg.type === 'kick') {
        check(m !== this.host, '不能移除房主');
        this.members.delete(m.id);
        if (m.socket) fail(m.socket, '你已被移出房间', true);
        this.leave(m);
      } else {
        check(typeof msg.direct === 'boolean');
        m.direct = msg.direct;
      }
    } else {
      const {key, value} = msg;
      if (key === 'switchVotes') {
        checkSwitchVotes(value);
        if (value === this.switchVotes) return;
        this.switchVotes = value;
        // Don't apply a new threshold to votes cast under the old one.
        this.votes.clear();
      } else if (['direct','defaultDirect','paused','locked'].includes(key)) {
        check(typeof value === 'boolean');
        if (key === 'paused' && value !== this.paused) this.reset(this.video);
        this[key] = value;
      } else {
        const action = key === 'target' ? 'share' : key;
        check(actions.includes(action));
        if (key === 'target') {
          if (msg.expectedTarget !== undefined)
            check(msg.expectedTarget === this.target, '转发对象已变化，请重新核对。');
          const target = text(value, 60, true);
          if (this.target === target) return;
          this.target = target;
        } else {
          check(modes.includes(value));
          if (this.modes[key] === value) return;
          this.modes[key] = value;
        }
        if (this.busy?.action === action) this.stopCommand();
        if (this.proposals.get(action)?.status !== 'done') this.proposals.delete(action);
        if (key === 'target' && this.bridge?.syncTarget)
          send(this.bridge.socket, {type:'recipient', target:this.target});
      }
    }
  }
  propose(member, msg) {
    const {action} = msg;
    check(actions.includes(action) && this.modes[action] !== 'off', '互动未启用');
    let p = this.proposals.get(action);
    if (action === 'comment') {
      // Bind every decision to the visible proposal, even when the same text
      // is proposed again. Legacy toggles cannot distinguish a vote from an edit.
      check(typeof msg.commentRevision === 'string', '请更新桌面端后再参与评论投票');
      check(msg.commentRevision === this.commentRevision, '评论已变化，请核对最新内容后重试');
    }
    if (msg.type === 'decide') {
      check(member === this.host, '仅房主可以确认');
      check(p?.status === 'pending' && typeof msg.accept === 'boolean', '提案已变更');
      check((msg.text ?? '') === p.text, '内容已变更，请重新确认');
      if (msg.accept) {
        check(p.votes.size >= this.need, '当前未达通过门槛');
        this.execute(action, p.text);
      } else this.proposals.delete(action);
      return;
    }
    let content = '';
    if (action === 'share') {
      check(this.target && msg.text === this.target, '请核对当前转发目标');
      content = this.target;
    } else if (action === 'comment') {
      content = text(msg.text, 200);
      check(content === msg.text, '请移除评论首尾的空格');
      if (msg.intent === 'create') {
        check(!p, '已有评论提案，请核对后再投票');
      } else if (msg.intent === 'edit') {
        check(p && p.author === member.id, '仅评论发起人可以修改内容');
        check(p.status === 'voting' || p.status === 'pending', '评论已执行或正在发送');
        check(content !== p.text, '请填写不同的评论');
        p = null; // The author's new proposal starts with their vote only.
      } else {
        check(msg.intent === 'vote' || msg.intent === 'withdraw', '请指定评论操作');
        check(p && p.text === content, '评论已变化，请核对最新内容后重试');
        check(p.votes.has(member.id) === (msg.intent === 'withdraw'), '票数已更新，请勿重复操作');
      }
    }
    check(!p || p.status === 'voting', '该提案已通过或执行过');
    check(!p || p.text === content, '提案已变化，请核对最新内容');
    if (!p) {
      if (action === 'comment') this.commentRevision = id();
      p = {action, text:content, author:member.id, votes:new Set(), status:'voting'};
      this.proposals.set(action, p);
    }
    if (p.votes.has(member.id)) {
      p.votes.delete(member.id);
      if (!p.votes.size) this.proposals.delete(action);
      return;
    }
    p.votes.add(member.id);
    if (p.votes.size >= this.need) {
      if (this.modes[action] === 'confirm') p.status = 'pending';
      else this.execute(action, p.text);
    }
  }
  handle(member, msg) {
    if (msg.type === 'ping') return send(member.socket, {type:'pong'});
    if (msg.type === 'leave') {
      if (member === this.host) this.end();
      else {
        member.socket.close(1000);
        this.leave(member);
      }
      return;
    }
    if (member === this.bridge) return this.handleBridge(msg);
    if (['member','kick','set','pairCode'].includes(msg.type)) {
      check(member === this.host, '仅房主可以管理房间');
      this.configure(msg);
      return this.sync();
    }
    check(this.host.socket && !this.paused, '控制已暂停');
    check(this.video && this.bridge?.socket, '请房主先绑定抖音视频');
    check(msg.round === this.round, '视频已变化，请重新操作');
    if (msg.type === 'rate') {
      check(['good','bad'].includes(msg.rating));
      if (!this.ratings.has(this.video)) {
        if (this.ratings.size >= 2000) this.ratings.delete(this.ratings.keys().next().value);
        this.ratings.set(this.video, new Map());
      }
      this.ratings.get(this.video).set(member.id, msg.rating);
    } else if (msg.type === 'emoji') {
      const e = text(msg.emoji, 24);
      check([...segmenter.segment(e)].length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(e), '请选择一个表情');
      return send(this.bridge.socket, {type:'emoji', emoji:e, video:this.video});
    } else {
      check(!this.busy, '正在执行操作，请稍后');
      if (msg.type === 'vote' || msg.type === 'direct') {
        const d = msg.direction;
        check(directions.includes(d));
        if (msg.type === 'direct') {
          check(this.direct && member.direct, '房主已关闭你的直切权限');
          this.execute(d);
        } else {
          if (msg.switchVotes !== undefined)
            check(msg.switchVotes === this.switchVotes, '切换票数已变更，请重新投票');
          if (this.votes.get(member.id) === d) this.votes.delete(member.id);
          else {
            this.votes.set(member.id, d);
            if (count(this.votes.values(), d) >= (this.switchVotes || this.need)) this.execute(d);
          }
        }
      } else if (msg.type === 'action' || msg.type === 'decide') {
        this.propose(member, msg);
      } else throw new UserError('未知操作');
    }
    this.sync();
  }
}

function createService(options = {}) {
  const relay = options.relay ?? (process.env.YQS_RELAY !== 'off');
  const signal = require('./signaling').broker({...options,relay});
  const service = {rooms:new Map(), codes:new Map(), pairMs:600000, navMs:8000, actionMs:15000, ...options};
  const {rooms, codes} = service;
  function authenticate(socket, msg) {
    if (msg.type === 'create') {
      check(rooms.size < 500, '服务器房间已满');
      const name = text(msg.name, 20);
      const target = text(msg.target ?? '', 60, true);
      let code;
      do { code = digits(8); } while (rooms.has(code));
      const room = new Room(service, code, target, msg.switchVotes);
      rooms.set(code, room);
      return room.add(socket, name);
    }
    if (msg.type === 'pair') {
      const room = codes.get(msg.code);
      check(room, '配对码无效，请向房主索取新码');
      return room.pair(socket,msg);
    }
    const room = rooms.get(msg.room);
    check(room, '房间不存在或已解散');
    if (msg.type === 'join') return room.add(socket, msg.name, msg.token);
    check(['resume','resumeBridge'].includes(msg.type) && typeof msg.token === 'string');
    const member = msg.type === 'resumeBridge' ? room.bridge :
      [...room.members.values()].find(m => m.token === msg.token);
    check(member && member.token === msg.token, '会话已失效');
    room.connect(socket, member);
  }

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({ok:true, service:'together-scroll'}));
    } else res.writeHead(404).end();
  });
  const wss = new WebSocketServer({noServer:true, maxPayload:relay ? 65536+32 : 8192, perMessageDeflate:false});
  const attempts = new Map();
  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if ((origin !== undefined && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) ||
         req.url !== '/' || wss.clients.size >= 3000) return socket.destroy();
    const key = socket.remoteAddress;
    const now = Date.now();
    let window = attempts.get(key);
    if (!window || now - window.since > 10000) {
      window = {since:now, hits:0};
      attempts.set(key, window);
    }
    if (++window.hits > 160) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  wss.on('connection', socket => {
    socket.on('error', () => socket.terminate());
    let credit = 40, last = Date.now();
    const handshake = setTimeout(() => socket.terminate(), 10000);
    socket.alive = true;
    socket.on('pong', () => {socket.alive = true;});
    socket.on('message', (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        const now = Date.now();
        if (socket.relay) return socket.relay(data,binary,now);
        if (data.length>8192) return socket.close(1009,'Message too large');
        credit = Math.min(40, credit + (now-last)*0.016);
        last = now;
        if (--credit < 0) return fail(socket, '操作过于频繁', true);
        check(!binary);
        let msg;
        try { msg = JSON.parse(data.toString()); }
        catch { throw new UserError('消息格式不正确'); }
        check(msg && typeof msg.type === 'string');
        if (socket.rendezvous || (!socket.session && (msg.type==='signal-host' || msg.type==='signal-join' || msg.type==='signal-bind'))) {
          signal(socket,msg);
          clearTimeout(handshake);
        } else if (!socket.session) {
          authenticate(socket, msg);
          clearTimeout(handshake);
        } else {
          const {room, member} = socket.session;
          if (member.socket === socket && rooms.get(room.code) === room) room.handle(member, msg);
        }
      } catch (err) {
        if (!(err instanceof UserError)) console.error(err);
        fail(socket, err instanceof UserError ? err.message : '服务器错误', !socket.session);
      }
    });
    socket.on('close', () => {
      clearTimeout(handshake);
      const {room, member} = socket.session || {};
      if (member?.socket === socket && rooms.get(room.code) === room) room.leave(member);
    });
  });
  const maintenance = setInterval(() => {
    const now = Date.now();
    for (const socket of wss.clients) {
      if (!socket.alive) socket.terminate();
      else {
        socket.alive = false;
        socket.ping();
      }
    }
    for (const [key, data] of attempts) if (now - data.since > 10000) attempts.delete(key);
    for (const room of rooms.values()) {
      if (!room.host.socket && now - room.absentSince > 1800000) room.end();
      else if (room.pairCode && room.expires <= now) {
        codes.delete(room.pairCode);
        room.pairCode = '';
        room.sync();
      }
    }
  }, 15000).unref();

  function close() {
    clearInterval(maintenance);
    for (const room of rooms.values()) room.end();
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.close();
  }
  return {server, close, canJoin:code => {
    const room = rooms.get(code);
    return !!room && !!room.host.socket && !room.locked && room.online.length < maxMembers;
  }};
}

module.exports = {createService};
if (require.main === module) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8765);
  const {server, close} = createService();
  server.listen(port, host, () => console.log('一起刷 · ws://' + host + ':' + server.address().port));
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

