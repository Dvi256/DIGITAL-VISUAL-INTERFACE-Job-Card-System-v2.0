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
   - cloud records Pro cannot read are neither loaded nor overwritten.

   Loaded after app.js, dvi-merge.js and dvi-cloud-engine.js. It replaces app.js's inert cloud hooks; it has no
   storage of its own. */
(function(){
 'use strict';
 const DEFAULT_ENDPOINT='https://script.google.com/macros/s/AKfycbx5ckvFIKHAFpT-D9XNs-jPIi7ug_rz85JXytxFp8KdIeARcO_K1Hurvue-obAMizNh/exec';   // the connector Classic uses, read from the Classic page at build time
 const TEST_ENDPOINT='';       // empty in the published build
 const POLL_MS=15000;
 let cfg=null,saveTimer=null,liveTimer=null,remoteUnreadable=false,engine=null;
 let status={kind:'',title:'DVI Cloud',detail:''};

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
  for(const k in (extra||{}))if(extra[k]!=null)u.searchParams.set(k,extra[k]);
  return u.toString();
 }
 // Downloads go without this browser's Google sign-in. A browser signed in to more than one Google account is
 // otherwise sent to Google's "Sorry, unable to open the file" page (found on 5 Dec 2026). If this way fails, the
 // older way is tried: the connector also answers as a script that calls back (as Classic uses it).
 async function jsonp(action,extra,timeoutMs){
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
  await fetch(cfg.endpoint,{method:'POST',mode:'no-cors',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(payload)});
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
  confirmBox('Replace this device\'s records with DVI Cloud\'s? This device\'s own copy is kept aside in this browser.',()=>sync({restore:true}).then(r=>{if(r&&r.ok&&!r.queued)toast(r.empty?'DVI Cloud is empty.':'Latest records loaded from DVI Cloud');}));
 };
 window.cloudPush=opts=>sync({live:!!(opts&&opts.silent)});
 // Sync Now: combine this device's records with DVI Cloud's.
 window.cloudPushManual=()=>sync({}).then(r=>{if(r&&r.ok&&!r.queued)toast(r.sent?'DVI Cloud updated: changes from every device combined':'This device matches DVI Cloud');});
 window.cloudTest=()=>sync({});
 window.renderCloudStatus=()=>setStatus(status.kind,status.title,status.detail);
 window.setCloudStatus=setStatus;
 window.sandboxNotice=()=>toast('That is not available in Pro on the website yet. Please use Classic for it.');
 // Import Backup (app.js): the imported records become the records on every device.
 window.DviCloudMarkForce=()=>{if(enabled())cloud().markForce();};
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
 if(enabled()){
  // Hold the page until the newest records are in, so nobody edits an old copy. Gives way if the cloud does not answer.
  const first=cover('proFirstSync','<p style="margin:0">Getting the latest records from DVI Cloud…</p>');
  sync({live:true}).finally(()=>{first.remove();configureLive();});
 }
})();
