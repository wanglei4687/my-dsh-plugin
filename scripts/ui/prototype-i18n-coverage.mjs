import {spawn} from 'node:child_process';import fs from 'node:fs';
const C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const url=new URL('../../docs/ui/plugin-information-prototype.html?lang=en', import.meta.url).href;
const p=spawn(C,['--headless=new','--no-sandbox','--disable-crash-reporter','--user-data-dir=/tmp/chr4','--remote-debugging-port=9334','--disable-gpu','--window-size=1500,900','about:blank'],{env:{...process.env,HOME:'/tmp/chrhome'},stdio:'ignore'});
await new Promise(r=>setTimeout(r,3500));
const tabs=await (await fetch('http://127.0.0.1:9334/json')).json();
const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
let id=0;const pend={};ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id&&pend[d.id]){pend[d.id](d);delete pend[d.id]}};
const send=(method,params={})=>new Promise(r=>{const i=++id;pend[i]=r;ws.send(JSON.stringify({id:i,method,params}))});
const ev=async e=>{const r=await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails)return 'ERR '+JSON.stringify(r.result.exceptionDetails.exception?.description||r.result.exceptionDetails);return r.result.result.value};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
await send('Page.enable');await send('Page.navigate',{url});await wait(1000);
const mode=process.argv[2]||'en';
if(mode==='zh')await ev("setLang('zh')");
await ev(`window.__seen=new Set();window.__grab=()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(w.nextNode()){const n=w.currentNode;const t=n.nodeValue.trim();if(t&&!['SCRIPT','STYLE'].includes(n.parentElement.tagName))__seen.add(t)}document.querySelectorAll('[aria-label],[placeholder],[title]').forEach(e=>['aria-label','placeholder','title'].forEach(a=>{const v=e.getAttribute(a);if(v)__seen.add('@'+v)}))};`);
const grab=()=>ev('__grab()');
const setScn=v=>ev("(()=>{const s=document.querySelector('#scenario');s.value='"+v+"';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
const click=sel=>ev("(()=>{const e=document.querySelector(`"+sel+"`);if(e)e.click();return !!e})()");
const closeD=()=>ev("closeDialog&&closeDialog(false)");
for(const page of ['memory','routing','observability']){
  await click('[data-page='+page+']');
  for(const scn of ['normal','empty','loading','degraded','refreshing','error','partial','disabled']){await setScn(scn);await grab();
    if(scn==='degraded'||scn==='normal'){
      if(page==='memory'){await click('[data-memory]');await grab();await closeD();await click('[data-action=recall]');await grab();await closeD();
        await ev("(()=>{const s=document.querySelector('#life');s.value='archived';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await ev("(()=>{const s=document.querySelector('#life');s.value='active';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
        await ev("(()=>{const i=document.querySelector('#search');i.value='zzz';i.dispatchEvent(new Event('input',{bubbles:true}))})()");await grab();
        await ev("(()=>{const i=document.querySelector('#search');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}))})()");}
      if(page==='routing'){
        for(const rk of ['all','observed']){await ev("(()=>{const s=document.querySelector('#route-kind');if(!s)return;s.value='"+rk+"';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();}
        await ev("(()=>{const s=document.querySelector('#route-kind');if(s){s.value='delegations';s.dispatchEvent(new Event('change',{bubbles:true}))}})()");
        for(const d of ['route1','route2','route3','route4','obs1']){await click('[data-decision='+d+']');await grab();
          if(d==='route3'){await click('[data-fb=accepted]');await grab();await wait(900);await grab();}
          await closeD();}
        await click('[data-action=exclusions]');await grab();await closeD();
        await click('[data-routing-view=policy]');await grab();
        await ev("(()=>{const s=document.querySelector('#complexity');s.value='expert';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await click('[data-routing-view=decisions]');
        await ev("(()=>{const s=document.querySelector('#session');s.value='B';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();await wait(1700);await grab();
        await ev("(()=>{const s=document.querySelector('#session');s.value='A';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await wait(500);}
      if(page==='observability'){
        for(const r of ['run1','run2','run3']){await click('[data-run='+r+']');await grab();}
        await click('[data-run=run1]');
        for(const sp of ['main','recall','route','review','model','tool','verdict']){await click('[data-span='+sp+']');await grab();await closeD();}
        await click('[data-run=run2]');await click('[data-span=design]');await grab();await closeD();
        await click('[data-run=run3]');await click('[data-span=failure]');await grab();await closeD();
        await click('[data-action=capture]');await grab();await closeD();
        await ev("(()=>{const s=document.querySelector('#period');s.value='30';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await ev("(()=>{const s=document.querySelector('#run-filter');s.value='failed';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await ev("(()=>{const s=document.querySelector('#run-filter');s.value='completed';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await ev("(()=>{const s=document.querySelector('#period');s.value='1';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await grab();
        await ev("reset()");}
    }}
  await setScn('normal');
}
await click('#config');await grab();await closeD();await click('#notes');await grab();await closeD();
await click('[data-page=routing]');await setScn('degraded');await click('[data-action=exclusions]');await grab();await closeD();await setScn('normal');
const all=await ev("JSON.stringify([...__seen])");
fs.writeFileSync('/tmp/seen_'+mode+'.json',all);
console.log(JSON.parse(all).length);
p.kill();process.exit(0);
