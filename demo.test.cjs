const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {createReader}=require('./proxy.cjs');

test('demo HTML and its relative CSS pass through the loopback reader',async t=>{
  const routes=new Map([['/',['index.html','text/html']],['/postcard.css',['postcard.css','text/css']]]);
  const server=http.createServer((req,res)=>{
    const row=routes.get(req.url); if(!row){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':row[1]}).end(fs.readFileSync(path.join(__dirname,'demo',row[0])));
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port, read=createReader([port]);
  const page=await read(`http://127.0.0.1:${port}/`);
  const html=Buffer.from(page.bodyBase64,'base64').toString();
  assert.match(html,/来自 DSH 主机的明信片/);
  const relative=html.match(/<link rel="stylesheet" href="([^"]+)"/)[1];
  const sheet=await read(new URL(relative,page.url).href);
  assert.equal(sheet.mime,'text/css');assert.match(Buffer.from(sheet.bodyBase64,'base64').toString(),/border-left/);
});
