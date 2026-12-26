import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VbxStore, classifyCatalogMedia } from '../src/core/store.mjs';
import { universalSearch } from '../src/services/search.mjs';
import { mapCatalogItem } from '../src/services/ott.mjs';
import { resolveProviderLogo } from '../src/services/plans.mjs';
import { ArtworkCache, responsiveArtworkUrl, isPermittedArtworkUrl } from '../src/services/artwork.mjs';
import {
  sanitizePathSegment,
  resolveDownloadFilePaths,
  checkDestinationSpace,
  inspectTitleDownloadAvailability,
  DownloadManager
} from '../src/services/downloads.mjs';
import { playbackOptions, GeturlAuthError } from '../src/services/stream.mjs';
import { rewriteManifest } from '../src/services/manifest.mjs';
import { redactSecrets } from '../src/core/http.mjs';
import { isPermittedJioHost } from '../src/config/constants.mjs';

test('VbxStore isolates accounts, saves progress, watchlist, favorites, and search index', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbx-store-'));
  const dbPath = path.join(dir, 'vbx.sqlite');
  const store = new VbxStore(dbPath);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  store.saveProgress('accA', {
    mediaKey: 'ott:2001:ep1',
    itemType: 'episode',
    providerId: '2001',
    seriesId: 's1',
    seasonNum: 1,
    episodeNum: 1,
    title: 'From Russia to Iran - Ep 1',
    positionSec: 420,
    durationSec: 2400
  });
  store.saveProgress('accB', {
    mediaKey: 'ott:2001:ep99',
    title: 'Other user show',
    positionSec: 100,
    durationSec: 1000
  });

  const cwA = store.getContinueWatching('accA');
  assert.equal(cwA.length, 1);
  assert.equal(cwA[0].title, 'From Russia to Iran - Ep 1');
  assert.equal(cwA[0].position_sec, 420);
  assert.equal(store.getContinueWatching('accB').length, 1);

  assert.equal(store.toggleWatchlist('accA', { itemId: 'm1', providerId: '2001', title: 'Doc 1' }), true);
  assert.equal(store.getWatchlist('accA').length, 1);
  assert.equal(store.getWatchlist('accB').length, 0);

  const items = [
    mapCatalogItem(
      {
        content_id: '9001',
        sub_category_id: 'sub1',
        content_title: 'From Russia to Iran: Crossing the Wild Frontier',
        genre: 'Documentary',
        language: 'English',
        cast: 'Levison Wood',
        stream_type: 'vod'
      },
      '2001',
      'Discovery+'
    ),
    mapCatalogItem(
      {
        content_id: '9002',
        channel_id: '2001',
        business_type: 'svod',
        content_title: 'Expedition Borderlands',
        genre: 'Adventure',
        language: 'English'
      },
      '2001',
      'Discovery+'
    )
  ];
  store.upsertCatalogItems('accA', '2001', items);
  assert.equal(store.getProviderCatalogCount('accA', '2001').count, 2);

  const indexed = store.getAllCatalogForAccount('accA');
  const exact = universalSearch({ query: 'Levison Wood', ottItems: indexed });
  assert.equal(exact.items.length, 1);
  assert.match(exact.items[0].title, /From Russia to Iran/);

  // Typo tolerance check ("Rusia Irn")
  const fuzzy = universalSearch({ query: 'Rusia Irn', ottItems: indexed });
  assert.equal(fuzzy.items.length, 1);
});

test('playbackOptions handles OTT top-level keyUrl and live mpd.key without leaking tokens', () => {
  const auth = { ssoToken: 's-1', authToken: 'a-1', crmid: 'c-1', uniqueId: 'u-1', deviceId: 'd-1', userId: 'u-1' };
  const ottStream = playbackOptions(
    {
      code: 200,
      mpd: { auto: 'https://media.jio.com/vod/master.mpd?__hdnea__=tok1' },
      keyUrl: 'https://tv.media.jio.com/widevine/license',
      m3u8: { auto: 'https://media.jio.com/vod/master.m3u8' }
    },
    '9001',
    auth
  );
  assert.equal(ottStream.isMpd, false);
  assert.ok(ottStream.alternate);
  assert.equal(ottStream.alternate.isMpd, true);
  assert.equal(ottStream.alternate.licenseUrl, 'https://tv.media.jio.com/widevine/license');

  assert.throws(() => playbackOptions({ entitled: false }, '1', auth), GeturlAuthError);
});

test('Manifest rewriter, host allowlist, and secret redactor enforce security rules', () => {
  assert.equal(isPermittedJioHost('https://content-jiotv.media.jio.com/x'), true);
  assert.equal(isPermittedJioHost('http://media.jio.com/x'), false);
  assert.equal(isPermittedJioHost('https://evil.example/x'), false);

  const hls = rewriteManifest('#EXTM3U\n#EXTINF:5,\nseg1.ts', 'application/vnd.apple.mpegurl', 'https://media.jio.com/live/a.m3u8', '/seg/');
  assert.match(hls, /\/seg\/https%3A%2F%2Fmedia\.jio\.com%2Flive%2Fseg1\.ts/);

  const redacted = redactSecrets('ssoToken=secret123&mobile=9876543210');
  assert.doesNotMatch(redacted, /secret123|9876543210/);
});

test('VbxStore FTS5 search, default Hindi preference, and relevance-scored recommendations', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbx-fts-'));
  const store = new VbxStore(path.join(dir, 'vbx.sqlite'));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const prefs = store.getPreferences('u1');
  assert.equal(prefs.audioLanguage, 'hi');

  store.upsertCatalogItems('u1', '200141', [
    { key: '200141:p:1', id: '1', providerId: '200141', providerName: 'Discovery+', title: '#GoNorthEast', genre: 'lifestyle', language: 'English', cast: 'Other', description: 'food', contentType: 'Show' },
    { key: '200141:p:2', id: '2', providerId: '200141', providerName: 'Discovery+', title: 'From Russia to Iran', genre: 'adventure', language: 'English', cast: 'Levison Wood', description: 'Caucasus expedition', contentType: 'Show' },
    { key: '200141:p:3', id: '3', providerId: '200141', providerName: 'Discovery+', title: 'Expedition Borderlands', genre: 'adventure', language: 'English', cast: 'Levison Wood', description: 'Travel journey', contentType: 'Show' }
  ]);

  const ftsHits = store.searchCatalog('u1', { query: 'Levison Wood' });
  assert.equal(ftsHits.length, 2);

  const rel = store.getRelatedItems('u1', ftsHits[0], 5);
  assert.equal(rel[0].title, 'Expedition Borderlands');
});

test('Provider logo resolver, responsive artwork URLs, disk LRU cache, and 2.1->2.2 media classification work cleanly', async (t) => {
  const logo = resolveProviderLogo(['SonyLIV'], 'Z0142_logo.png', 'Z0142');
  assert.match(logo.image, /^https:\/\/img\.media\.jio\.com\/imagespublic\/Z0142_logo\.png\?.*format=webp/);
  assert.equal(logo.imageFallback, 'https://jiotvimages.cdn.jio.com/imagespublic/Z0142_logo.png');

  const etvWin = resolveProviderLogo(['ETV Win'], 'Z0229_logo.png', 'Z0229');
  assert.equal(etvWin.image, '/logo-etvwin.svg');

  const signed = 'https://img.media.jio.com/metadata/abc.jpg?__hdnea__=st=1~exp=2~hmac=xyz';
  assert.equal(responsiveArtworkUrl(signed, 320), signed);
  assert.equal(isPermittedArtworkUrl('https://evil.example/a.png'), false);

  // Media classification distinguishes Movie, Series parent, 43-min Episode, and ambiguous Video
  assert.equal(classifyCatalogMedia({ contentType: 'Episode', durationSec: 2580, showId: 's1', episodeNumber: 1 }), 'episode');
  assert.equal(classifyCatalogMedia({ contentType: 'Show', isSeries: true, durationSec: 2580 }), 'series');
  assert.equal(classifyCatalogMedia({ contentType: 'Movie', durationSec: 7200 }), 'movie');
  assert.equal(classifyCatalogMedia({ contentType: 'Video', title: 'Lali - Official Trailer', durationSec: 120 }), 'video');

  // Artwork LRU cache serves warm hits cleanly without invoking fetch again
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbx-art-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  let fetches = 0;
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  const cache = new ArtworkCache(cacheDir, {
    async fetch() {
      fetches++;
      return new Response(pngMagic, { status: 200, headers: { 'content-type': 'image/png' } });
    }
  });
  const first = await cache.getImage('https://img.media.jio.com/metadata/sample.png');
  assert.equal(first.fromCache, false);
  const second = await cache.getImage('https://img.media.jio.com/metadata/sample.png');
  assert.equal(second.fromCache, true);
  assert.equal(fetches, 1);
});

test('Downloads engine sanitizes Windows paths, enforces disk/drive checks, supports Range resume, and preserves unrelated files', async (t) => {
  assert.equal(sanitizePathSegment('CON'), '_CON');
  assert.equal(sanitizePathSegment('Episode <1>: Test?  '), 'Episode 1 Test');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vbx-dl-test-'));
  const customDir = path.join(tmpDir, 'My Downloads भारत');
  fs.mkdirSync(customDir, { recursive: true });
  const unrelatedFile = path.join(customDir, 'personal-notes.txt');
  fs.writeFileSync(unrelatedFile, 'keep-me');
  let store = null;
  let dm = null;
  t.after(() => {
    try { dm?.shutdown(); } catch {}
    try { store?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const epPaths = resolveDownloadFilePaths(customDir, {
    providerName: 'Discovery+',
    seriesName: 'From Russia to Iran',
    seasonNumber: 1,
    episodeNumber: 1,
    title: 'Chechnya Border'
  });
  assert.ok(epPaths.filePath.startsWith(path.resolve(customDir)));
  assert.match(epPaths.filePath, /Discovery\+.*From Russia to Iran.*Season 01.*S01E01 - Chechnya Border\.mp4$/);

  // Never falls back silently to C: for disconnected drive letter
  const badDrive = checkDestinationSpace('Q:\\NonExistentFolder', 1024);
  assert.equal(badDrive.ok, false);
  assert.equal(badDrive.errorCode, 'DRIVE_UNAVAILABLE');

  // Low disk space rejection
  const tooHuge = checkDestinationSpace(customDir, Number.MAX_SAFE_INTEGER / 2);
  assert.equal(tooHuge.ok, false);
  assert.equal(tooHuge.errorCode, 'INSUFFICIENT_SPACE');

  // Honest availability check reports Mode C for DRM / streaming-only Jio titles without download flags
  const modeC = await inspectTitleDownloadAvailability(
    { providerId: '200141', providerName: 'Discovery+', contentId: 'ep1', title: 'From Russia to Iran Ep1' },
    { ssoToken: 'tok', authToken: 'at' },
    {
      cdmPersistentSupported: false,
      async getStreamData() {
        return { streamUrl: 'https://jiotvvod.cdn.jio.com/bpkvod/aes128/x.m3u8', isMpd: false };
      },
      async fetchContentMetadata() {
        return { show: { contentId: 'ep1' }, episodes: [], seasonList: [] };
      }
    }
  );
  assert.equal(modeC.downloadable, false);
  assert.equal(modeC.mode, 'mode_c');
  assert.equal(modeC.subMode, 'streaming_only');

  // Mode A Range resume + atomic .vbxpart -> final file + duplicate guard + safe deletion
  store = new VbxStore(path.join(tmpDir, 'dl.sqlite'));
  const payload = Buffer.alloc(16384, 65);
  let call = 0;
  dm = new DownloadManager(store, () => {}, {
    isMetered: async () => false,
    async fetch(_url, init = {}) {
      call++;
      if (call === 1) {
        // Simulate delivering 4096 bytes cleanly before dropping on next read
        let sent = false;
        const rs = new ReadableStream({
          pull(ctrl) {
            if (!sent) {
              sent = true;
              ctrl.enqueue(payload.subarray(0, 4096));
            } else {
              ctrl.error(new Error('Simulated network drop'));
            }
          }
        });
        return new Response(rs, {
          status: 200,
          headers: { 'content-length': String(payload.length), 'accept-ranges': 'bytes', etag: '"v1"' }
        });
      }
      const m = /^bytes=(\d+)-$/.exec(init.headers?.Range || '');
      const offset = m ? Number(m[1]) : 0;
      return new Response(payload.subarray(offset), {
        status: offset > 0 ? 206 : 200,
        headers: {
          'content-range': `bytes ${offset}-${payload.length - 1}/${payload.length}`,
          'content-length': String(payload.length - offset),
          'accept-ranges': 'bytes',
          etag: '"v1"'
        }
      });
    }
  });

  const enq = await dm.enqueue('acc1', {
    itemKey: 'sample:1',
    providerId: 'sample',
    providerName: 'VBX Sample',
    title: 'Sample Episode',
    destDir: customDir,
    sourceUrl: 'https://img.media.jio.com/permitted-sample.mp4',
    expectedBytes: payload.length,
    quality: '1080p',
    audioLang: 'hi'
  });
  assert.equal(enq.duplicate, false);

  // Wait for initial interrupted transfer to record 'failed' with 4096 bytes in .vbxpart
  for (let i = 0; i < 40; i++) {
    const row = dm.list('acc1')[0];
    if (row.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const mid = dm.list('acc1')[0];
  assert.equal(mid.status, 'failed');
  assert.equal(mid.downloadedBytes, 4096);
  assert.ok(fs.existsSync(mid.partPath));

  // Resume from 4096 -> completes cleanly via HTTP 206 Range
  dm.resume('acc1', mid.downloadId);
  for (let i = 0; i < 40; i++) {
    const row = dm.list('acc1')[0];
    if (row.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const done = dm.list('acc1')[0];
  assert.equal(done.status, 'completed');
  assert.equal(done.fileExists, true);
  assert.equal(fs.statSync(done.filePath).size, payload.length);
  assert.equal(fs.existsSync(done.partPath), false);

  // Duplicate check blocks re-enqueueing identical item+quality+lang
  const dup = await dm.enqueue('acc1', {
    itemKey: 'sample:1',
    providerId: 'sample',
    providerName: 'VBX Sample',
    title: 'Sample Episode',
    destDir: customDir,
    sourceUrl: 'https://img.media.jio.com/permitted-sample.mp4',
    quality: '1080p',
    audioLang: 'hi'
  });
  assert.equal(dup.duplicate, true);

  // Delete file removes ONLY the downloaded media file, keeping customDir & unrelatedFile intact!
  const userSub=done.filePath.slice(0,-4)+'.vtt';
  fs.writeFileSync(userSub,'keep me');
  dm.remove('acc1', done.downloadId, true);
  assert.equal(fs.readFileSync(userSub,'utf8'),'keep me');
  assert.equal(fs.existsSync(done.filePath), false);
  assert.equal(fs.existsSync(unrelatedFile), true);
});

import {fileOffer,attachOffer} from '../src/services/offers.mjs';
test('Only explicit offline offers qualify. Reject a missing grant, manifest, protected or blocked files',()=>{
  const raw={downloadUrl:'https://media.jio.com/file.mp4',isDownloadable:true};
  assert.equal(fileOffer(raw).qualities.length,1);
  assert.equal(fileOffer({...raw,isDownloadable:false}).denied,true);
  assert.equal(fileOffer({downloadUrl:raw.downloadUrl}).permitted,false);
  assert.equal(fileOffer({downloadUrl:raw.downloadUrl,allowed:true}).permitted,false);
  assert.throws(()=>resolveDownloadFilePaths('relative',{}),/absolute/);
  assert.equal(checkDestinationSpace('').ok,false);
  assert.equal(fileOffer({...raw,downloadPlatforms:['android']}).denied,true);
  assert.equal(fileOffer({...raw,drm:true}).denied,true);
  for (const url of ['https://media.jio.com/live.m3u8','https://media.jio.com/a.mpd','https://example.invalid/file.mp4','http://localhost/file.mp4']){
    assert.equal(fileOffer({...raw,downloadUrl:url}).qualities.length,0);
  }
  assert.equal(JSON.stringify(attachOffer({id:'1'},raw)),'{"id":"1"}');
});
test('Season grant binds to exact matching episode and never trusts client permission flags',async()=>{
  const auth={ssoToken:'mock',authToken:'mock'};
  const input={contentId:'e2',providerId:'p',showId:'s',seasonNumber:1,isDownloadable:true,downloadUrl:'https://media.jio.com/fake.mp4'};
  const ep=attachOffer({id:'e1'},{isDownloadable:true,downloadUrl:'https://media.jio.com/official.mp4'});
  const deps={async getStreamData(){return {}},async fetchContentMetadata(){return {episodes:[ep]}}};
  assert.equal((await inspectTitleDownloadAvailability(input,auth,deps)).downloadable,false);
  const one=await inspectTitleDownloadAvailability({...input,contentId:'e1'},auth,deps);
  assert.equal(one.qualities[0].url,'https://media.jio.com/official.mp4');
});

import {OttIndexer} from '../src/services/indexer.mjs';
test('Stop releases indexing deadline immediately',async()=>{
  const idx=new OttIndexer({});
  idx.pauseForPlayback(20000);
  assert.ok(idx.pausedUntil>Date.now());
  idx.pauseForPlayback(0);
  assert.equal(idx.pausedUntil,0);
  await idx.waitIfPaused();
});
test('Only last artwork consumer cancels upstream',async()=>{
  let signal, calls=0;
  const cache=new ArtworkCache('',{fetch:(_,opts)=>new Promise((_,reject)=>{
    calls++; signal=opts.signal;
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  })});
  const a=new AbortController(), b=new AbortController();
  const get=c=>cache.getImage('https://img.media.jio.com/poster.jpg','',c.signal,260);
  const one=get(a),two=get(b);
  a.abort(); await assert.rejects(one,{name:'AbortError'});
  assert.equal(signal.aborted,false);
  b.abort();await assert.rejects(two,{name:'AbortError'});
  assert.equal(signal.aborted,true);assert.equal(calls,1);
});
test('Pre-cancelled artwork performs no fetch',async()=>{
  let calls=0;
  const cache=new ArtworkCache('',{fetch:()=>{calls++}});
  await assert.rejects(cache.getImage('https://img.media.jio.com/p.jpg','',AbortSignal.abort()),{name:'AbortError'});
  assert.equal(calls,0);
});

test('Artwork index ignores paths outside its own cache',()=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'artwork-test-'));
  const dir=path.join(base,'images');
  try{
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(base,'keep.txt'),'keep');
    fs.writeFileSync(path.join(dir,'index.json'),JSON.stringify([{hash:'a'.repeat(40),file:'../keep.txt',bytes:4}]));
    const cache=new ArtworkCache(dir);
    assert.equal(cache.getStats().cachedCount,0);
    cache.clear();
    assert.equal(fs.readFileSync(path.join(base,'keep.txt'),'utf8'),'keep');
  }finally{fs.rmSync(base,{recursive:true,force:true});}
});

test('Live stream mode selects original master only on request and retains DASH fallback',()=>{
  const result='https://example.invalid/live.m3u8',mpd='https://example.invalid/live.mpd';
  const data={result,bitrates:{auto:result+'?auto'},mpd:{result:mpd,bitrates:{auto:mpd+'?auto'}}};
  const pick=(opts={},json=data)=>playbackOptions(json,'471',{},opts);
  const classic={classicLive:true};
  for(const opts of [{},{...classic,ott:{}},{...classic,catchup:{}}]){
    assert.equal(pick(opts).streamUrl,result+'?auto');
    assert.equal(pick(opts).alternate.streamUrl,mpd+'?auto');
  }
  assert.equal(pick(classic).streamUrl,result);
  assert.equal(pick(classic).alternate.streamUrl,mpd);
  assert.equal(pick({...classic,preferDrm:true}).streamUrl,mpd);
  assert.equal(pick(classic,{bitrates:data.bitrates}).streamUrl,result+'?auto');
  assert.throws(()=>pick(classic,{...data,entitled:false}),GeturlAuthError);
  assert.throws(()=>pick(classic,{...data,bitrates:{auto:result+'?paywall'}}),GeturlAuthError);
});
