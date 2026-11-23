'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {createReader, DEFAULT_PORTS} = require('./proxy.cjs');

async function server(t, handler) {
  const srv = http.createServer(handler);
  srv.listen(0,'127.0.0.1'); await once(srv,'listening');
  t.after(() => new Promise(resolve => { srv.close(resolve); srv.closeAllConnections(); }));
  const port = srv.address().port;
  return {port, base:`http://127.0.0.1:${port}`};
}

test('only literal loopback and explicit allowlisted ports', async () => {
  assert.deepEqual(DEFAULT_PORTS,[3000,5173,8000,8080]);
  const get = createReader([3000]);
  for (const url of ['127.0.0.1:3000','http://localhost:3000','https://127.0.0.1:3000','http://127.1:3000','http://2130706433:3000','http://127.0.0.1:3001','http://127.0.0.1:3000@other','http://user@127.0.0.1:3000','http://127.0.0.1:3000\\other','http://127.0.0.1:3000/\r','http://127.0.0.1:3000/'+'a'.repeat(4096)]) await assert.rejects(get(url));
  for (const invalid of [null,'3000',[-1],[65536],['3000']]) assert.throws(() => createReader(invalid));
});
test('forwards GET bytes, path and query; does not copy cookies or expose response headers', async t => {
  const payload=Buffer.from([0,255,173,81]);
  const {base,port}=await server(t,(req,res)=>{
    assert.equal(req.url,'/assets/x.png?v=1'); assert.equal(req.method,'GET'); assert.equal(req.headers.cookie,undefined); assert.equal(req.headers.authorization,undefined);
    res.writeHead(200,{'Content-Type':'image/png','Set-Cookie':'unused=1'}); res.end(payload);
  });
  const url=base+'/assets/x.png?v=1'; assert.deepEqual(await createReader([port])(url+'#fragment'),{url,mime:'image/png',bodyBase64:payload.toString('base64')});
});
test('redirects limited to same origin and three hops', async t => {
  let foreignHits=0;
  const foreign=await server(t,(_req,res)=>{ foreignHits++;res.end(); });
  const {port,base}=await server(t,(req,res)=>{
    if(req.url==='/final') {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end('<p>ok</p>');return;}
    res.writeHead(302,{location:req.url==='/safe'?'./final':req.url==='/other'?foreign.base: '/loop'});res.end();
  });
  const get=createReader([port,foreign.port]);
  assert.equal((await get(base+'/safe')).url,base+'/final');
  await assert.rejects(get(base+'/other'),/outside preview origin/); assert.equal(foreignHits,0);
  await assert.rejects(get(base+'/loop'),/Too many redirects/);
});
test('rejects HTTP errors, active MIME, compression, declared and chunked oversize responses', async t => {
  const {port,base}=await server(t,(req,res)=>{
    switch(req.url){
      case '/error':res.writeHead(404);break;
      case '/active':res.writeHead(200,{'content-type':'image/svg+xml'});break;
      case '/packed':res.writeHead(200,{'content-type':'text/css','content-encoding':'gzip'});break;
      case '/length':res.writeHead(200,{'content-type':'text/plain','content-length':'999999'});break;
      default:res.writeHead(200,{'content-type':'text/html'});res.write('123');res.write('45678');
    }res.end();
  });
  const get=createReader([port],{maxBytes:4});
  for(const [path,err] of [['error',/404/],['active',/type/],['packed',/compression/],['length',/too large/],['chunks',/too large/]]) await assert.rejects(get(base+'/'+path),err);
});
test('deadline and cancellation release concurrency slots',async t=>{
  const {port,base}=await server(t,()=>{});
  const get=createReader([port],{timeoutMs:100,concurrency:1});
  const ac=new AbortController(); const first=get(base,ac.signal);
  await assert.rejects(get(base),/concurrent/);ac.abort();await assert.rejects(first,/abort/i);
  await assert.rejects(get(base),/timed out/);
});
