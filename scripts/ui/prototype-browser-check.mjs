import {spawn} from 'node:child_process';
const C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const url=new URL('../../docs/ui/plugin-information-prototype.html?lang=en', import.meta.url).href;
const p=spawn(C,['--headless=new','--no-sandbox','--disable-crash-reporter','--user-data-dir=/tmp/chr3','--remote-debugging-port=9333','--disable-gpu','--window-size=1500,900','about:blank'],{env:{...process.env,HOME:'/tmp/chrhome'},stdio:'ignore'});
await new Promise(r=>setTimeout(r,3000));
const tabs=await (await fetch('http://127.0.0.1:9333/json')).json();
const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
await new Promise(r=>ws.onopen=r);
let id=0;const pend={};ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id&&pend[d.id]){pend[d.id](d);delete pend[d.id]}};
const send=(method,params={})=>new Promise(r=>{const i=++id;pend[i]=r;ws.send(JSON.stringify({id:i,method,params}))});
const ev=async e=>{const r=await send('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails)return 'ERR '+JSON.stringify(r.result.exceptionDetails.exception?.description||r.result.exceptionDetails);return r.result.result.value};
const key=(type,k,code,extra={})=>send('Input.dispatchKeyEvent',{type,key:k,code,...extra});
await send('Page.enable');await send('Page.navigate',{url});await new Promise(r=>setTimeout(r,1000));
const out={};
// 1 search typing keeps focus/caret
await ev("document.querySelector('#search').focus()");
for(const ch of 'conv'){await send('Input.insertText',{text:ch})}
out.search=await ev("({focused:document.activeElement.id,val:document.querySelector('#search').value,caret:document.querySelector('#search').selectionStart,rows:document.querySelectorAll('[data-memory]').length})");
// 2 open drawer
await ev("document.querySelector('[data-memory]').focus();document.querySelector('[data-memory]').click()");
out.drawer=await ev("(()=>{const d=document.querySelector('#detail');const r=d.getBoundingClientRect();return {open:d.open,left:r.left,w:r.width,h:r.height,drawerClass:document.body.classList.contains('drawer'),focus:document.activeElement.id,modal:d.matches(':modal')}})()");
// 3 click another row while drawer open (list stays interactive)
await ev("document.querySelector('#search').value='';document.querySelector('#search').dispatchEvent(new Event('input',{bubbles:true}))");
out.listClick=await ev("(()=>{const els=[...document.querySelectorAll('#main [data-memory]')];els[1].click();return document.querySelector('#detail-title').textContent+' | '+els.length})()");
// 4 Escape closes + focus returns
await key('keyDown','Escape','Escape');await key('keyUp','Escape','Escape');
await new Promise(r=>setTimeout(r,200));
out.esc=await ev("({open:document.querySelector('#detail').open,focusKey:document.activeElement.getAttribute('data-memory'),drawerClass:document.body.classList.contains('drawer')})");
// 5 routing page, open decision, search type etc; config dialog focus return
await ev("document.querySelector('#config').focus();document.querySelector('#config').click()");
await key('keyDown','Escape','Escape');await key('keyUp','Escape','Escape');await new Promise(r=>setTimeout(r,200));
out.config=await ev("({open:document.querySelector('#detail').open,focus:document.activeElement.id})");
// 6 narrow => modal
await send('Emulation.setDeviceMetricsOverride',{width:700,height:900,deviceScaleFactor:1,mobile:false});
await new Promise(r=>setTimeout(r,300));
await ev("document.querySelector('#main [data-memory]').click()");
out.narrow=await ev("(()=>{const d=document.querySelector('#detail');const r=d.getBoundingClientRect();return {open:d.open,modal:d.matches(':modal'),w:r.width,h:r.height}})()");
const shot=await send('Page.captureScreenshot',{format:'png'});
import fs from 'node:fs';fs.writeFileSync('/tmp/narrow_modal.png',Buffer.from(shot.result.data,'base64'));
// 7 resize to wide while open => becomes drawer
await send('Emulation.setDeviceMetricsOverride',{width:1500,height:900,deviceScaleFactor:1,mobile:false});
await new Promise(r=>setTimeout(r,300));
out.resizeWide=await ev("(()=>{const d=document.querySelector('#detail');return {open:d.open,modal:d.matches(':modal'),drawer:document.body.classList.contains('drawer')}})()");
const shot2=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/drawer.png',Buffer.from(shot2.result.data,'base64'));
// 8 sizes audit
out.small=await ev("(()=>{const bad=[];document.querySelectorAll('body *').forEach(e=>{if(!e.childNodes.length)return;const hasText=[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim());if(!hasText)return;const r=e.getBoundingClientRect();if(!r.width)return;const fs=parseFloat(getComputedStyle(e).fontSize);if(fs<12)bad.push(e.className+':'+fs)});return bad.slice(0,10)})()");
out.targets=await ev("(()=>{const bad=[];document.querySelectorAll('button,select,input').forEach(e=>{const r=e.getBoundingClientRect();if(r.width&&r.height<36)bad.push((e.id||e.className||e.tagName)+':'+Math.round(r.height))});return [...new Set(bad)]})()");
console.log(JSON.stringify(out,null,1));
p.kill();process.exit(0);
