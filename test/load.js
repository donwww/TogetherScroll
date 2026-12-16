'use strict';
const { fork } = require('node:child_process');
const { once } = require('node:events');
const ws = require('../server/node_modules/ws');
const wait = ms => new Promise(r=>setTimeout(r,ms));
if (process.argv[2] === 'server') {
  const {server,close}=require('../server/index').createService();
  server.listen(0,'127.0.0.1',()=>process.send(server.address().port));
  let cpu;
  process.on('message',req=>{
    if(req==='start'){cpu=process.cpuUsage();process.send('ok');}
    else if(req==='stop') { process.send({rss:process.memoryUsage().rss,cpu:process.cpuUsage(cpu)}); }
    else {close();process.disconnect();}
  });
} else (async()=>{
  const service=fork(__filename,['server']);
  const all=[];
  let total=0, frames=0;
  try{
    const [port]=await once(service,'message');
    async function add(packet) {
      const s=new ws('ws://127.0.0.1:'+port);
      all.push(s);
      await once(s,'open');
      s.on('message',buf=>{total+=buf.length;frames++;const m=JSON.parse(buf); if(m.type==='state')s.state=m; if(m.type==='error') throw new Error(m.message);});
      s.send(JSON.stringify(packet));
      await once(s,'message');
      return s;
    }
    const host=await add({type:'create',name:'演示房主'});
    await wait(40);
    const members=[host];
    for(let i=1;i<20;i++) members.push(await add({type:'join',room:host.state.room,name:'测试成员'+i}));
    const bridge=await add({type:'pair',code:host.state.pairCode});
    bridge.send(JSON.stringify({type:'video',video:'v1'}));
    await wait(150);
    service.send('start');await once(service,'message');
    total=frames=0;
    const start=Date.now();
    for(let i=0;i<60;i++){
      members[i%20].send(JSON.stringify({type:'rate',round:host.state.round,rating:i%40<20?'good':'bad'}));
      await wait(100);
    }
    const elapsed=Date.now()-start;
    service.send('stop');
    const [{rss,cpu}]=await once(service,'message');
    console.log(JSON.stringify({durationMs:elapsed,members:members.length,frames,payloadBytes:total,avgMbitPerSec:total*8/elapsed/1000,roomProcessRSSMiB:rss/1048576,oneCorePercent:(cpu.user+cpu.system)/elapsed/10,endGood:host.state.good}));
    if(host.state.good!==20||frames!==1200) throw Error('incomplete update delivery');
  }finally {
    for(const s of all) s.terminate();
    service.kill();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
