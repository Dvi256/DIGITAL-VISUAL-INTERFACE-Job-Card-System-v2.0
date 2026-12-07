/* DVI Cloud sync for the Pro look on the website (docs/WEBSITE_SWITCH_PLAN.md).

   Pro uses the same saved records (dvi_jobcards_v1), the same device settings, the same connector and, since
   December 2026, the same sync as Classic (dvi-cloud-engine.js with dvi-merge.js, sync protocol 2): changes made
   on several devices are combined record by record and field by field, instead of one device's copy replacing
   the rest. It syncs when the page opens, asks every 15 seconds and when the window is focused whether anything
   changed (a few bytes), and sends after each save.

   Kept from before, to protect the office records:
   - nothing is sent before the cloud's records have been read in this page (the engine always reads first);
   - a device that has never synced keeps its earlier copy aside in this browser, and only its own job cards
     (with the clients, venues, crew … they point to) join the cloud's records;
   - a copy that suddenly lacks many records never deletes them everywhere (dvi-merge.js);
   - records Pro cannot read are never replaced: Pro stops and sends the person back to Classic;
   - cloud records Pro cannot read are neither loaded nor overwritten;
   - since 5 December 2026, a device sends nothing before it has chosen, once, to join DVI Cloud (after a safety copy
     of its records is saved in Google Drive) or to keep its records on this device only: the join screen, the same
     as Classic's.

   Loaded after app.js, dvi-merge.js and dvi-cloud-engine.js. It replaces app.js's inert cloud hooks; it has no
   storage of its own. */
(function(){
 'use strict';
 const DEFAULT_ENDPOINT='https://script.google.com/macros/s/AKfycbx5ckvFIKHAFpT-D9XNs-jPIi7ug_rz85JXytxFp8KdIeARcO_K1Hurvue-obAMizNh/exec';   // the connector Classic uses, read from the Classic page at build time
 const TEST_ENDPOINT='';       // empty in the published build
 const POLL_MS=15000;
 let cfg=null,saveTimer=null,liveTimer=null,remoteUnreadable=false,engine=null;
 let status={kind:'',title:'DVI Cloud',detail:''};

 /* JOIN SCREEN (added 5 December 2026), shown once on each device before it first syncs. The device either joins the
    shared cloud, after a safety copy of its records is saved in the Google Drive the cloud uses (Device copies before
    joining), or keeps its records on this device only. Nothing is sent before that choice, and joining never deletes
    this device's job cards. Classic and Pro (pro/websync.js) use the same screen and the same stored choice.
    h: cloudName, later, state(), clientId(), deviceName(), endpoint(), join(info), local(info), download(state, name),
       askCode(answer, retry): DVI Cloud asks for the access code first (see ACCESS CODE below) */
 const CLOUD_JOIN_KEY='dvi_cloud_join_v1';
 function cloudJoinChoice(){try{const v=JSON.parse(localStorage.getItem(CLOUD_JOIN_KEY)||'null');return v&&(v.choice==='cloud'||v.choice==='local')?v.choice:'';}catch(e){return '';}}
 async function dviJoinCopy(endpoint,body){
  const ctl=typeof AbortController==='function'?new AbortController():null,timer=ctl?setTimeout(()=>ctl.abort(),60000):0;
  try{
   const r=await fetch(endpoint,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(Object.assign({},body,{code:cloudCode()})),signal:ctl?ctl.signal:undefined});
   const text=await r.text();
   try{return JSON.parse(text);}catch(e){return {ok:false,error:'unexpected answer'};}
  }catch(e){return {ok:false,error:ctl&&ctl.signal.aborted?'no answer':'not reachable'};}
  finally{clearTimeout(timer);}
 }
 function dviJoinScreen(h){
  if(document.getElementById('dviJoin'))return;
  const name=h.cloudName||'the cloud',jobsOf=()=>{const s=h.state();return s&&Array.isArray(s.jobs)?s.jobs:[];};
  const n=jobsOf().length,M=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const days=jobsOf().map(j=>String(j.eventFrom||j.setupFrom||j.setupDate||j.eventTo||'').slice(0,10)).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)).sort();
  const nice=(d,y)=>{const p=d.split('-');return (+p[2])+' '+M[+p[1]-1]+(y?' '+p[0]:'');};
  const a=days[0],b=days[days.length-1],range=!a?'':a===b?nice(a,1):nice(a,a.slice(0,4)!==b.slice(0,4))+' – '+nice(b,1);
  const btn='padding:10px 14px;border-radius:6px;font:inherit;cursor:pointer;';
  const el=document.createElement('div');
  el.id='dviJoin';el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');el.setAttribute('aria-labelledby','dviJoinTitle');
  el.style.cssText='position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(6,7,10,.86);font:14px/1.55 "Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;color:#e9e9ea;text-align:left';
  el.innerHTML='<div style="width:100%;max-width:460px;background:#15161a;border:1px solid rgba(247,168,27,.3);border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.55)">'
   +'<div style="padding:16px 22px 12px;border-bottom:1px solid rgba(255,255,255,.08)"><div style="font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#f7a81b;font-weight:600">Once on each device</div>'
   +'<div id="dviJoinTitle" role="heading" aria-level="2" style="margin-top:3px;font-size:20px;font-weight:300;color:#fff"></div></div>'
   +'<div style="padding:15px 22px 18px"><div id="dviJoinCount" style="font-size:15px;color:#fff"></div>'
   +'<div id="dviJoinText" style="margin:8px 0 14px;color:#c9cad0"></div>'
   +'<div id="dviJoinMsg" role="status" style="display:none;margin:0 0 12px;padding:9px 11px;border-radius:6px;font-size:13px"></div>'
   +'<div style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" id="dviJoinYes" style="'+btn+'flex:1 1 230px;border:0;background:#f7a81b;color:#111;font-weight:600"></button>'
   +'<button type="button" id="dviJoinNo" style="'+btn+'flex:1 1 170px;border:1px solid rgba(255,255,255,.22);background:transparent;color:#e9e9ea">Keep on this device only</button></div>'
   +'<div style="margin-top:12px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;font-size:12px;color:#8d8f98"><span id="dviJoinLater"></span>'
   +'<button type="button" id="dviJoinFile" style="padding:0;border:0;background:none;color:#f7a81b;font:inherit;text-decoration:underline;cursor:pointer">Also download a copy to this device</button></div></div></div>';
  document.body.appendChild(el);
  const q=id=>el.querySelector('#'+id),stamp=()=>{const d=new Date(),p=x=>String(x).padStart(2,'0');return [d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate()),p(d.getHours())+'.'+p(d.getMinutes())];};
  q('dviJoinTitle').textContent='Join '+name;
  const strong=document.createElement('span');strong.style.fontWeight='600';
  strong.textContent=n?'This device has '+n+(n===1?' job card':' job cards'):'This device has no job cards yet.';
  q('dviJoinCount').appendChild(strong);
  if(n&&range){const r=document.createElement('span');r.style.color='#a9abb3';r.textContent=' ('+range+')';q('dviJoinCount').appendChild(r);}
  q('dviJoinText').textContent=n?'Joining adds them to '+name+', so every phone and computer that joins works on the same job cards. Nothing on this device is deleted. First, a safety copy of this device\'s records is saved in the Google Drive that '+name+' uses.'
   :'Joining brings in the job cards already in '+name+', so every phone and computer that joins works on the same job cards.';
  q('dviJoinYes').textContent=n?'Save a safety copy and join':'Join '+name;
  q('dviJoinLater').textContent=h.later||'You can change this later in Settings.';
  if(!n)q('dviJoinFile').style.display='none';
  let busy=false;
  const msg=(text,bad)=>{const m=q('dviJoinMsg');m.style.display=text?'block':'none';m.textContent=text||'';m.style.border='1px solid '+(bad?'rgba(255,107,107,.55)':'rgba(255,255,255,.14)');m.style.color=bad?'#ffb4b4':'#d9dae0';};
  const lock=on=>{busy=on;['dviJoinYes','dviJoinNo'].forEach(id=>{q(id).disabled=on;q(id).style.opacity=on?'.6':'1';});};
  const keep=v=>{try{localStorage.setItem(CLOUD_JOIN_KEY,JSON.stringify(v));return true;}catch(e){return false;}};
  const close=()=>{window.removeEventListener('storage',onStore);el.remove();};
  // The choice was made in another tab of this browser.
  function onStore(e){if(e.key!==CLOUD_JOIN_KEY)return;const c=cloudJoinChoice();if(!c)return;close();if(c==='cloud')h.join({other:true});else h.local({other:true});}
  window.addEventListener('storage',onStore);
  q('dviJoinYes').onclick=async()=>{
   if(busy)return;lock(true);
   const st=h.state(),count=st&&Array.isArray(st.jobs)?st.jobs.length:0,info={choice:'cloud',at:Date.now(),jobs:count};
   if(count){
    msg('Saving the safety copy…');
    const t=stamp(),res=await dviJoinCopy(h.endpoint(),{action:'deviceCopy',protocol:2,client:h.clientId(),clientName:h.deviceName(),localTime:t[0]+' '+t[1],savedAt:Date.now(),state:st});
    if(!res||res.ok!==true){
     lock(false);
     if(res&&res.needCode&&h.askCode){msg('');h.askCode(res,()=>{if(el.isConnected)q('dviJoinYes').click();});return;}   // see ACCESS CODE: the code first, then join
     msg(res&&res.blocked&&res.error?res.error:'The safety copy could not be saved, so this device has not joined. Its job cards are safe here. Check the internet connection and try again.'+(res&&res.error?' ('+res.error+')':''),true);
     return;
    }
    info.file=String(res.file||'');
   }
   if(!keep(info)){lock(false);msg('This browser could not store the choice. Nothing was sent.',true);return;}
   close();h.join(info);
  };
  q('dviJoinNo').onclick=()=>{if(busy)return;keep({choice:'local',at:Date.now(),jobs:jobsOf().length});close();h.local({});};
  q('dviJoinFile').onclick=()=>{
   const st=h.state(),file='DVI-jobcards-backup-'+stamp()[0]+'.json';
   if(h.download)h.download(st,file);
   else{const x=document.createElement('a');x.href=URL.createObjectURL(new Blob([JSON.stringify(st,null,2)],{type:'application/json'}));x.download=file;document.body.appendChild(x);x.click();x.remove();}
   msg('A copy was downloaded to this device: '+file);
  };
  setTimeout(()=>{try{q('dviJoinYes').focus();}catch(e){}},0);
 }
 /* ACCESS CODE (added 7 December 2026). DVI Cloud can ask for the company's access code before it answers (it is set
    in the DVI Cloud script: see ACCESS CODE there). Every request to DVI Cloud carries the code this device keeps, or
    an empty one until it has it. When DVI Cloud asks for the code, this screen asks once and keeps it on this device,
    for Classic and Pro alike. Without the code DVI Cloud gives nothing and takes nothing, and the job cards on this
    device are not touched. A wrong or old code is forgotten at once, so it is never sent again.
    h: cloudName, changed, check(code) → DVI Cloud's answer to that code, done(info), later() */
 const CLOUD_CODE_KEY='dvi_cloud_code_v1';
 function cloudCode(){try{return String(localStorage.getItem(CLOUD_CODE_KEY)||'');}catch(e){return '';}}
 function dviCodeScreen(h){
  if(document.getElementById('dviCode'))return;
  const name=h.cloudName||'the cloud',btn='padding:10px 14px;border-radius:6px;font:inherit;cursor:pointer;';
  const el=document.createElement('div');
  el.id='dviCode';el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');el.setAttribute('aria-labelledby','dviCodeTitle');
  el.style.cssText='position:fixed;inset:0;z-index:2147483001;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(6,7,10,.86);font:14px/1.55 "Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;color:#e9e9ea;text-align:left';
  el.innerHTML='<form id="dviCodeForm" autocomplete="off" style="width:100%;max-width:420px;margin:0;background:#15161a;border:1px solid rgba(247,168,27,.3);border-radius:10px;box-shadow:0 18px 50px rgba(0,0,0,.55)">'
   +'<div style="padding:16px 22px 12px;border-bottom:1px solid rgba(255,255,255,.08)"><div style="font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#f7a81b;font-weight:600">Once on each device</div>'
   +'<div id="dviCodeTitle" role="heading" aria-level="2" style="margin-top:3px;font-size:20px;font-weight:300;color:#fff"></div></div>'
   +'<div style="padding:15px 22px 18px"><div id="dviCodeText" style="margin:0 0 12px;color:#c9cad0"></div>'
   +'<label for="dviCodeInput" style="display:block;margin:0 0 5px;font-size:12px;color:#a9abb3">Access code</label>'
   +'<div style="display:flex;gap:8px"><input id="dviCodeInput" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="200" style="flex:1 1 auto;min-width:0;padding:10px 12px;border-radius:6px;border:1px solid rgba(255,255,255,.22);background:#0d0e11;color:#fff;font:inherit">'
   +'<button type="button" id="dviCodeShow" style="'+btn+'border:1px solid rgba(255,255,255,.22);background:transparent;color:#e9e9ea">Show</button></div>'
   +'<div id="dviCodeMsg" role="status" style="display:none;margin:12px 0 0;padding:9px 11px;border-radius:6px;font-size:13px"></div>'
   +'<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px"><button type="submit" id="dviCodeYes" style="'+btn+'flex:1 1 180px;border:0;background:#f7a81b;color:#111;font-weight:600">Continue</button>'
   +'<button type="button" id="dviCodeNo" style="'+btn+'flex:1 1 120px;border:1px solid rgba(255,255,255,.22);background:transparent;color:#e9e9ea">Not now</button></div>'
   +'<div id="dviCodeLater" style="margin-top:12px;font-size:12px;color:#8d8f98"></div></div></form>';
  document.body.appendChild(el);
  const q=id=>el.querySelector('#'+id);
  q('dviCodeTitle').textContent=h.changed?'The access code has changed':'Type the access code';
  q('dviCodeText').textContent=(h.changed?'The access code for '+name+' has changed. Type the new one.':name+' asks for your company\'s access code.')+' Ask your manager for it. You type it once on this device.';
  q('dviCodeLater').textContent='Until then, this device\'s job cards stay saved here only. Nothing is deleted.';
  let busy=false;
  const msg=(text,bad)=>{const m=q('dviCodeMsg');m.style.display=text?'block':'none';m.textContent=text||'';m.style.border='1px solid '+(bad?'rgba(255,107,107,.55)':'rgba(255,255,255,.14)');m.style.color=bad?'#ffb4b4':'#d9dae0';};
  const lock=on=>{busy=on;['dviCodeYes','dviCodeNo','dviCodeInput'].forEach(id=>{q(id).disabled=on;});q('dviCodeYes').style.opacity=on?'.6':'1';};
  const close=()=>{window.removeEventListener('storage',onStore);el.remove();};
  // The code was typed in another tab of this browser.
  function onStore(e){if(e.key!==CLOUD_CODE_KEY||!e.newValue)return;close();h.done({other:true});}
  window.addEventListener('storage',onStore);
  q('dviCodeShow').onclick=()=>{const i=q('dviCodeInput'),hid=i.type==='password';i.type=hid?'text':'password';q('dviCodeShow').textContent=hid?'Hide':'Show';i.focus();};
  q('dviCodeForm').onsubmit=async ev=>{
   ev.preventDefault();
   if(busy)return;
   const code=q('dviCodeInput').value.trim();
   if(!code){msg('Type the access code first.',true);q('dviCodeInput').focus();return;}
   lock(true);msg('Checking the code…');
   let ans=null;try{ans=await h.check(code);}catch(e){ans=null;}
   if(ans&&ans.ok===true){
    try{localStorage.setItem(CLOUD_CODE_KEY,code);}catch(e){lock(false);msg('This browser could not keep the code.',true);return;}
    close();h.done({});return;
   }
   lock(false);
   msg(ans&&ans.wrongCode?'That code is not right. Check it with your manager and try again.':ans&&(ans.locked||ans.blocked)&&ans.error?ans.error:name+' could not be reached. Check the internet connection and try again.',true);
   setTimeout(()=>{try{q('dviCodeInput').select();}catch(e){}},0);
  };
  q('dviCodeNo').onclick=()=>{if(busy)return;close();if(h.later)h.later();};
  setTimeout(()=>{try{q('dviCodeInput').focus();}catch(e){}},0);
 }
 // Pro's side of the join screen (the same screen and stored choice as Classic).
 function setAuto(on){readConfig();cfg.auto=!!on;writeConfig();configureLive();showReady();}
 function openJoin(){
  dviJoinScreen({
   cloudName:'DVI Cloud',later:'You can change this later in Classic › Settings.',
   state:()=>state,clientId:cloudClientId,deviceName:()=>(cfg||readConfig()).deviceName,endpoint:()=>(cfg||readConfig()).endpoint,
   join:info=>{
    setAuto(true);
    if(info.other){sync({live:true});return;}
    toast(info.file?'Safety copy saved. Joining DVI Cloud…':'Joining DVI Cloud…');
    sync({}).then(r=>{if(r&&r.ok&&!r.queued)toast('This device is in DVI Cloud ✓');});
   },
   local:info=>{setAuto(false);if(!info.other)toast('Job cards stay on this device only. You can join DVI Cloud later in Classic › Settings.');},
   askCode:(res,retry)=>{codeLater=false;codeNeeded(res,retry);}
  });
 }
 // Pro's side of the access code screen (the same screen and stored code as Classic). It opens when DVI Cloud asks for
 // the code: at once from the join screen, otherwise only on a device that has joined DVI Cloud. After "Not now" it
 // waits until Sync Now or Restore Latest, or until the app is opened again.
 let codeLater=false;
 function codeNeeded(ans,then){
  if(ans&&ans.wrongCode){try{localStorage.removeItem(CLOUD_CODE_KEY);}catch(e){}}   // a wrong or old code is not sent again
  if(!then&&(cloudJoinChoice()!=='cloud'||(ans&&ans.locked&&cloudCode())))return;   // not joined, or shut to new devices for the hour
  if(codeLater||document.getElementById('dviCode'))return;
  dviCodeScreen({
   cloudName:'DVI Cloud',changed:!!(ans&&ans.wrongCode),
   check:code=>jsonpRaw('rev',{code},15000),
   done:info=>{if(!info.other)toast('Access code saved on this device ✓');if(then)then();else sync({});},
   later:()=>{codeLater=true;setStatus('err','Access code needed','Job cards are saved on this device only until the access code is typed in. Sync Now asks for it again.');}
  });
 }

 const blocked=()=>!!window.DVI_WEB_BLOCKED;
 function endpointKind(value){
  const s=String(value||'').trim();
  if(!s)return 'missing';
  if(TEST_ENDPOINT&&s===TEST_ENDPOINT)return 'webapp';
  let url;try{url=new URL(s);}catch(e){return 'invalid';}
  return url.protocol==='https:'&&url.hostname.toLowerCase()==='script.google.com'&&/^\/macros\/s\/[^/]+\/exec\/?$/.test(url.pathname)?'webapp':'other';
 }
 // The device's cloud settings are Classic's (same storage entry): address, on/off, device name, last sync times.
 function readConfig(){
  let saved={};try{saved=JSON.parse(localStorage.getItem(CLOUD_KEY))||{};}catch(e){saved={};}
  let endpoint=String(saved.endpoint||'').trim();
  if(endpointKind(endpoint)!=='webapp')endpoint=DEFAULT_ENDPOINT;
  cfg=Object.assign({},saved,{endpoint,auto:saved.auto!==false,deviceName:String(saved.deviceName||'').trim()||('DVI Device '+shortDeviceId()),lastPull:saved.lastPull||0,lastPush:saved.lastPush||0,lastOk:saved.lastOk||0});
  cloudCfg=cfg;
  return cfg;
 }
 function writeConfig(){try{localStorage.setItem(CLOUD_KEY,JSON.stringify(cfg));}catch(e){}}
 const ready=()=>endpointKind(cfg&&cfg.endpoint)==='webapp';
 const enabled=()=>!!(cfg&&cfg.auto&&ready()&&!blocked()&&!remoteUnreadable);

 function setStatus(kind,title,detail){
  status={kind:kind||'',title:title||'DVI Cloud',detail:detail||''};
  const top=document.getElementById('cloudState'),bar=document.getElementById('cloudStateBar'),box=document.getElementById('cloudStatus'),nav=document.getElementById('navStorageNote');
  for(const el of [top,bar]){if(!el)continue;el.title=status.title+(status.detail?' · '+status.detail:'');el.dataset.kind=status.kind;}
  if(top)top.textContent=status.title;
  if(bar){const label=bar.querySelector('span');if(label)label.textContent=status.title;}
  if(box)box.innerHTML='<span class="cloud-dot"></span><span><b>'+esc(status.title)+'</b><em>'+esc(status.detail)+'</em></span>';
  if(nav)nav.textContent=status.kind==='err'?'saved in this browser; DVI Cloud: '+status.title.toLowerCase():enabled()?'saved in this browser and synced with DVI Cloud':'saved in this browser only';
 }
 function showReady(){
  if(blocked()){setStatus('err','Pro is closed','Records on this device could not be read. Use Classic.');return;}
  if(remoteUnreadable){setStatus('err','Cloud records not readable in Pro','Nothing was changed. Use Classic.');return;}
  if(!cfg.auto){setStatus('','Local only','DVI Cloud is paused on this device (set in Classic › Settings).');return;}
  if(!ready()){setStatus('err','DVI Cloud not set up','Open Classic › Settings.');return;}
  const last=Math.max(cfg.lastOk||0,cfg.lastPull||0,cfg.lastPush||0);
  setStatus('ok','DVI Cloud ready',last?'Last sync check: '+fmtDT(last)+'.':'Waiting for the first sync.');
 }

 function url(action,extra){
  const u=new URL(cfg.endpoint);
  u.searchParams.set('action',action);u.searchParams.set('client',cloudClientId());u.searchParams.set('t',String(Date.now()));
  u.searchParams.set('code',cloudCode());   // see ACCESS CODE: empty until this device has the code
  for(const k in (extra||{}))if(extra[k]!=null)u.searchParams.set(k,extra[k]);
  return u.toString();
 }
 // Downloads go without this browser's Google sign-in. A browser signed in to more than one Google account is
 // otherwise sent to Google's "Sorry, unable to open the file" page (found on 5 Dec 2026). If this way fails, the
 // older way is tried: the connector also answers as a script that calls back (as Classic uses it).
 async function jsonp(action,extra,timeoutMs){
  const data=await jsonpRaw(action,extra,timeoutMs);
  if(data&&data.needCode)codeNeeded(data);   // DVI Cloud asks for the access code (see ACCESS CODE)
  return data;
 }
 async function jsonpRaw(action,extra,timeoutMs){
  timeoutMs=timeoutMs||16000;
  if(typeof fetch==='function'&&typeof AbortController==='function'){
   const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),timeoutMs);
   try{
    const r=await fetch(url(action,extra),{credentials:'omit',signal:ctl.signal});
    if(r.ok){const data=await r.json();if(data&&typeof data==='object')return data;}
   }catch(e){
    if(ctl.signal.aborted)throw new Error('DVI Cloud did not answer.');
   }finally{clearTimeout(timer);}
  }
  return scriptCall(action,extra,timeoutMs);
 }
 function scriptCall(action,extra,timeoutMs){
  return new Promise((resolve,reject)=>{
   let script,timer;
   const cb='dviCloudCb_'+uid().replace(/\W/g,'');
   const cleanup=()=>{clearTimeout(timer);if(script)script.remove();try{delete window[cb];}catch(e){window[cb]=undefined;}};
   window[cb]=data=>{cleanup();resolve(data||{});};
   try{
    script=document.createElement('script');
    script.src=url(action,Object.assign({},extra,{callback:cb}));
    script.onerror=()=>{cleanup();reject(new Error('DVI Cloud is not reachable. Saving on this device still works.'));};
    timer=setTimeout(()=>{cleanup();reject(new Error('DVI Cloud did not answer.'));},timeoutMs||16000);
    document.head.appendChild(script);
   }catch(e){cleanup();reject(e);}
  });
 }
 async function post(payload){
  await fetch(cfg.endpoint,{method:'POST',mode:'no-cors',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(Object.assign({},payload,{code:cloudCode()}))});
 }

 // Put combined records in place of this device's, through Pro's own save (no time stamp added, nothing sent).
 function adopt(next,info){
  state=ensureStateShape(next);
  syncCompanyBranding();
  save({cloud:false,touch:false});
  renderAll();
  if(typeof refreshDocumentTitle==='function')refreshDocumentTitle();
 }
 // Another tab on this device (Classic, or another Pro tab) saved: work on its copy.
 function refresh(){
  let raw=null;try{raw=localStorage.getItem(DB);}catch(e){}
  if(raw===null||raw===committedRawJSON)return;
  try{
   const next=ensureStateShape(DviScheduling.normalizeBackup(JSON.parse(raw),{lenient:true}));
   committedRawJSON=raw;state=next;syncCompanyBranding();committedStateJSON=JSON.stringify(state);
   renderAll();
  }catch(_){}
 }
 // DVI Cloud's records, as Pro reads its own. Records Pro cannot read stop the sync on this page.
 function normalize(s){
  try{return ensureStateShape(DviScheduling.normalizeBackup(s,{lenient:true}));}
  catch(error){
   remoteUnreadable=true;configureLive();
   throw new Error('The cloud records could not be read in Pro. Nothing was changed. Please use Classic.');
  }
 }
 function cloud(){
  if(engine)return engine;
  engine=DviCloudEngine.create({
   db:DB,appVersion:'8.2-pro-web',
   endpoint:()=>(cfg||readConfig()).endpoint,
   jsonp,post,
   getState:()=>state,
   refresh,adopt,normalize,
   clientId:cloudClientId,deviceName:()=>(cfg||readConfig()).deviceName,uid,
   status:(kind,title,detail)=>{if(kind==='ok')showReady();else setStatus(kind,title,detail);},
   note:(text,type)=>toast(text,type),
   synced:info=>{const now=Date.now();cfg.lastPull=now;cfg.lastOk=now;if(info&&info.sent)cfg.lastPush=now;writeConfig();showReady();}
  });
  return engine;
 }
 function sync(opts){
  if(blocked()||remoteUnreadable||!cfg||!ready()){showReady();return Promise.resolve({ok:false});}
  // Nothing reaches DVI Cloud before this device has chosen to join it (the join screen above).
  const c=cloudJoinChoice();
  if(c!=='cloud'){if(!c||!(opts&&opts.live)||cfg.auto)openJoin();return Promise.resolve({ok:false,waiting:true});}
  return cloud().sync(opts);
 }
 function schedule(){
  if(!enabled())return;
  clearTimeout(saveTimer);
  saveTimer=setTimeout(()=>sync({live:true}),1000);
 }
 function configureLive(){
  if(!enabled()){if(liveTimer){clearInterval(liveTimer);liveTimer=null;}return;}
  if(!liveTimer)liveTimer=setInterval(()=>{if(!document.hidden)sync({live:true,quick:true});},POLL_MS);
 }
 function focusSync(){if(enabled())sync({live:true,quick:true});}

 function cover(id,html){
  const el=document.createElement('div');el.id=id;el.setAttribute('role','alertdialog');
  el.style.cssText='position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(10,10,10,.82);color:#f2f2f2;font:14px/1.5 system-ui,sans-serif;text-align:center';
  el.innerHTML='<div style="max-width:440px;padding:22px 24px;border-radius:8px;background:#2b2b2b;box-shadow:0 12px 40px rgba(0,0,0,.5)">'+html+'</div>';
  document.body.appendChild(el);
  return el;
 }

 // ---- replace app.js's inert hooks (they are called by name, so these take effect at once)
 window.loadCloudConfig=readConfig;
 window.saveCloudConfig=writeConfig;
 window.defaultDeviceName=()=>'DVI Device '+shortDeviceId();
 window.currentDeviceName=()=>(cfg||readConfig()).deviceName;
 window.scheduleCloudSave=schedule;
 window.configureCloudLiveSync=configureLive;
 window.cloudFocusSync=focusSync;
 window.cloudLiveEnabled=enabled;
 window.cloudEndpointReady=ready;
 // Restore Latest: DVI Cloud's records as they are; this device's own copy is kept aside in this browser.
 window.cloudPull=()=>{
  if(blocked()||remoteUnreadable||!cfg||!ready()){showReady();return;}
  codeLater=false;
  confirmBox('Replace this device\'s records with DVI Cloud\'s? This device\'s own copy is kept aside in this browser.',()=>sync({restore:true}).then(r=>{if(r&&r.ok&&!r.queued)toast(r.empty?'DVI Cloud is empty.':'Latest records loaded from DVI Cloud');}));
 };
 window.cloudPush=opts=>sync({live:!!(opts&&opts.silent)});
 // Sync Now: combine this device's records with DVI Cloud's.
 window.cloudPushManual=()=>{codeLater=false;return sync({}).then(r=>{if(r&&r.ok&&!r.queued)toast(r.sent?'DVI Cloud updated: changes from every device combined':'This device matches DVI Cloud');});};
 window.cloudTest=()=>{codeLater=false;return sync({});};
 window.renderCloudStatus=()=>setStatus(status.kind,status.title,status.detail);
 window.setCloudStatus=setStatus;
 window.sandboxNotice=()=>toast('That is not available in Pro on the website yet. Please use Classic for it.');
 // Import Backup (app.js): the imported records become the records on every device.
 window.DviCloudMarkForce=()=>{if(enabled()&&cloudJoinChoice()==='cloud')cloud().markForce();};
 // Clear All Data (app.js): this device starts again from the shared records.
 window.DviCloudForget=()=>{if(cfg&&ready())cloud().forget();};
 window.DviWebSync={endpointKind,sync,status:()=>Object.assign({},status),engine:()=>cloud()};

 // ---- start
 readConfig();
 if(blocked()){
  showReady();
  cover('proBlocked','<h2 style="margin:0 0 8px;font-size:17px">Pro cannot open the records on this device</h2><p style="margin:0 0 14px">Nothing was changed and nothing was sent. Please use Classic.</p><button type="button" id="proBlockedBack" style="padding:8px 16px;border:0;border-radius:6px;background:#f7a81b;color:#111;font-weight:700;cursor:pointer">Open Classic</button>');
  document.getElementById('proBlockedBack').addEventListener('click',()=>{if(window.DviLook){DviLook.set('classic');location.href=DviLook.target('classic','');}});
  return;
 }
 // Another tab on this device (Classic, or another Pro tab) saved: take its copy, as a cloud download would.
 window.addEventListener('storage',e=>{
  if(e.key!==DB||e.newValue===null)return;
  try{
   const next=ensureStateShape(DviScheduling.normalizeBackup(JSON.parse(e.newValue),{lenient:true}));
   committedRawJSON=e.newValue;state=next;syncCompanyBranding();committedStateJSON=JSON.stringify(state);
   renderAll();
  }catch(_){}
 });
 window.addEventListener('focus',focusSync);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)focusSync();});
 showReady();
 if(enabled()&&cloudJoinChoice()!=='cloud'){
  openJoin();   // once on each device, before it first syncs: join DVI Cloud (after a safety copy) or keep local
 }else if(enabled()){
  // Hold the page until the newest records are in, so nobody edits an old copy. Gives way if the cloud does not answer.
  const first=cover('proFirstSync','<p style="margin:0">Getting the latest records from DVI Cloud…</p>');
  sync({live:true}).finally(()=>{first.remove();configureLive();});
 }
})();
