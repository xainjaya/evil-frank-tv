// Evil Frank TV · app
// Loads lineup.json (channels, blocks, events) and the catalog (catalog/index.json + one file per
// channel, built by tools/build-catalog.mjs), then runs the live cable schedule with assets/engine.js.
'use strict';
(async()=>{
// ================= config =================
let CFG;
try{const r=await fetch('lineup.json',{cache:'no-cache'});if(!r.ok)throw new Error('HTTP '+r.status);CFG=await r.json()}
catch(e){document.getElementById('power').innerHTML='<div><strong>EVIL FRANK <b>TV</b></strong><p class="muted">Couldn\'t load the channel lineup ('+String(e.message||e).replace(/[<>&]/g,'')+').<br>'+(location.protocol==='file:'?'Open the site through a web server (npm run dev), not as a file.':'Refresh to try again.')+'</p></div>';return}
const M='mediatype:movies AND ';
const fixQ=q=>M+q.replace('$VHS',CFG.vhs);
const ALL=CFG.channels.map(c=>({slot:30,...c,q:fixQ(c.q)}));
const CH=ALL.filter(c=>!c.od);                       // live cable = broadcasts only; the rest is On Demand
const POOLS={};for(const c of ALL)POOLS[c.k]=c;for(const p of CFG.pools)POOLS[p.k]={slot:30,...p,q:fixQ(p.q)};
let odQ={list:[],i:-1};
const E=EFEngine.create(CFG),EPOCH=E.EPOCH;
const JUNK=new RegExp(CFG.junk,'i');
const BARE=/^\W*(?:\d{1,4}|(?:season|series|tape|volume|vol|part|disc|episode|ep|hp)\.? ?#?\d+|[a-z]{1,3} ?\d{0,2}|anime|romance|station breaks?|untitled|unknown|french|spanish|german|english)\W*$|brand new copy|\(\d{4}\)\s*vhs\b|^(?:youtube|vimeo)\s*:/i;   // bare or retail-listing titles never belong on live TV
const LIVEJUNK=CFG.liveJunk?new RegExp(CFG.liveJunk,'i'):null;   // live TV = broadcasts only; On Demand may show series sets, DVDs and rips
const RAWITEMS={},ODDATA={};
const adKey=()=>null;                                   // no commercial breaks: broadcasts only
const MIN_FILL=4*60e3;

// ================= helpers =================
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mod=(a,n)=>((a%n)+n)%n;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const hash=EFEngine.hash,shuffle=EFEngine.shuffle;
const store={get(k,d){try{const v=localStorage.getItem('eftv_'+k);return v?JSON.parse(v):d}catch{return d}},set(k,v){try{localStorage.setItem('eftv_'+k,JSON.stringify(v));return true}catch{return false}}};
const hm=t=>new Date(t).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
const dayName=t=>{const a=new Date(t),b=new Date();const d=Math.round((new Date(a.getFullYear(),a.getMonth(),a.getDate())-new Date(b.getFullYear(),b.getMonth(),b.getDate()))/864e5);
  return d===0?'Today':d===1?'Tomorrow':a.toLocaleDateString([],{weekday:'short'})};
const dur=sec=>{if(!(sec>0))return '—';const m=Math.round(sec/60);return m>=60?Math.floor(m/60)+'h '+String(m%60).padStart(2,'0')+'m':Math.max(1,m)+'m'};
const num=n=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1e3?Math.round(n/1e3)+'K':String(n||0);
const chNum=c=>String(c.n).padStart(2,'0');
const nm=c=>{const n=c.name.replace(/^The /,'');return /^evil\b/i.test(n)?n:'Evil '+n};   // every channel is an "Evil" parody
const aka=c=>c.fx||'';
function toast(text,btn,fn,ms=8000){const d=document.createElement('div');d.className='toast';const s=document.createElement('span');s.textContent=text;d.append(s);
  if(btn){const b=document.createElement('button');b.textContent=btn;b.onclick=()=>{fn();d.remove()};d.append(b)}
  $('toasts').append(d);setTimeout(()=>d.remove(),ms)}
async function copyText(t,msg){try{await navigator.clipboard.writeText(t);toast(msg||'Copied')}catch{const a=document.createElement('textarea');a.value=t;document.body.append(a);a.select();
  try{document.execCommand('copy');toast(msg||'Copied')}catch{toast('Copy failed')}a.remove()}}
function tagHtml(p){if(!p)return '';if(p.event)return '<span class="tag ev">'+esc(p.block)+'</span>';if(p.block)return '<span class="tag">'+esc(p.block)+'</span>';
  if(p.prime&&p.kind==='show')return '<span class="tag pt">Frank\'s pick</span>';return ''}

// ================= Internet Archive, through one polite queue =================
const diag={errors:[],add(u,e){this.errors.unshift(new Date().toLocaleTimeString()+' · '+(e&&e.message||e)+' · '+String(u).slice(0,90));this.errors.length=Math.min(this.errors.length,12)}};
function jsonp(url){return new Promise((res,rej)=>{const cb='ef_'+Math.random().toString(36).slice(2),s=document.createElement('script');
  const t=setTimeout(()=>{done();rej(new Error('JSONP timeout'))},20000);function done(){clearTimeout(t);delete window[cb];s.remove()}
  window[cb]=d=>{done();res(d)};s.onerror=()=>{done();rej(new Error('JSONP blocked'))};s.src=url+(url.includes('?')?'&':'?')+'callback='+cb;document.head.append(s)})}
async function getJSON(url){const ac=new AbortController(),t=setTimeout(()=>ac.abort(),20000);
  try{const r=await fetch(url,{signal:ac.signal});if(!r.ok)throw new Error('HTTP '+r.status);return await r.json()}
  catch(e){diag.add(url,e);return jsonp(url)}finally{clearTimeout(t)}}
const queue=[];let active=0;
function ia(url,urgent){return new Promise((res,rej)=>{const j={url,res,rej,tries:0};urgent?queue.unshift(j):queue.push(j);pump()})}
function pump(){while(active<2&&queue.length){const j=queue.shift();active++;run(j).finally(()=>{active--;pump()})}}
async function run(j){for(;;){try{return j.res(await getJSON(j.url))}catch(e){diag.add(j.url,e);if(++j.tries>=3)return j.rej(e);await sleep(2000*2**j.tries)}}}
const dl=(id,name)=>'https://archive.org/download/'+encodeURIComponent(id)+'/'+name.split('/').map(encodeURIComponent).join('/');

// ================= catalog =================
// Exact mode: the catalog holds every tape's file, runtime and view count.
// Live mode (no catalog): each pool is searched on archive.org and channels fill fixed blocks.
const POOLDATA={},poolState={};let exact=false,builtAt=null,INDEX=null;
// catalog/index.json lists every pool; each pool's tapes load on demand from catalog/<key>.json
const ready=(location.protocol==='file:'?Promise.resolve(null):fetch('catalog/index.json',{cache:'no-cache'}).then(r=>r.ok?r.json():null).catch(()=>null)).then(j=>{
  if(!j||!j.pools||!Object.keys(j.pools).length)return;INDEX=j;exact=true;builtAt=j.built||null});
const maxSecFor=k=>((POOLS[k]&&POOLS[k].max)||150)*60;
// ---- tidy tape names for display: drop uploader noise (Youtube ids, [Vintage VHS], quality tags), fix ALL CAPS ----
const TAGS='high quality|hq|hd|true hq|iso hq|60fps|remastered|restored|restoration|full episode|complete|full broadcast|vhs[- ]?rip|vhs rip|tv rip|tvrip|woc|dvd rip|upscaled|720p|1080p|incomplete|partial|poor quality|low quality|reupload|re-upload';
function prettyTitle(t){
  let x=String(t||'').replace(/\.(mp4|mkv|avi|ogv|mpg|m4v)$/i,'').replace(/_/g,' ');
  x=x.replace(/^(youtube|vimeo)\s*:\s*[\w-]{6,}\s*-\s*/i,'').replace(/^\[(vintage )?vhs\]\s*/i,'').replace(/^vhs (tape|recording)\s*[-:]\s*(\d{4}\s*-\s*)?/i,'').replace(/^tape\s*#?\d+\s*[-:]\s*/i,'');
  x=x.replace(new RegExp('\\s*[\\(\\[]\\s*(?:'+TAGS+')(?:\\s*[,;&]\\s*(?:'+TAGS+'))*\\s*[\\)\\]]','gi'),'');
  x=x.replace(/\s+/g,' ').replace(/[\s\-:,|]+$/,'').trim();
  if(x.length>6&&!/[a-z]/.test(x)&&/[A-Z]/.test(x))x=x.toLowerCase().replace(/(^|[\s(\[\-:"'])([a-z])/g,(m,a,b)=>a+b.toUpperCase());
  return x.length>=3?x:String(t||'')}
function loadPool(k){
  if(poolState[k])return poolState[k];
  return poolState[k]=(async()=>{
    if(!INDEX||!INDEX.pools[k])return null;
    for(let i=0;i<3;i++){try{const r=await fetch('catalog/'+encodeURIComponent(k)+'.json');if(!r.ok)throw new Error('HTTP '+r.status);const j=await r.json();
      const raw=j.items.filter(x=>!JUNK.test(x[0]+' '+x[1])).map(x=>({id:x[0],title:prettyTitle(x[1]),orig:x[1],file:x[2],len:x[3],dl:x[4]||0}));RAWITEMS[k]=raw;
      const strict=LIVEJUNK&&!(POOLS[k]&&POOLS[k].lj===false);
      // live = real broadcasts: no series sets / rips by title, and nothing longer than 3 hours or shorter than 4 minutes (those are compilations, promos and bumpers)
      POOLDATA[k]=EFEngine.prepPool(strict?raw.filter(x=>!LIVEJUNK.test(x.id+' '+x.orig)&&!BARE.test(String(x.orig).trim())&&x.len<=10800&&x.len>=240):raw.filter(x=>x.len<=14400&&(x.len>=240||POOLS[k]&&POOLS[k].lj===false&&x.len>=0)),maxSecFor(k));return POOLDATA[k]}
      catch(e){diag.add('catalog/'+k+'.json',e);await sleep(1500*(i+1))}}
    return null})().finally(()=>{poolState[k].done=true});
}
const poolsReady=c=>poolsFor(c).every(k=>!INDEX.pools[k]||(poolState[k]&&poolState[k].done));
const loadChannel=c=>Promise.all(poolsFor(c).map(loadPool));
// redraw once when a channel's tapes arrive (not on every render that asked for them)
const asked=new Set();let redrawT=0;
function wantChannel(c){if(asked.has(c.k))return;asked.add(c.k);loadChannel(c).then(()=>{clearTimeout(redrawT);redrawT=setTimeout(()=>{renderGuide();renderSide();renderOnNow();renderNow()},120)})}
const getPool=k=>POOLDATA[k]||null;
const getOdPool=k=>{if(!RAWITEMS[k])return null;return ODDATA[k]||(ODDATA[k]=EFEngine.prepPool(RAWITEMS[k],maxSecFor(k)))};

const cats={};
function liveCat(k){
  if(cats[k])return cats[k];const P=POOLS[k]||POOLS.ads;
  const p=cats[k]=(async()=>{
    let list=null;const cached=store.get('cat3_'+k,null);if(cached&&Date.now()-cached.t<864e5)list=cached.l;
    if(!list){const u='https://archive.org/advancedsearch.php?q='+encodeURIComponent(P.q)+'&fl[]=identifier&fl[]=title&fl[]=downloads&sort[]=downloads+desc&rows=1000&page=1&output=json';
      const r=await ia(u,CH[ci]&&CH[ci].k===k);
      list=r.response.docs.map(d=>[d.identifier,String(Array.isArray(d.title)?d.title[0]:d.title||d.identifier).slice(0,90),d.downloads||0]).filter(x=>!JUNK.test(x[0]+' '+x[1]));
      store.set('cat3_'+k,{t:Date.now(),l:list})}
    list.sort((a,b)=>b[2]-a[2]||(a[0]<b[0]?-1:1));
    return {list,shuf:shuffle(list.map((_,i)=>i),hash(k)),rankN:Math.max(1,Math.ceil(list.length*.2))};
  })();
  p.then(v=>{p.v=v},()=>{if(cats[k]===p)delete cats[k]});return p;
}
const liveNow=k=>cats[k]&&cats[k].v;
const isReady=c=>exact?poolsReady(c):!!liveNow(c.k);
function poolsFor(c){const s=new Set([c.k]);for(const b of CFG.blocks.concat(CFG.events))if([].concat(b.ch).includes(c.k)&&b.pool)s.add(b.pool);return [...s]}

let metaC=store.get('meta',{}),metaT;
const saveMeta=()=>{clearTimeout(metaT);metaT=setTimeout(()=>{if(!store.set('meta',metaC)){metaC={};store.set('meta',{})}},1500)};
const bad=new Set(store.get('bad',[]));
const parseLen=v=>{if(v==null)return 0;v=String(v);if(v.includes(':'))return v.split(':').reduce((a,x)=>a*60+(+x||0),0);return parseFloat(v)||0};
const base=n=>n.replace(/\.(mp4|m4v|webm|ogv|avi|mpg|mpeg|mkv|mov|flv|wmv)$/i,'').replace(/(\.ia|_512kb|\.h264)$/i,'');
async function meta(id,urgent){
  if(metaC[id])return metaC[id];
  const m=await ia('https://archive.org/metadata/'+encodeURIComponent(id),urgent);let out={x:1};
  if(m&&m.files&&!m.is_dark){const g={};
    for(const f of m.files){if(f.private||/thumb|sample|\.gif$/i.test(f.name))continue;const b=base(f.name),G=g[b]||(g[b]={len:0,best:null,r:9});
      const L=parseLen(f.length);if(L>G.len)G.len=L;
      if(/\.(mp4|m4v|webm|ogv)$/i.test(f.name)){const r=/\.ia\.mp4$|h\.264/i.test(f.name+' '+(f.format||''))?0:/\.mp4$/i.test(f.name)?1:2;if(r<G.r){G.r=r;G.best=f.name}}}
    const e=Object.values(g).filter(x=>x.best).sort((a,b)=>a.best<b.best?-1:1).slice(0,40).map(x=>[x.best,Math.round(x.len)]);
    if(e.length)out={t:String((m.metadata&&m.metadata.title)||id).slice(0,90),e}}
  metaC[id]=out;saveMeta();return out;
}

// ================= schedule =================
const slotMs=c=>c.slot*60e3,slotOf=(c,t)=>Math.floor((t-EPOCH)/slotMs(c)),slotStart=(c,s)=>EPOCH+s*slotMs(c);
const B=c=>c.slot>=60?5:3;
function liveTape(c,s,j){const bl=E.blockAt(c,slotStart(c,s));let pk=bl.pool,P=liveNow(pk);
  if(!P){if(pk!==c.k)liveCat(pk).catch(()=>{});pk=c.k;P=liveNow(pk)}
  if(!P||!P.list.length)return null;const x=s*B(c)+j,N=P.list.length;
  return {pool:pk,bl,tape:P.list[bl.mode==='best'?mod(x,P.rankN):P.shuf[mod(x,N)]]}}
function programs(c,a,b){
  if(exact){if(!poolsReady(c)){wantChannel(c);return null}return E.programs(c,a,b,getPool)}
  if(!liveNow(c.k))return null;const out=[];
  for(let s=slotOf(c,a);slotStart(c,s)<b;s++){const r=liveTape(c,s,0);if(!r)continue;const seg=segCache.get(c.k+':'+s),sh=seg&&seg.v&&seg.v.find(x=>x.kind==='show');
    const m=metaC[r.tape[0]];
    out.push({kind:'show',start:slotStart(c,s),end:slotStart(c,s+1),title:sh?sh.title:r.tape[1],len:sh?sh.len:(m&&m.e?m.e[0][1]:0),id:r.tape[0],dl:r.tape[2],block:r.bl.name,prime:r.bl.prime,event:r.bl.event,pool:r.pool})}
  return out;
}
const progAt=(c,t)=>{const p=programs(c,t,t+1);return p&&p[0]};
const segCache=new Map();
function keep(key,p){p.then(v=>{p.v=v},()=>segCache.delete(key));segCache.set(key,p);if(segCache.size>400)segCache.delete(segCache.keys().next().value);return p}
function segKey(c,t){if(exact){const p=progAt(c,t);return c.k+'@'+(p?p.start:0)}return c.k+':'+slotOf(c,t)}
function segments(c,t){
  if(exact){const p=progAt(c,t),key=c.k+'@'+(p?p.start:0);if(segCache.has(key))return segCache.get(key);
    return keep(key,(async()=>{const segs=[];if(!p){segs.push({kind:'card',c,t0:t,t1:t+60e3});return segs}
      if(p.kind==='show'){let it={id:p.id,title:p.title,file:p.file,off:p.off};
        if(bad.has(it.id)){const items=(getPool(p.pool)||{items:[]}).items;for(let j=0;j<items.length;j++){const x=items[(hash(key)+j)%items.length];if(!bad.has(x.id)&&x.len*1000>=p.len*.5){it={...x,off:x.off||0};break}}}
        segs.push({kind:'show',c,id:it.id,title:it.title,len:p.len/1000,url:dl(it.id,it.file),off:it.off||0,t0:p.start,t1:p.start+p.len,block:p.block,prime:p.prime,event:p.event})}
      await fillBreak(c,segs,p.start+p.len,p.end,hash(key),p.pool);return segs})())}
  const s=slotOf(c,t),key=c.k+':'+s;if(segCache.has(key))return segCache.get(key);
  return keep(key,(async()=>{
    await liveCat(c.k);const t0=slotStart(c,s),t1=t0+slotMs(c),segs=[];let tt=t0,pool=c.k;
    for(let j=0;j<B(c)&&t1-tt>MIN_FILL;j++){const r=liveTape(c,s,j);if(!r)break;pool=r.pool;const [id,title]=r.tape;if(bad.has(id))continue;
      let m;try{m=await meta(id,true)}catch{continue}if(!m||m.x)continue;
      const [name,len]=m.e[hash(id+':'+s)%m.e.length],end=len>0?Math.min(t1,tt+len*1000):t1;
      segs.push({kind:'show',c,id,title:m.t||title,len,url:dl(id,name),t0:tt,t1:end,block:r.bl.name,prime:r.bl.prime,event:r.bl.event});tt=end}
    await fillBreak(c,segs,tt,t1,hash(key),pool);return segs})());
}
async function fillBreak(c,segs,t,t1,seed,pool){
  const ak=adKey(c,pool);
  if(!ak){if(t<t1)segs.push({kind:'card',gap:1,c,t0:t,t1});return}
  try{if(exact){await loadPool(ak);const items=((getPool(ak)||getPool('ads')||{items:[]}).items);
      for(let k=0;k<6&&t1-t>3e3&&items.length;k++){const a=items[(seed+k*7919)%items.length];if(bad.has(a.id))continue;
        const end=Math.min(t1,t+a.len*1000);segs.push({kind:'ad',c,id:a.id,title:a.title,url:dl(a.id,a.file),off:a.off||0,t0:t,t1:end});t=end}}
    else{const P=await liveCat(ak);
      for(let k=0;k<4&&t1-t>3e3&&P.list.length;k++){const [id]=P.list[P.shuf[(seed+k)%P.list.length]];if(bad.has(id))continue;
        let m;try{m=await meta(id,true)}catch{continue}if(!m||m.x)continue;const [name,len]=m.e[0],end=len>0?Math.min(t1,t+len*1000):t1;
        segs.push({kind:'ad',c,id,title:m.t,url:dl(id,name),t0:t,t1:end});t=end}}
  }catch{}
  if(t<t1)segs.push({kind:'card',gap:1,c,t0:t,t1});
}

// ================= state =================
let vod=null,power=false,ci=Math.max(0,CH.findIndex(c=>'ch'+c.n===location.hash.slice(1)));
if(!/^#ch\d+$/.test(location.hash))ci=store.get('ci',0)%CH.length;
let lastCi=ci,delay=0,pausedAt=0,cur=null,loadTok=0,lastSeek=0,waiting=false;
let vcrUntil=0,vol=store.get('vol',0.8),muted=false,favs=new Set(store.get('favs',[])),favOnly=false;
let reminders=store.get('rem2',[]),guideOff=0,scanT=0,sleepAt=0,sleepIdx=0;
const vid=$('vid');vid.volume=vol;$('vol').value=vol;
const viewTime=()=>(pausedAt||Date.now())-delay;


// ================= mono audio (some tapes only have sound in the left ear) =================
let mono=store.get('mono',false),actx=null,mixer=null,limiter=null,monoOk=false;
function monoGraph(){
  if(actx)return true;
  try{const A=window.AudioContext||window.webkitAudioContext;actx=new A();
    const src=actx.createMediaElementSource(vid);mixer=actx.createGain();
    limiter=actx.createDynamicsCompressor();limiter.threshold.value=-3;limiter.knee.value=0;limiter.ratio.value=20;limiter.attack.value=.003;limiter.release.value=.12;
    src.connect(mixer);return true}catch{actx=null;return false}}
function applyMono(){
  $('monoBtn').classList.toggle('on',mono);$('monoBtn').setAttribute('aria-pressed',String(mono));
  if(!actx)return;
  mixer.disconnect();limiter.disconnect();
  if(mono){mixer.channelCount=1;mixer.channelCountMode='explicit';mixer.channelInterpretation='speakers';mixer.gain.value=1.4;mixer.connect(limiter);limiter.connect(actx.destination)}
  else{mixer.channelCountMode='max';mixer.channelInterpretation='speakers';mixer.gain.value=1;mixer.connect(actx.destination)}
  if(actx.state==='suspended')actx.resume().catch(()=>{})}
let monoBusy=false;
// The mono mixer needs a video the browser may read (CORS). Check that first, so a server that says no can never leave the player silent or broken.
async function monoAllowed(url){
  if(!url)return true;const ac=new AbortController(),t=setTimeout(()=>ac.abort(),8000);
  try{const r=await fetch(url,{headers:{Range:'bytes=0-0'},mode:'cors',signal:ac.signal});ac.abort();return r.ok||r.status===206}catch{return false}finally{clearTimeout(t)}}
async function toggleMono(){
  if(monoBusy)return;
  if(mono){mono=false;store.set('mono',false);applyMono();toast('Stereo audio');return}
  if(!actx){
    monoBusy=true;const url=vod?vod.url:(cur&&cur.kind!=='card'&&cur.url)||null;
    const ok=await monoAllowed(url);monoBusy=false;
    if(!ok){toast('Mono can\'t be used on this tape: the video server blocked it. Nothing changed.');return}
    vid.crossOrigin='anonymous';
    if(!monoGraph()){vid.removeAttribute('crossorigin');toast('Mono isn\'t supported in this browser');return}
    mono=true;store.set('mono',true);applyMono();toast('Mono audio on: left and right are mixed together');
    // reload the current tape with the mixer attached
    if(vod){const t=vid.currentTime;vid.src=vod.url;vid.onloadedmetadata=()=>{vid.currentTime=t;vid.play().catch(()=>{})}}
    else if(cur&&cur.kind!=='card')load(cur);
    return}
  mono=true;store.set('mono',true);applyMono();toast('Mono audio on: left and right are mixed together')}
vid.addEventListener('playing',()=>{if(vod&&vod.it&&vod.it.grp)vod.it.grp.forEach(x=>x._t=0);monoOk=true;if(actx&&actx.state==='suspended')actx.resume().catch(()=>{})});
mono=false;store.set('mono',false);   // mono starts off each visit so a server without CORS can never break loading

// ---- low-end mode: turns off animations, glow and the animated static. Auto-detects weak machines; Settings can override ----
const LITE_AUTO=(navigator.hardwareConcurrency||8)<=4||(navigator.deviceMemory||8)<=4||matchMedia('(prefers-reduced-motion: reduce)').matches;
let LITE=store.get('lite','on')==='auto'?LITE_AUTO:store.get('lite','on')==='on';
function applyLite(){LITE=store.get('lite','on')==='auto'?LITE_AUTO:store.get('lite','on')==='on';document.body.classList.toggle('lite',LITE)}
applyLite();
// ================= static =================
const nctx=$('noise').getContext('2d');
function noise(ms=350){$('noise').classList.add('on');if(LITE){setTimeout(()=>$('noise').classList.remove('on'),160);return}const end=performance.now()+ms;
  (function f(){const img=nctx.createImageData(160,120),d=img.data;for(let i=0;i<d.length;i+=4){d[i]=d[i+1]=d[i+2]=Math.random()*255|0;d[i+3]=255}
    nctx.putImageData(img,0,0);if(performance.now()<end)requestAnimationFrame(f);else $('noise').classList.remove('on')})()}

// ================= playback =================
let osdT;
function osd(){const c=CH[ci],p=progAt(c,viewTime());
  $('osd').innerHTML=esc(chNum(c)+' '+nm(c).toUpperCase())+'<small>'+(p&&p.block?esc(p.block)+' · ':'')+esc(cur&&cur.kind==='show'?cur.title:p?p.title:'')+'</small>';$('osd').classList.add('show');
  clearTimeout(osdT);osdT=setTimeout(()=>$('osd').classList.remove('show'),4500)}
function showCard(h,p1,p2){$('cardH').textContent=h;$('cardP1').textContent=p1||'';$('cardP2').textContent=p2||'';$('card').classList.add('show')}
const hideCard=()=>{$('card').classList.remove('show');stopAd()};
function nextShow(){const c=CH[ci],t=viewTime(),p=segCache.get(segKey(c,t));
  if(p&&p.v){const n=p.v.find(x=>x.kind==='show'&&x.t0>t);if(n)return{title:n.title,at:n.t0,block:n.block}}
  const ps=programs(c,t,t+6*36e5);const n=ps&&ps.find(x=>x.start>t&&x.kind==='show');return n?{title:n.title,at:n.start,block:n.block}:{title:'…',at:t}}

// ---- Evil Frank commercials: silent canvas ads that fill gaps. Scenes come from the clock so everyone sees the same one. ----
const AD_SCENES=[
 {k:'DINER',a:['EVIL FRANK\'S DINER','OPEN ALL NIGHT','BOTTOMLESS GRAVY','WE NEVER CLOSE. WE CANNOT.'],bg:'#2a0004',fg:'#ffd23f'},
 {k:'TAPE',a:['TAPE TRADE-IN','BRING A VHS','LEAVE WITH A DIFFERENT VHS','NO QUESTIONS ASKED'],bg:'#00182a',fg:'#7df9ff'},
 {k:'STATION',a:['EVIL FRANK TV','24 HOURS A DAY','FORGOTTEN TAPES','YOU ARE ALREADY WATCHING'],bg:'#1a0020',fg:'#ff6bd6'},
 {k:'BE KIND',a:['PLEASE REWIND','BE KIND','OTHERWISE FRANK','WILL KNOW'],bg:'#0a2000',fg:'#9dff4a'},
 {k:'CALL',a:['CALL NOW','1-800-EVIL-TAPE','OPERATORS ARE STANDING BY','STANDING VERY STILL'],bg:'#2a1400',fg:'#ffa530'},
 {k:'SALE',a:['FRANK\'S TAPE SALE','EVERYTHING MUST GO','ESPECIALLY THE BASEMENT','TODAY ONLY. ALSO TOMORROW.'],bg:'#2a0000',fg:'#ff4d4d'},
 {k:'MATTRESS',a:['FRANK\'S MATTRESS BARN','SLEEP LIKE YOU\'RE DEAD','QUEEN SIZE. KING SIZE. FRANK SIZE.','FINANCING FOR YOUR SOUL'],bg:'#101a2a',fg:'#8fd3ff'},
 {k:'PIZZA',a:['PIZZA FRANK','30 MINUTES OR LESS','OR YOU GET A DIFFERENT PIZZA','WE KNOW WHERE YOU LIVE'],bg:'#2a1000',fg:'#ffb347'},
 {k:'CARS',a:['EVIL FRANK AUTO','NO MONEY DOWN','NO BRAKES EITHER','TELL THEM FRANK SENT YOU'],bg:'#1a1a1a',fg:'#ff8a8a'},
 {k:'LAWYER',a:['HURT IN A BASEMENT?','CALL FRANK & ASSOCIATES','WE FIGHT FOR YOU','WE ARE ALSO THE BASEMENT'],bg:'#0a1a14',fg:'#7dffb0'},
 {k:'PSA',a:['A PUBLIC SERVICE MESSAGE','DO NOT TOUCH THE TRACKING KNOB','YOU DON\'T KNOW WHAT IT DOES','NEITHER DO WE'],bg:'#1a1a00',fg:'#fff35c'},
 {k:'SNACK',a:['CRUNCHY FRANK CEREAL','PART OF THIS BALANCED BREAKFAST','NOW WITH 40% MORE MARSHMALLOW','AND 60% LESS WARRANTY'],bg:'#2a0a1a',fg:'#ff9ae0'},
 {k:'PHONE',a:['FRANK MOBILE','UNLIMITED TALK','UNLIMITED TEXT','LIMITED HOPE'],bg:'#001a2a',fg:'#5cf0ff'},
 {k:'TOY',a:['THE BRAND NEW FRANK DOLL','HE TALKS. HE BLINKS.','BATTERIES NOT INCLUDED','HE DOES NOT NEED THEM'],bg:'#200020',fg:'#e08cff'},
 {k:'WEATHER',a:['FRANK WEATHER','TONIGHT: DARK','TOMORROW: DARKER','WEEKEND: CHANCE OF FRANK'],bg:'#0a1020',fg:'#9fb8ff'},
 {k:'HOTLINE',a:['LONELY TONIGHT?','CALL THE FRANK HOTLINE','HE ANSWERS ON THE FIRST RING','HE IS ALREADY IN THE ROOM'],bg:'#2a0010',fg:'#ff6b9a'}];
let adRaf=0,adTok=0;
function stopAd(){adTok++;cancelAnimationFrame(adRaf);const c=$('evilAd');if(c)c.classList.remove('show')}
function playAd(seg,n){
  const cv=$('evilAd'),g=cv.getContext('2d'),tok=++adTok;cv.classList.add('show');
  const W=cv.width,H=cv.height,SLOT=7000;let last=0;
  (function f(){if(tok!==adTok)return;const pn=performance.now();if(pn-last<1000){adRaf=requestAnimationFrame(f);return}last=pn;const now=viewTime(),idx=Math.floor((now-seg.t0)/SLOT),sc=AD_SCENES[(Math.floor(seg.t0/SLOT)+idx+AD_SCENES.length*9)%AD_SCENES.length],
      ph=((now-seg.t0)%SLOT)/SLOT,line=Math.min(sc.a.length-1,Math.floor(ph*sc.a.length)),lp=(ph*sc.a.length)%1;
    g.fillStyle=sc.bg;g.fillRect(0,0,W,H);
    // moving stripes
    // big text with RGB split
    const t=sc.a[line],sz=Math.min(54,W/(t.length*.62));g.font='400 '+sz+'px "VT323",monospace';g.textAlign='center';g.textBaseline='middle';
    g.fillStyle=sc.fg;g.fillText(t,W/2,H/2);
    g.font='400 22px "VT323",monospace';g.fillStyle='#fff';g.fillText('A MESSAGE FROM EVIL FRANK',W/2,H*.16);
    g.fillStyle='rgba(255,255,255,.7)';g.fillText('UP NEXT '+hm(n.at)+' · '+(n.block?n.block+': ':'')+n.title,W/2,H*.9);
    // scanlines + grain
    adRaf=requestAnimationFrame(f)})()}
function load(seg){
  cur=seg;const tok=++loadTok;hideCard();
  if(seg.kind==='card'){vid.pause();vid.removeAttribute('src');vid.load();const n=nextShow();
    if(seg.gap){playAd(seg,n);renderNow();return}
    showCard('EVIL FRANK TV',chNum(seg.c)+' '+nm(seg.c).toUpperCase()+' · DON\'T TOUCH THAT DIAL','UP NEXT '+hm(n.at)+' · '+(n.block?n.block+': ':'')+n.title);renderNow();return}
  vid.src=seg.url;vid.muted=muted;
  const fail=setTimeout(()=>tok===loadTok&&markBad(seg,'timed out'),25000);
  vid.onloadedmetadata=()=>{clearTimeout(fail);if(tok!==loadTok)return;const exp=(viewTime()-seg.t0)/1000+(seg.off||0);
    if(exp>1&&exp<vid.duration-1)vid.currentTime=exp;lastSeek=Date.now();if(!pausedAt)vid.play().catch(()=>{})};
  vid.onerror=()=>{clearTimeout(fail);if(tok!==loadTok)return;
    markBad(seg,'video error '+(vid.error&&vid.error.code))};
  renderNow();
}
function markBad(seg,why){if(!seg||!seg.id)return;bad.add(seg.id);store.set('bad',[...bad].slice(-5000));diag.add(seg.url||seg.id,why||'skipped');
  segCache.clear();cur=null;showCard('PLEASE STAND BY','FRANK IS FIXING THE TAPE','')}
vid.addEventListener('ended',()=>{if(vod){if(odQ.i+1<odQ.list.length){toast('Up next: '+odQ.list[odQ.i+1].t);setTimeout(()=>vod&&odStep(1),1500);return}toast('That\'s the end of the list. Pick something else below.');stopDemand();return}if(cur&&cur.kind!=='card'){const n=nextShow();showCard('EVIL FRANK TV','WE\'LL BE RIGHT BACK. PROBABLY.','UP NEXT '+hm(n.at)+' · '+n.title)}});
vid.addEventListener('playing',hideCard);

async function tick(){
  if(!power||vod||odmode)return;
  const c=CH[ci],t=viewTime();
  if(!pausedAt){
    if(!isReady(c)){if(!waiting){waiting=true;if(!cur)showCard('EVIL FRANK TV','TUNING '+chNum(c)+' '+nm(c).toUpperCase()+'…','FRANK IS ADJUSTING THE ANTENNA');
      try{await ready;if(exact)await loadChannel(c);else await liveCat(c.k)}catch{showCard('NO SIGNAL','FRANK ATE THE SIGNAL. THE ARCHIVE ISN\'T ANSWERING.','RETRYING… (SETTINGS › SIGNAL CHECK EXPLAINS WHY)')}waiting=false}return}
    const p=segments(c,t);
    if(!p.v){if(!waiting){waiting=true;if(!cur)showCard('EVIL FRANK TV','TUNING '+chNum(c)+' '+nm(c).toUpperCase()+'…','FRANK IS ADJUSTING THE ANTENNA');
      try{await p}catch{showCard('NO SIGNAL','FRANK ATE THE SIGNAL','RETRYING…')}waiting=false}return}
    const seg=p.v.find(x=>t>=x.t0&&t<x.t1);
    if(seg&&seg!==cur)load(seg);
    else if(seg&&seg.kind!=='card'&&vid.readyState>=2&&!vid.seeking&&!vid.ended&&Date.now()-lastSeek>15000){
      const exp=(t-seg.t0)/1000+(seg.off||0);if(Math.abs(vid.currentTime-exp)>12&&exp<vid.duration-1){vid.currentTime=exp;lastSeek=Date.now()}}
    const last=p.v[p.v.length-1];if(last&&last.t1-t<120e3)segments(c,last.t1+1);
  }
  const n=nextShow(),un=$('upnext');
  if(cur&&(cur.kind==='ad'||(cur.kind==='show'&&cur.t1-t<30e3))){un.innerHTML='<b>NEXT ON EVIL FRANK · '+esc(hm(n.at))+(n.block?' · '+esc(n.block.toUpperCase()):'')+'</b>'+esc(n.title);un.classList.add('show')}else un.classList.remove('show');
  // VCR on-screen readout
  const vc=$('vcr'),sec=Math.max(0,Math.floor(vid.currentTime||0)),ctr='SP '+Math.floor(sec/3600)+':'+String(Math.floor(sec/60)%60).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
  if(pausedAt){vc.innerHTML='❚❚ PAUSE<small>'+ctr+'</small>';vc.classList.add('show')}
  else if(Date.now()<vcrUntil&&cur&&cur.kind!=='card'){vc.innerHTML=(delay>2000?'◀◀ −'+clk(delay):'PLAY ▶')+'<small>'+ctr+'</small>';vc.classList.add('show')}
  else vc.classList.remove('show');
  const behind=delay+(pausedAt?Date.now()-pausedAt:0);
  $('liveBtn').classList.toggle('behind',behind>2000);
  $('liveTxt').textContent=behind>2000?'−'+clk(behind)+' · Go live':'LIVE';
}
const clk=ms=>{const s=Math.round(ms/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')};

// ================= controls =================
const ICON={pause:'<path d="M8 5v14M16 5v14"/>',play:'<path d="M7 5l12 7-12 7z" fill="currentColor"/>',vol:'<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/>',mute:'<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/>'};
function setPower(on){power=on;$('power').hidden=on;
  if(on)tune(ci,true);else{loadTok++;vid.pause();vid.removeAttribute('src');vid.load();cur=null;stopScan();renderNow();$('bug').textContent='';document.title=TITLE;renderSide();renderOnNow()}}
const list=()=>favOnly&&favs.size?CH.filter(c=>favs.has(c.k)):CH;
function tune(i,keep){if(odmode)setOdMode(false);if(vod){vod=null;$('odBar').hidden=true}if(!power){power=true;$('power').hidden=true}
  i=mod(i,CH.length);if(i!==ci)lastCi=ci;ci=i;store.set('ci',ci);const c=CH[ci];
  try{history.replaceState(null,'','#ch'+c.n)}catch{}
  if(!keep){delay=0;pausedAt=0;setPauseIcon()}
  cur=null;loadTok++;hideCard();noise();vcrUntil=Date.now()+4500;if(!exact)for(const k of poolsFor(c))liveCat(k).catch(()=>{});
  $('bug').textContent='EF · '+c.n;document.title=chNum(c)+' '+nm(c)+' · Evil Frank TV';osd();renderGuide();renderNow();renderSide();renderOnNow();syncChannelUi();closeSide();tick()}
function syncChannelUi(){const c=CH[ci];$('chLbl').textContent='CH '+chNum(c);$('favBtn').textContent=(favs.has(c.k)?'★ Unfavorite ':'☆ Favorite ')+nm(c)}
function step(d){const L=list(),pos=L.indexOf(CH[ci]),nx=L[mod((pos<0?0:pos)+d,L.length)];tune(CH.indexOf(nx))}
function tuneNum(n){const i=CH.findIndex(c=>c.n===n);if(i>=0)tune(i);else toast('Channel '+n+' — no signal')}
function setPauseIcon(){$('pauseIc').innerHTML=pausedAt?ICON.play:ICON.pause;$('pauseBtn').setAttribute('aria-label',pausedAt?'Play':'Pause')}
function togglePause(){if(vod){vid.paused?vid.play().catch(()=>{}):vid.pause();return}if(!power)return setPower(true);vcrUntil=Date.now()+3000;if(pausedAt){delay+=Date.now()-pausedAt;pausedAt=0;vid.play().catch(()=>{})}else{pausedAt=Date.now();vid.pause()}setPauseIcon()}
function goLive(){if(odmode)return exitOd();if(vod)return exitDemand();if(!power)return setPower(true);delay=0;pausedAt=0;setPauseIcon();cur=null;loadTok++;tick()}
function shift(ms){if(vod){vid.currentTime=Math.max(0,vid.currentTime+ms/1000);return}if(!power)return;vcrUntil=Date.now()+2500;delay=Math.max(0,delay-ms);
  if(!pausedAt&&cur&&cur.kind!=='card'){const t=viewTime();if(t>=cur.t0&&t<cur.t1){vid.currentTime=(t-cur.t0)/1000+(cur.off||0);lastSeek=Date.now()}else cur=null}tick()}
function setVol(v){vol=Math.min(1,Math.max(0,v));vid.volume=vol;$('vol').value=vol;store.set('vol',vol);if(muted)toggleMute()}
function toggleMute(){muted=!muted;vid.muted=muted;$('muteBtn').classList.toggle('on',muted);$('muteIc').innerHTML=muted?ICON.mute:ICON.vol}
const SIZES=[[640,'S'],[860,'M'],[1100,'L'],[1600,'XL']];
function setSize(px){document.documentElement.style.setProperty('--box',px+'px');store.set('size',px);$('sizeBtn').textContent='Player size: '+((SIZES.find(x=>x[0]===px)||[0,'L'])[1])}
function full(){try{document.fullscreenElement?document.exitFullscreen():($('box').requestFullscreen||$('box').webkitRequestFullscreen).call($('box'))}catch{try{vid.webkitEnterFullscreen()}catch{}}}
function toggleFav(c=CH[ci]){favs.has(c.k)?favs.delete(c.k):favs.add(c.k);store.set('favs',[...favs]);syncChannelUi();renderGuide();renderSide()}
function stopScan(){clearInterval(scanT);scanT=0;$('scanBtn').classList.remove('on');$('scanBtn').textContent='Scan channels'}
function toggleScan(){if(scanT)return stopScan();if(!power)setPower(true);scanT=setInterval(()=>step(1),8000);$('scanBtn').classList.add('on');$('scanBtn').textContent='Stop scanning'}
const SLEEPS=[0,15,30,60,90];
function cycleSleep(){sleepIdx=(sleepIdx+1)%SLEEPS.length;const m=SLEEPS[sleepIdx];sleepAt=m?Date.now()+m*60e3:0;$('sleepBtn').textContent='Sleep timer: '+(m?m+' min':'off');$('sleepBtn').classList.toggle('on',!!m)}
function info(){if(!cur||!cur.id)return toast('Nothing playing yet');
  toast((cur.kind==='ad'?'Commercial: ':(cur.block?cur.block+': ':''))+cur.title+' · '+hm(cur.t0)+'–'+hm(cur.t1),'Open tape',()=>window.open('https://archive.org/details/'+cur.id,'_blank','noopener'),12000)}
function closeMenu(){$('menu').hidden=true;$('moreBtn').setAttribute('aria-expanded','false')}

$('power').onclick=()=>setPower(true);
$('chUp').onclick=()=>{stopScan();step(1)};$('chDown').onclick=()=>{stopScan();step(-1)};$('chLbl').onclick=()=>{tab('Guide');$('sGuide').scrollIntoView({behavior:'smooth'})};
$('lastBtn').onclick=()=>tune(lastCi);
$('pauseBtn').onclick=togglePause;$('liveBtn').onclick=goLive;
$('back10').onclick=()=>shift(-10000);$('fwd10').onclick=()=>shift(10000);
$('muteBtn').onclick=toggleMute;$('monoBtn').onclick=toggleMono;$('vol').oninput=e=>setVol(+e.target.value);
$('sizeBtn').onclick=()=>{const i=SIZES.findIndex(x=>x[0]===store.get('size',1100));setSize(SIZES[(i+1)%SIZES.length][0])};
// surprise me, picture-in-picture
function surprise(){const L=list().filter(c=>c!==CH[ci]);if(!L.length)return;stopScan();tune(CH.indexOf(L[Math.random()*L.length|0]))}
$('surpriseBtn').onclick=surprise;
async function pip(){try{if(document.pictureInPictureElement)await document.exitPictureInPicture();else{if(!power)setPower(true);await vid.requestPictureInPicture()}}catch{toast('Picture in picture isn\'t available here')}}
if(!document.pictureInPictureEnabled)$('pipBtn').hidden=true;$('pipBtn').onclick=pip;
$('menu').addEventListener('click',e=>{if(e.target.closest('button'))setTimeout(closeMenu,60)});
$('aboutBtn').onclick=()=>$('help').classList.add('show');
$('fullBtn').onclick=full;$('box').addEventListener('dblclick',full);
$('moreBtn').onclick=e=>{e.stopPropagation();const h=!$('menu').hidden;$('menu').hidden=h;$('moreBtn').setAttribute('aria-expanded',String(!h))};
document.addEventListener('click',e=>{if(!e.target.closest('.more'))closeMenu()});
$('favBtn').onclick=()=>toggleFav();$('scanBtn').onclick=toggleScan;$('sleepBtn').onclick=cycleSleep;
$('wideBtn').onclick=()=>{const w=$('box').classList.toggle('wide');$('wideBtn').textContent='Box shape: '+(w?'16:9':'4:3');store.set('wide',w)};
$('infoBtn').onclick=()=>{closeMenu();info()};
$('copyLinkBtn').onclick=()=>{closeMenu();copyText(location.href.split('#')[0]+'#ch'+CH[ci].n,'Link to channel '+CH[ci].n+' copied')};
$('skipBtn').onclick=()=>{closeMenu();if(cur&&cur.id){markBad(cur,'skipped by viewer');toast('Skipped that tape')}else toast('Nothing to skip')};
$('helpBtn').onclick=()=>$('help').classList.add('show');$('helpClose').onclick=$('helpX').onclick=()=>$('help').classList.remove('show');

let numBuf='',numT;
document.addEventListener('keydown',e=>{
  if(e.target.matches('input,select,textarea')||e.ctrlKey||e.metaKey||e.altKey)return;const k=e.key;
  if(k==='ArrowUp'){e.preventDefault();stopScan();step(1)}else if(k==='ArrowDown'){e.preventDefault();stopScan();step(-1)}
  else if(k==='ArrowLeft')shift(-10000);else if(k==='ArrowRight')shift(10000);
  else if(k===' '&&!e.target.matches('button')){e.preventDefault();togglePause()}else if(k==='Backspace'){e.preventDefault();tune(lastCi)}
  else if(e.shiftKey&&/^Digit[1-4]$/.test(e.code))setSize([640,860,1100,1600][+e.code.slice(5)-1]);
  else if(/^[0-9]$/.test(k)){numBuf+=k;$('osd').textContent=numBuf.padEnd(2,'-');$('osd').classList.add('show');clearTimeout(numT);
    numT=setTimeout(()=>{const n=+numBuf;numBuf='';stopScan();tuneNum(n)},numBuf.length>=2?150:1300)}
  else if(k==='+'||k==='=')setVol(vol+0.05);else if(k==='-')setVol(vol-0.05);
  else ({m:toggleMute,o:toggleMono,f:full,i:info,l:goLive,r:surprise,p:pip,g:()=>tab('Guide'),s:toggleScan,'*':()=>toggleFav(),'?':()=>$('help').classList.toggle('show'),escape:()=>{$('help').classList.remove('show');closeMenu();closeSide()}})[k.toLowerCase()]?.();
});
window.addEventListener('hashchange',()=>{const i=CH.findIndex(c=>'ch'+c.n===location.hash.slice(1));if(i>=0&&i!==ci)tune(i)});

// ================= tabs =================
function tab(n){for(const t of ['Guide','Sched','Lib','Demand','Set']){$('s'+t).hidden=t!==n;$('t'+t).classList.toggle('on',t===n);$('t'+t).setAttribute('aria-selected',String(t===n))}
  if(n==='Sched')renderSched();if(n==='Lib')renderLib();if(n==='Demand')renderDemand();if(n==='Guide')renderGuide();if(n==='Set')renderSet()}
$('tGuide').onclick=()=>tab('Guide');$('tSched').onclick=()=>tab('Sched');$('tLib').onclick=()=>tab('Lib');$('tDemand').onclick=()=>tab('Demand');$('odNav').onclick=()=>{odmode?exitOd():setOdMode(true)};$('tSet').onclick=()=>tab('Set');

// ================= guide =================
const U=5*60e3,COLS=36;
function renderGuide(){
  if($('sGuide').hidden)return;
  const H=30*60e3,start=Math.floor(Date.now()/H)*H+guideOff*3*36e5,end=start+COLS*U,now=Date.now();
  let h='<div class="th ch">'+esc(new Date(start).toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'}))+'</div>';
  for(let i=0;i<6;i++)h+='<div class="th" style="grid-column:span 6">'+esc(hm(start+i*H))+'</div>';
  const q=$('search').value.trim().toLowerCase();
  for(const c of CH){
    if(favOnly&&favs.size&&!favs.has(c.k))continue;
    const ps=programs(c,start,end);
    if(q&&!(nm(c).toLowerCase().includes(q)||String(c.n)===q)&&!(ps&&ps.some(p=>(p.title+' '+(p.block||'')).toLowerCase().includes(q))))continue;
    const i=CH.indexOf(c);
    h+='<div class="ch'+(i===ci&&power?' cur':'')+'" data-i="'+i+'"><button class="star'+(favs.has(c.k)?' fav':'')+'" data-fav="'+c.k+'" aria-label="Favorite '+esc(nm(c))+'">★</button><span class="num">'+c.n+'</span><span>'+esc(nm(c))+'</span></div>';
    if(!ps){h+='<div class="p muted" style="grid-column:span '+COLS+'">'+(exact||cats[c.k]?'Adjusting antenna…':'No signal — retrying')+'</div>';continue}
    if(!ps.length){h+='<div class="p muted" style="grid-column:span '+COLS+'">No tapes found</div>';continue}
    let used=0;
    for(const p of ps){const a=Math.max(start,p.start),b=Math.min(end,p.end),span=Math.min(COLS-used,Math.round((b-a)/U));if(span<1)continue;used+=span;
      const isNow=now>=p.start&&now<p.end,rem=reminders.some(r=>r.k===c.k&&r.at===p.start),hit=q&&(p.title+' '+(p.block||'')).toLowerCase().includes(q);
      h+='<div class="p'+(isNow?' now':'')+(rem?' rem':'')+(hit?' hit':'')+(p.prime&&!p.block?' pt':'')+'" style="grid-column:span '+span+'" data-i="'+i+'" data-at="'+p.start+'" data-end="'+p.end+'" data-t="'+esc(p.title)+'" title="'+esc((p.block?p.block+' · ':'')+p.title+' · '+hm(p.start))+'">'+(span>=4&&p.block?tagHtml(p):'')+esc(p.title)+'<span>'+esc(hm(p.start))+(isNow?' · on now':'')+'</span></div>'}
    if(used<COLS)h+='<div style="grid-column:span '+(COLS-used)+'"></div>';
  }
  $('grid').innerHTML=h;
}
$('grid').addEventListener('click',e=>{
  const f=e.target.closest('[data-fav]');if(f)return toggleFav(CH.find(x=>x.k===f.dataset.fav));
  const p=e.target.closest('[data-i]');if(!p)return;const i=+p.dataset.i,c=CH[i],now=Date.now();
  if(!p.dataset.at||(now>=+p.dataset.at&&now<+p.dataset.end)){stopScan();tune(i);$('box').scrollIntoView({behavior:'smooth',block:'center'});return}
  if(+p.dataset.at<now)return toast('That already aired');
  toggleReminder(c,+p.dataset.at,p.dataset.t);
});
function toggleReminder(c,at,title){const ix=reminders.findIndex(r=>r.k===c.k&&r.at===at);
  if(ix>=0){reminders.splice(ix,1);toast('Reminder removed')}else{reminders.push({k:c.k,at,title:String(title||'')});toast('Reminder set: '+dayName(at)+' '+hm(at)+' on '+chNum(c)+' '+nm(c))}
  store.set('rem2',reminders);renderGuide();if(!$('sSched').hidden)renderSched()}
$('gPrev').onclick=()=>{guideOff--;renderGuide()};$('gNext').onclick=()=>{guideOff++;renderGuide()};$('gNow').onclick=()=>{guideOff=0;renderGuide()};
$('favOnly').onclick=$('sideFav').onclick=()=>{favOnly=!favOnly;$('favOnly').classList.toggle('on',favOnly);$('sideFav').classList.toggle('on',favOnly);if(favOnly&&!favs.size)toast('Tap ★ next to a channel to favorite it');renderGuide();renderSide()};
let searchT;$('search').oninput=()=>{clearTimeout(searchT);searchT=setTimeout(()=>{renderGuide();renderResults()},200)};
let found=[];
function renderResults(){const q=$('search').value.trim().toLowerCase(),now=Date.now();found=[];
  if(q.length>=3)for(const c of CH){const ps=programs(c,now,now+48*36e5);if(ps)for(const p of ps)if(p.kind==='show'&&(p.title+' '+(p.block||'')).toLowerCase().includes(q))found.push({c,p})}
  found.sort((a,b)=>a.p.start-b.p.start);found=found.slice(0,25);
  $('results').innerHTML=found.map((r,i)=>'<button data-r="'+i+'">'+esc(dayName(r.p.start)+' '+hm(r.p.start)+(r.p.start<=now?' (on now)':'')+' · '+chNum(r.c)+' '+nm(r.c)+' · '+(r.p.block?r.p.block+': ':'')+r.p.title)+'</button>').join('')+(q.length>=3&&!found.length?'<span class="muted">Nothing in the next 48 hours.</span>':'')}
$('results').onclick=e=>{const b=e.target.closest('[data-r]');if(!b)return;const r=found[+b.dataset.r];if(Date.now()>=r.p.start)tune(CH.indexOf(r.c));else toggleReminder(r.c,r.p.start,r.p.title)};

// ================= coming up strip =================
let chips=[];
function renderStrip(){if(!$('strip')||!$('chips'))return;
  const now=Date.now(),until=now+20*36e5,seen=new Map();
  for(const c of CH)for(const b of E.starts(c,now-1,until)){const key=b.name+'@'+b.at;const x=seen.get(key);if(x)x.chs.push(c);else seen.set(key,{name:b.name,at:b.at,event:b.event,chs:[c]})}
  for(const c of CH){const b=E.blockAt(c,now);if(b.name){const key=b.name+'@'+b.start;const x=seen.get(key);if(x){if(!x.chs.includes(c))x.chs.push(c)}else seen.set(key,{name:b.name,at:b.start,event:b.event,chs:[c],now:true})}}
  chips=[...seen.values()].sort((a,b)=>a.at-b.at).slice(0,14);
  if(exact){const pt=[];const d=new Date();d.setHours(19,0,0,0);const a=Math.max(now,d.getTime()),b=d.getTime()+4*36e5;
    if(b>now)for(const c of CH)for(const p of (programs(c,a,b)||[]))if(p.prime&&p.kind==='show')pt.push({pick:true,name:p.title,at:p.start,chs:[c],dl:p.dl});
    pt.sort((x,y)=>y.dl-x.dl);chips=chips.concat(pt.slice(0,6).sort((x,y)=>x.at-y.at))}
  $('strip').hidden=!chips.length;
  $('chips').innerHTML=chips.map((x,i)=>'<button data-c="'+i+'">'+(x.event?'<span class="tag ev">Special</span>':x.pick?'<span class="tag pt">Frank\'s pick</span>':'<span class="tag">Block</span>')+esc(x.name)+
    '<small>'+esc((x.now||x.at<=now?'On now':dayName(x.at)+' '+hm(x.at))+' · '+(x.chs.length>2?x.chs.length+' channels':x.chs.map(c=>c.n+' '+nm(c)).join(', ')))+'</small></button>').join('');
}
if($('chips'))$('chips').onclick=e=>{const b=e.target.closest('[data-c]');if(!b)return;const x=chips[+b.dataset.c],c=x.chs[0];
  if(x.now||x.at<=Date.now()){tune(CH.indexOf(c));$('box').scrollIntoView({behavior:'smooth',block:'center'})}else toggleReminder(c,x.at,x.name)};

// ================= schedule tab =================
$('schCh').innerHTML=CH.map((c,i)=>'<option value="'+i+'">'+chNum(c)+' '+esc(nm(c))+'</option>').join('');
$('libCh').innerHTML=ALL.map(c=>'<option value="'+c.k+'">'+chNum(c)+' '+esc(nm(c))+'</option>').join('')+CFG.pools.map(p=>'<option value="'+p.k+'">Block: '+esc(p.name)+'</option>').join('');
(function(){const d=[],t=new Date();t.setHours(0,0,0,0);
  for(let x=new Date(Math.max(t,new Date(2026,11,1))),i=0;i<35;i++,x.setDate(x.getDate()+1))d.push('<option value="'+x.getTime()+'">'+esc(x.toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'}))+'</option>');
  $('schDay').innerHTML=d.join('')})();
$('schCh').onchange=$('schDay').onchange=renderSched;
let schRows=[];
async function renderSched(){
  const c=CH[+$('schCh').value],d0=+$('schDay').value,d1=d0+864e5;
  $('schBody').innerHTML='<tr><td colspan="3" class="muted">Loading lineup…</td></tr>';
  await ready;if(exact)await loadChannel(c);else try{await liveCat(c.k)}catch{$('schBody').innerHTML='<tr><td colspan="3">No signal from archive.org. Settings › Signal check shows why.</td></tr>';return}
  schRows=(programs(c,d0,d1)||[]).filter(p=>p.start>=d0);const now=Date.now();let h='',blk=null;
  schRows.forEach((r,i)=>{const label=r.block||(r.prime?'Frank\'s picks · prime time':null);
    if(label!==blk){if(label||blk)h+='<tr class="blk"><td class="n">'+esc(hm(r.start))+'</td><td colspan="2">'+esc(label||'Regular programming')+(r.event?' · special event':'')+'</td></tr>';blk=label}
    h+='<tr class="click'+(now>=r.start&&now<r.end?' cur':'')+'" data-x="'+i+'"><td class="n">'+esc(hm(r.start))+'</td><td>'+esc(r.title)+(r.trim?' <span class="muted">(edited for time)</span>':'')+
      (reminders.some(x=>x.k===c.k&&x.at===r.start)?' <span class="muted">· reminder</span>':'')+'</td><td class="n">'+esc(dur(r.len/(exact?1000:1)))+'</td></tr>'});
  $('schBody').innerHTML=h||'<tr><td colspan="3" class="muted">Nothing scheduled.</td></tr>';
  const hrs=exact&&getPool(c.k)?getPool(c.k).items.reduce((s,x)=>s+x.len,0)/3600:0;
  $('schInfo').textContent=exact?'Exact runtimes · '+Math.round(hrs).toLocaleString()+' hours of footage on this channel · tap a show for a reminder':c.slot+'-minute blocks · tap a show for a reminder';
}
$('schBody').addEventListener('click',e=>{const tr=e.target.closest('[data-x]');if(!tr)return;const c=CH[+$('schCh').value],r=schRows[+tr.dataset.x],now=Date.now();
  if(now>=r.start&&now<r.end){tune(CH.indexOf(c));$('box').scrollIntoView({behavior:'smooth'})}else if(r.start>now)toggleReminder(c,r.start,r.title);else toast('That already aired')});
$('schCopy').onclick=()=>{const c=CH[+$('schCh').value];copyText('Evil Frank TV · '+chNum(c)+' '+nm(c)+' · '+$('schDay').selectedOptions[0].text+'\n'+schRows.map(r=>hm(r.start)+'\t'+(r.block?'['+r.block+'] ':'')+r.title+'\t'+dur(r.len/(exact?1000:1))).join('\n'))};
$('icsBtn').onclick=()=>{
  const fut=reminders.filter(r=>r.at>Date.now());if(!fut.length)return toast('Set a reminder first: tap any upcoming show in the guide or schedule');
  const f=t=>new Date(t).toISOString().replace(/[-:]/g,'').replace(/\.\d+/,''),site=location.href.split('#')[0];
  const ev=fut.map(r=>{const c=CH.find(x=>x.k===r.k)||CH[0];return ['BEGIN:VEVENT','UID:'+r.k+'-'+r.at+'@evilfrank.tv','DTSTAMP:'+f(Date.now()),'DTSTART:'+f(r.at),'DTEND:'+f(r.at+30*60e3),
    'SUMMARY:'+(r.title+' on Evil Frank TV '+c.n).replace(/[,;\\]/g,' '),'URL:'+site+'#ch'+c.n,'BEGIN:VALARM','TRIGGER:-PT5M','ACTION:DISPLAY','DESCRIPTION:Starting soon','END:VALARM','END:VEVENT'].join('\r\n')});
  const blob=new Blob(['BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Evil Frank TV//EN\r\n'+ev.join('\r\n')+'\r\nEND:VCALENDAR\r\n'],{type:'text/calendar'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='evil-frank-tv-reminders.ics';document.body.append(a);a.click();a.remove();toast(fut.length+' reminders saved for your calendar')};

// ================= tapes tab =================
let measuring=false;
$('libCh').onchange=renderLib;let libT;$('libFilter').oninput=()=>{clearTimeout(libT);libT=setTimeout(renderLib,200)};
async function libRows(k){
  if(exact){await loadPool(k);return ((getPool(k)||{items:[]}).items).map((a,i)=>({i,id:a.id,t:a.title,len:a.len,n:1,dl:a.dl}))}
  const P=await liveCat(k);return P.list.map(([id,t,d],i)=>{const m=metaC[id];return{i,id,t,m,dl:d,len:m&&m.e?m.e.reduce((s,x)=>s+x[1],0):0,n:m&&m.e?m.e.length:0}})}
async function renderLib(){
  const k=$('libCh').value,name=$('libCh').selectedOptions[0].text;$('libInfo').textContent='Loading tape list…';await ready;
  let rows;try{rows=await libRows(k)}catch{$('libInfo').textContent='No signal from archive.org. Settings › Signal check shows why.';$('libBody').innerHTML='';return}
  const f=$('libFilter').value.trim().toLowerCase(),measured=rows.filter(r=>r.len>0),total=measured.reduce((s,r)=>s+r.len,0);
  $('libMeasure').hidden=exact;
  $('libInfo').textContent=rows.length.toLocaleString()+(exact?' videos':' tapes')+' on '+name+' · '+(exact?dur(total)+' of footage · sorted by views; the top ones air in prime time · long tapes are split into parts':measured.length.toLocaleString()+' measured, '+dur(total)+' total'+(measured.length<rows.length?' · Measure runtimes times the rest':''));
  const shown=rows.filter(r=>!f||r.t.toLowerCase().includes(f)||r.id.toLowerCase().includes(f)).sort((a,b)=>b.dl-a.dl).slice(0,3000);
  $('libBody').innerHTML=shown.map((r,j)=>'<tr><td class="n">'+(j+1)+'</td><td>'+esc(r.t)+' · <a href="https://archive.org/details/'+encodeURIComponent(r.id)+'" target="_blank" rel="noopener">'+esc(r.id)+'</a>'+
    (bad.has(r.id)||(r.m&&r.m.x)?' <span class="muted">· unplayable, skipped</span>':'')+'</td><td class="n">'+num(r.dl)+'</td><td class="n">'+esc(r.n>1?r.n+' videos · '+dur(r.len):dur(r.len))+'</td></tr>').join('');
}
$('libMeasure').onclick=async()=>{
  if(measuring){measuring=false;return}const k=$('libCh').value;let P;try{P=await liveCat(k)}catch{return}
  measuring=true;$('libMeasure').textContent='Stop measuring';let done=0,last=0;const todo=P.list.filter(([id])=>!metaC[id]);
  async function w(){while(measuring&&todo.length){const [id]=todo.shift();try{await meta(id)}catch{}done++;if(Date.now()-last>2000){last=Date.now();renderLib()}}}
  await Promise.all([w(),w()]);measuring=false;$('libMeasure').textContent='Measure runtimes';renderLib();toast('Measured '+done+' tapes')};
$('libCsv').onclick=async()=>{const k=$('libCh').value;let rows;try{rows=await libRows(k)}catch{return}
  copyText('pool,identifier,title,views,videos,runtime_minutes,url\n'+rows.map(r=>[k,r.id,'"'+r.t.replace(/"/g,'""')+'"',r.dl,r.n,Math.round(r.len/60),'https://archive.org/details/'+r.id].join(',')).join('\n'))};


// ================= on demand =================
let odRows=[],odShown=60,odMode='home',odSearching=0,odK='',odGroup='',odOpen=false;
const cleanT=t=>String(t||'').replace(/\s*[\(\[]?part \d+ of \d+[\)\]]?\s*$/i,'');
const ODSORT={dl:['Most watched',(a,b)=>b.dl-a.dl],az:['A to Z',(a,b)=>a.t.localeCompare(b.t,'en',{numeric:true})],za:['Z to A',(a,b)=>b.t.localeCompare(a.t,'en',{numeric:true})],long:['Longest first',(a,b)=>(b.len||0)-(a.len||0)],short:['Shortest first',(a,b)=>(a.len||1e9)-(b.len||1e9)],rand:['Shuffle',()=>Math.random()-.5]};
$('odSort').innerHTML=Object.entries(ODSORT).map(([k,v])=>'<option value="'+k+'">'+v[0]+'</option>').join('');
const ODONLY='Only on Demand',odRowData={},odEntData={};let odIO=null,odHero=false;
const odChName=c=>nm(c);
// titles that are never worth a card: bare numbers/years, hashes, 'Season 5', 'Tape 3', one-word filler, YouTube dumps
const ODJUNK=/^\W*(?:\d{1,4}|(?:season|series|tape|volume|vol|part|disc|episode|ep)\.? ?#?\d+|[a-z]{1,2} ?\d{0,2}|anime|romance|station break|untitled|unknown)\W*$|^[a-z0-9_-]{20,}$|youtube (?:collection|account)|\bplaylist\b|\bencodes?\b|cutscenes?/i;
// ---- tidy the shelves: collapse duplicates and group episodes into shows and seasons ----
const normT=t=>String(t||'').toLowerCase().replace(/[\(\[][^\)\]]*[\)\]]/g,' ').replace(/\b(vhs|hd|hq|high quality|full episode|part \d+( of \d+)?|woc|rip|remastered|restoration)\b/g,' ').replace(/[^a-z0-9]+/g,' ').trim();
// same name = same tape: keep the most-watched copy as the card and tuck the other copies behind a VERSION button
function dedupeRows(rows){const m=new Map(),out=[];for(const r of rows){const k=normT(r.t)||r.id,f=m.get(k);if(!f){m.set(k,r);out.push(r)}else{(f.grp||(f.grp=[f])).push(r);r.grp=f.grp}}return out}
const SEP='[\\s:,\\-\u2013\u2014|]';
function parseEp(raw){
  const t=String(raw).replace(/^(youtube|vimeo)\s*:\s*[\w-]{6,}\s*-\s*/i,'').replace(/^vhs( tape)?\s*[-:]\s*/i,'').trim();let m;
  const cl=x=>x.replace(new RegExp(SEP+'+$'),'').trim(),R=(p)=>new RegExp(p,'i');
  if(m=t.match(R('^(.{3,}?)'+SEP+'+s(?:eason)?\\s?(\\d{1,2})\\s?[ex.]\\s?(?:p(?:isode)?\\.?\\s?)?(\\d{1,3})\\b'+SEP+'*(.*)$')))return{show:cl(m[1]),s:+m[2],e:+m[3],name:m[4]};
  if(m=t.match(R('^(.{3,}?)'+SEP+'+(\\d{1,2})x(\\d{1,3})\\b'+SEP+'*(.*)$')))return{show:cl(m[1]),s:+m[2],e:+m[3],name:m[4]};
  if(m=t.match(R('^(.{3,}?)'+SEP+'+(?:season|series)\\s*(\\d+)'+SEP+'+(?:episode|ep\\.?)\\s*(\\d+)\\b'+SEP+'*(.*)$')))return{show:cl(m[1]),s:+m[2],e:+m[3],name:m[4]};
  if(m=t.match(R('^(.{3,}?)'+SEP+'+(?:episode|ep\\.?)\\s?(\\d{1,3})\\b'+SEP+'*(.*)$')))return{show:cl(m[1]),s:0,e:+m[2],name:m[3]};
  if(m=t.match(R('^(.{3,}?)'+SEP+'+s(\\d{1,2})$')))return{show:cl(m[1]),s:+m[2],e:0,name:''};
  if(m=t.match(R('^(.{3,}?)'+SEP+'+(?:season|series)\\s*(\\d+)\\b'+SEP+'*(.*)$')))return{show:cl(m[1]),s:+m[2],e:0,name:m[3]};
  if(m=t.match(/^(.{3,}[A-Za-z!?'.)])\s+(\d{1,3})$/))return{show:cl(m[1]),s:0,e:+m[2],name:''};
  return null}
const odSeries={},odSeen=new Set();let odEnt=null,odFrom='home',odSerK='';
function buildEntries(k,rows){
  rows.forEach((r,i)=>r.i=i);const g=new Map(),singles=[];
  for(const r of rows){const p=parseEp(r.t);const key=p&&p.show.length>2?normT(p.show):'';
    if(key){let x=g.get(key);if(!x){x={key,show:p.show.replace(/\s*[\(\[][^\)\]]*[\)\]]\s*$/,'')||p.show,items:[]};g.set(key,x)}x.items.push({...r,s:p.s,e:p.e,en:p.name})}else singles.push(r)}
  const ent=[];for(const x of g.values()){
    if(x.items.length>=3){x.dl=x.items.reduce((a,b)=>a+b.dl,0);x.seasons=new Set(x.items.filter(i=>i.s>0).map(i=>i.s)).size;x.thumb=x.items.slice().sort((a,b)=>b.dl-a.dl)[0].id;odSeries[k+'|'+x.key]=x;ent.push({series:x,dl:x.dl,k})}
    else x.items.forEach(i=>singles.push(rows[i.i]))}
  for(const r of singles)ent.push({r,dl:r.dl});
  return ent.sort((a,b)=>b.dl-a.dl)}
function entHtml(e,k){
  if(e.r)return cardHtml(e.r,k,e.r.i);const x=e.series;
  return '<button class="odt series" data-sk="'+k+'" data-sv="'+esc(x.key)+'" title="'+esc(x.show)+'"><span class="odi"><img src="'+thumb(x.thumb)+'" alt="" loading="lazy"><span class="odtag">'+x.items.length+' episodes</span></span><span class="odb"><b>'+esc(x.show)+'</b><small>'+(x.seasons>1?x.seasons+' seasons · ':'')+num(x.dl)+' views</small></span></button>'}
function openSeries(k,key){
  const x=odSeries[k+'|'+key];if(!x)return;odFrom=odMode==='grid'?'grid':'home';odSerK=k;odMode='series';odOpen=true;odEnt=null;$('odSort').style.display=$('odFilter').style.display='none';
  $('odHome').hidden=true;$('odView').hidden=false;$('odViewTitle').textContent=x.show;
  odRows=x.items.slice().sort((a,b)=>(a.s||99)-(b.s||99)||(a.e||999)-(b.e||999)||a.t.localeCompare(b.t,'en',{numeric:true}));
  $('odInfo').textContent=odRows.length+' episodes'+(x.seasons>1?' in '+x.seasons+' seasons':'')+'. Pick one; the rest of the list plays after it.';drawEps();window.scrollTo({top:0})}
function drawEps(){
  $('odGrid').classList.add('eps');
  let html='',last=-1;const multi=new Set(odRows.map(r=>r.s)).size>1;
  odRows.forEach((r,i)=>{if(r.s!==last){last=r.s;html+='</div><h4 class="odsn">'+(r.s?'Season '+r.s:(multi?'More episodes':'Episodes'))+'</h4><div class="odeps">'}
    html+='<button class="ode" data-od="'+i+'"><span class="oden">'+(r.e?'E'+r.e:'·')+'</span><span class="odet">'+esc(r.en&&r.en.length>2?r.en.replace(/\s*[\(\[][^\)\]]*[\)\]]\s*$/,''):cleanT(r.t))+'</span><span class="odel">'+(r.len>0?esc(dur(r.len)):'')+'</span></button>'});
  $('odGrid').innerHTML=html.replace(/^<\/div>/,'')+'</div>'}
function odGroups(){const live=[...new Set(CH.map(c=>c.group))],od=ALL.filter(c=>c.od);return [[ODONLY,od.sort((a,b)=>a.n-b.n)],...live.map(g=>[g,CH.filter(c=>c.group===g).sort((a,b)=>a.n-b.n)])]}
function cardHtml(r,k,i){return '<button class="odt" data-rk="'+k+'" data-ri="'+i+'" title="'+esc(r.t)+'"><span class="odi"><img src="'+thumb(r.id)+'" alt="" loading="lazy"></span><span class="odb"><b>'+esc(r.t)+'</b><small>'+(r.len>0?esc(dur(r.len))+' · ':'')+num(r.dl)+' views'+(r.grp?' · '+r.grp.length+' versions':'')+'</small></span></button>'}
function renderDemand(){
  if(!$('odRows').children.length)showHome()
}
function showHome(){
  odMode='home';odSeen.clear();$('odHome').hidden=false;$('odView').hidden=true;
  const groups=odGroups().filter(([g,l])=>l.length&&(!odGroup||g===odGroup));
  $('odChips').innerHTML=['',...odGroups().filter(x=>x[1].length).map(x=>x[0])].map(g=>'<button class="odchip'+(g===odGroup?' on':'')+'" data-g="'+esc(g)+'">'+(g||'Everything')+'</button>').join('');
  $('odRows').innerHTML=groups.map(([g,l])=>'<h3 class="odh">'+esc(g)+'</h3>'+l.map(c=>'<section class="odrow" data-k="'+c.k+'"><div class="odrh"><button class="odopen" data-open="'+c.k+'">'+(g===ODONLY?'':esc(chNum(c))+' ')+esc(odChName(c))+' <i>See all ›</i></button></div><div class="odscroll"><button class="odnav l" aria-label="Scroll left">‹</button><div class="odtrack"><p class="muted odload">Loading…</p></div><button class="odnav r" aria-label="Scroll right">›</button></div></section>').join('')).join('');
  if(odIO)odIO.disconnect();
  odIO=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){odIO.unobserve(e.target);fillRow(e.target)}},{rootMargin:'400px'});
  $('odRows').querySelectorAll('.odrow').forEach(r=>odIO.observe(r))}
async function fillRow(sec){
  const k=sec.dataset.k,tr=sec.querySelector('.odtrack');await ready;let rows;
  try{rows=await libRows(k)}catch{tr.innerHTML='<p class="muted">No signal right now.</p>';return}
  if(exact){await loadPool(k);const seen=new Set();rows=((getOdPool(k)||{items:[]}).items).filter(a=>{const u=a.id+'|'+a.file;if(seen.has(u))return false;seen.add(u);return !a.off}).map(a=>({id:a.id,t:cleanT(a.title),len:a.len,dl:a.dl,file:a.file}))}
  rows=dedupeRows(rows.filter(r=>!bad.has(r.id)&&!ODJUNK.test(r.t)).sort((a,b)=>b.dl-a.dl));odRowData[k]=rows;
  if(!rows.length){sec.remove();return}
  const ent=buildEntries(k,rows);odEntData[k]=ent;
  let show=ent;
  if(sec.isConnected){show=ent.filter(e=>(e.series?e.series.items:[e.r]).some(i=>!odSeen.has(i.id)));show.forEach(e=>(e.series?e.series.items:[e.r]).forEach(i=>odSeen.add(i.id)));
    if(!show.length){sec.remove();return}}
  tr.innerHTML=show.slice(0,24).map(e=>entHtml(e,k)).join('');
  if(!odHero){odHero=true;setHero(k,rows[Math.random()*Math.min(5,rows.length)|0])}}
let heroItem=null;
function setHero(k,r){heroItem=r;const c=ALL.find(x=>x.k===k);
  $('odHero').hidden=false;$('odHero').style.setProperty('--bg','url("'+thumb(r.id)+'")');
  $('odHeroK').textContent=c?nm(c):'';$('odHeroT').textContent=r.t;$('odHeroS').textContent=(r.len>0?dur(r.len)+' · ':'')+num(r.dl)+' views'}
$('odHeroPlay').onclick=()=>heroItem&&playDemand(heroItem);
$('odRand').onclick=()=>{const ks=Object.keys(odRowData).filter(k=>odRowData[k].length);if(!ks.length)return toast('Still loading the shelves');
  const k=ks[Math.random()*ks.length|0],rows=odRowData[k];const r=rows[Math.random()*rows.length|0];setHero(k,r);playDemand(r,rows,rows.indexOf(r))};
$('odChips').onclick=e=>{const b=e.target.closest('[data-g]');if(!b)return;odGroup=b.dataset.g;$('odQ').value='';showHome()};
$('odRows').addEventListener('click',e=>{
  const n=e.target.closest('.odnav');if(n){const t=n.parentNode.querySelector('.odtrack');t.scrollBy({left:(n.classList.contains('l')?-1:1)*t.clientWidth*.85,behavior:'smooth'});return}
  const o=e.target.closest('[data-open]');if(o)return openChannel(o.dataset.open);
  const sr=e.target.closest('[data-sk]');if(sr)return openSeries(sr.dataset.sk,sr.dataset.sv);
  const c=e.target.closest('[data-rk]');if(c){const L=odRowData[c.dataset.rk]||[],r=L[+c.dataset.ri];playDemand(r,L,+c.dataset.ri)}});
async function openChannel(k){
  $('odSort').style.display=$('odFilter').style.display='';
  odMode='grid';odOpen=true;odK=k;$('odHome').hidden=true;$('odView').hidden=false;$('odFilter').value='';
  const c=ALL.find(x=>x.k===k);$('odViewTitle').textContent=c?nm(c):k;$('odInfo').textContent='Loading…';$('odGrid').innerHTML='';
  if(!odRowData[k]){const sec=document.createElement('section');sec.dataset.k=k;sec.innerHTML='<div class="odtrack"></div>';await fillRow(sec)}
  odRows=(odRowData[k]||[]).slice();applyGrid()}
function entName(e){return e.series?e.series.show:e.r.t}
function entLen(e){return e.series?e.series.items.reduce((a,b)=>a+(b.len||0),0):(e.r.len||0)}
const ENTSORT={dl:(a,b)=>b.dl-a.dl,az:(a,b)=>entName(a).localeCompare(entName(b),'en',{numeric:true}),za:(a,b)=>entName(b).localeCompare(entName(a),'en',{numeric:true}),long:(a,b)=>entLen(b)-entLen(a),short:(a,b)=>(entLen(a)||1e9)-(entLen(b)||1e9),rand:()=>Math.random()-.5};
function applyGrid(){
  const f=$('odFilter').value.trim().toLowerCase();odEnt=null;
  if(odMode==='grid'){
    // shows and seasons stay grouped whatever the sort or filter
    odRows=odRowData[odK]||[];if(!odEntData[odK])odEntData[odK]=buildEntries(odK,odRows);
    let ent=odEntData[odK].filter(e=>!f||(e.series?e.series.key.includes(f)||e.series.items.some(i=>i.t.toLowerCase().includes(f)):(e.r.t.toLowerCase().includes(f)||e.r.id.toLowerCase().includes(f))));
    ent=ent.slice().sort(ENTSORT[$('odSort').value]);odEnt=ent;
    const sc=ent.filter(e=>e.series).length;
    $('odInfo').textContent=ent.length.toLocaleString()+' titles'+(sc?' ('+sc+' shows with episodes)':'')+'. Sorted: '+ODSORT[$('odSort').value][0].toLowerCase()+'. Pick one to play it right now, with full seeking.'}
  odShown=60;drawDemand()}
function drawDemand(){
  $('odGrid').classList.remove('eps');
  if(odEnt){const sh=odEnt.slice(0,odShown);$('odGrid').innerHTML=sh.map(e=>entHtml(e,odK)).join('')+(odEnt.length>odShown?'<button class="odmore" id="odMore">Show more ('+(odEnt.length-odShown).toLocaleString()+' left)</button>':'');return}
  const show=odRows.slice(0,odShown);
  $('odGrid').innerHTML=show.map((r,i)=>'<button class="odt" data-od="'+i+'" title="'+esc(r.t)+'"><span class="odi"><img src="'+thumb(r.id)+'" alt="" loading="lazy"></span><span class="odb"><b>'+esc(r.t)+'</b><small>'+(r.len>0?esc(dur(r.len))+' · ':'')+num(r.dl)+' views</small></span></button>').join('')+
    (odRows.length>odShown?'<button class="odmore" id="odMore">Show more ('+(odRows.length-odShown).toLocaleString()+' left)</button>':'');
  if(!odRows.length&&odMode==='search')$('odGrid').innerHTML='<p class="muted">Nothing found. Try other words.</p>'}
$('odGrid').onclick=e=>{const m=e.target.closest('#odMore');if(m){odShown+=60;drawDemand();return}
  const sr=e.target.closest('[data-sk]');if(sr)return openSeries(sr.dataset.sk,sr.dataset.sv);
  const b=e.target.closest('[data-od]');if(b)playDemand(odRows[+b.dataset.od],odRows,+b.dataset.od)};
$('odBackBtn').onclick=()=>{if(odMode==='series'&&odFrom==='grid'){openChannel(odSerK);return}odOpen=false;$('odQ').value='';showHome()};
$('odSort').onchange=()=>{if(odMode==='grid')applyGrid();else{odRows.sort(ODSORT[$('odSort').value][1]);odShown=60;drawDemand()}};
let odT;$('odFilter').oninput=()=>{clearTimeout(odT);odT=setTimeout(()=>{if(odMode==='grid')applyGrid()},200)};
async function odSearch(){
  const q=$('odQ').value.trim();if(q.length<2)return toast('Type something to search for');odMode='search';odOpen=true;$('odSort').style.display=$('odFilter').style.display='';const my=++odSearching;
  $('odHome').hidden=true;$('odView').hidden=false;$('odViewTitle').textContent='Search: '+q;
  $('odInfo').textContent='Searching archive.org for "'+q+'"…';$('odGrid').innerHTML='';
  try{const safe=q.replace(/["\\()\[\]{}:^~*?]/g,' ').trim();
    const r=await ia('https://archive.org/advancedsearch.php?q='+encodeURIComponent('mediatype:movies AND ('+safe+')')+'&fl[]=identifier&fl[]=title&fl[]=downloads&sort[]=downloads+desc&rows=120&page=1&output=json',true);
    if(my!==odSearching)return;
    odRows=r.response.docs.map(d=>({id:d.identifier,t:String(Array.isArray(d.title)?d.title[0]:d.title||d.identifier).slice(0,90),dl:d.downloads||0,len:0})).filter(x=>!JUNK.test(x.id+' '+x.t));odRows=dedupeRows(odRows);odEnt=null;
    odShown=60;$('odInfo').textContent=odRows.length+' results on archive.org for "'+q+'" (not limited to our channels). Pick one to play.';drawDemand()
  }catch{$('odInfo').textContent='Search failed. archive.org may be busy; try again.'}}
$('odGo').onclick=odSearch;$('odQ').onkeydown=e=>{if(e.key==='Enter')odSearch()};
async function playDemand(it,list,i){
  if(!it)return;setOdMode(true);if(list){odQ={list,i:i??list.indexOf(it)}}else odQ={list:[it],i:0};toast('Loading '+it.t+'…');let file=it.file,len=it.len;
  if(!file){let m;try{m=await meta(it.id,true)}catch{return toast('archive.org did not answer. Try again.')}
    if(!m||m.x||!m.e)return toast('That one has no playable video');file=m.e[0][0];len=m.e[0][1]}
  scanning();vod={id:it.id,title:it.t,url:dl(it.id,file),len,it};cur={kind:'vod',id:it.id,title:it.t,url:vod.url,c:CH[ci]};
  if(!power){power=true;$('power').hidden=true}
  loadTok++;hideCard();noise();vid.src=vod.url;vid.muted=muted;
  vid.onloadedmetadata=()=>{vid.play().catch(()=>{})};
  vid.onerror=()=>{if(!vod)return;if(it.grp&&(it._t=(it._t||0)+1)<it.grp.length){const nx=it.grp[(it.grp.indexOf(it)+1)%it.grp.length];nx._t=it._t;toast('That copy would not play. Trying another version.');return playDemand(nx,odQ.list,odQ.i)}toast('That tape would not play.'+(odQ.i+1<odQ.list.length?' Trying the next one.':''));if(odQ.i+1<odQ.list.length)odStep(1);else stopDemand()};
  $('odBar').hidden=false;$('odTitle').textContent=it.t;const ab=$('odAlt');ab.hidden=!(it.grp&&it.grp.length>1);if(!ab.hidden){ab.textContent='VERSION '+(it.grp.indexOf(it)+1)+'/'+it.grp.length;ab.onclick=()=>{const nx=it.grp[(it.grp.indexOf(it)+1)%it.grp.length];playDemand(nx,odQ.list,odQ.i)}}
  $('bug').textContent='ON DEMAND';document.title=it.t+' · On Demand · Evil Frank TV';
  $('osd').innerHTML='ON DEMAND<small>'+esc(it.t)+'</small>';$('osd').classList.add('show');clearTimeout(osdT);osdT=setTimeout(()=>$('osd').classList.remove('show'),4500);
  renderNow();renderSide();$('box').scrollIntoView({behavior:'smooth',block:'center'})}

function odStep(d){if(!vod)return;const j=odQ.i+d;if(j<0||j>=odQ.list.length)return toast(d>0?'That was the last tape in this list':'This is the first tape in this list');playDemand(odQ.list[j],odQ.list,j)}
$('odPrev').onclick=()=>{if(vid.currentTime>5)vid.currentTime=0;else odStep(-1)};$('odNext').onclick=()=>odStep(1);
$('odRew').onclick=()=>shift(-10000);$('odFwd').onclick=()=>shift(10000);
let odSeeking=false;$('odSeek').oninput=()=>{odSeeking=true;if(vid.duration>0)$('odTime').textContent=fmtT(vid.duration*$('odSeek').value/1000)};
$('odSeek').onchange=()=>{if(vid.duration>0)vid.currentTime=vid.duration*$('odSeek').value/1000;odSeeking=false};
const fmtT=t=>{t=Math.max(0,Math.floor(t||0));const h=Math.floor(t/3600),m=Math.floor(t%3600/60),sec=t%60;return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(sec).padStart(2,'0')};
vid.addEventListener('timeupdate',()=>{if(!vod||odSeeking||!(vid.duration>0))return;$('odSeek').value=Math.round(vid.currentTime/vid.duration*1000);$('odTime').textContent=fmtT(vid.currentTime)+' / '+fmtT(vid.duration)});

// ---- On Demand mode: its own player page, with the cable parts (channel list, guide, channel buttons) hidden ----
let odmode=false;
function odIdle(){vid.pause();vid.removeAttribute('src');vid.load();cur=null;$('power').hidden=true;$('bug').textContent='ON DEMAND';document.title='On Demand · Evil Frank TV';showCard('ON DEMAND','PICK ANYTHING BELOW','')}
function setOdMode(on){
  if(odmode===on)return;odmode=on;document.body.classList.toggle('odmode',on);
  $('odNav').textContent=on?'◀ BACK TO CABLE':'▶ ON DEMAND';$('odBack').textContent='Back to cable';
  if(on){closeSide();stopScan();loadTok++;if(!vod)odIdle();tab('Demand');window.scrollTo({top:0})}
  else{hideCard();$('power').hidden=power;$('bug').textContent='';document.title=TITLE}}
function exitOd(){vod=null;$('odBar').hidden=true;vid.onerror=null;vid.onloadedmetadata=null;loadTok++;cur=null;setOdMode(false);if(power)tune(ci,true);else{vid.pause();vid.removeAttribute('src');vid.load()}}
function stopDemand(){vod=null;$('odBar').hidden=true;vid.onerror=null;vid.onloadedmetadata=null;loadTok++;odIdle()}
function scanning(){stopScan()}
function exitDemand(){if(!vod)return;exitOd()}
$('odBack').onclick=exitOd;
$('brand').onclick=()=>{if(odmode)exitOd();else goLive()};
$('brand').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('brand').onclick()}};

// ================= settings =================
function renderSet(){$('exportBtn').hidden=exact;
  const P=INDEX?Object.values(INDEX.pools):[],v=P.reduce((s,x)=>s+x.videos,0),h=P.reduce((s,x)=>s+x.hours,0);
  $('srcInfo').textContent=exact?'Catalog built '+(builtAt?new Date(builtAt).toLocaleString():'(no date)')+': '+v.toLocaleString()+' videos, '+h.toLocaleString()+' hours ('+Math.round(h/24).toLocaleString()+' days) of footage across '+CH.length+' channels.':
    'No catalog found, so channels are searched live on archive.org (slower, and archive.org may rate-limit). Run npm run catalog before launch.';
  document.querySelectorAll('[data-theme]').forEach(b=>b.classList.toggle('on',b.dataset.theme===store.get('theme','auto')));
  document.querySelectorAll('[data-lite]').forEach(b=>b.classList.toggle('on',b.dataset.lite===store.get('lite','on')));
}
document.querySelectorAll('[data-lite]').forEach(b=>b.onclick=()=>{store.set('lite',b.dataset.lite);applyLite();renderSet();toast(LITE?'Low-end mode on: no animations':'Low-end mode off')});
document.querySelectorAll('[data-theme]').forEach(b=>b.onclick=()=>{store.set('theme',b.dataset.theme);applyTheme();renderSet()});
$('clearBtn').onclick=()=>{try{Object.keys(localStorage).filter(k=>k.startsWith('eftv_')).forEach(k=>localStorage.removeItem(k))}catch{}toast('Saved data cleared. Reloading…');setTimeout(()=>location.reload(),900)};
$('exportBtn').onclick=async()=>{if(exact)return toast('Already running from the catalog');const out={v:3,built:new Date().toISOString(),pools:{}};let n=0;
  for(const k of Object.keys(POOLS)){const P=liveNow(k);if(!P)continue;const rows=[];
    for(const [id,t,d] of P.list){const m=metaC[id];if(m&&m.e)for(const [f,l] of m.e.slice(0,6))if(l>0)rows.push([id,t,f,l,d])}
    if(rows.length){out.pools[k]=rows;n+=rows.length}}
  if(!n)return toast('Measure some channels in the Tapes tab first, or use build-catalog.mjs');
  copyText(JSON.stringify(out),n+' videos copied. Save as catalog.json next to index.html.')};
$('diagBtn').onclick=async()=>{
  const ul=$('checks');ul.innerHTML='';
  const line=(cls,t)=>{const li=document.createElement('li');li.className=cls;li.textContent=t;ul.append(li);return li};
  line(navigator.onLine?'ok':'bad',navigator.onLine?'Your device says it is online':'Your device says it is offline');
  if(location.protocol==='file:')line('warn','Opened as a file on this device. Phones and some browsers block video sites from files: put the site on a web host (see README) or open it in desktop Chrome.');
  await ready;line(exact?'ok':'warn',exact?'Catalog loaded: no searching needed':'No catalog: using live archive.org search');
  const s=line('','Asking archive.org for a channel list…');let id=null,url=null;
  try{const r=await getJSON('https://archive.org/advancedsearch.php?q='+encodeURIComponent(fixQ('"adult swim"'))+'&fl[]=identifier&rows=5&output=json');
    id=r.response.docs[0]&&r.response.docs[0].identifier;s.className='ok';s.textContent='Search works ('+r.response.numFound.toLocaleString()+' Adult Swim tapes)'}
  catch(e){s.className=exact?'warn':'bad';s.textContent='Search failed: '+(e.message||e)+(exact?'. Fine: the catalog means search isn\'t needed.':'. archive.org may be down or rate-limiting you; try again in a few minutes, or ship a catalog.json.')}
  const m=line('','Reading a tape\'s file list…');
  try{if(exact){const P=await loadChannel(CH[ci]).then(()=>getPool(CH[ci].k)||Object.values(POOLDATA)[0]);const a=P.items[0];id=a.id;url=dl(a.id,a.file)}
    if(!id)throw new Error('no tape to test');if(!url){const mm=await getJSON('https://archive.org/metadata/'+encodeURIComponent(id));const v=(mm.files||[]).find(f=>/\.mp4$/i.test(f.name));if(!v)throw new Error('no mp4 in '+id);url=dl(id,v.name)}
    m.className='ok';m.textContent='Found a video file ('+id+')'}
  catch(e){m.className='bad';m.textContent='File list failed: '+(e.message||e)}
  if(url){const v=line('','Loading a video…');const tv=document.createElement('video');tv.muted=true;tv.preload='metadata';
    const ok=await new Promise(r=>{const t=setTimeout(()=>r('timed out after 15s'),15000);tv.onloadedmetadata=()=>{clearTimeout(t);r(true)};tv.onerror=()=>{clearTimeout(t);r('error code '+(tv.error&&tv.error.code))};tv.src=url});
    v.className=ok===true?'ok':'bad';v.textContent=ok===true?'Video streams fine ('+dur(tv.duration)+' tape)':'Video failed: '+ok+'. A school or work network may block archive.org, or the tape may be broken.';tv.removeAttribute('src')}
  for(const e of diag.errors.slice(0,6))line('warn','Recent error: '+e);
};

// ================= now line, clock, reminders, countdown =================
function renderNow(){const c=CH[ci];
  if(vod){$('now').innerHTML='<div class="np-ch"><span class="num">OD</span>On demand</div><h1 class="np-t">'+esc(vod.title)+'</h1><div class="np-m"><a href="https://archive.org/details/'+encodeURIComponent(vod.id)+'" target="_blank" rel="noopener">View source tape ↗</a></div>';return}
  if(!power){$('now').innerHTML='<div class="np-ch">'+CH.length+' channels · live now</div><h1 class="np-t">Turn on the TV to start watching</h1><div class="np-m">Pick a channel on the left, or just hit Turn on.</div>';return}
  const vt=viewTime(),p=progAt(c,vt),t=cur&&cur.kind==='show'?cur.title:cur&&cur.kind==='ad'?'Commercial break':(p?p.title:'Adjusting antenna…'),n=nextShow();
  const pct=p?Math.max(0,Math.min(100,(vt-p.start)/(p.end-p.start)*100)):0;
  $('now').innerHTML='<div class="np-ch"><span class="num">'+esc(chNum(c))+'</span>'+esc(nm(c))+(aka(c)?' <span class="aka">aka '+esc(aka(c))+'</span>':'')+'</div><h1 class="np-t">'+esc(t)+'</h1>'+
    '<div class="np-m">'+tagHtml(p)+(p?'<span>'+esc(hm(p.start)+' – '+hm(p.end))+'</span>':'')+(p&&p.len?'<span>'+esc(dur(p.len/(exact?1000:1)))+'</span>':'')+
    (cur&&cur.id?'<a href="https://archive.org/details/'+encodeURIComponent(cur.id)+'" target="_blank" rel="noopener">View source tape ↗</a>':'')+'</div>'+
    (p?'<div class="np-bar"><i style="width:'+pct.toFixed(1)+'%"></i></div>':'')+
    (n&&n.title&&n.title!=='…'?'<div class="np-next">Up next at '+esc(hm(n.at))+' · <b>'+esc(n.title)+'</b></div>':'')+(c.desc?'<p class="np-d">'+esc(c.desc)+'</p>':'');
  mediaSession(c,t)}
let msKey='';
function mediaSession(c,t){if(!('mediaSession' in navigator))return;const k=c.k+t;if(k===msKey)return;msKey=k;
  try{navigator.mediaSession.metadata=new MediaMetadata({title:t,artist:chNum(c)+' '+nm(c),album:'Evil Frank TV',artwork:cur&&cur.id?[{src:thumb(cur.id),sizes:'180x180',type:'image/jpeg'}]:[{src:'icons/icon-512.png',sizes:'512x512',type:'image/png'}]})}catch{}}
if('mediaSession' in navigator)try{const m=navigator.mediaSession;m.setActionHandler('play',()=>pausedAt&&togglePause());m.setActionHandler('pause',()=>!pausedAt&&togglePause());
  m.setActionHandler('nexttrack',()=>step(1));m.setActionHandler('previoustrack',()=>step(-1))}catch{}
// keep the screen awake while the TV is on
let wake=null;async function keepAwake(){try{if(power&&!pausedAt&&document.visibilityState==='visible'&&'wakeLock' in navigator&&!wake){wake=await navigator.wakeLock.request('screen');wake.addEventListener('release',()=>{wake=null})}}catch{}}
document.addEventListener('visibilitychange',keepAwake);vid.addEventListener('playing',keepAwake);
// ---- Discord-style channel list ----

function renderSide(){
  const now=Date.now();let h='';
  const row=c=>{const p=progAt(c,now),i=CH.indexOf(c),on=i===ci&&power;
    return '<button class="chan'+(on?' cur':'')+'" data-i="'+i+'" title="'+esc(c.desc||nm(c))+'"><span class="n">'+esc(chNum(c))+'</span><span class="nm"><b>'+esc(nm(c))+'</b><small>'+esc(p?(p.block?p.block+' · ':'')+p.title:'Adjusting antenna…')+'</small></span>'+
      (on?'<span class="live-dot" aria-label="Watching"></span>':'')+'<span class="star'+(favs.has(c.k)?' fav':'')+'" data-fav="'+c.k+'" role="button" aria-label="Favorite '+esc(nm(c))+'">★</span></button>'};
  const sorted=[...CH].sort((x,y)=>x.n-y.n),vis=c=>!(favOnly&&favs.size&&!favs.has(c.k));
  for(const c of sorted)if(vis(c))h+=row(c);
  const fv=sorted.filter(c=>c.fav);
  if(fv.length&&!(favOnly&&favs.size))h+='<div class="favsep"></div><div class="grp fav">★ Evil Frank\'s Favorites</div>'+fv.map(row).join('');
  $('chlist').innerHTML=h;
}
$('chlist').addEventListener('click',e=>{const f=e.target.closest('[data-fav]');if(f){e.stopPropagation();return toggleFav(CH.find(x=>x.k===f.dataset.fav))}
  const b=e.target.closest('[data-i]');if(b){stopScan();tune(+b.dataset.i);if(innerWidth<=900)$('box').scrollIntoView({behavior:'smooth',block:'start'})}});
function openSide(){$('side').classList.add('open');$('scrim').hidden=false;$('menuBtn').setAttribute('aria-expanded','true')}
function closeSide(){$('side').classList.remove('open');$('scrim').hidden=true;$('menuBtn').setAttribute('aria-expanded','false')}
$('menuBtn').onclick=()=>$('side').classList.contains('open')?closeSide():openSide();$('scrim').onclick=closeSide;
// ---- Netflix-style "On now" row with archive.org thumbnails ----
const thumb=id=>'https://archive.org/services/img/'+encodeURIComponent(id);
function renderOnNow(){
  const now=Date.now(),L=favOnly&&favs.size?CH.filter(c=>favs.has(c.k)):CH;
  $('onnow').innerHTML=L.map(c=>{const p=progAt(c,now),i=CH.indexOf(c),pct=p?Math.max(0,Math.min(100,(now-p.start)/(p.end-p.start)*100)):0;
    return '<button class="tile'+(i===ci&&power?' cur':'')+'" data-i="'+i+'" title="'+esc(nm(c)+(p?' · '+p.title:''))+'">'+(p&&p.id?'<img src="'+thumb(p.id)+'" alt="" loading="lazy">':'')+
      '<span class="tn">'+esc(chNum(c))+'</span><span class="tb"><b>'+esc(nm(c)+(p&&p.block?' · '+p.block:''))+'</b><span>'+esc(p?p.title:'Adjusting antenna…')+'</span></span><span class="pb"><i style="width:'+pct.toFixed(0)+'%"></i></span></button>'}).join('');
}
document.addEventListener('error',e=>{if(e.target.tagName==='IMG'&&e.target.closest('.tile'))e.target.remove()},true);
$('onnow').addEventListener('click',e=>{const b=e.target.closest('[data-i]');if(!b)return;stopScan();tune(+b.dataset.i);$('box').scrollIntoView({behavior:'smooth',block:'center'})});
function countdown(){const d=new Date();if(d.getMonth()!==11)return '';const x=25-d.getDate();
  return x>1?x+' days to Frankmas':x===1?'Frankmas Eve':x===0?'Merry Frankmas':d.getDate()===31?'New Year\'s Evil':''}
setInterval(()=>{
  $('clock').textContent=new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});applyMono();$('xc').textContent=countdown();
  const now=Date.now(),due=reminders.filter(r=>r.at<=now);
  for(const r of due){const c=CH.find(x=>x.k===r.k);if(c&&now-r.at<30*60e3)toast('Starting now on '+chNum(c)+' '+nm(c)+': '+r.title,'Watch',()=>tune(CH.indexOf(c)),60000)}
  if(due.length){reminders=reminders.filter(r=>r.at>now);store.set('rem2',reminders);renderGuide()}
  if(sleepAt&&now>=sleepAt){sleepAt=0;sleepIdx=0;$('sleepBtn').textContent='Sleep timer: off';$('sleepBtn').classList.remove('on');setPower(false);toast('Sleep timer: goodnight')}
},1000);
setInterval(tick,500);setInterval(renderGuide,30000);setInterval(renderNow,2000);setInterval(renderStrip,60000);setInterval(()=>{renderSide();renderOnNow()},30000);
window.addEventListener('online',()=>{toast('Back online');if(!exact)for(const c of CH)if(!cats[c.k])liveCat(c.k).then(renderGuide,()=>{})});

// ================= theme + christmas lights =================
function lights(svg){const cols=['#ff3b3b','#3bff6b','#3b8bff','#ffd23f','#ff7bf0'];let p='M0 8 ',b='';
  for(let i=0;i<10;i++){const x=i*30;p+='Q'+(x+15)+' '+(30+(i%2)*6)+' '+(x+30)+' 8 '}
  for(let i=0;i<10;i++){const x=i*30+15,y=19+(i%2)*3;b+='<rect x="'+(x-2)+'" y="'+(y-3)+'" width="4" height="4" fill="#333"/><circle cx="'+x+'" cy="'+(y+5)+'" r="5" fill="'+cols[i%5]+'" style="filter:drop-shadow(0 0 5px '+cols[i%5]+')"/>'}
  svg.innerHTML='<path d="'+p+'" fill="none" stroke="#2a3a2a" stroke-width="2"/>'+b}
lights($('lightsL'));lights($('lightsR'));
function applyTheme(){const v=store.get('theme','auto');document.body.classList.toggle('xmas',v==='xmas'||(v==='auto'&&new Date().getMonth()===11))}
applyTheme();

// ================= Netflix-style intro =================
const TITLE='Evil Frank TV · 24/7 cable from forgotten VHS tapes';
function startIntro(mode){
  const go=()=>{if(mode==='od')setOdMode(true);else setPower(true)};
  const I=$('intro'),reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  try{sessionStorage.setItem('eftv_intro','1')}catch{}
  if(reduce||LITE){I.hidden=true;go();return}
  I.classList.add('play');
  // channel-surf montage: quick flips through real channels, then the logo slams in
  const flip=$('introFlip'),names=CH.length?CH.filter((c,i)=>i%Math.max(1,Math.floor(CH.length/9))===0).slice(0,9):[];
  let k=0;const fl=setInterval(()=>{const c=names[k++%Math.max(1,names.length)];flip.innerHTML=c?'<b>'+esc(chNum(c))+'</b><span>'+esc(nm(c))+'</span>':'';flip.style.setProperty('--h',(Math.random()*360)|0)},130);
  setTimeout(()=>{clearInterval(fl);flip.innerHTML=''},1250);
  const t0=performance.now(),nc=$('introNoise').getContext('2d');
  (function f(){const e=performance.now()-t0,s=Math.floor(e/1000*12);
    $('introCounter').textContent='SP 0:'+String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
    if(e<1250||e>2200){const img=nc.createImageData(160,90),d=img.data;for(let i=0;i<d.length;i+=4){d[i]=d[i+1]=d[i+2]=Math.random()*255|0;d[i+3]=255}nc.putImageData(img,0,0)}
    if(e<3000)requestAnimationFrame(f)})();
  setTimeout(()=>{I.classList.add('out');go()},2900);setTimeout(()=>{I.hidden=true},3400)}
(function(){const I=$('intro');let seen=false;try{seen=sessionStorage.getItem('eftv_intro')==='1'}catch{}
  $('introLogo').innerHTML='EVIL FRANK'.split('').map((ch,i)=>'<span style="animation-delay:'+(i*.07).toFixed(2)+'s">'+(ch===' '?'&nbsp;':esc(ch))+'</span>').join('');
  const cols=['#e50914','#b20710','#ff2d3a','#8a0510','#ff5b63','#5c0308'];
  $('ribbons').innerHTML=Array.from({length:44},(_,i)=>'<i style="background:'+cols[i*7%cols.length]+';--d:'+((Math.abs(i-22))*0.012).toFixed(3)+'s"></i>').join('');
  if(seen||/^#ch\d+$/.test(location.hash)){I.hidden=true;return}
  I.hidden=false;$('introGo').onclick=()=>startIntro('cable');$('introOd').onclick=()=>startIntro('od');$('introSkip').onclick=()=>{try{sessionStorage.setItem('eftv_intro','1')}catch{}I.hidden=true;setPower(true)};$('introGo').focus()})();

// ================= boot =================
setSize(SIZES.some(x=>x[0]===store.get('size',0))?store.get('size'):1100);
if(store.get('wide',false)){$('box').classList.add('wide');$('wideBtn').textContent='Box shape: 16:9'}
$('xc').textContent=countdown();syncChannelUi();renderNow();renderGuide();renderStrip();renderSide();renderOnNow();
ready.then(async()=>{
  if(INDEX){const h=Object.values(INDEX.pools).reduce((s,x)=>s+x.hours,0);$('stats').textContent=CH.length+' channels · '+h.toLocaleString()+' hours of footage ('+Math.round(h/24).toLocaleString()+' days)'}
  else $('stats').textContent=CH.length+' channels of forgotten tapes';
  if(exact){await loadChannel(CH[ci]);renderGuide();renderSide();renderOnNow();renderNow();
    const q=CH.filter(c=>c!==CH[ci]);async function w(){while(q.length){await loadChannel(q.shift()).catch(()=>{})}}
    await Promise.all([w(),w(),w()]);renderGuide();renderStrip();renderSide();renderOnNow();return}
  renderGuide();renderStrip();renderNow();renderSide();renderOnNow();
  const q=[...new Set([...poolsFor(CH[ci]),...CH.map(c=>c.k)])];
  async function w(){while(q.length){const k=q.shift();try{await liveCat(k)}catch{}renderGuide();renderSide();renderOnNow()}}
  await Promise.all([w(),w()]);renderStrip();
  setInterval(()=>{for(const c of CH)if(!cats[c.k])liveCat(c.k).then(renderGuide,()=>{})},90000)});
})();
