// Fully offline. No real Jio account, real session directory or remote requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {windowsSessions} from './session-store.mjs';
import {startPlayer} from './server.mjs';
import {GeturlAuthError} from './adapted/stream.mjs';

const launcher=path.resolve('build/VBX Live.exe');
const account={ssoToken:'fake-test-account',authToken:'fake-test-access',refreshToken:'fake-test-renew',deviceId:'local-test',crmid:12,userId:'test',uniqueId:'test-only'};
const fakeNumber='6000000000',fakeCode='000000';
const fakeStream={streamUrl:'https://media.jio.com/example/list.m3u8',isMpd:false};
function fixture(ctx){
  const base=fs.mkdtempSync(path.resolve('build','remember-test-'));
  const vault=()=>windowsSessions(base,launcher);
  let codes=0;
  const open=new Set();
  ctx.after(()=>{
    for(const app of open)app.close();
    vault().clear();
    assert.deepEqual(fs.readdirSync(base),[]);
    fs.rmdirSync(base);
  });
  const launch=async (changes={})=>{
    const app=await startPlayer({},{
      sessions:vault(),
      async sendOtp(number){assert.equal(number,fakeNumber);codes++;},
      async verifyOtp(number,otp){
        assert.equal(number,fakeNumber);
        if(otp!==fakeCode)throw Error('Incorrect');
        // Also test that unexpected response properties are discarded.
        return {...account,otp,mobile:number};
      },
      async getChannels(){return [{id:'42',name:'Offline test'}]},
      async getStreamData(id,user){assert.equal(user.ssoToken,account.ssoToken);return fakeStream;},
      async refreshTokens(){throw Error('Unexpected refresh');},
      async fetch(){throw Error('Network not expected');},
      ...changes
    });
    open.add(app);
    const origin=new URL(app.url).origin;
    const r=await fetch(origin+'/open',{method:'POST',headers:{origin},body:app.url.split('#')[1]});
    assert.equal(r.status,200);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    async function call(op,data={},status=200){
      const res=await fetch(origin+'/'+op,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(data)});
      const parsed=await res.json();
      assert.equal(res.status,status);
      const wire=JSON.stringify(parsed);
      for(const token of [account.ssoToken,account.authToken,account.refreshToken,fakeCode,fakeNumber])assert.ok(!wire.includes(token));
      return parsed;
    }
    return {
      call,
      async signIn(remember=true){
        await call('send',{mobile:fakeNumber});
        return call('verify',{otp:fakeCode,remember});
      },
      async tune(status=200){await call('catalog');return call('tune',{id:'42'},status);},
      close(){app.close();open.delete(app);}
    };
  };
  return {launch,vault,base,codes:()=>codes,file:path.join(base,'session-v1.dat')};
}

test('Close and reopen with encrypted Windows storage, no second OTP, explicit logout forgets session',async ctx=>{
  const f=fixture(ctx);
  const first=await f.launch();
  await first.call('send',{mobile:fakeNumber});
  await first.call('verify',{otp:'999999',remember:true},400);
  assert.equal(f.vault().load(),null);
  await first.call('verify',{otp:fakeCode,remember:true});
  assert.ok(fs.existsSync(f.file));
  first.close();
  const saved=fs.readFileSync(f.file);
  for(const secret of [fakeNumber,fakeCode,account.ssoToken,account.refreshToken,account.authToken,'ssoToken']){
    assert.equal(saved.includes(secret),false);
  }
  assert.deepEqual(f.vault().load(),{...account,crmid:'12'});
  const next=await f.launch();
  assert.deepEqual(await next.call('state'),{signedIn:true});
  await next.tune();
  assert.equal(f.codes(),1);
  await next.call('logout');
  next.close();
  const last=await f.launch();
  assert.equal(fs.existsSync(f.file),false);
  assert.deepEqual(await last.call('state'),{signedIn:false});
  await last.call('catalog',{},401);
});

test('Opt out keeps the login in memory for one window only',async ctx=>{
  const f=fixture(ctx),first=await f.launch();
  await first.signIn(false);
  await first.tune();
  first.close();
  assert.equal(fs.existsSync(f.file),false);
  assert.deepEqual(await (await f.launch()).call('state'),{signedIn:false});
});

test('Refresh is remembered after restart and channel denial never deletes a session',async ctx=>{
  const f=fixture(ctx),first=await f.launch();
  await first.signIn();first.close();
  const next=await f.launch({
    async getStreamData(id,user){if(user.refreshToken!== 'rotated')throw new GeturlAuthError(401);return fakeStream;},
    async refreshTokens(user){return {...user,refreshToken:'rotated',authToken:'new-test-value'}}
  });
  await next.tune();next.close();
  const again=await f.launch({
    async getStreamData(id,user){assert.equal(user.refreshToken,'rotated');throw new GeturlAuthError(403)}
  });
  await again.tune(403);
  assert.equal(f.vault().load().refreshToken,'rotated');
  assert.equal(f.codes(),1);
});

test('Offline refresh retains the login, explicit expiry removes it',async ctx=>{
  const f=fixture(ctx),first=await f.launch();
  await first.signIn();first.close();
  const expired=async()=>{throw new GeturlAuthError(419)};
  const off=await f.launch({getStreamData:expired,async refreshTokens(){throw Error('ETIMEDOUT')}});
  await off.tune(503);off.close();
  assert.ok(fs.existsSync(f.file));
  const revoked=await f.launch({getStreamData:expired,async refreshTokens(){throw Object.assign(Error(),{expired:true})}});
  await revoked.tune(401);
  assert.deepEqual(await revoked.call('state'),{signedIn:false});
  assert.equal(fs.existsSync(f.file),false);
});

test('Logout during pending renewal cannot restore old account',async ctx=>{
  const f=fixture(ctx);
  const begun=Promise.withResolvers(),release=Promise.withResolvers();
  const app=await f.launch({
    async getStreamData(){throw new GeturlAuthError(401);},
    async refreshTokens(user){begun.resolve();await release.promise;return {...user,authToken:'late'};}
  });
  await app.signIn();
  const pending=app.tune(409);await begun.promise;
  await app.call('logout');release.resolve();await pending;
  assert.equal(fs.existsSync(f.file),false);
});

test('Corrupted record prompts for login, an encryption failure never saves plaintext',async ctx=>{
  const f=fixture(ctx);f.vault().save(account);
  const damaged=fs.readFileSync(f.file);damaged[damaged.length-1]^=1;fs.writeFileSync(f.file,damaged);
  const app=await f.launch();const status=await app.call('state');
  assert.equal(status.signedIn,false);assert.ok(status.warning);
  await app.signIn();app.close();assert.equal(f.vault().load().ssoToken,account.ssoToken);
  f.vault().clear();
  const noCrypto=await f.launch({sessions:windowsSessions(f.base,'')});
  const login=await noCrypto.signIn();assert.ok(login.warning);await noCrypto.tune();
  assert.equal(fs.existsSync(f.file),false);
});

test('Login screen submits explicit remember choice and restores the home page',()=>{
  const html=fs.readFileSync('web/index.html','utf8'),js=fs.readFileSync('web/app.js','utf8');
  assert.match(html,/type="checkbox" id="remember" checked/);
  assert.match(js,/remember:\$\('remember'\)\.checked/);
  assert.match(js,/if\(status\.signedIn\)await enterHome\(\)/);
  assert.doesNotMatch(html,/session ends when the app closes/i);
});

