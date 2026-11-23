(() => {
  'use strict';
  const ID = 'dsh-plugin-loopback-preview', KIND = 'loopback-preview', NS = 'loopbackPreview';
  const RASTER = new Set(['image/png','image/jpeg','image/webp','image/gif','image/avif']);
  const TAGS = new Set(('a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr').split(' '));
  const VOID = new Set(['br','col','hr','img','wbr']);
  const ATTR = ['class','id','lang','dir','title','alt','width','height','colspan','rowspan','open','start','reversed','value','scope'];
  const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
  const esc = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  function address(value, base, origin) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\\\x00-\x1f\x7f]/.test(value)) return null;
    if (!base && !/^http:\/\/127\.0\.0\.1(?::\d+)?(?:[/?#]|$)/.test(value)) return null;
    try {
      const u = new URL(value, base);
      if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password || (origin && u.origin !== origin)) return null;
      u.hash = ''; return u.href;
    } catch { return null; }
  }
  function pageDoc(body) {
    return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+CSP+'"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{overflow-wrap:anywhere}img{max-width:100%}</style></head><body>'+body+'</body></html>';
  }
  const text = r => new TextDecoder().decode(Uint8Array.from(atob(r.bodyBase64), c=>c.charCodeAt(0)));
  async function renderPage(url, get, signal, doc = document) {
    const root = address(url); if (!root) throw Error('invalid_url');
    const origin = new URL(root).origin;
    const cache = new Map(), links = new Map();
    let skipped = 0, used = 0, embedded = 0, nodes = 0, output = 0, hasContent = false;
    function active() { if (signal.aborted) throw Error('aborted'); }
    async function load(path) {
      active();
      if (cache.has(path)) return cache.get(path);
      if (cache.size >= 33 || used > 8*1024*1024) return null;
      cache.set(path,null);
      const r = await get(path,signal); active();
      if (!r || !address(r.url, undefined, origin) || typeof r.bodyBase64 !== 'string' || r.bodyBase64.length > 6*1024*1024) throw Error('invalid_response');
      used += r.bodyBase64.length;
      if (used > 8*1024*1024) return null;
      cache.set(path,r); return r;
    }
    const top = await load(root);
    if (!top) throw Error('too_large');
    function image(r) {
      if (!r || !RASTER.has(r.mime) || (embedded += r.bodyBase64.length) > 8*1024*1024 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(r.bodyBase64)) return '';
      return `data:${r.mime};base64,${r.bodyBase64}`;
    }
    if (RASTER.has(top.mime)) return {html:pageDoc(`<img alt="" src="${image(top)}">`),links:[],skipped};
    if (top.mime === 'text/plain' || top.mime === 'text/css') return {html:pageDoc('<pre>'+esc(text(top))+'</pre>'),links:[],skipped};
    if (top.mime !== 'text/html') throw Error('unsupported_type');
    const source = text(top); if (source.length>1024*1024) throw Error('too_large');
    // Unlike DOMParser's inert HTML document, template contents cannot load subresources.
    // Never adopt/clone these nodes into the application or the preview document.
    const template = doc.implementation.createHTMLDocument('').createElement('template');
    template.innerHTML = source;
    const explicitBase = template.content.querySelector('base[href]');
    const base = explicitBase ? address(explicitBase.getAttribute('href') || top.url, top.url, origin) : top.url;
    async function asset(value, relative) {
      const path = relative && address(value, relative, origin);
      if (!path) return null;
      try { return await load(path); } catch { active(); return null; }
    }
    async function css(s, relative) {
      // Substitute ordinary CSS url() images; other CSS syntax is still governed by
      // the frame CSP (in particular @import and external fonts cannot load).
      if (s.length > 256*1024) { skipped++; return ''; }
      const re = /url\(\s*(?:"([^"\n\\]*)"|'([^'\n\\]*)'|([^()'"\s\\]+))\s*\)/gi;
      let out='', last=0, m;
      while ((m=re.exec(s))) {
        active(); const uri=image(await asset(m[1] ?? m[2] ?? m[3],relative));
        if (!uri) skipped++;
        out+=s.slice(last,m.index)+(uri ? `url("${uri}")` : 'none'); last=re.lastIndex;
        if (out.length>10*1024*1024) throw Error('too_large');
      }
      return (out+s.slice(last)).replace(/</g,'\\3c ');
    }
    const parts=[];
    function emit(s) { output+=s.length; if(output>12*1024*1024) throw Error('too_large'); parts.push(s); }
    async function walk(n, depth) {
      active(); if (++nodes>15000 || depth>160) throw Error('too_large');
      if (n.nodeType===3) { if(n.data.trim()) hasContent=true; emit(esc(n.data)); return; }
      if (n.nodeType!==1 || n.namespaceURI!=='http://www.w3.org/1999/xhtml') return;
      const tag=n.localName, attr=k=>n.getAttribute(k);
      if (tag==='style') { emit('<style>'+await css(n.textContent,base)+'</style>'); return; }
      if (tag==='link' && (attr('rel')||'').toLowerCase().split(/\s+/).includes('stylesheet')) {
        const sheet=await asset(attr('href'),base);
        if(sheet?.mime==='text/css') emit('<style>'+await css(text(sheet),sheet.url)+'</style>'); else skipped++;
        return;
      }
      if (!TAGS.has(tag)) {
        // Drop active, foreign, form and other unsupported subtrees. A picture's
        // img fallback and non-interactive text within form/labels remain useful.
        if (['picture','form','label','button','center','font'].includes(tag)) for(const child of n.childNodes) await walk(child,depth+1);
        return;
      }
      // No href, event handlers, namespaced attributes, srcset, or URL-bearing
      // legacy attributes survive. Navigation belongs to explicit parent controls.
      emit('<'+tag);
      for (const key of ATTR) if (n.hasAttribute(key)) emit(' '+key+'="'+esc(attr(key))+'"');
      if(n.hasAttribute('style')) emit(' style="'+esc(await css(attr('style'),base))+'"');
      if(tag==='img') { const uri=image(await asset(attr('src'),base)); if(uri) {hasContent=true;emit(' src="'+uri+'"');} else skipped++; }
      if(tag==='a' && base && attr('href') && !attr('href').startsWith('#')) {
        const path=address(attr('href'),base,origin); if(path && links.size<100 && !links.has(path)) links.set(path,n.textContent.trim().slice(0,90));
      }
      emit('>'); if(VOID.has(tag)) return;
      for(const child of n.childNodes) await walk(child,depth+1); emit('</'+tag+'>');
    }
    for(const n of template.content.childNodes) await walk(n,0);
    return {html:pageDoc(parts.join('')),links:[...links],skipped,url:top.url,empty:!hasContent};
  }
  const copy={zh:{title:'主机网页预览',guide:'预览 DSH 主机回环地址上的静态网页',address:'DSH 主机上的网址',open:'预览',busy:'正在载入…',idle:'输入 DSH 主机上已允许的 127.0.0.1 地址。默认端口：3000、5173、8000、8080。网页脚本不会运行。',error:'无法预览',invalid:'请输入 http://127.0.0.1:端口/ 地址。',links:'打开页内同源链接…',missing:'部分资源未载入',cancel:'取消',empty:'未发现静态文字或图片；此页可能需要运行 JavaScript。'},en:{title:'Host web preview',guide:'Preview a static page served on the DSH host',address:'URL on the DSH host',open:'Preview',busy:'Loading…',idle:'Enter an allowed 127.0.0.1 address on the DSH host. Default ports: 3000, 5173, 8000, 8080. Page scripts do not run.',error:'Preview failed',invalid:'Enter an http://127.0.0.1:port/ URL.',links:'Open a same-origin page link…',missing:'Some resources were omitted',cancel:'Cancel',empty:'No static text or image was found. This page may require JavaScript.'}};
  if(typeof window==='undefined') { if(typeof module!=='undefined') module.exports={address,pageDoc,renderPage}; return; }
  window.__ModuleLoader__.load({id:ID,factory(require){
    const {createElement:h,useState,useEffect,useRef}=require('react');
    const pane='sidebar.right.pane.tab',header='conversation.session.header.utilities';
    function Icon({size=18}) {return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,'aria-hidden':true},h('rect',{x:2.5,y:4,width:19,height:15,rx:2}),h('path',{d:'M3 8h18m-13 4-2 2 2 2m5-4 2 2-2 2'}));}
    const style=`.lp-pane{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--dsw-alias-label-primary)}.lp-pane form{display:flex;gap:.4rem;flex-wrap:wrap;padding:.5rem}.lp-pane input,.lp-pane button,.lp-pane select{font:inherit;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:.35rem;padding:.3rem .5rem;min-width:0}.lp-pane input{flex:1 1 13rem}.lp-pane button{cursor:pointer}.lp-pane select{max-width:100%;margin:0 .5rem .3rem}.lp-pane iframe{width:100%;flex:1;min-height:0;border:0;background:white}.lp-pane p{margin:.4rem .5rem;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}`;
    return {inject:['slots','sidebarRight','sidebarRightTabs','connection','locale'],apply(ctx){
      ctx.effect(()=>ctx.locale.register(NS,copy));const t=ctx.locale.bind(NS);
      async function get(url,signal){ const r=await ctx.connection.rpc.call('/api','loopbackPreview/get',{args:{url}},signal); if(!r.ok) throw Error(r.error?.message || r.error?.code || 'request_failed'); return r.value; }
      function Panel(){
        const [input,setInput]=useState('http://127.0.0.1:3000/'),[page,setPage]=useState(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
        const req=useRef(null);useEffect(()=>()=>{req.current?.abort();req.current=null;},[]);
        async function open(value){
          req.current?.abort(); req.current=null;setBusy(false);setPage(null);setStatus('');
          const url=address(value.trim()); if(!url){setStatus(t('invalid'));return;}
          const current=new AbortController();req.current=current;setBusy(true);setInput(url);
          try{const data=await renderPage(url,get,current.signal);if(req.current===current){setPage(data);setInput(data.url || url);setStatus(data.empty?t('empty'):data.skipped?t('missing'):'');}}
          catch(e){if(req.current===current)setStatus(t('error')+': '+String(e?.message || e).slice(0,280));}
          finally{if(req.current===current){req.current=null;setBusy(false);}}
        }
        return h('section',{className:'lp-pane','aria-label':t('title')},h('style',null,style),h('form',{onSubmit:e=>{e.preventDefault();open(input);}},h('input',{type:'url',inputMode:'url',value:input,onChange:e=>setInput(e.target.value),'aria-label':t('address'),spellCheck:false,autoComplete:'off'}),h('button',{type:'submit',disabled:busy},t('open')),busy&&h('button',{type:'button',onClick:()=>{req.current?.abort();req.current=null;setBusy(false);}},t('cancel'))),h('p',{role:'status'},busy?t('busy'):status||(!page?t('idle'):'')),page?.links.length>0&&h('select',{value:'','aria-label':t('links'),onChange:e=>{if(e.target.value)open(e.target.value);}},h('option',{value:''},t('links')),...page.links.map(([url,label])=>h('option',{key:url,value:url},label?`${label} — ${url}`:url))),page&&h('iframe',{sandbox:'',referrerPolicy:'no-referrer',title:t('title'),srcDoc:page.html}));
      }
      function Body({sessionId}){return h(Panel,{key:sessionId});}
      function Header({sessionId}){function open(){const s=ctx.sidebarRight;if(s.mounted.getSnapshot()!==sessionId)return;const tab=s.tabsIn(sessionId).find(v=>v.kind===KIND);s.openTab(KIND,tab?{replaceTab:tab.id}:undefined);}return h('button',{title:t('title'),'aria-label':t('title'),type:'button',onClick:open,style:{display:'inline-grid',placeItems:'center',width:28,height:28,padding:0,border:0,borderRadius:6,background:'transparent',color:'var(--dsw-alias-label-secondary)',cursor:'pointer'}},h(Icon));}
      ctx.effect(()=>ctx.sidebarRightTabs.register({id:ID,kind:KIND,title:()=>t('title'),guide:[{id:'preview',order:46,title:()=>t('title'),description:()=>t('guide'),icon:Icon}]}));
      ctx.effect(()=>ctx.slots.inject(pane,()=>ctx.slots.register({name:pane,key:ID,locale:NS},Body)));
      ctx.effect(()=>ctx.slots.inject(header,()=>ctx.slots.register({name:header,id:ID,order:-8,locale:NS},Header)));
    }};
  }});
})();
