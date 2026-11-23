const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const src = require('node:fs').readFileSync(require('node:path').join(__dirname,'client.js'),'utf8');
const scope={module:{exports:{}},URL,atob,TextDecoder}; vm.runInNewContext(src,scope);
const {address,renderPage}=scope.module.exports;
const root='http://127.0.0.1:3000/site/index.html';
const origin=new URL(root).origin;
const txt=data=>({nodeType:3,data,textContent:data});
const el=(localName,attrs={},...childNodes)=>({nodeType:1,namespaceURI:'http://www.w3.org/1999/xhtml',localName,childNodes,textContent:childNodes.map(x=>x.textContent).join(''),getAttribute:k=>attrs[k]??null,hasAttribute:k=>Object.hasOwn(attrs,k)});
const fakeDoc=childNodes=>({implementation:{createHTMLDocument:()=>({createElement:type=>{assert.equal(type,'template');return {content:{childNodes,querySelector:()=>childNodes.find(n=>n.localName==='base')??null}};}})}});
const result=(url,mime,body)=>({url,mime,bodyBase64:Buffer.from(body).toString('base64')});
const run=(doc,get)=>renderPage(root,get,new AbortController().signal,doc);
test('only absolute numeric loopback addresses; assets must stay at document origin',()=>{
 for(const value of ['https://127.0.0.1/','http://localhost/','http://127.1/','http://127.0.0.1@elsewhere/','http://127.0.0.1:3000\\foo','javascript:void(0)']) assert.equal(address(value),null);
 assert.equal(address('../img.png?x=1#frag',root,origin),origin+'/img.png?x=1');
 for(const url of ['//external.test/x','http://127.0.0.1:3001/x','data:text/html,x','//user@127.0.0.1:3000/test'])assert.equal(address(url,root,origin),null);
});
test('render reconstructs passive elements only, resolves CSS-relative images, and exposes navigation outside the frame',async()=>{
 const doc=fakeDoc([el('link',{rel:'stylesheet',href:'styles/main.css'}),el('img',{src:'logo.png',onerror:'danger()',srcset:'//external.test/x 1x'}),el('img',{src:'//external.test/x'}),el('a',{href:'next.html',ping:'//external.test/ping'},txt('Next <page>')),el('meta',{'http-equiv':'refresh',content:'0;url=other'}),el('iframe',{src:'http://elsewhere.test/'}),el('script',{},txt('danger()')),el('style',{},txt('/* </style><script>danger()</script> */'))]);
 const requested=[]; const r=await run(doc,async path=>{requested.push(path);if(path===root)return result(path,'text/html','ignored by mock parser');if(path.endsWith('.css'))return result(path,'text/css','.a { background:url(../logo.png) }');if(path.endsWith('/site/logo.png'))return result(path,'image/png','abc');assert.fail('unexpected URL '+path);});
 assert.deepEqual(requested,[root,origin+'/site/styles/main.css',origin+'/site/logo.png']);assert.match(r.html,/data:image\/png;base64,YWJj/);assert.match(r.html,/default-src 'none'/);assert.match(r.html,/img-src data:/);assert.match(r.html,/Next &lt;page&gt;/);assert.doesNotMatch(r.html,/<script|<iframe|onerror=|srcset=|href=|external\.test|http-equiv="refresh"/i);assert.deepEqual(Array.from(r.links,entry=>Array.from(entry)),[[origin+'/site/next.html','Next <page>']]);assert.ok(r.skipped>=1);
});
test('same-origin redirects become the document and stylesheet bases',async()=>{
 const doc=fakeDoc([el('link',{rel:'stylesheet',href:'main.css'}),el('a',{href:'next'})]);const urls=[];
 const r=await run(doc,async url=>{urls.push(url);if(url===root)return result(origin+'/final/home','text/html','');if(url.endsWith('main.css'))return result(origin+'/assets/styles.css','text/css','body{background:url(bg.png)}');return result(url,'image/png','x');});
 assert.deepEqual(urls,[root,origin+'/final/main.css',origin+'/assets/bg.png']);assert.equal(r.url,origin+'/final/home');assert.equal(r.links[0][0],origin+'/final/next');assert.equal(r.empty,true);
});
test('external base, rejected RPC response URL and cancelled requests fail closed',async()=>{
 const doc=fakeDoc([el('base',{href:'https://external.test/'}),el('img',{src:'inside.png'})]);let count=0;
 await run(doc,async url=>{count++;return result(url,'text/html','');});assert.equal(count,1);
 await assert.rejects(run(doc,async()=>result('https://external.test/','text/html','')),/invalid_response/);
 await assert.rejects(renderPage(root,()=>assert.fail(),AbortSignal.abort(),doc),/aborted/);
});
test('text pages escape markup; unique automatic requests per view are bounded',async()=>{
 const plain=await run(fakeDoc([]),async url=>result(url,'text/plain','<script>alert(1)</script>'));
 assert.match(plain.html,/&lt;script&gt;/);let requests=0;
 const doc=fakeDoc(Array.from({length:80},(_,i)=>el('img',{src:`${i}.png`})));
 const r=await run(doc,async url=>{requests++;return result(url,url===root?'text/html':'image/png','x');});assert.equal(requests,33);assert.equal(r.skipped,48);
});
