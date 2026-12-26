import { playbackOptions } from '../src/services/stream.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { startPlayer } from '../src/server.mjs';
import { loadStaticAssets } from '../src/desktop.mjs';
import { VbxStore } from '../src/core/store.mjs';
import { createSessionVault } from '../src/core/dpapi.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function installOutboundNetworkGuard(t) {
  const realFetch = globalThis.fetch;
  const realHttpsReq = https.request;
  const realHttpsGet = https.get;
  const realHttpReq = http.request;
  const realHttpGet = http.get;

  const isLocal = (target) => {
    try {
      const urlStr =
        typeof target === 'string'
          ? target
          : target instanceof URL
            ? target.href
            : `${target?.protocol || 'http:'}//${target?.hostname || target?.host || ''}`;
      const u = new URL(urlStr);
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
    } catch {
      const host = String(target?.hostname || target?.host || '').split(':')[0];
      return host === '127.0.0.1' || host === 'localhost' || host === '::1';
    }
  };

  const guard = (kind, fn) =>
    function (arg1, ...rest) {
      if (!isLocal(arg1)) {
        const label = typeof arg1 === 'string' ? arg1 : arg1?.href || arg1?.hostname || arg1?.host || 'unknown';
        throw new Error(`Unexpected outbound ${kind} request in offline test: ${label}`);
      }
      return fn.call(this, arg1, ...rest);
    };

  globalThis.fetch = guard('fetch', realFetch);
  https.request = guard('https.request', realHttpsReq);
  https.get = guard('https.get', realHttpsGet);
  http.request = guard('http.request', realHttpReq);
  http.get = guard('http.get', realHttpGet);

  t.after(() => {
    globalThis.fetch = realFetch;
    https.request = realHttpsReq;
    https.get = realHttpsGet;
    http.request = realHttpReq;
    http.get = realHttpGet;
  });
}

test('UI HTML IDs and JS references match cleanly with zero missing or duplicate IDs', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'js', 'app.js'), 'utf8');
  const playerJs = fs.readFileSync(path.join(ROOT, 'web', 'js', 'player.js'), 'utf8');

  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'Duplicate element ID found in index.html');
  const idSet = new Set(ids);

  for (const src of [appJs, playerJs]) {
    for (const m of src.matchAll(/(?:\$|label|visible)\('([^']+)'/g)) {
      assert.ok(idSet.has(m[1]), `Missing HTML id referenced in JS: ${m[1]}`);
    }
  }
});

test('Full end-to-end VBX Live 2.0 server, SQLite store, OTT sync, search, series, and playback proxy', async (t) => {
  installOutboundNetworkGuard(t);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbx2-e2e-'));
  const store = new VbxStore(path.join(tmpDir, 'vbx.sqlite'));
  const sessions = createSessionVault(tmpDir);
  const sseAbort = new AbortController();
  let closedByIdle = false, liveSignal, liveRequests=0;
  const assets = loadStaticAssets(ROOT);
  let testNow = Date.now();

  // Generate 520 synthetic OTT titles to verify zero artificial 30/450/500 cap + Movie/Show/Episode classification
  const ottCatalog = Array.from({ length: 520 }, (_, i) => ({
    key: `200150:vod:${1000 + i}`,
    id: String(1000 + i),
    providerId: '200150',
    providerName: 'Discovery+',
    title:
      i === 498
        ? 'Himalayan Odyssey Film'
        : i === 499
          ? 'From Russia to Iran: Crossing the Wild Frontier'
          : i === 500
            ? 'Expedition Borderlands'
            : `Discovery Clip #${i + 1}`,
    contentType: i === 498 ? 'Movie' : i === 499 ? 'Show' : i === 500 ? 'Show' : 'Video',
    seriesName: i === 499 ? 'From Russia to Iran: Crossing the Wild Frontier' : '',
    showId: i === 499 ? 'show-russia-iran' : '',
    seasonNumber: '',
    episodeNumber: '',
    isSeries: i === 499 || i === 500,
    genre: 'Documentary',
    language: 'English',
    cast: i >= 499 && i <= 500 ? 'Levison Wood' : 'Explorer',
    streamType: 'vod',
    contentId: String(1000 + i),
    subCategoryId: 'doc-sub',
    imageUrl: 'https://img.media.jio.com/sample.jpg'
  }));

  const account = {
    ssoToken: 'test-sso-secret',
    authToken: 'test-auth-secret',
    refreshToken: 'test-refresh-secret',
    crmid: '998877',
    uniqueId: 'uniq-1',
    deviceId: 'dev-1',
    userId: 'u-1',
    displayName: 'Test Member'
  };

  let chromeTarget;
  const player = await startPlayer(
    assets,
    {
      store,
      sessions,
      openChrome: async url=>{chromeTarget=url},
      now: () => testNow,
      idleCheckMs: 120,
      isMetered: async () => false,
    async sendOtp(mobile) {
      assert.equal(mobile, '9876543210');
    },
    async verifyOtp(mobile, otp) {
      assert.equal(mobile, '9876543210');
      if (otp !== '123456') throw new Error('Invalid OTP');
      return account;
    },
    async refreshTokens(prev) {
      return { ...prev, lastAuthRefreshSec: Math.floor(testNow / 1000) };
    },
    async serverLogout() {},
    async detectSubscriptionsAndProviders() {
      return {
        source: 'active-plans',
        plans: [{ planId: 'p1', name: 'JioTV Premium Pack', isActive: true, status: 'Active', providerCount: 1 }],
        entitledProviders: [
          {
            id: 'D1',
            entitlementId: 'D1',
            providerId: '200150',
            hasCatalogId: true,
            name: 'Discovery+',
            taxonomyName: 'DiscoveryPlus',
            image: '',
            entitled: true
          }
        ],
        directoryProviders: [{ providerId: '200150', provider: 'DiscoveryPlus', image: '', filters: [] }]
      };
    },
    async getChannels() {
      return [
        { id: '144', name: 'Colors HD', group: 'Entertainment', language: 'Hindi', channelNumber: 144, isHd: true, isCatchup: true, logoUrl: '' }
      ];
    },
    async getNativeEpg() {
      return [{ title: 'Evening Show', description: 'Live', startMs: Date.now() - 600_000, stopMs: Date.now() + 600_000, srno: '10', catchup: true }];
    },
    async crawlCompleteProviderCatalog() {
      return {
        providerId: '200150',
        providerName: 'Discovery+',
        totalUnique: ottCatalog.length,
        items: ottCatalog,
        filters: [{ filterName: 'genre', values: [{ key: 'doc', value: 'Documentary' }] }],
        sliceStats: [{ slice: 'All', pages: 18, rawFetched: 520, newlyDiscovered: 520 }],
        errors: []
      };
    },
    async fetchProviderFilters() {
      return { providerId: '200150', filters: [] };
    },
    async fetchContentMetadata(_auth, cid, season) {
      if (cid === 'show-russia-iran') {
        const s = Number(season || 1);
        return {
          notFound: false,
          status: 200,
          seasonList: [1, 2],
          show: {
            contentId: cid,
            providerId: '200150',
            providerName: 'Discovery+',
            title: 'From Russia to Iran',
            seasonList: [1, 2],
            isSeries: true
          },
          episodes: Array.from({ length: 5 }, (_, idx) => ({
            key: `200150:episode:ep-s${s}-${idx + 1}`,
            id: `ep-s${s}-${idx + 1}`,
            contentId: `ep-s${s}-${idx + 1}`,
            channelId: `ep-s${s}-${idx + 1}`,
            providerId: '200150',
            providerName: 'Discovery+',
            title: `Episode ${idx + 1}`,
            seasonNumber: s,
            episodeNumber: idx + 1,
            seriesName: 'From Russia to Iran',
            showId: cid,
            duration: '43',
            durationSec: 2580,
            streamType: 'provider',
            isSeries: true,
            contentType: 'Episode'
          }))
        };
      }
      return { notFound: true, status: 404, episodes: [], seasonList: [] };
    },
    async getStreamData(id, auth, opts) {
      assert.equal(auth.ssoToken, account.ssoToken);
      if(opts.checkDownload && /^fixture-[1-5]$/.test(id))return playbackOptions({
        isDownloadable:true, downloadUrl:'https://media.jio.com/'+id+'.mp4?private-test',
      },id,auth,opts);
      if (opts.ott) {
        return {
          streamUrl: 'https://media.jio.com/vod/doc.mpd?__hdnea__=vodtok',
          isMpd: true,
          licenseUrl: 'https://tv.media.jio.com/license',
          streamHeaders: {},
          licenseHeaders: {}
        };
      }
      return {
        streamUrl: 'https://media.jio.com/live/ch144.m3u8?__hdnea__=livetok',
        isMpd: false,
        licenseUrl: '',
        streamHeaders: {},
        licenseHeaders: {}
      };
    },
    async fetch(url, init) {
      const u = new URL(url);
      if (u.hostname === '127.0.0.1' && (u.pathname === '/sample-offline.mp4' || u.pathname === '/sample-offline.vtt')) {
        return globalThis.fetch(url, init);
      }
      const p = u.pathname;
      if(p.endsWith('ch144.m3u8')) {liveSignal=init.signal;liveRequests++}
      if(p.startsWith('/fixture-')){
        const media=fs.readFileSync(path.join(ROOT,'web/assets/sample-offline.mp4'));
        const suffix=Buffer.from([0,0,0,9,102,114,101,101,Number(p[9])]);
        return new Response(Buffer.concat([media,suffix]),{headers:{'content-type':'video/mp4','content-length':String(media.length+9)}});
      }
      if (p.endsWith('.m3u8')) return new Response('#EXTM3U\n#EXTINF:5,\nseg.ts\n#EXT-X-ENDLIST', { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
      if (p.endsWith('.mpd')) return new Response('<MPD><Period><BaseURL>video/</BaseURL></Period></MPD>', { headers: { 'Content-Type': 'application/dash+xml' } });
      if (p.endsWith('license')) return new Response('drm-ok');
      return new Response('ts-bytes', { headers: { 'Content-Type': 'video/mp2t' } });
    }
    },
    () => {
      closedByIdle = true;
    }
  );

  t.after(() => {
    sseAbort.abort();
    player.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const root = new URL(player.url).origin;
  const openRes = await fetch(root + '/open', { method: 'POST', headers: { origin: root }, body: player.url.split('#')[1] });
  assert.equal(openRes.status, 200);
  const cookie = openRes.headers.get('set-cookie').split(';')[0];
  const liveSse = await fetch(root + '/live', { headers: { cookie }, signal: sseAbort.signal });
  assert.equal(liveSse.status, 200);
  const sseReader = liveSse.body.getReader();
  const firstEvent = await sseReader.read();
  assert.match(Buffer.from(firstEvent.value).toString('utf8'), /connected/);

  const post = async (route, body = {}, expected = 200) => {
    const r = await fetch(root + '/' + route, {
      method: 'POST',
      headers: { origin: root, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const j = await r.json();
    assert.equal(r.status, expected, `${route}: ${JSON.stringify(j)}`);
    const raw = JSON.stringify(j);
    assert.doesNotMatch(raw, /test-sso-secret|test-auth-secret|test-refresh-secret|123456|9876543210/);
    return j;
  };

  assert.equal((await post('api/state')).signedIn, false);
  await post('api/auth/send', { mobile: '9876543210' });
  await post('api/auth/verify', { otp: '123456', remember: true });
  assert.equal((await post('api/state')).signedIn, true);

  await post('api/chrome/open',{item:{title:'Missing id'}},400);
  await post('api/chrome/open',{item:{providerId:'200150',contentId:'ep5',key:'episode:5',episodeNumber:5,title:'Episode 5',url:'https://invalid.example'},resumeSec:77});
  assert.equal(new URL(chromeTarget).origin,root);
  assert.match(new URL(chromeTarget).hash,/^#watch=[a-f0-9]{48}$/);
  const requestKey=new URL(chromeTarget).hash.slice(7);
  await post('api/chrome/claim',{key:'wrong'},410);
  const handoff=await post('api/chrome/claim',{key:requestKey});
  assert.equal(handoff.item.contentId,'ep5');
  assert.equal(handoff.item.url,undefined);
  assert.equal(handoff.resumeSec,77);
  await post('api/chrome/claim',{key:requestKey},410);

  // Verify DPAPI saved file is encrypted and not plaintext
  const datFile = path.join(tmpDir, 'session-v2.dat');
  assert.ok(fs.existsSync(datFile));
  assert.equal(fs.readFileSync(datFile).includes('test-sso-secret'), false);

  // Subscriptions & OTT sync (> 500 items without truncation)
  const subs = await post('api/subscriptions');
  assert.equal(subs.entitledProviders.length, 1);
  await post('api/ott/sync', { wait: true });

  const cat = await post('api/ott/catalog', { providerId: '200150', limit: 600 });
  assert.equal(cat.total, 520);
  assert.equal(cat.items.length, 520);

  // Universal Search finds item #499 ("From Russia to Iran") by presenter "Levison Wood"
  const srch = await post('api/search', { query: 'Levison Wood' });
  assert.equal(srch.items.length, 2);
  assert.ok(srch.items.some((x) => /From Russia to Iran/.test(x.title)));

  // Series & Episodes remote hydration + season switch
  const detail = await post('api/ott/item', { key: '200150:vod:1499' });
  assert.equal(detail.episodes.length, 5);
  assert.deepEqual(detail.seasonList, [1, 2]);
  const s2 = await post('api/ott/season', { contentId: 'show-russia-iran', season: 2, providerId: '200150' });
  assert.equal(s2.episodes.length, 5);
  assert.equal(s2.episodes[0].seasonNumber, 2);

  // Live TV HLS stream + OTT DASH Widevine stream
  await post('api/channels');
  await post('api/prefs/save',{artMode:'saver'});
  assert.equal((await post('api/prefs/get')).artMode,'saver');
  await post('api/artwork/clear');
  const liveTune = await post('api/tune', { id: '144' });
  assert.equal(liveTune.dash, false);
  assert.equal(liveRequests,1);
  const m3u8 = await (await fetch(root + liveTune.src, { headers: { cookie } })).text();
  assert.match(m3u8, /^#EXTM3U/);

  const ottTune = await post('api/tune', {
    id: '1499',
    ott: { streamType: 'vod', providerId: '200150', contentId: '1499', subCategoryId: 'doc-sub' }
  });
  assert.equal(ottTune.dash, true);
  assert.equal(liveRequests,1);
  assert.equal(liveSignal.aborted,true);
  assert.equal(ottTune.drm, true);
  const mpd = await (await fetch(root + ottTune.src, { headers: { cookie } })).text();
  assert.match(mpd, /<MPD><BaseURL>https:\/\/media\.jio\.com\/vod\/<\/BaseURL>/);
  assert.match(mpd, /<BaseURL>video\/<\/BaseURL>/);
  assert.equal((await fetch(root + ottTune.license, { method: 'POST', headers: { origin: root, cookie }, body: 'req' })).status, 200);

  // Browser without the desktop cookie may claim only one specific title.
  const selected={providerId:'200150',key:'200150:vod:1499',contentId:'1499',title:'Test episode',streamType:'vod',subCategoryId:'doc-sub'};
  const {link}=await post('api/chrome/link',{item:selected,resumeSec:22});
  assert.equal(new URL(link).origin,root);
  assert.match(new URL(link).hash,/^#watch=[a-f0-9]{48}$/);
  const requestBody={key:new URL(link).hash.slice(7)};
  let guestCookie='';
  const guestPost=(route,body={})=>fetch(root+'/api/'+route,{method:'POST',headers:{origin:root,cookie:guestCookie,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await guestPost('state')).status,403);
  const granted=await guestPost('chrome/claim',requestBody);
  assert.equal(granted.status,200);
  const opened=await granted.json();
  assert.equal(opened.item.contentId,'1499');
  assert.equal(opened.resumeSec,22);
  guestCookie=granted.headers.get('set-cookie').split(';')[0];
  assert.notEqual(guestCookie,cookie);
  assert.equal((await guestPost('chrome/claim',requestBody)).status,410);
  assert.equal((await guestPost('tune',{ott:{...selected,contentId:'other'}})).status,403);
  assert.equal((await fetch(root+'/hls.min.js',{headers:{cookie:guestCookie}})).status,200);
  const tuned=await guestPost('tune',{ott:selected});
  assert.equal(tuned.status,200);
  const playerState=await tuned.json();
  assert.equal((await fetch(root+playerState.src,{headers:{cookie:guestCookie}})).status,200);
  for(const route of ['auth/logout','prefs/get','downloads/list','chrome/link','state'])assert.equal((await guestPost(route)).status,403);
  assert.equal((await guestPost('stop',{tag:playerState.tag})).status,200);
  assert.equal((await guestPost('tune',{ott:selected})).status,403);

  // Redacted diagnostics
  const diag = await post('api/diagnostics/export');
  assert.equal(diag.version, '2.3.1');
  assert.equal(diag.indexedOttCount, 530);

  // Dedicated paginated browse & classification check (Movies vs Series vs Search blank guard)
  const blankSearch = await post('api/search', { query: '', filters: {} });
  assert.equal(blankSearch.items.length, 0);
  const seriesBrowse = await post('api/ott/browse', { category: 'series', limit: 20, includeFacets: true });
  assert.equal(seriesBrowse.total, 2);
  assert.equal(seriesBrowse.items.length, 2);
  assert.ok(seriesBrowse.facets.genres.includes('Documentary'));
  const movieBrowse = await post('api/ott/browse', { category: 'movies', limit: 20 });
  assert.equal(movieBrowse.total, 1);
  assert.equal(movieBrowse.items[0].title, 'Himalayan Odyssey Film');
  const videoBrowse = await post('api/ott/browse', { category: 'videos', offset: 120, limit: 60 });
  assert.equal(videoBrowse.total, 517);
  assert.equal(videoBrowse.items.length, 60);
  assert.equal(videoBrowse.hasMore, true);

  // Offline download check-availability + real HTTP 206 download + offline Range play + missing file error
  const avail = await post('api/downloads/check-availability', {
    item: { providerId: '200150', contentId: '1499', title: 'From Russia to Iran Ep 1', providerName: 'Discovery+' },
    cdmPersistentSupported: false
  });
  assert.equal(avail.results[0].downloadable, false);
  assert.equal(avail.results[0].mode, 'mode_c');

  const dlDest = path.join(tmpDir, 'Offline Custom Folder');
  fs.mkdirSync(dlDest, { recursive: true });
  const sampleCheck=await post('api/downloads/check-availability',{item:{key:'sample:offline:vbx22',providerId:'vbx-sample',isPermittedSample:true,title:'Sample'}});
  const enqRes = await post('api/downloads/enqueue', {
    destDir: dlDest,
    item:{ticket:sampleCheck.results[0].ticket}
  });
  assert.equal(enqRes.queued[0].duplicate, false);

  let savedDl = null;
  for (let i = 0; i < 40; i++) {
    const ls = await post('api/downloads/list');
    if (ls.items[0]?.status === 'completed') {
      savedDl = ls.items[0];
      break;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok(savedDl && savedDl.fileExists);

  // Verify HTTP 206 Range playback + VTT subtitle serving for offline playback
  const offRange = await fetch(`${root}/offline-media/${encodeURIComponent(savedDl.downloadId)}`, {
    headers: { cookie, Range: 'bytes=100-599' }
  });
  assert.equal(offRange.status, 206);
  assert.equal((await offRange.arrayBuffer()).byteLength, 500);
  const offSub = await fetch(`${root}/offline-sub/${encodeURIComponent(savedDl.downloadId)}`, { headers: { cookie } });
  assert.equal(offSub.status, 200);
  assert.match(await offSub.text(), /^WEBVTT/);

  // Removing file externally returns explicit 404 (never silently falls back to streaming)
  fs.unlinkSync(savedDl.filePath);
  const missingOff = await fetch(`${root}/offline-media/${encodeURIComponent(savedDl.downloadId)}`, { headers: { cookie } });
  assert.equal(missingOff.status, 404);

  // Five separate authorized file offers, with no upstream network or real account.
  const batch=Array.from({length:5},(_,i)=>({title:'Test '+(i+1),key:'fixture-'+(i+1),contentId:'fixture-'+(i+1),
    providerId:'fixture',seriesName:'Test programme',providerName:'Local fixture',seasonNumber:2,episodeNumber:i+1}));
  const c=await post('api/downloads/check-availability',{items:batch});
  assert.equal(c.summary.eligibleCount,5);
  assert.ok(!JSON.stringify(c).includes('private-test'));
  const queue=await post('api/downloads/enqueue',{items:c.results.map(x=>({ticket:x.ticket})),destDir:dlDest});
  assert.equal(queue.queued.length,5);
  let episodes=[];
  for(let i=0;i<80;i++){
    episodes=(await post('api/downloads/list')).items.filter(d=>d.providerId==='fixture');
    if(episodes.length===5 && episodes.every(d=>d.status==='completed'))break;
    await new Promise(r=>setTimeout(r,35));
  }
  assert.deepEqual(episodes.map(d=>d.status),Array(5).fill('completed'));
  assert.equal(new Set(episodes.map(d=>d.filePath)).size,5);
  for(const ep of episodes){
    assert.equal(ep.sourceUrl,'');
    const bytes=fs.readFileSync(ep.filePath);
    assert.equal(bytes.toString('ascii',4,8),'ftyp');
    assert.equal(bytes.at(-1),ep.episodeNum);
    assert.ok(ep.filePath.includes('S02E0'+ep.episodeNum));
    const play=await fetch(root+'/offline-media/'+ep.downloadId,{headers:{cookie,Range:'bytes=0-31'}});
    assert.equal(play.status,206);
    assert.deepEqual(Buffer.from(await play.arrayBuffer()),bytes.subarray(0,32));
  }
  const duplicate=await post('api/downloads/check-availability',{items:batch});
  assert.equal(duplicate.summary.duplicateCount,5);
  await post('api/downloads/enqueue',{items:[{ticket:'expired'}],destDir:dlDest},409);

  // Logout cleans DPAPI file
  await post('api/auth/logout');
  assert.equal(fs.existsSync(datFile), false);

  // Controllable clock: server stays alive while SSE tab is open even past idle grace, then closes once tab disconnects
  testNow += 20_000;
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(closedByIdle, false);

  sseAbort.abort();
  await sseReader.cancel().catch(() => {});
  testNow += 20_000;
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(closedByIdle, true);
});

import vm from 'node:vm';
test('Download dialog selects the active season, skips blocked episodes, loads other seasons, and queues checked files', async()=>{
  const source=fs.readFileSync(path.join(ROOT,'web/js/app.js'),'utf8');
  const snippet=source.slice(source.indexOf('let dlSequence=0;'),source.indexOf('async function renderDownloadsView'));
  class Control {
    constructor(tag='',text=''){this.tag=tag;this.textContent=text;this.style={};this.options=[]}
    replaceChildren(...nodes){this.options=nodes}
    append(...nodes){this.options.push(...nodes)}
    setAttribute(){}
    querySelector(tag){return this.options.find(x=>x.tag===tag)}
    showModal(){this.open=true}
    close(){this.open=false}
  }
  const el=(tag,cls,text)=>new Control(tag,text);
  const ids={}, $=id=>ids[id]??=new Control();
  const episode=(n,s)=>({key:'s'+s+'e'+n,seasonNumber:s,episodeNumber:n,title:'Episode '+n});
  const first=episode(1,1);
  const active=[episode(1,2),episode(2,2),episode(3,2)];
  const queued=[];
  const api=async (url,data)=>{
    if(url.endsWith('/settings'))return {settings:{defaultDir:'E:/Offline'}};
    if(url.endsWith('/space'))return {ok:true,freeBytes:50000};
    if(url.endsWith('/season')){assert.equal(data.season,1);return {episodes:[first]}}
    if(url.endsWith('/check-availability'))return {results:data.items.map(e=>({...e,downloadable:e.key!=='s2e1',ticket:e.key,estimatedBytes:100,qualities:[{id:'720p',sizeBytes:100}]}))};
    if(url.endsWith('/enqueue')){queued.push(...data.items.map(i=>i.ticket));return {}}
    throw Error(url)
  };
  const open=vm.runInNewContext(snippet+'\nopenDownloadModal',{el,$,state:{prefs:{}},api,Option:class{constructor(t,v){this.value=v}},fmtBytes:String,toast(){},refreshDlNavBadge(){}});
  await open({title:'Series'},active,2,null,[1,2]);
  const start=$('dlDlgStart'),body=$('dlDlgBody');
  assert.equal(start.textContent,'Download selected (2)');
  const scope=body.options[0].options[1];
  scope.value='all';scope.onchange();
  await new Promise(r=>setImmediate(r));
  assert.equal(start.textContent,'Download selected (3)');
  const cb=body.options[2].options[2].options[0];
  cb.checked=false;cb.onchange();
  assert.equal(start.textContent,'Download selected (2)');
  await start.onclick();
  assert.deepEqual(queued,['s2e3','s1e1']);
});
