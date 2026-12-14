'use strict';
const $=id=>document.getElementById(id);
const ui=(tag,cls='',text='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n};
const icon=name=>{const n=document.createElementNS('http://www.w3.org/2000/svg','svg');const use=document.createElementNS(n.namespaceURI,'use');use.setAttribute('href','#i-'+name);n.append(use);return n};
const label=(n,v)=>$(n).textContent=v, visible=(n,show)=>$(n).hidden=!show;
let step='send', events, all=[], filtered=[], selected=null, grouping='All channels',favorites=new Set(),recents=[],guide=false,active=false,number='',sortId=0;
let current=null,engine=null,mode='',lastStart=0,serial=0,timer,guideTimer,keyboardTimer,toastTimer,readyAt=0;
const video=$('video');
const time=t=>new Date(t).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const date=t=>new Date(t).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short'});
const showNum=c=>String(c.stbNumber||c.channelNumber||c.id);
const feedback=t=>{clearTimeout(toastTimer);label('toast',t);visible('toast',true);toastTimer=setTimeout(()=>visible('toast',false),2900);};
const clock=()=>{$('clock').replaceChildren(time(Date.now()),ui('span','',date(Date.now())))};
async function api(route,body={}){
  const r=await fetch('/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).catch(()=>{throw Error('The player is offline. Close this window and reopen VBX Live.');});
  const a=await r.json();
  if(!r.ok){
    if(r.status===401&&active){resetLogin();label('message',a.error||'Please sign in again.');}
    throw Error(a.error||'Something went wrong. Please try again.');
  }
  return a;
}
function resetLogin(){
  active=false;all=[];filtered=[];selected=null;grouping='All channels';step='send';readyAt=0;
  if(!$('watch').hidden)stopPlayer();if($('prefs').open)$('prefs').close();
  visible('home',false);visible('welcome',true);$('code').value='';$('phone').value='';$('query').value='';
  visible('findBar',false);label('message','');drawLogin();
}
function drawLogin(){
  const enter=step==='verify';
  visible('numBox',!enter);visible('codeBox',enter);visible('change',enter);
  label('step',enter?'Check your messages':'Sign in to watch');
  label('help',enter?'Enter the OTP sent to +91 ••••••'+$('phone').value.slice(-4)+'.':'Use the mobile number linked to your Jio plan.');
  label('digits',enter?'One-time password':'Jio mobile number');$('digits').htmlFor=enter?'code':'phone';
  label('next',enter?'Verify & continue':'Send OTP');$('next').disabled=false;$(enter?'code':'phone').focus();
}
for(const id of ['phone','code'])$(id).oninput=()=>{$(id).value=$(id).value.replace(/\D/g,'');label('message','')};
$('change').onclick=()=>{step='send';$('code').value='';label('message','');drawLogin()};
$('login').onsubmit=async e=>{
  e.preventDefault();if($('next').disabled)return;
  const phone=$('phone').value,code=$('code').value,send=step==='send';
  if(send&&!/^[6-9]\d{9}$/.test(phone))return label('message','Enter a valid 10-digit mobile number.');
  if(send&&Date.now()<readyAt)return label('message','Wait '+Math.ceil((readyAt-Date.now())/1000)+'s to request another OTP.');
  if(!send&&!/^\d{4,8}$/.test(code))return label('message','Check the digits in your OTP.');
  $('next').disabled=$('remember').disabled=$('change').disabled=$('phone').disabled=$('code').disabled=true;label('message','');
  label('next',send?'Sending…':'Verifying…');
  try{
    const result=await api(step,send?{mobile:phone}:{otp:code,remember:$('remember').checked});
    if(send){step='verify';readyAt=Date.now()+30000;}else{
      $('code').value='';$('phone').value='';await enterHome();
      if(result.warning)feedback(result.warning);
    }
  }catch(err){label('message',err.message);}
  finally{$('remember').disabled=$('change').disabled=$('phone').disabled=$('code').disabled=false;if(!active)drawLogin();}
};
for(const b of document.querySelectorAll('.legal'))b.onclick=async()=>{
  $('about').showModal();label('copy',await fetch('/licences.txt').then(r=>r.text()).catch(()=>'Unable to load licences.'));
};
$('closeAbout').onclick=()=>$('about').close();
$('logout').onclick=async()=>{try{await api('logout');resetLogin();}catch(e){$('prefs').close();feedback(e.message)}};
const picture=(url,box,alt,cls='')=>{
  box.textContent=alt;
  if(!/^https:\/\/[a-zA-Z0-9.-]+\.jio\.com\//.test(url))return;
  const img=ui('img',cls);img.loading='lazy';img.alt=alt;img.onerror=()=>{if(box.contains(img))box.textContent=alt};img.src=url;box.replaceChildren(img);
};
function options(name,entries,chosen){
  const el=$(name);el.replaceChildren(...entries.map(([v,t])=>new Option(t,String(v))));
  el.value=String(chosen);if(el.selectedIndex<0)el.selectedIndex=0;
}
function savePrefs(){
  api('prefs',{favorites:[...favorites],recents,language:$('language').value,quality:$('defaultQ').value,theme:$('theme').value}).catch(()=>feedback('Could not save viewing preferences.'));
}
async function enterHome(refresh=false){
  active=true;visible('welcome',false);visible('home',true);visible('details',false);
  $('channels').replaceChildren(ui('p','muted','Loading channels…'));$('categories').replaceChildren();
  $('reload').disabled=true;clock();
  try{
    const [list,pref]=await Promise.all([api('catalog',{refresh}),api('preferences')]);if(!active)return;
    all=list;favorites=new Set(pref.favorites||[]);recents=pref.recents||[];
    $('theme').value=pref.theme||'dark';document.body.classList.toggle('light',pref.theme==='light');
    $('defaultQ').value=pref.quality||'auto';
    const languages=[...new Set(all.map(x=>x.language).filter(Boolean))].sort();
    options('language',[['','All languages'],...languages.map(l=>[l,l])],pref.language||'');
    switchTab(false);$('channels').focus();
  }catch(e){label('summary','Channel list unavailable');$('channels').replaceChildren(ui('p','muted',e.message+' Choose Refresh channels to retry.'))}
  finally{$('reload').disabled=false}
}
function switchTab(mode){
  guide=mode;visible('findBar',false);$('query').value='';
  $('home').classList.toggle('guided',guide);label('heading',guide?'TV guide':'VBX Live');
  for(const id of ['live','guide','search'])$(id).classList.toggle('chosen',id===(guide?'guide':'live'));
  render();
}
function render(){
  clearTimeout(guideTimer);const generation=++sortId;const lang=$('language').value;
  const words=$('query').value.trim().toLowerCase().split(/\s+/);
  const list=all.filter(c=>(!lang||c.language===lang)&&words.every(w=>[c.name,showNum(c),c.language,c.group].join(' ').toLowerCase().includes(w)));
  const sets=new Map([['All channels',list],['Favourites',list.filter(c=>favorites.has(c.id))],['Recent',recents.map(id=>list.find(c=>c.id===id)).filter(Boolean)]]);
  const unique=[...new Set(list.map(c=>c.group))].sort();for(const g of unique)sets.set(g,list.filter(c=>c.group===g));
  if(!sets.has(grouping))grouping='All channels';
  const cat=$('categories'),previous=cat.scrollTop;cat.replaceChildren();
  for(const [g,items] of sets){
    const b=ui('button',g===grouping?'chosen':'');b.append(ui('span','',g),ui('small','',items.length));
    b.onclick=()=>{grouping=g;render();$('channels').focus()};cat.append(b);
  }
  cat.scrollTop=previous;filtered=sets.get(grouping);label('summary',grouping+' · '+filtered.length+' channels');
  const rows=$('channels');rows.replaceChildren();visible('details',filtered.length>0);
  if(!filtered.length){selected=null;rows.append(ui('p','muted',grouping==='Favourites'?'Press F on a channel to save it here.':grouping==='Recent'?'Channels you watch will appear here.':'No matches. Try another search or language.'));return}
  const pos=Math.max(0,filtered.findIndex(c=>c.id===selected?.id));let i=0;
  function addBatch(){
    if(generation!==sortId)return;
    const frag=document.createDocumentFragment(),end=Math.min(filtered.length,Math.max(i+70,pos+2));
    for(;i<end;i++){
      const c=filtered[i],b=ui('button','channel'),logo=ui('span','logo');
      b.tabIndex=-1;b.dataset.id=c.id;
      picture(c.logoUrl,logo,c.name.slice(0,3));const name=ui('span','',c.name);name.append(ui('small','',c.group+' · '+c.language));
      b.append(ui('b','',showNum(c)),logo,name);if(favorites.has(c.id))b.append(icon('star'));
      b.onclick=()=>{choose(c);if(!guide)play(c);};b.onmouseenter=()=>{if(!guide&&Date.now()>blockHover)choose(c,false)};
      frag.append(b);
    }rows.append(frag);if(i<filtered.length)requestAnimationFrame(addBatch);
  }
  addBatch();choose(filtered[pos],true);
}
let blockHover=0,guideIndex=0;
function choose(c,scroll=true){
  if(!c)return;selected=c;guideIndex++;
  const row=$('channels').querySelector('[data-id="'+c.id+'"]');
  $('channels').querySelector('.active')?.classList.remove('active');row?.classList.add('active');
  if(scroll){blockHover=Date.now()+240;row?.scrollIntoView({block:'nearest'});}
  label('name',c.name);label('stationNo',showNum(c));$('like').classList.toggle('on',favorites.has(c.id));
  picture(c.logoUrl,$('art'),c.name);
  const action=ui('button','','Watch live');action.prepend(icon('play'));action.onclick=()=>play(c);
  $('info').replaceChildren(action);$('programmes').replaceChildren(ui('p','muted','Loading guide…'));
  clearTimeout(guideTimer);guideTimer=setTimeout(()=>loadGuide(c),230);
}
async function loadGuide(c){
  const old=guide,ticket=++guideIndex;
  const epg=await api('guide',{id:c.id,replay:guide}).catch(()=>[]);
  if(ticket!==guideIndex||selected!==c||old!==guide||!active)return;
  const now=Date.now(),liveShow=epg.find(x=>x.startMs<=now&&x.stopMs>now);
  const box=$('info'),progs=$('programmes');progs.replaceChildren();
  if(liveShow){
    if(liveShow.poster)picture(liveShow.poster,$('art'),c.name,'poster');
    const line=ui('progress');line.value=(now-liveShow.startMs)/(liveShow.stopMs-liveShow.startMs);
    box.prepend(ui('label','','Now   '+time(liveShow.startMs)+' – '+time(liveShow.stopMs)),ui('h3','',liveShow.title),ui('p','',liveShow.description),line);
  }
  let day='';
  const shows=epg.filter(x=>x.startMs>now||(guide&&x.stopMs<=now&&x.catchup&&x.srno)).sort((a,b)=>(a.startMs<now)-(b.startMs<now)||(a.startMs<now?b.startMs-a.startMs:a.startMs-b.startMs));
  if(!shows.length)progs.append(ui('p','muted','Programme details unavailable.'));
  for(const s of shows.slice(0,guide?180:5)){
    const past=s.startMs<=now,d=(past?'Replay · ':'Next · ')+date(s.startMs);
    if(d!==day&&guide){progs.append(ui('h4','date',d));day=d;}
    const b=ui(past?'button':'div','show');b.title=s.title;b.append(ui('b','',time(s.startMs)),ui('span','',s.title));
    if(past){b.append(icon('play'));b.onclick=()=>play(c,s.startMs)}
    progs.append(b);
  }
}
function toggle(){
  if(!selected)return;
  const c=selected;if(favorites.has(c.id))favorites.delete(c.id);else favorites.add(c.id);
  feedback(favorites.has(c.id)?'Added to favourites':'Removed from favourites');savePrefs();render();
}
$('like').onclick=toggle;$('live').onclick=()=>switchTab(false);$('guide').onclick=()=>switchTab(true);
$('reload').onclick=()=>enterHome(true);$('settings').onclick=()=>$('prefs').showModal();
$('ok').onclick=()=>$('prefs').close();$('language').onchange=()=>{grouping='All channels';render();savePrefs()};
$('theme').onchange=()=>{document.body.classList.toggle('light',$('theme').value==='light');savePrefs()};$('defaultQ').onchange=savePrefs;
$('search').onclick=()=>{visible('findBar',true);$('query').focus();$('search').classList.add('chosen')};
$('query').oninput=()=>{grouping='All channels';render()};
$('clear').onclick=()=>switchTab(guide);
function notify(text,canRetry=false){visible('signal',!!text);label('notice',text);visible('again',canRetry);if(text)overlay();}
function overlay(){clearTimeout(timer);$('watch').classList.remove('quiet');if(!$('signal').hidden||video.paused)return;timer=setTimeout(()=>$('watch').classList.add('quiet'),2800);}
let releasing=Promise.resolve();
function free(){
  clearTimeout(loadTimer);
  const old=engine;engine=null;mode='';
  if(old){
    try{releasing=Promise.resolve(old.destroy()).catch(()=>{});}catch{}
  }
  video.pause();video.removeAttribute('src');video.load();
  return releasing;
}
function stopPlayer(){
  serial++;free();video.loop=false;clearTimeout(timer);visible('watch',false);
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  if(document.pictureInPictureElement)document.exitPictureInPicture().catch(()=>{});
  if(active){api('stop').catch(()=>{});$('channels').focus();}else $('tryVideo').focus();
}
function choices(){
  if(!engine)return;
  const hls=mode==='hls',levels=hls?engine.levels:engine.getVariantTracks();
  const sizes=[...new Set(levels.map(l=>l.height).filter(Boolean))].sort((a,b)=>b-a);
  const chosen=sizes.find(h=>h<=Number($('defaultQ').value))||'auto';
  options('quality',[['auto','Auto'],...sizes.map(h=>[h,h+'p'])],chosen);$('quality').onchange();
  const langs=hls?(engine.audioTracks||[]).map((a,i)=>[i,a.name||a.lang||'Track '+(i+1)]):engine.getAudioLanguages().map(l=>[l,l]);
  options('audio',langs,hls?engine.audioTrack:engine.getVariantTracks().find(t=>t.active)?.language);visible('audio',langs.length>1);
}
$('audio').onchange=()=>{if(engine){if(mode==='hls')engine.audioTrack=Number($('audio').value);else engine.selectAudioLanguage($('audio').value)}};
$('quality').onchange=()=>{
  if(!engine)return;const h=Number($('quality').value);
  if(mode==='hls')engine.currentLevel=h?engine.levels.findIndex(e=>e.height===h):-1;
  else{engine.configure({abr:{enabled:!h}});if(h){
    const list=engine.getVariantTracks(),lang=list.find(t=>t.active)?.language;
    const track=list.find(t=>t.height===h&&t.language===lang)||list.find(t=>t.height===h);if(track)engine.selectVariantTrack(track,true);
  }}
};
const scripts={};
function library(path){return scripts[path]??=new Promise((ok,no)=>{const s=ui('script');s.src=path;s.onload=ok;s.onerror=()=>no(Error('Could not load the bundled player.'));document.head.append(s)})}
function playbackMessage(engineCode,failure){
  const code=' ['+[engineCode,failure].filter(Boolean).join(' / ')+']';
  if(/^LICENSE-/.test(failure||''))return 'The Jio licence request failed. Check this channel in the official app.'+code;
  if(/-(401|402|403|451)$/.test(failure||''))return 'Jio refused this stream. Check channel access on this device.'+code;
  if(/-404$/.test(failure||''))return 'Jio could not find this stream. Try again later.'+code;
  if(/-429$/.test(failure||''))return 'Too many requests. Wait a moment and try again.'+code;
  if(/-TIMEOUT$|-NETWORK$/.test(failure||''))return 'The stream could not be reached. Check your connection.'+code;
  if(engineCode==='DASH-6007')return 'The protected video licence request failed.'+code;
  if(/^DASH-6|^DASH-EME/.test(engineCode))return 'Protected video could not start on this device. Try the official app.'+code;
  if(/UNSUPPORTED|codec|decode|^DASH-3/i.test(engineCode))return 'The player cannot decode this format.'+code;
  if(/MANIFEST|manifest|^DASH-4/.test(engineCode))return 'The channel playlist could not be opened.'+code;
  return 'This stream could not start. Try again or check this code.'+code;
}
let loadTimer,loadFailed=false;
async function play(c,start=0,sample=false,alternative=null){
  if(!c||!active&&!sample)return;
  const id=++serial;
  loadFailed=false;
  const released=free();
  current=sample?null:c;lastStart=start;visible('watch',true);
  video.loop=sample;
  for(const n of ['prev','succeed','quality'])visible(n,!sample);
  label('playing',sample?'Offline test · 4-second loop':showNum(c)+'  '+c.name+(start?' · Replay':''));options('quality',[['auto','Auto']],'auto');visible('audio',false);
  notify(alternative?'Trying another format…':'Opening '+c.name+'…');
  let info,failed=false;
  const live=()=>id===serial&&!failed;
  async function bad(code,canSwitch=true){
    if(!live())return;
    failed=true;loadFailed=true;clearTimeout(loadTimer);
    if(sample)return notify('Offline test unavailable. ['+code+']',true);
    let detail={};
    if(info?.tag){
      try{detail=await api('playback',{tag:info.tag});}catch{}
    }
    if(id!==serial)return;
    if(canSwitch&&!alternative&&info?.alternate&&detail.alternate){
      return play(c,start,false,info.tag);
    }
    notify(playbackMessage(code,detail.failure),true);
  }
  const begin=()=>{
    if(!live())return;
    try{choices();}catch{visible('audio',false);visible('quality',false);}
    video.play().catch(err=>{
      if(!live()||err.name==='AbortError')return;
      if(err.name==='NotAllowedError'){clearTimeout(loadTimer);notify('Use the play button to begin.');}
      else bad('VIDEO-DECODE',!info?.drm);
    });
  };
  try{
    await released;if(!live())return;
    info=sample?{src:'/test.m3u8',dash:false}:alternative?
      await api('alternate',{tag:alternative}):await api('tune',{id:c.id,start});
    if(!live())return;
    loadTimer=setTimeout(()=>bad(info.dash?'DASH-START':'HLS-START',!info.drm),30000);
    if(info.dash){
      await library('/shaka-player.compiled.js');if(!live())return;
      shaka.polyfill.installAll();
      if(!shaka.Player.isBrowserSupported())return bad('DASH-UNSUPPORTED',false);
      if(info.drm&&(!window.isSecureContext||!navigator.requestMediaKeySystemAccess))return bad('DASH-EME',false);
      const p=engine=new shaka.Player();mode='dash';
      const shakaFailed=err=>{
        const code=Number.isInteger(err?.code)?err.code:'LOAD';
        return bad('DASH-'+code,false);
      };
      p.addEventListener('error',e=>{if(e.detail?.severity===shaka.util.Error.Severity.CRITICAL)shakaFailed(e.detail)});
      try{
        await p.attach(video);if(!live())return;
        if(info.drm)p.configure({drm:{servers:{'com.widevine.alpha':location.origin+info.license}}});
        p.getNetworkingEngine().registerRequestFilter((kind,req)=>{
          if(kind===shaka.net.NetworkingEngine.RequestType.LICENSE){
            if(!info.drm)throw Error('Missing licence');
            req.uris=[location.origin+info.license];return;
          }
          req.uris=req.uris.map(u=>{
            const abs=new URL(u,location.origin);
            if(abs.protocol==='data:'||abs.origin===location.origin)return abs.href;
            return location.origin+'/stream/'+info.tag+'/part?path='+encodeURIComponent(abs.href);
          });
        });
        await p.load(location.origin+info.src,undefined,'application/dash+xml');
        begin();
      }catch(err){return shakaFailed(err)}
    }else{
      await library('/hls.min.js');if(!live())return;
      if(!Hls.isSupported())return bad('HLS-UNSUPPORTED');
      const h=engine=new Hls({enableWorker:true,lowLatencyMode:false,maxBufferLength:22,backBufferLength:45});
      mode='hls';let recovered=false;
      h.on(Hls.Events.ERROR,(_,d)=>{
        if(!live()||!d.fatal)return;
        if(d.type===Hls.ErrorTypes.MEDIA_ERROR&&!recovered&&d.details!=='manifestIncompatibleCodecsError'){
          recovered=true;try{h.recoverMediaError();return;}catch{}
        }
        const kind=Object.values(Hls.ErrorDetails||{}).includes(d.details)?d.details:'FAILED';
        bad('HLS-'+kind,!/key|drm|decrypt/i.test(kind));
      });
      h.on(Hls.Events.MANIFEST_PARSED,begin);
      h.attachMedia(video);h.loadSource(info.src);
    }
  }catch(e){
    if(!live())return;
    clearTimeout(loadTimer);loadFailed=true;
    if(!info)notify(e.message,true);
    else bad(info.dash?'DASH-SETUP':'HLS-SETUP',!info.drm);
  }
}
video.onplaying=()=>{clearTimeout(loadTimer);loadFailed=false;notify('');overlay();if(current){recents=[current.id,...recents.filter(x=>x!==current.id)].slice(0,24);savePrefs();}};
video.onpause=overlay;video.onwaiting=()=>{if(!loadFailed&&!$('watch').hidden&&!video.paused)notify('Buffering…')};
$('watch').onmousemove=overlay;$('watch').onfocusin=overlay;
$('tryVideo').onclick=()=>{if(!active&&!$('next').disabled){$('phone').blur();$('code').blur();play({name:'test video'},0,true);}};
$('back').onclick=stopPlayer;$('again').onclick=()=>{if(current)play(current,lastStart);else $('tryVideo').click()};
$('full').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen();else $('watch').requestFullscreen().catch(()=>feedback('Full screen unavailable.'))};
document.onfullscreenchange=()=>label('full',document.fullscreenElement?'Exit full screen':'Full screen');
visible('pip',document.pictureInPictureEnabled);
$('pip').onclick=()=>{(document.pictureInPictureElement?document.exitPictureInPicture():video.requestPictureInPicture()).catch(()=>feedback('Picture-in-picture is unavailable.'))};
function move(delta,tune=false){if(!filtered.length)return;const idx=filtered.indexOf(tune?current:selected);const next=filtered[(idx+delta+filtered.length)%filtered.length];choose(next);if(tune)play(next);}
$('prev').onclick=()=>move(-1,true);$('succeed').onclick=()=>move(1,true);
document.addEventListener('keydown',e=>{
  if(!active&&!$('watch').hidden&&e.key==='Escape'){stopPlayer();return;}
  if(!active||e.ctrlKey||e.altKey||e.metaKey||document.querySelector('dialog[open]'))return;
  const key=e.key.toLowerCase(),viewing=!$('watch').hidden;
  if(e.target.tagName==='INPUT'){
    if(key==='escape'){switchTab(guide);$('channels').focus();}
    if(key==='enter')play(selected);return;
  }
  if(e.target.tagName==='SELECT'&&key!=='escape')return;
  if(key==='escape'){if(viewing)stopPlayer();else switchTab(false);}
  else if(key==='arrowup'||key==='arrowdown')move(key==='arrowup'?-1:1,viewing);
  else if(key==='enter'&&!viewing&&e.target.tagName!=='BUTTON')play(selected);
  else if(key==='f'){if(viewing)$('full').click();else toggle()}
  else if(key===' '&&viewing&&e.target!==video){if(video.paused)video.play().catch(()=>{});else video.pause()}
  else if(key==='/'&&!viewing)$('search').click();
  else if(/^\d$/.test(key)){clearTimeout(keyboardTimer);number=(number+key).slice(-5);feedback('Channel '+number);
    keyboardTimer=setTimeout(()=>{const c=all.find(c=>showNum(c)===number)||all.find(c=>c.id===number);number='';if(c&&active){choose(c);play(c)}else feedback('Channel not found.');},950);}
  else return;e.preventDefault();
});
async function boot(){
  const token=location.hash.slice(1);history.replaceState(null,'','/');
  try{
    if(token){const r=await fetch('/open',{method:'POST',body:token});if(!r.ok)throw Error('Close this window and reopen VBX Live.');}
    events=new EventSource('/live');events.onerror=()=>{if(events.readyState===2)feedback('Session ended. Reopen the app.')};
    const status=await api('state');$('tryVideo').disabled=false;
    if(status.signedIn)await enterHome();else drawLogin();
    if(status.warning)feedback(status.warning);
    setInterval(clock,15000);
  }catch(e){label('message',e.message);label('next','Reopen VBX Live');}
}
boot();
