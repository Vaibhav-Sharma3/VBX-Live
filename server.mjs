// VBX Live. Single-user loopback service. Only catalog channels with a Jio response are playable.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {sendOtp,verifyOtp} from './adapted/auth.mjs';
import {refreshTokens} from './adapted/refresh.mjs';
import {getChannels} from './adapted/channels.mjs';
import {getNativeEpg} from './adapted/epg.mjs';
import {getStreamData,GeturlAuthError} from './adapted/stream.mjs';
import {extractHdneaToken,extractTokenExpiryEpochSec} from './adapted/expiry.mjs';
import {rewriteManifest} from './adapted/manifest.mjs';

const random=()=>randomBytes(24).toString('hex');
function problem(status,message){throw Object.assign(new Error(message),{publicStatus:status});}
export function permitted(raw){
  try{
    const u=new URL(raw);
    return (u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&
      (u.hostname==='jio.com'||u.hostname.endsWith('.jio.com')||u.hostname.endsWith('.jiocdn.com')));
  }catch{return false;}
}
function check(raw){if(!permitted(raw))problem(403,'This stream is not available from an approved Jio host.');}
// Resolve legacy playlist entries to HTTPS locally before making any request.
function secureMediaUrl(raw){
  const url=String(raw).trim().replace(/^http:\/\//i,'https://');
  check(url);return url;
}
function denied(e){
  problem(403,e.reason==='PLAN'?'Jio did not grant access to this channel. [PLAN]':'Jio declined this channel on this device or account. [CHANNEL-403]');
}
const bytes=async (r,limit)=>{
  let n=0,parts=[];for await(const p of r){n+=p.length;if(n>limit)problem(413,'Response too large.');parts.push(p);}
  return Buffer.concat(parts);
};
const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
const types={png:'image/png',html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',ttf:'font/ttf',svg:'image/svg+xml',txt:'text/plain; charset=utf-8',m3u8:'application/vnd.apple.mpegurl',ts:'video/mp2t'};
const services={sendOtp,verifyOtp,refreshTokens,getChannels,getNativeEpg,getStreamData,fetch};
export async function startPlayer(assets,appServices={},closeApp=()=>{}){
  const api={...services,...appServices};
  let user=null,challenge=null,active=null,epoch=0,expires=0,opening=random(),pending=false,channels=new Map(),authVersion=0;
  const secret=random(),cookie='jtv_'+random().slice(0,10)+'='+secret;
  let origin,lastSend=0,attempts=0,alive=Date.now(),openTabs=0;
  const visits=[];
  const sessions=api.sessions;
  let remember=false,renewal=null,sessionWarning='';
  if(sessions){
    try{user=sessions.load();remember=!!user;}
    catch{sessionWarning='Windows could not restore this login. Please sign in again.';}
  }
  function resetMemory(){
    user=null;challenge=null;channels.clear();active=null;attempts=0;epoch++;authVersion++;
    remember=false;renewal=null;
  }
  function persist(){
    if(!sessions)return;
    sessionWarning='';
    try{
      if(remember)sessions.save(user);
      else sessions.clear();
    }catch{
      sessionWarning=remember?'Windows could not save this login. You may need an OTP next time.':
        'Windows could not clear the earlier login. Try Settings > Sign out again.';
    }
  }
  function signOut(){
    // If removal failed, keep the sign-out action available and tell the user.
    try{sessions?.clear();}
    catch{problem(503,'Windows could not remove the saved login. Please try signing out again.');}
    sessionWarning='';resetMemory();
  }
  function expireSession(){
    try{signOut();}catch{resetMemory();problem(401,'Session expired. Windows could not remove the saved login. Please sign in again.');}
    problem(401,'Session expired. Please sign in again.');
  }
  async function renew(previous){
    if(user!==previous)return;
    if(!renewal){
      const generation=authVersion;
      // A channel switch must not discard a rotated refresh token. A sign-out
      // must always win over an earlier, still pending refresh.
      const operation=Promise.resolve().then(()=>api.refreshTokens(previous)).then(next=>{
        if(generation!==authVersion||user!==previous)problem(409,'Login changed.');
        if(!next?.ssoToken)throw Error('Empty response');
        user=next;if(remember)persist();
      }).catch(error=>{
        if(generation!==authVersion||user!==previous)problem(409,'Login changed.');
        if(error.expired===true)expireSession();
        problem(503,'Could not renew your login. Check your connection and try again.');
      }).finally(()=>{if(renewal===operation)renewal=null;});
      renewal=operation;
    }
    return renewal;
  }
  const credentials=()=>{if(!user)problem(401,'Sign in with your Jio number to continue.');return user;};
  const checkChoice=(choice)=>{if(choice!==epoch||!user)problem(409,'Channel changed.');};
  async function login(op,form){
    if(pending||user)problem(409,'Sign-in already in progress or completed.');
    const now=Date.now();
    while(visits.length&&visits[0]<now-60000)visits.shift();
    if(visits.length>=6)problem(429,'Please wait a minute before trying again.');
    if(op==='send'&&!/^[6-9]\d{9}$/.test(String(form.mobile)))problem(400,'Enter a 10-digit Indian mobile number.');
    if(op==='send'&&now-lastSend<30000)problem(429,'Please wait 30 seconds before requesting another code.');
    if(op==='verify'&&(!challenge||now>expires||attempts>=4))problem(400,'Request a new OTP and try again.');
    if(op==='verify'&&!/^\d{4,8}$/.test(String(form.otp)))problem(400,'Check the digits in your OTP.');
    const version=authVersion;pending=true;visits.push(now);
    try{
      if(op==='send'){
        lastSend=now;challenge=null;
        await api.sendOtp(String(form.mobile));
        if(authVersion===version){challenge=String(form.mobile);expires=Date.now()+300000;attempts=0;}
      }else{
        attempts++;
        const account=await api.verifyOtp(challenge,String(form.otp));
        if(!account.ssoToken||authVersion!==version)throw Error();
        user=account;challenge=null;authVersion++;
        remember=!!sessions&&form.remember===true;
        persist();
      }
    }catch(e){
      const offline=/ENOTFOUND|ETIMEDOUT|ECONN|timed out|fetch failed|EAI_AGAIN|certificate/i.test(String(e));
      problem(offline?503:400,offline?'Could not reach Jio. Check your connection and try again.':op==='send'?'Jio could not send the OTP. Check the number and your plan, then retry.':'Jio could not verify the code. Please check it or request a new one.');
    }finally{pending=false;}
    return op==='verify'&&sessionWarning?{ok:true,warning:sessionWarning}:{ok:true};
  }
  async function resolve(choice){
    let data;
    const account=credentials();
    try{data=await api.getStreamData(choice.id,account,choice.opts);}
    catch(e){
      checkChoice(choice.rev);
      if(e instanceof GeturlAuthError&&e.status!==403){
        await renew(account);checkChoice(choice.rev);
        try{data=await api.getStreamData(choice.id,user,choice.opts);}
        catch(retry){
          checkChoice(choice.rev);
          if(retry instanceof GeturlAuthError&&[401,419].includes(retry.status))expireSession();
          if(retry.status===403)denied(retry);
          throw retry;
        }
      }else if(e.status===403)denied(e);
      else throw e;
    }
    checkChoice(choice.rev);
    if(!data?.streamUrl||/paywall/i.test(data.streamUrl))problem(403,'This channel is not available with your Jio plan.');
    const usable=[];
    for(const item of [data,data.alternate]){
      if(!item?.streamUrl||/paywall/i.test(item.streamUrl))continue;
      try{
        usable.push({...item,alternate:undefined,streamUrl:secureMediaUrl(item.streamUrl),
          licenseUrl:item.licenseUrl?secureMediaUrl(item.licenseUrl):''});
      }catch(e){if(e.publicStatus!==403)throw e;}
    }
    if(!usable.length)problem(403,'No supported Jio stream address. [HOST]');
    const selected=choice.data?usable.find(v=>v.isMpd===choice.data.isMpd):usable[0];
    if(!selected)problem(409,'Stream format changed. Reopen this channel. [FORMAT-CHANGED]');
    choice.other=choice.switched?null:usable.find(v=>v.isMpd!==selected.isMpd);
    setSource(choice,selected);
    return selected;
  }
  function setSource(choice,item){
    choice.data=item;
    choice.exp=extractTokenExpiryEpochSec(extractHdneaToken(item.streamUrl))*1000||Date.now()+120000;
    choice.opts.preferDrm=!!item.isMpd;
    choice.failure=null;
    choice.terminal=false;
  }
  function playbackInfo(choice){
    const prefix='/stream/'+choice.tag+'/';
    return {src:prefix+(choice.data.isMpd?'index.mpd':'index.m3u8'),drm:!!(choice.data.isMpd&&choice.data.licenseUrl),
      dash:!!choice.data.isMpd,license:prefix+'license',tag:choice.tag,alternate:!!choice.other&&!choice.terminal};
  }
  function switchSource(choice){
    checkChoice(choice.rev);
    if(choice!==active||!choice.other||choice.terminal)problem(409,'No alternate format available. [NO-ALT]');
    const alt={id:choice.id,rev:++epoch,opts:{...choice.opts},tag:random(),links:new Map(),paths:new Map(),switched:true};
    setSource(alt,choice.other);active=alt;
    return alt;
  }
  function recordFailure(choice,phase,code,stop=false){
    if(choice.terminal)return;
    choice.failure=phase+'-'+code;
    if(stop){choice.terminal=true;choice.other=null;}
  }
  async function master(choice){
    const {result,url}=await access(choice,null,{headers:{}},false);
    const body=(await bytes(result.body,5500000)).toString('utf8').trimStart();
    checkChoice(choice.rev);
    const valid=choice.data.isMpd?/<MPD(?:\s|>)/i.test(body.slice(0,8192)):body.startsWith('#EXTM3U');
    if(!valid){
      const denied=/paywall|no eligible plan|access denied|not entitled/i.test(body.slice(0,4096));
      recordFailure(choice,'MANIFEST',denied?'REFUSED':'FORMAT',denied);
      problem(denied?403:502,denied?'Channel access refused. [MANIFEST-REFUSED]':'Invalid channel playlist. [MANIFEST-FORMAT]');
    }
    return {result:new Response(body,{headers:{'content-type':choice.data.isMpd?'application/dash+xml':'application/vnd.apple.mpegurl'}}),url,manifest:true};
  }
  async function prepare(choice){
    // Check the first playlist only when Jio supplies both. Pass the actual bytes
    // to the player once, so opening a live channel does not fetch them twice.
    try{choice.first=await master(choice);}
    catch(error){
      checkChoice(choice.rev);
      if(choice.terminal||error.publicStatus===403||!choice.other){
        if(error.publicStatus)throw error;
        problem(502,'Could not load the stream. ['+(choice.failure||'MANIFEST-NETWORK')+']');
      }
      return prepare(switchSource(choice));
    }
    checkChoice(choice.rev);return playbackInfo(choice);
  }
  async function tune(id,start){
    credentials();let ch=channels.get(id);if(!ch)problem(404,'Choose a listed channel.');
    const rev=++epoch;active=null;
    const opts={};
    if(start){
      const epg=await api.getNativeEpg(id,{fullCatchup:true});checkChoice(rev);
      const item=epg.find(p=>p.startMs===start&&p.startMs<Date.now()&&p.catchup&&p.srno);
      if(!item)problem(403,'Replay is unavailable for this programme.');
      opts.catchup={srno:item.srno,programId:item.showId||item.srno,beginMs:item.startMs,endMs:item.stopMs,showtime:item.showtime||''};
    }
    let choice={id,rev,opts,tag:random(),paths:new Map(),links:new Map()};
    await resolve(choice);checkChoice(rev);active=choice;
    return choice.other?prepare(choice):playbackInfo(choice);
  }
  async function access(choice,raw,req,license){
    if(Date.now()>choice.exp-12000){
      choice.refresh??=resolve(choice).finally(()=>{choice.refresh=null;});
      await choice.refresh;
    }
    checkChoice(choice.rev);
    let url=license?choice.data.licenseUrl:raw||choice.data.streamUrl;
    check(url);
    const manifest=!license&&(raw===null||/\.(m3u8|mpd)(\?|$)/i.test(url));
    const key=!license&&!manifest&&(/\.pkey(\?|$)|aes128\.key/i.test(url)||new URL(url).hostname==='tv.media.jio.com');
    const phase=license?'LICENSE':manifest?'MANIFEST':key?'KEY':'SEGMENT';
    const headers={...(key||license?choice.data.licenseHeaders:choice.data.streamHeaders)};
    const signed=extractHdneaToken(choice.data.streamUrl);
    if(signed&&!key&&!license)headers.Cookie='__hdnea__='+signed;
    if(!license&&!manifest&&/^bytes=\d+-\d*$/.test(req.headers.range||''))headers.Range=req.headers.range;
    const init={headers,method:license?'POST':'GET',redirect:'manual',signal:AbortSignal.timeout(license?20000:manifest?8500:22000)};
    if(license)init.body=await bytes(req,131072);
    for(let i=0;i<4;i++){
      checkChoice(choice.rev);check(url);
      let result;
      try{result=await api.fetch(url,init);}
      catch(error){
        recordFailure(choice,phase,error.name==='TimeoutError'?'TIMEOUT':'NETWORK',license||key);
        problem(502,'Unable to reach Jio. ['+choice.failure+']');
      }
      if([301,302,303,307,308].includes(result.status)&&result.headers.get('location')){
        await result.body?.cancel();
        const next=secureMediaUrl(new URL(result.headers.get('location'),url).href);
        if(license&&new URL(next).origin!==new URL(url).origin)problem(403,'Unexpected license redirect. [LICENSE-REDIRECT]');
        url=next;continue;
      }
      if(!result.ok){
        await result.body?.cancel();
        const denied=[401,402,403,451].includes(result.status);
        recordFailure(choice,phase,result.status,denied||key||license||result.status===429);
        problem(denied?403:result.status===404?404:502,(denied?'Jio declined this request.':'Jio could not deliver this stream.')+' ['+choice.failure+']');
      }
      return {result,url,manifest};
    }
    problem(502,'The provider redirected too many times.');
  }
  function routeFor(choice,raw){
    raw=secureMediaUrl(raw);
    if(choice.links.has(raw))return choice.links.get(raw);
    const id=random().slice(0,24)+(/\.(m3u8|mpd)(\?|$)/i.test(raw)?'.m3u8':'');
    const route='/stream/'+choice.tag+'/'+id;
    choice.paths.set(id,raw);choice.links.set(raw,route);
    if(choice.paths.size>6000){const first=choice.paths.keys().next().value;choice.links.delete(choice.paths.get(first));choice.paths.delete(first);}
    return route;
  }
  async function media(req,res,loc){
    credentials();const choice=active;
    const [,path,tag,file]=loc.pathname.split('/');
    if(!choice||!tag||choice.tag!==tag)problem(410,'Select the channel again.');
    const license=file==='license';
    if(license?req.method!=='POST':!['GET','HEAD'].includes(req.method))problem(405,'Wrong player method.');
    let raw=null;
    if(!license&&!['index.m3u8','index.mpd'].includes(file)){
      if(choice.data.isMpd&&file==='part'){
        raw=secureMediaUrl(loc.searchParams.get('path'));const seg=new URL(raw);
        if(!choice.dashRoots?.some(b=>seg.origin===b.origin&&seg.pathname.startsWith(b.pathname))||/%2f|%5c/i.test(seg.pathname))problem(403,'Invalid video segment.');
      }else{raw=choice.paths.get(file);if(!raw)problem(404,'Video segment expired.');}
    }
    const startup=!license&&raw===null;
    if(startup&&req.method==='HEAD'){
      res.writeHead(200,{'Content-Type':choice.data.isMpd?'application/dash+xml':'application/vnd.apple.mpegurl'});return res.end();
    }
    const cached=startup?choice.first:null;
    if(cached)choice.first=null;
    const {result,url,manifest}=cached||await access(choice,raw,req,license);checkChoice(choice.rev);
    const type=result.headers.get('content-type')||'application/octet-stream';
    res.setHeader('Content-Security-Policy','sandbox; default-src \'none\'');
    if(!license&&(manifest||/mpegurl|dash\+xml/i.test(type))){
      const body=(await bytes(result.body,5500000)).toString('utf8').trimStart();
      if(!/^\s*(#EXTM3U|<\?xml|<MPD\b)/i.test(body))problem(502,'Invalid playback response.');
      let rewritten=rewriteManifest(body,type,url,'__LOCAL_MEDIA__');
      if(!rewritten)problem(502,'The programme cannot be played.');
      if(choice.data.isMpd){
        choice.dashRoots=[new URL('.',url)];
        // Resolve the MPD-level base once. Leave nested relative bases intact
        // for Shaka, which composes them with the period and representation.
        rewritten=rewritten.replace(/<Location\b[^>]*>[\s\S]*?<\/Location>/gi,'');
        const split=rewritten.search(/<Period\b/i);
        rewritten=rewritten.replace(/<BaseURL\b([^>]*)>([^<]+)<\/BaseURL>/gi,(whole,attrs,v,index)=>{
          const ref=v.trim().replaceAll('&amp;','&');
          if(index>=split&&split>=0&&!/^(?:https?:)?\/\//i.test(ref))return whole;
          const link=new URL(secureMediaUrl(new URL(ref,url).href));
          choice.dashRoots.push(new URL('.',link));
          link.search='';return '<BaseURL'+attrs+'>'+link.href.replaceAll('&','&amp;')+'</BaseURL>';
        });
      }else{
        rewritten=rewritten.replace(/__LOCAL_MEDIA__([^"\s,]+)/g,(_,enc)=>routeFor(choice,decodeURIComponent(enc)));
      }
      res.writeHead(200,{'Content-Type':choice.data.isMpd?'application/dash+xml':'application/vnd.apple.mpegurl'});return res.end(rewritten);
    }
    const safeType=/^(?:audio|video)\/[a-z0-9.+-]+$/i.test(type)?type:'application/octet-stream';
    res.writeHead(result.status,{'Content-Type':safeType,...(result.headers.get('content-range')?{'Content-Range':result.headers.get('content-range')}:{})});
    if(result.body)await pipeline(Readable.fromWeb(result.body),res);else res.end();
  }
  const server=createServer(async(req,res)=>{
    try{
      res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.jio.com; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      if('http://'+req.headers.host!==origin||!req.url.startsWith('/')||req.url.startsWith('//')||req.headers.origin&&req.headers.origin!==origin)problem(403,'Local window only.');
      let loc=new URL(req.url,origin),p=loc.pathname,post=req.method==='POST';
      if(loc.origin!==origin||post&&req.headers.origin!==origin)problem(403,'Local window only.');
      if(p==='/open'&&post){
        const key=(await bytes(req,128)).toString('utf8');
        if(!opening||key!==opening)problem(403,'Open VBX Live again.');
        opening=null;alive=Date.now();res.setHeader('Set-Cookie',cookie+'; HttpOnly; SameSite=Strict; Path=/');return json(res,{ok:true});
      }
      const publicFile=p==='/'||p==='/app.js'||p==='/style.css'||p==='/vbx.png'||p==='/licences.txt'||p.endsWith('.ttf');
      const authorized=(req.headers.cookie||'').split(/;\s*/).includes(cookie);
      if(!authorized&&!publicFile)problem(403,'Open the app from VBX Live.exe.');
      const asset=p==='/'?'index.html':p.slice(1);
      if(req.method==='GET'&&Object.hasOwn(assets,asset)){
        res.setHeader('Content-Type',types[asset.split('.').pop()]||'application/octet-stream');return res.end(assets[asset]);
      }
      if(!authorized)problem(403,'Not signed in.');
      if(req.method==='GET'&&p==='/live'){
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.write('data: connected\n\n');
        openTabs++;alive=Date.now();const timer=setInterval(()=>res.write(': active\n\n'),8000);
        res.once('close',()=>{clearInterval(timer);alive=Date.now();openTabs--;});return;
      }
      if(p.startsWith('/stream/'))return await media(req,res,loc);
      if(!post||req.headers['content-type']!=='application/json')problem(405,'Unsupported request.');
      const input=JSON.parse((await bytes(req,8192)).toString('utf8'));
      if(p==='/state')return json(res,{signedIn:!!user,...(sessionWarning?{warning:sessionWarning}:{})});
      if(p==='/logout'){signOut();return json(res,{ok:true});}
      if(p==='/send'||p==='/verify')return json(res,await login(p.slice(1),input));
      credentials();
      if(p==='/playback' || p==='/alternate'){
        const original=active;
        if(!original||original.tag!==input.tag)problem(409,'Channel changed.');
        if(p==='/playback')return json(res,{failure:original.failure,alternate:!!original.other&&!original.terminal});
        const other=switchSource(original);
        return json(res,await prepare(other));
      }
      if(p==='/preferences')return json(res,api.preferences?.()||{});
      if(p==='/prefs'){
        const ids=x=>Array.isArray(x)?x.filter(c=>typeof c==='string'&&/^\d{1,7}$/.test(c)).slice(0,2200):[];
        const saved={favorites:ids(input.favorites),recents:ids(input.recents).slice(0,24),theme:input.theme==='light'?'light':'dark',quality:['auto','1080','720','480','360'].includes(input.quality)?input.quality:'auto',language:typeof input.language==='string'?input.language.slice(0,36):''};
        api.save?.(saved);return json(res,{ok:true});
      }
      if(p==='/stop'){epoch++;active=null;return json(res,{ok:true});}
      if(p==='/catalog'){
        const version=authVersion;
        const list=await api.getChannels(input.refresh===true);
        if(version!==authVersion)problem(401,'Please sign in again.');
        if(!list.length)problem(503,'Jio did not return any channels. Check your connection and retry.');
        channels=new Map(list.filter(c=>/^\d{1,7}$/.test(c.id)).map(c=>[c.id,c]));
        return json(res,[...channels.values()]);
      }
      if(p==='/guide'&&channels.has(input.id))return json(res,await api.getNativeEpg(input.id,{fullCatchup:!!input.replay}));
      if(p==='/tune')return json(res,await tune(input.id,input.start));
      problem(404,'Unavailable.');
    }catch(err){
      if(res.headersSent){res.destroy();return;}
      const code=err.publicStatus||502;
      json(res,{error:err.publicStatus?err.message:'Jio did not respond. Check the connection or try another channel.'},code);
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  origin='http://127.0.0.1:'+server.address().port;
  const timer=setInterval(()=>{if(!openTabs&&Date.now()-alive>(opening?55000:9000)){close();closeApp(!!opening);}},1300);
  function close(){clearInterval(timer);resetMemory();server.close();server.closeAllConnections();}
  return {url:origin+'/#'+opening,close};
}
