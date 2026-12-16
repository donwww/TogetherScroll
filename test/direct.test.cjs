'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {readFileSync} = require('node:fs');

// Exercise the actual module with in-memory STUN endpoints and interfaces.
// No test looks up or sends data to a public address.
function setup(extra={},mode='stable') {
  const env={YQS_PHYSICAL_IPS:'10.0.0.2,2001:db8::1',...extra};
  const diagnostics=[],contacts=[],binds=[];
  const addresses=new Map();
  const fakes={
    'node:os':{networkInterfaces:()=>({nic:[{address:'10.0.0.2'},{address:'2001:db8::1'}]})},
    'node:dns/promises':{lookup:async name=>{
      contacts.push(name);
      if (mode==='backup' && name!=='stun.cloudflare.com') throw Error('unavailable');
      if (!addresses.has(name)) addresses.set(name,'192.0.2.'+(addresses.size+1));
      return {address:addresses.get(name)};
    }},
    'node:dgram':{createSocket:()=>Object.assign(new EventEmitter(),{
      bind(port,bind,done){binds.push(bind);done();},
      close(){},
      send(request,port,address) {
        assert.equal(request.readUInt16BE(0),1);
        const packet=Buffer.alloc(32);
        request.copy(packet);
        packet.writeUInt16BE(0x101,0);
        packet.writeUInt16BE(12,2);
        packet.writeUInt16BE(0x20,20);
        packet.writeUInt16BE(8,22);
        packet[25]=1;
        packet.writeUInt16BE((mode==='vary' ? +address.split('.').pop()+4000 : 4000) ^ 0x2112,26);
        packet.writeUInt32BE((0xcb007101 ^ 0x2112a442)>>>0,28);
        if(mode==='spoof') packet[8]^=1;
        this.emit('message',packet,{address,port});
      }
    })}
  };
  const local={};
  const code=readFileSync(require.resolve('../server/direct'),'utf8');
  Function('require','process','module',code)(name=>fakes[name] || require(name),{env},local);
  const diagnostic=event=>diagnostics.push(event);
  return {diagnostics,contacts,binds,plan:(params={})=>local.exports.plan({diagnostic,...params}),
    diagnose:()=>local.exports.diagnose(diagnostic)};
}
test('physical-first selects both responsive mainland servers, reuses the diagnostic socket result and retries unpinned',async()=>{
  const s=setup({YQS_PROXY_HINT:'1',YQS_VIRTUAL_HINT:'1'});
  const [plan]=await Promise.all([s.plan(),s.diagnose()]);
  assert.deepEqual(s.contacts,['stun.miwifi.com','stun.chat.bilibili.com']);
  assert.deepEqual(s.binds,['10.0.0.2']);
  assert.equal(plan.iceServers.length,2);
  assert.deepEqual(plan.iceInterfaceAddresses,{udp4:'10.0.0.2',udp6:'2001:db8::1'});
  assert.equal(plan.dtlsHandshakeValidation,'standard');
  assert.equal(plan.iceUseDefaultStunServer,false);
  for(const event of ['stun_domestic','nat_mapping_stable','proxy_detected','virtual_detected']) assert.ok(s.diagnostics.includes(event));
  assert.ok(s.diagnostics.every(event=>/^[a-z_]{2,48}$/.test(event)));
  assert.equal((await s.plan({attempt:1})).iceInterfaceAddresses,undefined);
});
test('LAN, loopback, and STUN-off keep probes offline',async()=>{
  const s=setup({YQS_STUN:'off'});
  assert.deepEqual((await s.plan()).iceServers,[]);
  assert.equal((await s.plan({testOnly:true})).iceInterfaceAddresses.udp4,'127.0.0.1');
  const lan=setup();
  assert.deepEqual((await lan.plan({lan:true})).iceServers,[]);
  const loopback=setup({YQS_RTC_LOOPBACK:'1'});
  await loopback.diagnose();
  assert.deepEqual((await loopback.plan()).iceServers,[]);
  assert.equal(s.contacts.length+lan.contacts.length+loopback.contacts.length,0);
});
test('Cloudflare is available after mainland timeout, or as the first choice with physical preference disabled',async()=>{
  const s=setup({},'backup');
  const result=await s.plan();
  assert.deepEqual(result.iceServers,[{urls:'stun:stun.cloudflare.com:3478'}]);
  assert.ok(s.diagnostics.includes('nat_mapping_unknown'));
  const unpinned=setup({YQS_PREFER_DIRECT:'0'});
  assert.equal((await unpinned.plan()).iceInterfaceAddresses,undefined);
  assert.deepEqual(unpinned.contacts,['stun.cloudflare.com']);
});
test('custom STUN detects varying mappings and rejects spoofed transaction IDs',async()=>{
  const env={YQS_STUN:'stun:a.test:3478,stun:b.test:3478'};
  const s=setup(env,'vary');
  await s.diagnose();
  assert.ok(s.diagnostics.includes('nat_mapping_varies'));
  const spoof=setup(env,'spoof');
  await spoof.plan();
  assert.ok(spoof.diagnostics.includes('stun_unreachable'));
  assert.ok(spoof.diagnostics.includes('nat_mapping_unknown'));
  await assert.rejects(setup({YQS_STUN:'invalid'}).plan(),/YQS_STUN/);
});
