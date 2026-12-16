'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {exchange,codec}=require('../server/relay');

test('relay frame encryption authenticates the link, direction, content and sequence',()=>{
  const a=exchange(), b=exchange();
  const host=codec(a,b.key,'link',true);
  const guest=()=>codec(b,a.key,'link',false);
  const peer=guest();
  const frame=host.encrypt('投票🔮');
  assert.equal(peer.decrypt(frame),'投票🔮');
  assert.equal(host.decrypt(peer.encrypt('ok')),'ok');
  assert.throws(()=>peer.decrypt(frame));
  assert.throws(()=>codec(b,a.key,'other',false).decrypt(frame));
  assert.throws(()=>codec(a,b.key,'link',true).decrypt(frame));
  frame[0]^=1;
  assert.throws(()=>guest().decrypt(frame));
});
