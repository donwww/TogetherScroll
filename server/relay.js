'use strict';
const {createPublicKey, generateKeyPairSync, diffieHellman, hkdfSync,
  createCipheriv, createDecipheriv} = require('node:crypto');
const {WebSocket} = require('ws');

// One ephemeral exchange per negotiated link. Never reuse these keys for
// another websocket. Ordered frames carry an implicit counter in each direction.
function exchange() {
  const pair = generateKeyPairSync('x25519');
  return {privateKey:pair.privateKey, key:pair.publicKey.export({type:'spki',format:'der'}).toString('base64url')};
}
function codec(pair, remote, id, host) {
  const publicKey=createPublicKey({key:Buffer.from(remote,'base64url'),format:'der',type:'spki'});
  if (publicKey.asymmetricKeyType!=='x25519') throw Error('Bad peer key');
  const secret=diffieHellman({privateKey:pair.privateKey,publicKey});
  const keys=Buffer.from(hkdfSync('sha256',secret,Buffer.from(id),Buffer.from('YQS-relay-v1'),64));
  const outgoing=host ? keys.subarray(0,32) : keys.subarray(32);
  const incoming=host ? keys.subarray(32) : keys.subarray(0,32);
  const nonce=n=>{const iv=Buffer.alloc(12);iv.writeBigUInt64BE(n,4);return iv;};
  let sent=0n, received=0n;
  return {
    encrypt(text) {
      const c=createCipheriv('aes-256-gcm',outgoing,nonce(sent++));
      return Buffer.concat([c.update(text,'utf8'),c.final(),c.getAuthTag()]);
    },
    decrypt(frame) {
      if (frame.length<16) throw Error('Short frame');
      const c=createDecipheriv('aes-256-gcm',incoming,nonce(received++));
      c.setAuthTag(frame.subarray(-16));
      return Buffer.concat([c.update(frame.subarray(0,-16)),c.final()]).toString('utf8');
    }
  };
}
function open({address,code,request,cipher},ticket) {
  const ws=new WebSocket(address,{maxPayload:ticket?8224:65568,perMessageDeflate:false,handshakeTimeout:7000});
  let paired=false;
  const deadline=setTimeout(()=>channel.close(),15000);
  const channel={
    label:'YQS1',readyState:'connecting',
    get bufferedAmount(){return ws.bufferedAmount;},
    send(text){ws.send(cipher.encrypt(text));},
    close(){
      if(channel.readyState==='closed') return;
      channel.readyState='closed';
      clearTimeout(deadline);
      ws.terminate();
      channel.onclose?.();
    }
  };
  ws.on('error',channel.close);
  ws.on('close',channel.close);
  ws.on('open',()=>ws.send(JSON.stringify(ticket?{type:'signal-bind',ticket}:{type:'signal-join',code,relayId:request})));
  ws.on('message',(bytes,binary)=>{
    if (channel.readyState==='closed') return;
    try {
      if (!paired) {
        if (binary || JSON.parse(bytes.toString())?.type!=='relay-ready') return channel.close();
        paired=true;
        return channel.send('#YQS-relay-v1');
      }
      if (!binary) return channel.close();
      const data=cipher.decrypt(bytes);
      if (channel.readyState==='connecting') {
        if (data!=='#YQS-relay-v1') return channel.close();
        clearTimeout(deadline);
        channel.readyState='open';
        channel.onopen?.();
      } else channel.onmessage?.({data});
    } catch {channel.close();}
  });
  return channel;
}
module.exports={exchange,codec,open};
