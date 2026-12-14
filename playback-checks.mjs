// Local streaming tests. Never contact a provider or read a saved account.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startPlayer} from './server.mjs';
import {playbackOptions,GeturlAuthError} from './adapted/stream.mjs';
import fs from 'node:fs';
import vm from 'node:vm';

const account={ssoToken:'test-credential',authToken:'offline-only'};
const valid={result:'https://media.jio.com/ch/a.m3u8?__hdnea__=test-hls&v=1',
 mpd:{result:'https://media.jio.com/ch/dash/main.mpd?__hdnea__=test-dash',key:'https://media.jio.com/license'}};
const mpd='<MPD><BaseURL>video/</BaseURL><Period><AdaptationSet><BaseURL>hd/</BaseURL></AdaptationSet></Period></MPD>';
const playlist='#EXTM3U\n#EXTINF:5,\nseg.ts\n#EXT-X-ENDLIST';
const response=(text,type='application/octet-stream',status=200)=>new Response(text,{status,headers:{'Content-Type':type}});
async function server(t,fixtures={}){
  const requests=[];
  const player=await startPlayer({},{
    sessions:{load:()=>account},getChannels:async()=>[{id:'42'}],
    getStreamData:async(id,user,opts)=>playbackOptions(fixtures.data||valid,id,user,opts),
    fetch:async(url,opts)=>{
      const u=new URL(url);requests.push({url,opts});
      assert.equal(u.protocol,'https:');assert.equal(u.hostname,'media.jio.com');
      if(fixtures[u.pathname])return fixtures[u.pathname](opts);
      if(u.pathname.endsWith('.mpd'))return response(mpd,'application/dash+xml');
      if(u.pathname.endsWith('.m3u8'))return response(playlist,'application/vnd.apple.mpegurl');
      return response('video bytes');
    }
  });
  t.after(()=>player.close());
  const root=new URL(player.url).origin;
  const open=await fetch(root+'/open',{method:'POST',headers:{origin:root},body:player.url.split('#')[1]});
  const cookie=open.headers.get('set-cookie').split(';')[0];
  const get=(p,opts={})=>fetch(root+p,{...opts,headers:{origin:root,cookie,...opts.headers}});
  const post=async(p,body={},status=200)=>{
    const r=await get('/'+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const j=await r.json();assert.equal(r.status,status,JSON.stringify(j));
    assert.doesNotMatch(JSON.stringify(j),/test-credential|test-hls|test-dash|offline-only|media\.jio\.com/);return j;
  };
  await post('catalog');
  return {get,post,tune:(status)=>post('tune',{id:'42'},status),requests};
}
test('Two working formats keep HLS and reuse the first playlist. HEAD does not consume it.',async t=>{
  const {tune,get,requests}=await server(t);
  const info=await tune();
  assert.equal(info.dash,false);assert.equal(info.alternate,true);
  assert.equal((await get(info.src,{method:'HEAD'})).status,200);
  const body=await (await get(info.src)).text();
  assert.equal(requests.length,1);
  const link=body.split('\n')[2];
  assert.equal(await (await get(link)).text(),'video bytes');
  assert.equal(requests[1].opts.headers.Cookie,'__hdnea__=test-hls');
});
for(const [label,load] of [['404',()=>response('offline','text/html',404)],['HTML returned as 200',()=>response('<html>error</html>')],['timeout',()=>{throw new DOMException('Timed out','TimeoutError')}]])
test('Switch HLS to protected DASH on '+label,async t=>{
  const {tune,get,requests}=await server(t,{'/ch/a.m3u8':load});
  const info=await tune();
  assert.ok(info.dash&&info.drm);assert.equal(info.alternate,false);
  const body=await (await get(info.src)).text();
  assert.match(body,/<BaseURL>https:\/\/media.jio.com\/ch\/dash\/video\/<\/BaseURL>/);
  assert.match(body,/<BaseURL>hd\/<\/BaseURL>/);
  assert.equal(requests.length,2);assert.equal(requests[1].opts.headers.Cookie,'__hdnea__=test-dash');
  const part='/stream/'+info.tag+'/part?path='+encodeURIComponent('https://media.jio.com/ch/dash/video/hd/s1.m4s');
  const r=await get(part,{headers:{Range:'bytes=0-500'}});
  assert.equal(r.status,200);assert.equal(requests[2].opts.headers.Range,'bytes=0-500');
  assert.equal((await get(part.replace('media.jio.com','other.example'))).status,403);
});
test('Access and licence denials stop and show a redacted diagnostic',async t=>{
  const {tune,requests}=await server(t,{'/ch/a.m3u8':()=>response('sensitive upstream text','text/plain',403)});
  assert.match((await tune(403)).error,/MANIFEST-403/);assert.equal(requests.length,1);
  const b=await server(t,{data:{mpd:valid.mpd},'/license':()=>response('private','text/plain',403)});
  const info=await b.tune();
  const r=await b.get(info.license,{method:'POST',body:'sample challenge'});
  assert.equal(r.status,403);
  assert.deepEqual(await b.post('playback',{tag:info.tag}),{failure:'LICENSE-403',alternate:false});
  await b.post('alternate',{tag:info.tag},409);
  for(const data of [{...valid,entitled:false},{...valid,code:3012},{...valid,result:'https://media.jio.com/Paywall'}])
    assert.throws(()=>playbackOptions(data,'42',account),GeturlAuthError);
});
test('A missing segment allows one switch, old playback requests expire',async t=>{
  const {get,tune,post}=await server(t,{'/ch/seg.ts':()=>response('missing','text/html',404)});
  const info=await tune();const link=(await (await get(info.src)).text()).split('\n')[2];
  assert.equal((await get(link)).status,404);
  assert.deepEqual(await post('playback',{tag:info.tag}),{failure:'SEGMENT-404',alternate:true});
  const alt=await post('alternate',{tag:info.tag});
  assert.ok(alt.dash);assert.equal((await get(link)).status,410);
  await post('alternate',{tag:alt.tag},409);
  await post('alternate',{tag:info.tag},409);
});
test('An explicit denial for a segment cannot switch format',async t=>{
  const {get,tune,post}=await server(t,{'/ch/seg.ts':()=>response('blocked','text/html',403)});
  const info=await tune(),link=(await (await get(info.src)).text()).split('\n')[2];
  assert.equal((await get(link)).status,403);
  await post('alternate',{tag:info.tag},409);
});
test('Only approved legacy URLs are upgraded and redirects to other hosts stop',async t=>{
  const {get,tune,requests}=await server(t,{data:{result:'http://media.jio.com/ch/master.m3u8'},
    '/ch/master.m3u8':()=>response('#EXTM3U\nhttp://media.jio.com/ch/sub.m3u8'),
    '/ch/sub.m3u8':()=>new Response(null,{status:302,headers:{Location:'https://example.org/'}})});
  const info=await tune();const url=(await (await get(info.src)).text()).split('\n')[1];
  assert.equal((await get(url)).status,403);
  assert.equal(requests.length,2);assert.ok(requests.every(r=>r.url.startsWith('https://media.jio.com/')));
});
test('Direct DASH playlist with absolute child and relative child gets its own base',async t=>{
  const {get,tune}=await server(t,{data:{mpd:valid.mpd},
    '/ch/dash/main.mpd':()=>response('<MPD><Period><BaseURL>https://media.jio.com/audio/</BaseURL><BaseURL>video/</BaseURL></Period></MPD>','application/dash+xml')});
  const info=await tune();const xml=await (await get(info.src)).text();
  assert.match(xml,/<MPD><BaseURL>https:\/\/media.jio.com\/ch\/dash\/<\/BaseURL>/);
  assert.match(xml,/<BaseURL>video\/<\/BaseURL>/);
});


// Exercise the same asynchronous UI callbacks the packaged browser uses.
async function mockWindow(t,{deny=false,license=false}={}){
  const source=fs.readFileSync('web/app.js','utf8');
  const cut=source.slice(source.indexOf('function playbackMessage'),source.indexOf('video.onplaying='));
  let events=[],last='',res,player,switched=0,loaded=0;
  const done=new Promise(resolve=>{res=resolve});
  const timeout=setTimeout(()=>res('timeout'),2500);
  t.after(()=>clearTimeout(timeout));
  class MockHls{
    static isSupported(){return true}
    static Events={ERROR:'error',MANIFEST_PARSED:'parsed'};
    static ErrorTypes={MEDIA_ERROR:'mediaError'};
    static ErrorDetails={FRAG_LOAD_ERROR:'fragLoadError'};
    on(key,handler){events[key]=handler;}
    attachMedia(){}
    loadSource(){events.error('error',{type:'networkError',fatal:true,details:'fragLoadError',url:'never-print-this'});}
  }
  class MockDash {
    static isBrowserSupported(){return true}
    addEventListener(k,f){this.handler=f}
    async attach(v){player=v;}
    configure(config){assert.ok(config.drm.servers['com.widevine.alpha'].endsWith('/license'))}
    getNetworkingEngine(){return {registerRequestFilter:f=>this.filter=f}}
    async load(url,arg,type){
      loaded++;assert.equal(type,'application/dash+xml');
      const part={uris:['https://media.jio.com/demo/hd/a.m4s']};this.filter(1,part);
      assert.match(part.uris[0],/^http:\/\/127\.0\.0\.1:1234\/stream\/fake\/part\?path=/);
      const challenge={uris:['https://media.jio.com/license']};this.filter(2,challenge);
      assert.equal(challenge.uris[0],'http://127.0.0.1:1234/stream/fake/license');
      if(license)throw {code:6007,message:'do-not-show-private-details'};
    }
  }
  const after={dash:true,drm:true,tag:'fake',src:'/stream/fake/index.mpd',license:'/stream/fake/license'};
  const ctx=vm.createContext({
    setTimeout:()=>0,clearTimeout:()=>{},URL,location:{origin:'http://127.0.0.1:1234'},
    window:{isSecureContext:true},navigator:{requestMediaKeySystemAccess(){}},
    current:null,lastStart:0,serial:0,active:true,mode:'',engine:null,
    free(){},label(){},visible(){},showNum:()=>1,choices(){},options(){},
    notify(text,error){last=text;if(error)res(text);},
    video:{play:async()=>res('playing')},library:async()=>{},
    api:async route=>{
      if(route==='tune')return license?after:{dash:false,tag:'one',src:'/entry',alternate:true};
      if(route==='playback')return {failure:deny?'SEGMENT-403':license?'LICENSE-403':'SEGMENT-404',alternate:!deny&&!license};
      if(route==='alternate'){switched++;return after}
      throw Error('Unknown test route');
    },
    Hls:MockHls,shaka:{Player:MockDash,polyfill:{installAll(){}},net:{NetworkingEngine:{RequestType:{LICENSE:2}}},util:{Error:{Severity:{CRITICAL:2}}}}
  });
  await vm.runInContext(cut+"\nplay({id:'42',name:'Sample'});",ctx);
  const result=await done;
  assert.doesNotMatch(result,/never-print|do-not-show|media\.jio\.com/);
  return {result,switched,loaded};
}
test('UI recovers from a failed HLS fragment using the protected player',async t=>{
  assert.deepEqual(await mockWindow(t),{result:'playing',switched:1,loaded:1});
});
test('UI reports a segment denial without trying another format',async t=>{
  const r=await mockWindow(t,{deny:true});assert.match(r.result,/SEGMENT-403/);assert.equal(r.switched,0);
});
test('UI identifies a DRM licence failure without leaking private error data',async t=>{
  const r=await mockWindow(t,{license:true});assert.match(r.result,/DASH-6007 \/ LICENSE-403/);assert.equal(r.switched,0);
});
