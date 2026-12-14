import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startPlayer,permitted} from './server.mjs';
import fs from 'node:fs';
export function fixtures(){
  const entries=[
    ['143','CNBC TV18 Prime','Business News','English'],['144','Colors HD','Entertainment','Hindi'],
    ['146','History TV18 HD','Infotainment','English'],['151','Movies Now HD','Movies','English'],['154','Sony SAB','Entertainment','Hindi'],
    ['155','Sony Ten 5 HD','Sports','English'],['156','Star Gold HD','Movies','Hindi'],['162','PTC Punjabi','Regional','Punjabi'],
    ['164','News 24','News','Hindi'],['166','Music Club','Music','Hindi'],['169','National','Educational','English']];
  let pref={},count=0;
  return {
    async sendOtp(){},
    async verifyOtp(m,code){if(code!=='000000')throw Error('invalid');return {ssoToken:'fixture-session',authToken:'fixture-authorization'};},
    async getChannels(){return entries.map(([id,name,group,language])=>({id,name,group,language,channelNumber:Number(id),logoUrl:''}))},
    async getNativeEpg(){return [-1,0,1,2,3].map(i=>({title:['Morning show','Afternoon live','Family time','The evening show','News tonight'][i+1],description:'Sample programme data for the Windows player test.',startMs:Date.now()+i*3600000-1800000,stopMs:Date.now()+i*3600000+1800000,srno:'123',catchup:true}));},
    async getStreamData(id,user){
      count++;assert.equal(user.ssoToken,'fixture-session');
      if(id==='146')return {streamUrl:'https://example.org/a.m3u8'};
      if(id==='151')return {streamUrl:'https://media.jio.com/Paywall.m3u8'};
      const dash=id==='155';
      return {streamUrl:'https://media.jio.com/demo/'+(dash?'clip.mpd':'index.m3u8'),isMpd:dash,licenseUrl:dash?'https://media.jio.com/demo/license':'',streamHeaders:{},licenseHeaders:{}};
    },
    async fetch(url,opt){
      const pathname=new URL(url).pathname;
      if(pathname.endsWith('index.m3u8'))return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nsegment.ts\n#EXT-X-ENDLIST',{headers:{'Content-Type':'application/vnd.apple.mpegurl'}});
      if(pathname.endsWith('clip.mpd'))return new Response('<MPD><Period/></MPD>',{headers:{'Content-Type':'application/dash+xml'}});
      if(pathname.endsWith('license'))return new Response('test-only');
      assert.equal(pathname,'/demo/segment.ts');return new Response('sample frame',{headers:{'Content-Type':'video/mp2t'}});
    },preferences:()=>pref,save(v){pref=v},count:()=>count
  }
}
const files=Object.fromEntries(fs.readdirSync('web').map(f=>[f,fs.readFileSync('web/'+f)]));
test('Only HTTPS at approved Jio domains',()=>{
  assert.equal(permitted('https://media.jio.com/live'),true);
  for(const s of ['http://media.jio.com','https://localhost','https://example.org','https://examplejio.com'])assert.equal(permitted(s),false);
});
test('Local player sign-in, guide, favourites, media, sign-out and account limits',async ctx=>{
 const fake=fixtures(), player=await startPlayer(files,fake);ctx.after(()=>player.close());
 const root=new URL(player.url).origin;let cookie='';
 const get=(path)=>fetch(root+path,{headers:{cookie}});
 const post=(path,body={},origin=root)=>fetch(root+path,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:typeof body==='string'?body:JSON.stringify(body)});
 assert.equal((await get('/')).status,200);
 assert.equal((await post('/state')).status,403);
 const once=player.url.split('#')[1];
 const response=await post('/open',once);assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];
 assert.equal((await post('/open',once)).status,403);
 assert.equal((await post('/state',{},'https://example.org')).status,403);
 assert.equal((await post('/catalog')).status,401);
 const clip=await get('/test.m3u8');assert.ok(clip.ok);assert.match(await clip.text(),/sample\.ts/);
 const ts=await get('/sample.ts');assert.equal(ts.headers.get('content-type'),'video/mp2t');
 const video=new Uint8Array(await ts.arrayBuffer());assert.equal(video.length%188,0);assert.ok(video.length>20000);
 for(let i=0;i<video.length;i+=188)assert.equal(video[i],0x47);
 assert.deepEqual(await (await post('/state')).json(),{signedIn:false});
 assert.equal((await post('/send',{mobile:'1'})).status,400);
 assert.equal((await post('/send',{mobile:'6000000000'})).status,200);
 assert.equal((await post('/verify',{otp:'999999'})).status,400);
 assert.deepEqual(await (await post('/verify',{otp:'000000'})).json(),{ok:true});
 assert.deepEqual(await (await post('/state')).json(),{signedIn:true});
 assert.equal((await (await post('/catalog')).json()).length,11);
 assert.equal((await (await post('/guide',{id:'144'})).json()).length,5);
 await post('/prefs',{favorites:['144'],phone:'not stored',otp:'000000'});const saved=await (await post('/preferences')).json();assert.deepEqual(saved.favorites,['144']);assert.ok(!saved.phone&&!saved.otp);
 assert.equal((await post('/tune',{id:'9999'})).status,404);
 assert.equal((await post('/tune',{id:'151'})).status,403);
 assert.equal((await post('/tune',{id:'146'})).status,403);
 const info=await (await post('/tune',{id:'144'})).json();
 assert.equal(info.dash,false);const playlist=await (await get(info.src)).text();
 assert.ok(playlist.startsWith('#EXTM3U'));assert.ok(!playlist.includes('jio.com'));
 const segment=playlist.split('\n').find(l=>l.startsWith('/stream/'));
 assert.equal(await (await get(segment)).text(),'sample frame');
 const dash=await (await post('/tune',{id:'155'})).json();
 assert.equal(dash.drm,true);assert.equal((await get(segment)).status,410);
 const manifest=await (await get(dash.src)).text();assert.ok(manifest.includes('<BaseURL>'));
 assert.equal((await get('/stream/'+dash.tag+'/part?path='+encodeURIComponent('https://media.jio.com/demo/segment.ts'))).status,200);
 assert.equal((await post(dash.license,'sample')).status,200);
 assert.equal((await post('/stop')).status,200);
 assert.equal((await get(dash.src)).status,410);
 await post('/logout');assert.equal((await post('/catalog')).status,401);
});
test('Client HTML, keys, notices and libraries',()=>{
  const ids=[...files['index.html'].toString().matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const m of files['app.js'].toString().matchAll(/(?:\$|label|visible|options)\('([^']+)'/g))assert.ok(ids.includes(m[1]),m[1]);
  for(const key of ['hls.min.js','shaka-player.compiled.js','vbx.png','jtv_anek_regular.ttf'])assert.ok(files[key].length>20);
});
