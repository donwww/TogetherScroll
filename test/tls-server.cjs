// TLS facade for local integration tests. The fixture trusts a disposable
// localhost certificate only inside the spawned Node processes.
const fs = require('node:fs');
const tls = require('node:tls');
const {createService} = require('../server/index.js');
const svc = createService();
const tlsServer = tls.createServer({
  key:fs.readFileSync(process.argv[2]),
  cert:fs.readFileSync(process.argv[3]),
  minVersion:'TLSv1.2'
}, socket => svc.server.emit('connection',socket));
tlsServer.listen(0,'127.0.0.1',()=>console.log(tlsServer.address().port));
process.stdin.resume();
process.stdin.on('end',()=>{svc.close();tlsServer.close();});
