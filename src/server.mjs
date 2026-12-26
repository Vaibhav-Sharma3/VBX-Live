import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { isPermittedJioHost } from './config/constants.mjs';
import { redactSecrets, closeHttpAgents } from './core/http.mjs';
import { sendOtp, verifyOtp, refreshTokens, serverLogout } from './services/auth.mjs';
import { detectSubscriptionsAndProviders, normalizeSubscriptionsSnapshot } from './services/plans.mjs';
import { getChannels } from './services/channels.mjs';
import { getNativeEpg } from './services/epg.mjs';
import { crawlCompleteProviderCatalog, fetchContentMetadata, fetchProviderFilters } from './services/ott.mjs';
import { getStreamData, GeturlAuthError } from './services/stream.mjs';
import { extractHdneaToken, extractTokenExpiryEpochSec } from './services/expiry.mjs';
import { rewriteManifest } from './services/manifest.mjs';
import { universalSearch } from './services/search.mjs';
import { OttIndexer } from './services/indexer.mjs';
import { ArtworkCache } from './services/artwork.mjs';
import {
  DownloadManager,
  inspectTitleDownloadAvailability,
  checkDestinationSpace,
  pickWindowsFolder,
  openDownloadFolder
} from './services/downloads.mjs';

const randomHex = () => randomBytes(24).toString('hex');

function problem(status, message) {
  throw Object.assign(new Error(message), { publicStatus: status });
}

export function permitted(raw) {
  return isPermittedJioHost(raw);
}

function secureMediaUrl(raw, allowedHosts = null) {
  const url = String(raw || '').trim().replace(/^http:\/\//i, 'https://');
  let u;
  try {
    u = new URL(url);
  } catch {
    problem(403, 'Invalid media address.');
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) {
    problem(403, 'Only clean HTTPS media addresses are permitted.');
  }
  if (isPermittedJioHost(url)) return url;
  if (allowedHosts && (allowedHosts.has(u.hostname) || u.hostname.endsWith('.akamaized.net') || u.hostname.endsWith('.cloudfront.net'))) {
    return url;
  }
  problem(403, 'This stream is not available from an approved Jio or partner host.');
}

function denied(err) {
  problem(
    403,
    err.reason === 'PLAN'
      ? 'Your current Jio plan does not include access to this title. [PLAN]'
      : 'Jio declined playback on this device or account. [CHANNEL-403]'
  );
}

async function readBytes(stream, limit) {
  let total = 0;
  const parts = [];
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > limit) problem(413, 'Request or response exceeded size limit.');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

const MIME_TYPES = {
  png: 'image/png',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  m3u8: 'application/vnd.apple.mpegurl',
  ts: 'video/mp2t',
  mp4: 'video/mp4',
  vtt: 'text/vtt; charset=utf-8',
  webm: 'video/webm'
};

const DEFAULT_SERVICES = {
  sendOtp,
  verifyOtp,
  refreshTokens,
  serverLogout,
  detectSubscriptionsAndProviders,
  getChannels,
  getNativeEpg,
  crawlCompleteProviderCatalog,
  fetchContentMetadata,
  fetchProviderFilters,
  getStreamData,
  fetch
};

export async function startPlayer(assets, appServices = {}, closeApp = () => {}) {
  const api = { ...DEFAULT_SERVICES, ...appServices };
  const store = api.store || null;
  const sessions = api.sessions || null;

  let user = null;
  let challenge = null;
  let active = null;
  let epoch = 0;
  let tuneController;
  function cancelTune() { tuneController?.abort(); tuneController = null; }
  let expires = 0;
  let opening = randomHex();
  let pending = false;
  let channels = new Map();
  let subsSnapshot = null;
  let channelsRefreshPromise = null;
  let subsRefreshPromise = null;
  let authVersion = 0;
  let remember = false;
  let renewal = null;
  let sessionWarning = '';
  let lastSend = 0;
  let attempts = 0;
  let alive = Date.now();
  let openTabs = 0;
  const visits = [];
  const sseClients = new Set();
  const recentDiagnostics = [];

  function pushDiag(code, msg) {
    recentDiagnostics.unshift({
      at: new Date().toISOString(),
      code,
      message: redactSecrets(msg)
    });
    if (recentDiagnostics.length > 40) recentDiagnostics.length = 40;
  }

  function broadcast(event, payload) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const nowFn = typeof api.now === 'function' ? api.now : Date.now;
  const idleCheckMs = Number(api.idleCheckMs || 1300);
  const artworkCache = new ArtworkCache(api.artworkCacheDir || '', { fetch: api.fetch });
  const indexer = store
    ? new OttIndexer(store, broadcast, { crawlProvider: api.crawlCompleteProviderCatalog })
    : null;
  // Per-session only. Renderer input is never a file URL or an authorization.
  const grants=new Map();
  const cacheGrant=(it,check)=>{
    const ticket=randomHex();
    const now=Date.now();
    for(const [id,g] of grants) if(g.expires<=now) grants.delete(id);
    while(grants.size>=1500) grants.delete(grants.keys().next().value);
    grants.set(ticket,{it,check,expires:now+10*60*1000,account:accountId()});
    return ticket;
  };
  function compactItem(raw) {
    const it={};
    for(const field of ['key','id','title','providerId','providerName','seriesName','showId','contentId','channelId','streamType','subCategoryId','seasonNumber','episodeNumber','durationSec']) {
      if(raw?.[field]!=null) it[field]=String(raw[field]).slice(0,400);
    }
    it.key=it.key||it.id||it.contentId;
    return it;
  }
  function checkOffer(it,metaCache) {
    return inspectTitleDownloadAvailability(it,user,{getStreamData:api.getStreamData,fetchContentMetadata:api.fetchContentMetadata,metaCache});
  }
  async function resolveOffline(account,rec) {
    if(!user||accountId()!==account) throw Error('Sign in to resume this download.');
    const version=authVersion;
    const {ticket,it}=rec.sourceMeta.lookup;
    const saved=grants.get(ticket);
    let check;
    if(saved && saved.account===account && saved.expires>Date.now() && saved.it.key===it.key) check=saved.check;
    else {
      await ensureFreshSession();
      check=await checkOffer(it,new Map());
    }
    grants.delete(ticket);
    const q=check.qualities?.find(q=>q.id===rec.quality && q.ext===rec.sourceMeta.ext);
    if(version!==authVersion || !check.downloadable || !q) throw Error('Download permission or file changed. Check this episode again.');
    return q.url;
  }

  const downloads = store
    ? new DownloadManager(store, broadcast, { fetch: api.fetch, isMetered: api.isMetered, resolveOffline })
    : null;

  if (sessions) {
    try {
      user = sessions.load();
      remember = Boolean(user);
    } catch {
      sessionWarning = 'Windows could not restore your saved login. Please sign in again.';
    }
  }

  const accountId = () => user?.crmid || user?.uniqueId || user?.userId || 'default';
  const secret = randomHex();
  const cookie = `vbx_${randomHex().slice(0, 12)}=${secret}`;
  let origin = '';

  let chromeRequest=null,viewer=null;
  const viewerName='vbx_view_'+randomHex().slice(0,12);
  function resetMemory() {
    chromeRequest=null; viewer=null;
    indexer?.cancel();
    grants.clear();
    downloads?.shutdown();
    user = null;
    challenge = null;
    channels.clear();
    subsSnapshot = null;
    active = null;
    attempts = 0;
    cancelTune(); epoch++;
    authVersion++;
    remember = false;
    renewal = null;
  }

  function persist() {
    if (!sessions) return;
    sessionWarning = '';
    try {
      if (remember && user) sessions.save(user);
      else sessions.clear();
    } catch {
      sessionWarning = remember
        ? 'Windows could not save this login. You may need an OTP next time.'
        : 'Windows could not clear the earlier login.';
    }
  }

  async function signOut() {
    const prev = user;
    try {
      sessions?.clear();
    } catch {
      problem(503, 'Windows could not remove the saved login. Please try again.');
    }
    sessionWarning = '';
    resetMemory();
    if (prev) api.serverLogout?.(prev).catch(() => {});
  }

  function expireSession() {
    try {
      sessions?.clear();
    } catch {}
    resetMemory();
    problem(401, 'Your Jio session expired. Please sign in again.');
  }

  async function renew(previous, force = false) {
    if (user !== previous) return;
    if (!renewal) {
      const generation = authVersion;
      const op = Promise.resolve()
        .then(() => api.refreshTokens(previous, force))
        .then((next) => {
          if (generation !== authVersion || user !== previous) problem(409, 'Login changed.');
          if (!next?.ssoToken) throw new Error('Empty refresh response');
          user = next;
          if (remember) persist();
        })
        .catch((err) => {
          if (generation !== authVersion || user !== previous) problem(409, 'Login changed.');
          if (err.expired === true) expireSession();
          pushDiag('AUTH-REFRESH', err.message);
          problem(503, 'Could not renew your Jio session. Check your internet connection and retry.');
        })
        .finally(() => {
          if (renewal === op) renewal = null;
        });
      renewal = op;
    }
    return renewal;
  }

  const credentials = () => {
    if (!user) problem(401, 'Sign in with your Jio mobile number to continue.');
    return user;
  };

  const checkChoice = (rev) => {
    if (rev !== epoch || !user) problem(409, 'Playback changed.');
  };

  async function login(op, form) {
    if (pending || user) problem(409, 'Sign-in already in progress or completed.');
    const now = Date.now();
    while (visits.length && visits[0] < now - 60_000) visits.shift();
    if (visits.length >= 8) problem(429, 'Too many sign-in attempts. Wait a minute and retry.');
    if (op === 'send' && !/^[6-9]\d{9}$/.test(String(form.mobile))) {
      problem(400, 'Enter a valid 10-digit Indian Jio mobile number.');
    }
    if (op === 'send' && now - lastSend < 30_000) {
      problem(429, 'Please wait 30 seconds before requesting another OTP.');
    }
    if (op === 'verify' && (!challenge || now > expires || attempts >= 5)) {
      problem(400, 'OTP expired or too many attempts. Request a new OTP.');
    }
    if (op === 'verify' && !/^\d{4,8}$/.test(String(form.otp))) {
      problem(400, 'Enter the numeric OTP sent to your mobile number.');
    }

    const version = authVersion;
    pending = true;
    visits.push(now);
    try {
      if (op === 'send') {
        lastSend = now;
        challenge = null;
        await api.sendOtp(String(form.mobile));
        if (authVersion === version) {
          challenge = String(form.mobile);
          expires = Date.now() + 300_000;
          attempts = 0;
        }
      } else {
        attempts++;
        const account = await api.verifyOtp(challenge, String(form.otp));
        if (!account?.ssoToken || authVersion !== version) throw new Error('Invalid verification response');
        user = account;
        challenge = null;
        authVersion++;
        remember = Boolean(sessions) && form.remember !== false;
        persist();
      }
    } catch (e) {
      const offline = /ENOTFOUND|ETIMEDOUT|ECONN|timed out|fetch failed|EAI_AGAIN|certificate/i.test(String(e));
      pushDiag(op === 'send' ? 'OTP-SEND' : 'OTP-VERIFY', e.message);
      problem(
        offline ? 503 : 400,
        offline
          ? 'Could not reach Jio servers. Check your internet connection and retry.'
          : op === 'send'
            ? 'Could not send OTP. Verify your Jio number and try again.'
            : 'Invalid or expired OTP. Please check the code or request a new one.'
      );
    } finally {
      pending = false;
    }
    return op === 'verify' && sessionWarning ? { ok: true, warning: sessionWarning } : { ok: true };
  }

  function setSource(choice, item) {
    choice.data = item;
    choice.exp = extractTokenExpiryEpochSec(extractHdneaToken(item.streamUrl)) * 1000 || Date.now() + 120_000;
    choice.opts.preferDrm = Boolean(item.isMpd);
    choice.failure = null;
    choice.terminal = false;
    choice.allowedHosts = new Set();
    for (const u of [item.streamUrl, item.licenseUrl]) {
      try {
        if (u) choice.allowedHosts.add(new URL(u).hostname);
      } catch {}
    }
  }

  function playbackInfo(choice) {
    const prefix = `/stream/${choice.tag}/`;
    return {
      src: prefix + (choice.data.isMpd ? 'index.mpd' : 'index.m3u8'),
      drm: Boolean(choice.data.isMpd && choice.data.licenseUrl),
      dash: Boolean(choice.data.isMpd),
      license: prefix + 'license',
      tag: choice.tag,
      alternate: Boolean(choice.other && !choice.terminal)
    };
  }

  async function resolve(choice) {
    const account = credentials();
    let data;
    try {
      data = await api.getStreamData(choice.id, account, choice.opts);
    } catch (e) {
      checkChoice(choice.rev);
      if (e instanceof GeturlAuthError && e.status !== 403) {
        await renew(account, true);
        checkChoice(choice.rev);
        try {
          data = await api.getStreamData(choice.id, user, choice.opts);
        } catch (retry) {
          checkChoice(choice.rev);
          if (retry instanceof GeturlAuthError && [401, 419].includes(retry.status)) expireSession();
          if (retry.status === 403) denied(retry);
          throw retry;
        }
      } else if (e.status === 403) {
        denied(e);
      } else {
        throw e;
      }
    }
    checkChoice(choice.rev);
    if (data?.externalDeepLink && data.deepLinkUrl) {
      choice.externalDeepLink = true;
      choice.deepLinkUrl = data.deepLinkUrl;
      return data;
    }
    if (!data?.streamUrl || /paywall/i.test(data.streamUrl)) {
      problem(403, 'This title is not included in your active Jio plan. [PLAN]');
    }
    const usable = [];
    for (const item of [data, data.alternate]) {
      if (!item?.streamUrl || /paywall/i.test(item.streamUrl)) continue;
      try {
        const hosts = new Set();
        try { hosts.add(new URL(item.streamUrl).hostname); } catch {}
        try { if (item.licenseUrl) hosts.add(new URL(item.licenseUrl).hostname); } catch {}
        usable.push({
          ...item,
          alternate: undefined,
          streamUrl: secureMediaUrl(item.streamUrl, hosts),
          licenseUrl: item.licenseUrl ? secureMediaUrl(item.licenseUrl, hosts) : ''
        });
      } catch (e) {
        if (e.publicStatus !== 403) throw e;
      }
    }
    if (!usable.length) problem(403, 'No supported Jio stream host returned. [HOST]');
    const selected = choice.data ? usable.find((v) => v.isMpd === choice.data.isMpd) : usable[0];
    if (!selected) problem(409, 'Stream format changed. Reopen this title. [FORMAT-CHANGED]');
    choice.other = choice.switched ? null : usable.find((v) => v.isMpd !== selected.isMpd);
    setSource(choice, selected);
    return selected;
  }

  function switchSource(choice) {
    checkChoice(choice.rev);
    if (choice !== active || !choice.other || choice.terminal) {
      problem(409, 'No alternate stream format is available. [NO-ALT]');
    }
    const alt = {
      id: choice.id,
      rev: ++epoch,
      opts: { ...choice.opts },
      tag: randomHex(),
      links: new Map(),
      paths: new Map(),
      keyCache: new Map(),
      keyPending: new Map(),
      switched: true
    };
    setSource(alt, choice.other);
    active = alt;
    return alt;
  }

  function recordFailure(choice, phase, code, stop = false) {
    if (choice.terminal) return;
    choice.failure = `${phase}-${code}`;
    if (stop) {
      choice.terminal = true;
      choice.other = null;
    }
    pushDiag(choice.failure, `Playback failure in ${phase}`);
  }

  async function access(choice, raw, req, license) {
    if (Date.now() > choice.exp - 12_000) {
      choice.refresh ??= resolve(choice).finally(() => {
        choice.refresh = null;
      });
      await choice.refresh;
    }
    checkChoice(choice.rev);
    let url = license ? choice.data.licenseUrl : raw || choice.data.streamUrl;
    url = secureMediaUrl(url, choice.allowedHosts);
    const manifest = !license && (raw === null || /\.(m3u8|mpd)(\?|$)/i.test(url));
    const key =
      !license &&
      !manifest &&
      (/\.pkey(\?|$)|aes128\.key|key-delivery/i.test(url) ||
        new URL(url).hostname === 'tv.media.jio.com' ||
        new URL(url).hostname === 'jiotvapi.media.jio.com');
    const phase = license ? 'LICENSE' : manifest ? 'MANIFEST' : key ? 'KEY' : 'SEGMENT';
    const headers = { ...(key || license ? choice.data.licenseHeaders : choice.data.streamHeaders) };
    const signed = choice.cookieHdnea || extractHdneaToken(choice.data.streamUrl);
    if (signed && !key && !license) headers.Cookie = '__hdnea__=' + signed;
    if (!license && !manifest && /^bytes=\d+-\d*$/.test(req.headers.range || '')) {
      headers.Range = req.headers.range;
    }
    const init = {
      headers,
      method: license ? 'POST' : 'GET',
      redirect: 'manual',
      signal: AbortSignal.any([choice.opts.signal, AbortSignal.timeout(license ? 25_000 : manifest ? 12_000 : 45_000)].filter(Boolean))
    };
    if (license) init.body = await readBytes(req, 131_072);

    for (let i = 0; i < 4; i++) {
      checkChoice(choice.rev);
      url = secureMediaUrl(url, choice.allowedHosts);
      let result;
      try {
        result = await api.fetch(url, init);
      } catch (err) {
        recordFailure(choice, phase, err.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', license || key);
        problem(502, `Unable to reach Jio media servers. [${choice.failure}]`);
      }
      if ([301, 302, 303, 307, 308].includes(result.status) && result.headers.get('location')) {
        await result.body?.cancel();
        const next = secureMediaUrl(new URL(result.headers.get('location'), url).href, choice.allowedHosts);
        if (license && new URL(next).origin !== new URL(url).origin) {
          problem(403, 'Unexpected license redirect. [LICENSE-REDIRECT]');
        }
        choice.allowedHosts?.add(new URL(next).hostname);
        url = next;
        continue;
      }
      if (!result.ok) {
        await result.body?.cancel();
        const deniedStatus = [401, 402, 403, 451].includes(result.status);
        recordFailure(choice, phase, result.status, deniedStatus || license || result.status === 429 || (key && result.status !== 404));
        problem(
          deniedStatus ? 403 : result.status === 404 ? 404 : 502,
          `${deniedStatus ? 'Jio declined this stream request.' : 'Jio could not deliver this stream.'} [${choice.failure}]`
        );
      }
      const setCookie = result.headers.get('set-cookie') || '';
      const cookieMatch = /__hdnea__=([^;\s]+)/i.exec(setCookie);
      if (cookieMatch) choice.cookieHdnea = cookieMatch[1];
      return { result, url, manifest };
    }
    problem(502, 'The provider redirected too many times.');
  }

  async function master(choice) {
    const { result, url } = await access(choice, null, { headers: {} }, false);
    const body = (await readBytes(result.body, 5_500_000)).toString('utf8').trimStart();
    checkChoice(choice.rev);
    const valid = choice.data.isMpd ? /<MPD(?:\s|>)/i.test(body.slice(0, 8192)) : body.startsWith('#EXTM3U');
    if (!valid) {
      const refused = /paywall|no eligible plan|access denied|not entitled/i.test(body.slice(0, 4096));
      recordFailure(choice, 'MANIFEST', refused ? 'REFUSED' : 'FORMAT', refused);
      problem(refused ? 403 : 502, refused ? 'Title access refused. [MANIFEST-REFUSED]' : 'Invalid stream playlist. [MANIFEST-FORMAT]');
    }
    if (!choice.data.isMpd) {
      // Pre-warm AES-128 session key; if upstream returns 404 and a DASH alternate exists, switch immediately!
      const skMatch = /#EXT-X-SESSION-KEY:[^\n]*URI="([^"]+)"/i.exec(body);
      if (skMatch) {
        let skUrl = '';
        try {
          skUrl = secureMediaUrl(new URL(skMatch[1], url).href, choice.allowedHosts);
        } catch {}
        if (skUrl && !choice.keyCache?.has(skUrl) && !choice.keyPending?.has(skUrl)) {
          const kProm = (async () => {
            try {
              const { result: kr } = await access(choice, skUrl, { headers: {} }, false);
              if (kr.ok) {
                const kBuf = await readBytes(kr.body, 4096);
                choice.keyCache?.set(skUrl, kBuf);
                return kBuf;
              }
              await kr.body?.cancel();
            } catch (keyErr) {
              if (!choice.opts?.ott && choice.other && !choice.terminal) throw keyErr;
            } finally {
              choice.keyPending?.delete(skUrl);
            }
            return null;
          })();
          choice.keyPending?.set(skUrl, kProm);
          // For live channels with a DASH fallback, validate AES session key before returning so broken HLS flips seamlessly;
          // for OTT VOD, pre-warm in parallel so /api/tune returns immediately once the master manifest arrives.
          if (!choice.opts?.ott && choice.other && !choice.terminal) {
            await kProm;
          } else {
            kProm.catch(() => {});
          }
        }
      }
    }
    return {
      result: new Response(body, {
        headers: { 'content-type': choice.data.isMpd ? 'application/dash+xml' : 'application/vnd.apple.mpegurl' }
      }),
      url,
      manifest: true
    };
  }

  async function prepare(choice) {
    try {
      choice.first = await master(choice);
    } catch (error) {
      checkChoice(choice.rev);
      if (choice.terminal || error.publicStatus === 403 || !choice.other) {
        if (error.publicStatus) throw error;
        problem(502, `Could not load the stream. [${choice.failure || 'MANIFEST-NETWORK'}]`);
      }
      return prepare(switchSource(choice));
    }
    checkChoice(choice.rev);
    return playbackInfo(choice);
  }

  async function tune(input) {
    const account = credentials();
    const acctIdNow = account?.crmid || account?.uniqueId || account?.userId || 'default';
    indexer?.pauseForPlayback(20_000);
    cancelTune();
    tuneController = new AbortController();
    const rev = ++epoch;
    active = null;
    const opts = {signal:tuneController.signal, classicLive: input.classicLive === true && !input.ott && !input.start};
    let targetId = String(input.id || '');

    if (input.ott) {
      opts.ott = {
        streamType: String(input.ott.streamType || 'provider'),
        providerId: String(input.ott.providerId || ''),
        contentId: String(input.ott.contentId || ''),
        subCategoryId: String(input.ott.subCategoryId || '')
      };
      targetId = String(input.ott.channelId || input.ott.contentId || targetId);
    } else {
      const ch = channels.get(targetId);
      if (!ch) problem(404, 'Choose a listed channel.');
      if (input.start) {
        const epg = await api.getNativeEpg(targetId, { fullCatchup: true });
        checkChoice(rev);
        const item = epg.find((p) => p.startMs === input.start && p.startMs < Date.now() && p.catchup && p.srno);
        if (!item) problem(403, 'Replay is unavailable for this programme.');
        opts.catchup = {
          srno: item.srno,
          programId: item.showId || item.srno,
          beginMs: item.startMs,
          endMs: item.stopMs,
          showtime: item.showtime || ''
        };
      }
    }

    const choice = { id: targetId, rev, opts, tag: randomHex(), paths: new Map(), links: new Map(), keyCache: new Map(), keyPending: new Map() };
    const resolved = await resolve(choice);
    checkChoice(rev);
    if (resolved?.externalDeepLink) {
      indexer?.pauseForPlayback(0);
      downloads?.onPlaybackActivity(acctIdNow, false, false);
      return { externalDeepLink: true, deepLinkUrl: resolved.deepLinkUrl };
    }
    active = choice;
    if (choice.other) return prepare(choice);
    // Start the selected manifest while the renderer attaches its media engine.
    // Never speculate on unselected channels, episodes or segments.
    choice.pendingMaster = master(choice).then(first=>({first,at:Date.now()}),()=>null);
    return playbackInfo(choice);
  }

  function routeFor(choice, raw) {
    const clean = secureMediaUrl(raw, choice.allowedHosts);
    if (choice.links.has(clean)) return choice.links.get(clean);
    const id = randomHex().slice(0, 24) + (/\.(m3u8|mpd)(\?|$)/i.test(clean) ? '.m3u8' : '');
    const route = `/stream/${choice.tag}/${id}`;
    choice.paths.set(id, clean);
    choice.links.set(clean, route);
    if (choice.paths.size > 8000) {
      const oldest = choice.paths.keys().next().value;
      choice.links.delete(choice.paths.get(oldest));
      choice.paths.delete(oldest);
    }
    return route;
  }

  async function media(req, res, loc) {
    credentials();
    const choice = active;
    const [, , tag, file] = loc.pathname.split('/');
    if (!choice || !tag || choice.tag !== tag) problem(410, 'Playback session expired. Reopen this title.');
    const license = file === 'license';
    if (license ? req.method !== 'POST' : !['GET', 'HEAD'].includes(req.method)) problem(405, 'Unsupported player method.');

    let raw = null;
    if (!license && !['index.m3u8', 'index.mpd'].includes(file)) {
      if (choice.data.isMpd && file === 'part') {
        raw = secureMediaUrl(loc.searchParams.get('path'), choice.allowedHosts);
        const seg = new URL(raw);
        if (!choice.dashRoots?.some((b) => seg.origin === b.origin) || /\.\./.test(seg.pathname)) {
          problem(403, 'Invalid video segment.');
        }
      } else {
        raw = choice.paths.get(file);
        if (!raw) problem(404, 'Video segment expired.');
      }
    }

    const startup = !license && raw === null;
    if (startup && req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': choice.data.isMpd ? 'application/dash+xml' : 'application/vnd.apple.mpegurl' });
      return res.end();
    }

    let cached = startup ? choice.first : null;
    if (startup && choice.pendingMaster) {
      const pending=choice.pendingMaster;
      choice.pendingMaster=null;
      const ready=await pending;
      checkChoice(choice.rev);
      if(ready && Date.now()-ready.at<3000) cached=ready.first;
    }
    if (cached) choice.first = null;
    if (!license && !startup && choice.keyCache?.has(raw)) {
      const kBuf = choice.keyCache.get(raw);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': kBuf.length });
      return res.end(kBuf);
    }
    if (!license && !startup && choice.keyPending?.has(raw)) {
      const kBuf = await choice.keyPending.get(raw);
      checkChoice(choice.rev);
      if (kBuf) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': kBuf.length });
        return res.end(kBuf);
      }
    }
    const { result, url, manifest } = cached || (await access(choice, raw, req, license));
    checkChoice(choice.rev);

    const isAesKey = !license && !manifest && (/\.pkey(\?|$)|aes128\.key|key-delivery/i.test(url) || new URL(url).hostname === 'jiotvapi.media.jio.com' || new URL(url).hostname === 'tv.media.jio.com');
    if (isAesKey && result.ok) {
      const kBuf = await readBytes(result.body, 4096);
      choice.keyCache?.set(raw, kBuf);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': kBuf.length });
      return res.end(kBuf);
    }

    const type = result.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    if (!license && (manifest || /mpegurl|dash\+xml/i.test(type))) {
      const body = (await readBytes(result.body, 5_500_000)).toString('utf8').trimStart();
      if (!/^\s*(#EXTM3U|<\?xml|<MPD\b)/i.test(body)) problem(502, 'Invalid playback response.');
      let rewritten = rewriteManifest(body, type, url, '__LOCAL_MEDIA__');
      if (!rewritten) problem(502, 'The stream cannot be parsed.');
      if (choice.data.isMpd) {
        choice.dashRoots = [new URL('.', url)];
        rewritten = rewritten.replace(/<Location\b[^>]*>[\s\S]*?<\/Location>/gi, '');
        const split = rewritten.search(/<Period\b/i);
        rewritten = rewritten.replace(/<BaseURL\b([^>]*)>([^<]+)<\/BaseURL>/gi, (whole, attrs, v, index) => {
          const ref = v.trim().replaceAll('&amp;', '&');
          if (index >= split && split >= 0 && !/^(?:https?:)?\/\//i.test(ref)) return whole;
          const link = new URL(secureMediaUrl(new URL(ref, url).href, choice.allowedHosts));
          choice.dashRoots.push(new URL('.', link));
          link.search = '';
          return '<BaseURL' + attrs + '>' + link.href.replaceAll('&', '&amp;') + '</BaseURL>';
        });
      } else {
        rewritten = rewritten.replace(/__LOCAL_MEDIA__([^"\s,]+)/g, (_, enc) => routeFor(choice, decodeURIComponent(enc)));
      }
      res.writeHead(200, { 'Content-Type': choice.data.isMpd ? 'application/dash+xml' : 'application/vnd.apple.mpegurl' });
      return res.end(rewritten);
    }

    const safeType = /^(?:audio|video)\/[a-z0-9.+-]+$/i.test(type) ? type : 'application/octet-stream';
    res.writeHead(result.status, {
      'Content-Type': safeType,
      ...(result.headers.get('content-range') ? { 'Content-Range': result.headers.get('content-range') } : {})
    });
    if (result.body) {
      const nodeStream = Readable.fromWeb(result.body);
      nodeStream.on('error', () => {});
      try {
        await pipeline(nodeStream, res);
      } catch {
        if (!res.destroyed) res.destroy();
      }
    } else {
      res.end();
    }
  }

  const json = (res, data, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };

  async function ensureFreshSession() {
    const acc = credentials();
    try {
      await renew(acc, false);
    } catch {
      // Keep running with existing session unless explicitly expired
    }
    return credentials();
  }

  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.jio.com https://jiotvimages.cdn.jio.com https://img.media.jio.com; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      );

      if ('http://' + req.headers.host !== origin || !req.url.startsWith('/') || req.url.startsWith('//') || (req.headers.origin && req.headers.origin !== origin)) {
        problem(403, 'Local window only.');
      }
      const loc = new URL(req.url, origin);
      const p = loc.pathname;
      const post = req.method === 'POST';
      if (loc.origin !== origin || (post && req.headers.origin !== origin)) {
        problem(403, 'Local window only.');
      }

      if (p === '/open' && post) {
        const key = (await readBytes(req, 128)).toString('utf8');
        if (!opening || key !== opening) problem(403, 'Open VBX Live again.');
        opening = null;
        alive = Date.now();
        res.setHeader('Set-Cookie', `${cookie}; HttpOnly; SameSite=Strict; Path=/`);
        return json(res, { ok: true });
      }

      const publicPrefixes = ['/', '/index.html', '/app.js', '/player.js', '/style.css', '/vbx.png', '/licences.txt', '/sample-offline.mp4', '/sample-offline.vtt'];
      const isPublic = publicPrefixes.includes(p) || p.endsWith('.ttf') || p.endsWith('.svg');
      const authorized = (req.headers.cookie || '').split(/;\s*/).includes(cookie);
      if(post && p==='/api/chrome/claim'){
        const request=chromeRequest;
        const body=JSON.parse((await readBytes(req,256)).toString('utf8'));
        if(!request||chromeRequest!==request||!user||request.acctId!==accountId()||body.key!==request.key||Date.now()-request.created>60000)
          problem(410,'Link expired or already used. Create a fresh link in VBX Live.');
        chromeRequest=null;
        const id=randomHex();
        viewer={cookie:viewerName+'='+id,expires:Date.now()+14400000,version:authVersion,item:request.item,tag:null};
        res.setHeader('Set-Cookie',viewer.cookie+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=14400');
        const prefs=store?.getPreferences(request.acctId)||{};
        return json(res,{item:request.item,resumeSec:request.resumeSec,prefs:{quality:prefs.quality,audioLanguage:prefs.audioLanguage,subtitleLanguage:prefs.subtitleLanguage}});
      }
      const guest=(!authorized && viewer && user && viewer.version===authVersion && viewer.expires>Date.now() &&
        (req.headers.cookie||'').split(/;\s*/).includes(viewer.cookie))?viewer:null;
      if(guest && !isPublic){
        if(req.method==='GET' && ['/hls.min.js','/shaka-player.compiled.js'].includes(p)){
          const buf=assets[p.slice(1)];
          if(!buf)problem(404,'Missing player library.');
          res.writeHead(200,{'Content-Type':'application/javascript'});
          return res.end(buf);
        }
        if(guest.tag && p.startsWith('/stream/'+guest.tag+'/'))return await media(req,res,loc);
        if(!post||req.headers['content-type']!=='application/json')problem(403,'Player access only.');
        const body=JSON.parse((await readBytes(req,16384)).toString('utf8'));
        if(viewer!==guest||authVersion!==guest.version)problem(410,'Open again from VBX Live.');
        const it=guest.item;
        if(p==='/api/tune'){
          if(String(body.ott?.contentId)!==String(it.contentId||it.id)||String(body.ott?.providerId)!==it.providerId)problem(403,'Choose this episode in VBX Live.');
          const result=await tune({id:it.contentId||it.id,ott:{...it,contentId:it.contentId||it.id}});
          guest.tag=result.tag;
          return json(res,result);
        }
        if(p==='/api/playback/health')return json(res,{ok:true});
        if(!guest.tag||guest.tag!==active?.tag)problem(409,'Playback has changed. Open again from VBX Live.');
        if(p==='/api/personal/progress'){
          if(body.mediaKey!=='ott:'+it.key)problem(403,'Wrong episode.');
          store?.saveProgress(accountId(),{mediaKey:body.mediaKey,itemType:it.episodeNumber?'episode':'movie',providerId:it.providerId,seriesId:it.showId||'',seasonNum:Number(it.seasonNumber||0),episodeNum:Number(it.episodeNumber||0),title:it.title,subtitle:it.providerName,positionSec:Math.max(0,Number(body.positionSec)||0),durationSec:Number(body.durationSec)||0,completed:body.completed===true,meta:it});
          return json(res,{ok:true});
        }
        if(body.tag!==guest.tag)problem(403,'Player access only.');
        if(p==='/api/playback')return json(res,{failure:active.failure,alternate:Boolean(active.other&&!active.terminal)});
        if(p==='/api/alternate'){
          const result=await prepare(switchSource(active));guest.tag=result.tag;return json(res,result);
        }
        if(p==='/api/stop'){cancelTune(); epoch++;active=null;viewer=null;indexer?.pauseForPlayback(0);downloads?.onPlaybackActivity(accountId(),false,false);return json(res,{ok:true});}
        problem(403,'Player access only.');
      }
      if (!authorized && !isPublic) problem(403, 'Open the app from VBX Live.');

      const assetKey = p === '/' ? 'index.html' : p.slice(1);
      if (req.method === 'GET' && Object.hasOwn(assets, assetKey)) {
        const buf = assets[assetKey];
        const mime = MIME_TYPES[assetKey.split('.').pop()] || 'application/octet-stream';
        if (assetKey === 'sample-offline.mp4' && req.headers.range) {
          const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
          const total = Buffer.byteLength(buf);
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
            if (start < total && start <= end) {
              res.writeHead(206, {
                'Content-Type': mime,
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': String(end - start + 1)
              });
              return res.end(Buffer.from(buf).subarray(start, end + 1));
            }
          }
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          return res.end();
        }
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', String(Buffer.byteLength(buf)));
        if (assetKey === 'sample-offline.mp4') res.setHeader('Accept-Ranges', 'bytes');
        if (['hls.min.js', 'shaka-player.compiled.js', 'vbx.png', 'test.m3u8', 'sample.ts'].includes(assetKey) || assetKey.endsWith('.ttf')) {
          res.setHeader('Cache-Control', 'private, max-age=86400');
        }
        return res.end(buf);
      }

      if (!authorized) problem(403, 'Not signed in.');

      if (req.method === 'GET' && p === '/live') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write('data: connected\n\n');
        sseClients.add(res);
        openTabs++;
        alive = Date.now();
        const ping = setInterval(() => res.write(': active\n\n'), 8000);
        res.once('close', () => {
          clearInterval(ping);
          sseClients.delete(res);
          alive = Date.now();
          openTabs--;
        });
        return;
      }

      if (req.method === 'GET' && p === '/artwork') {
        const rawImg = loc.searchParams.get('u') || '';
        const fallbackImg = loc.searchParams.get('f') || '';
        const w = Math.max(0, Math.min(960, Number(loc.searchParams.get('w') || 320) || 320));
        const ac = new AbortController();
        const onClose = () => ac.abort();
        res.once('close', onClose);
        try {
          const img = await artworkCache.getImage(rawImg, fallbackImg, ac.signal, w);
          res.writeHead(200, {
            'Content-Type': img.contentType,
            'Content-Length': String(img.data.length),
            'Cache-Control': 'private, max-age=86400'
          });
          return res.end(img.data);
        } catch (err) {
          if (err.name === 'AbortError') return;
          const code = err.publicStatus || 404;
          res.writeHead(code);
          return res.end();
        } finally {
          res.off('close', onClose);
        }
      }

      if (req.method === 'GET' && p.startsWith('/offline-media/')) {
        const acc = credentials();
        const dlId = decodeURIComponent(p.slice('/offline-media/'.length));
        const rec = downloads?.list(accountId()).find((d) => d.downloadId === dlId);
        if (!rec) problem(404, 'Offline download not found for this account.');
        if (rec.status === 'expired') problem(403, 'Offline licence expired. Reconnect to renew.');
        if (!rec.filePath || !fs.existsSync(rec.filePath)) {
          problem(404, 'Offline media file is missing or its storage drive is disconnected.');
        }
        const stat = fs.statSync(rec.filePath);
        const totalSize = stat.size;
        const ext = path.extname(rec.filePath).toLowerCase().slice(1);
        const mime =
          ext === 'mp4' ? 'video/mp4'
            : ext === 'mkv' ? 'video/x-matroska'
              : ext === 'webm' ? 'video/webm'
                : ext === 'ts' ? 'video/mp2t'
                  : 'application/octet-stream';
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
          if (!m) {
            res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
            return res.end();
          }
          const start = Number(m[1]);
          const end = m[2] ? Math.min(totalSize - 1, Number(m[2])) : totalSize - 1;
          if (start >= totalSize || start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
            return res.end();
          }
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Content-Type': mime
          });
          fs.createReadStream(rec.filePath, { start, end }).pipe(res);
          return;
        }
        res.writeHead(200, {
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Content-Type': mime
        });
        fs.createReadStream(rec.filePath).pipe(res);
        return;
      }

      if (req.method === 'GET' && p.startsWith('/offline-sub/')) {
        credentials();
        const dlId = decodeURIComponent(p.slice('/offline-sub/'.length));
        const rec = downloads?.list(accountId()).find((d) => d.downloadId === dlId);
        const vttPath = rec?.filePath ? rec.filePath.replace(/\.[^.]+$/, '.vtt') : '';
        if (!vttPath || !fs.existsSync(vttPath)) problem(404, 'Offline subtitles not found.');
        const buf = fs.readFileSync(vttPath);
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Content-Length': String(buf.length) });
        return res.end(buf);
      }

      if (p.startsWith('/stream/')) return await media(req, res, loc);
      if (!post || req.headers['content-type'] !== 'application/json') problem(405, 'Unsupported request.');

      const input = JSON.parse((await readBytes(req, 65_536)).toString('utf8'));

      if (p === '/api/state' || p === '/state') {
        return json(res, {
          signedIn: Boolean(user),
          version: '2.3.1',
          account: user ? { displayName: user.displayName || 'Jio Member', hasSession: true } : null,
          ...(sessionWarning ? { warning: sessionWarning } : {})
        });
      }

      if (p === '/api/network/probe') {
        try {
          const probeRes = await api.fetch('https://jiotvapi.media.jio.com/', {
            method: 'HEAD',
            signal: AbortSignal.timeout(2200)
          });
          await probeRes.body?.cancel?.();
          return json(res, { online: true });
        } catch {
          return json(res, { online: false });
        }
      }
      if (p === '/api/auth/logout' || p === '/logout') {
        await signOut();
        return json(res, { ok: true });
      }
      if (p === '/api/auth/send' || p === '/send') return json(res, await login('send', input));
      if (p === '/api/auth/verify' || p === '/verify') return json(res, await login('verify', input));

      // All endpoints below require an active signed-in session
      const acc = credentials();
      const acctId = accountId();

      if (p === '/api/playback' || p === '/playback' || p === '/api/alternate' || p === '/alternate') {
        const original = active;
        if (!original || original.tag !== input.tag) problem(409, 'Playback session changed.');
        if (p.endsWith('playback')) {
          return json(res, { failure: original.failure, alternate: Boolean(original.other && !original.terminal) });
        }
        const other = switchSource(original);
        return json(res, await prepare(other));
      }

      if(p==='/api/chrome/open'||p==='/api/chrome/link') {
        if(p==='/api/chrome/open'&&!api.openChrome) problem(409,'Google Chrome is required. Reopen VBX Live using Chrome.');
        const item=compactItem(input.item);
        if(!item.providerId || !(item.contentId||item.id)) problem(400,'Select a movie or episode first.');
        if(chromeRequest && Date.now()-chromeRequest.created<1500) problem(429,'Chrome is already opening.');
        const key=randomHex();
        chromeRequest={key,created:Date.now(),acctId,item,resumeSec:Math.max(0,Math.min(86400,Number(input.resumeSec)||0))};
        const link=origin+'/#watch='+key;
        if(p==='/api/chrome/link')return json(res,{link});
        try { await api.openChrome(link); }
        catch {chromeRequest=null;problem(503,'Could not start Google Chrome. Check your installation.');}
        return json(res,{ok:true});
      }
      if (p === '/api/stop' || p === '/stop') {
        if(input.tag && input.tag!==active?.tag)return json(res,{ok:true});
        cancelTune(); epoch++;
        active = null;
        indexer?.pauseForPlayback(0);
        downloads?.onPlaybackActivity(acctId, false, false);
        return json(res, { ok: true });
      }

      if (p === '/api/tune' || p === '/tune') return json(res, await tune(input));

      if (p === '/api/channels' || p === '/catalog') {
        const version = authVersion;
        const refreshChannelsBg = () => {
          if (channelsRefreshPromise) return channelsRefreshPromise;
          channelsRefreshPromise = Promise.resolve()
            .then(() => api.getChannels(true, acc))
            .then((fresh) => {
              if (version === authVersion && Array.isArray(fresh) && fresh.length) {
                channels = new Map(fresh.filter((c) => /^\d{1,7}$/.test(c.id)).map((c) => [c.id, c]));
                store?.saveCachedChannels('all-channels', [...channels.values()]);
              }
            })
            .catch(() => {})
            .finally(() => {
              channelsRefreshPromise = null;
            });
          return channelsRefreshPromise;
        };

        if (input.refresh !== true) {
          if (channels.size > 0) return json(res, [...channels.values()]);
          const cachedCh = store?.getCachedChannels('all-channels', 12 * 60 * 60 * 1000);
          if (cachedCh?.channels?.length) {
            channels = new Map(cachedCh.channels.filter((c) => /^\d{1,7}$/.test(c.id)).map((c) => [c.id, c]));
            if (cachedCh.stale) refreshChannelsBg();
            return json(res, [...channels.values()]);
          }
        }

        const list = await api.getChannels(input.refresh === true, acc);
        if (version !== authVersion) problem(401, 'Please sign in again.');
        if (!list.length) problem(503, 'Jio did not return any channels. Check your connection and retry.');
        channels = new Map(list.filter((c) => /^\d{1,7}$/.test(c.id)).map((c) => [c.id, c]));
        store?.saveCachedChannels('all-channels', [...channels.values()]);
        return json(res, [...channels.values()]);
      }

      if ((p === '/api/guide' || p === '/guide') && channels.has(String(input.id))) {
        return json(res, await api.getNativeEpg(String(input.id), { fullCatchup: Boolean(input.replay) }));
      }

      if (p === '/api/subscriptions') {
        const refreshSubsBg = (forceSubs = false) => {
          if (subsRefreshPromise) return subsRefreshPromise;
          subsRefreshPromise = ensureFreshSession()
            .then(() => api.detectSubscriptionsAndProviders(user, forceSubs))
            .then((snap) => {
              if (snap) {
                subsSnapshot = snap;
                store?.saveCachedSubscriptions(acctId, snap);
              }
            })
            .catch(() => {})
            .finally(() => {
              subsRefreshPromise = null;
            });
          return subsRefreshPromise;
        };

        if (input.refresh !== true) {
          if (!subsSnapshot) {
            const cachedSub = store?.getCachedSubscriptions(acctId, 6 * 60 * 60 * 1000);
            if (cachedSub?.snapshot) {
              subsSnapshot = normalizeSubscriptionsSnapshot(cachedSub.snapshot);
              if (cachedSub.stale) refreshSubsBg(false);
            }
          } else {
            subsSnapshot = normalizeSubscriptionsSnapshot(subsSnapshot);
          }
          if (subsSnapshot) {
            const providersWithCounts = subsSnapshot.entitledProviders.map((prov) => {
              const stats = store ? store.getProviderCatalogCount(acctId, prov.providerId) : { count: 0, updatedAt: 0 };
              return { ...prov, indexedCount: stats.count, lastIndexedAt: stats.updatedAt };
            });
            return json(res, {
              ...subsSnapshot,
              entitledProviders: providersWithCounts,
              indexer: indexer ? indexer.getStatus() : { running: false }
            });
          }
        }

        await ensureFreshSession();
        subsSnapshot = await api.detectSubscriptionsAndProviders(user, input.refresh === true);
        store?.saveCachedSubscriptions(acctId, subsSnapshot);
        const providersWithCounts = subsSnapshot.entitledProviders.map((prov) => {
          const stats = store ? store.getProviderCatalogCount(acctId, prov.providerId) : { count: 0, updatedAt: 0 };
          return { ...prov, indexedCount: stats.count, lastIndexedAt: stats.updatedAt };
        });
        return json(res, {
          ...subsSnapshot,
          entitledProviders: providersWithCounts,
          indexer: indexer ? indexer.getStatus() : { running: false }
        });
      }

      if (p === '/api/ott/sync') {
        await ensureFreshSession();
        if (!subsSnapshot) subsSnapshot = await api.detectSubscriptionsAndProviders(user, false);
        const list = input.includeDirectory
          ? subsSnapshot.directoryProviders.map((d) => ({ providerId: d.providerId, name: d.provider, hasCatalogId: true }))
          : subsSnapshot.entitledProviders;
        // Start async sync and return status immediately unless wait=true
        const promise = indexer ? indexer.syncAll(acctId, user, list, { force: input.refresh === true }) : Promise.resolve({ running: false });
        if (input.wait) return json(res, await promise);
        promise.catch((e) => pushDiag('OTT-SYNC', e.message));
        return json(res, indexer ? indexer.getStatus() : { running: false });
      }

      if (p === '/api/ott/sync-status') {
        return json(res, indexer ? indexer.getStatus() : { running: false });
      }

      if (p === '/api/ott/catalog') {
        await ensureFreshSession();
        const providerId = String(input.providerId || '');
        if (!providerId) problem(400, 'providerId is required.');
        const existing = store ? store.getProviderCatalogCount(acctId, providerId) : { count: 0, updatedAt: 0 };
        let filters = [];
        let crawlStats = null;

        if (input.refresh === true || existing.count === 0) {
          const crawled = await api.crawlCompleteProviderCatalog(user, providerId, {
            providerName: input.providerName || '',
            limit: 30,
            maxPagesPerQuery: 150
          });
          filters = crawled.filters || [];
          crawlStats = { totalUnique: crawled.totalUnique, sliceStats: crawled.sliceStats, errors: crawled.errors };
          if (store) {
            store.saveProviderCache(acctId, providerId, { filters });
            if (crawled.items.length > 0) store.upsertCatalogItems(acctId, providerId, crawled.items);
          }
          if (!store) {
            return json(res, {
              items: crawled.items,
              total: crawled.items.length,
              rawTotal: crawled.items.length,
              hasMore: false,
              filters,
              crawlStats
            });
          }
        } else if (store) {
          const pCache = store.getProviderCache(acctId, providerId, 6 * 60 * 60 * 1000);
          filters = Array.isArray(pCache?.data?.filters) ? pCache.data.filters : [];
          if (!pCache || pCache.stale) {
            Promise.resolve()
              .then(() => api.fetchProviderFilters(user, providerId))
              .then((fRes) => {
                if (fRes?.filters) store.saveProviderCache(acctId, providerId, { filters: fRes.filters });
              })
              .catch(() => {});
          }
        }

        const browseRes = store
          ? store.browseCatalog(acctId, {
              category: 'provider',
              providerId,
              genre: input.genre || '',
              language: input.language || '',
              year: input.year || '',
              mediaKind: input.mediaKind || '',
              query: input.query || '',
              sort: input.sort || 'recent',
              offset: Number(input.offset || 0),
              limit: Number(input.limit || 60),
              includeFacets: input.includeFacets !== false && Number(input.offset || 0) === 0
            })
          : { items: [], total: 0, offset: 0, limit: 60, hasMore: false, facets: null };

        return json(res, {
          ...browseRes,
          rawTotal: existing.count,
          filters,
          crawlStats,
          indexer: indexer?.getStatus() || { running: false }
        });
      }

      if (p === '/api/ott/browse') {
        if (!store) {
          return json(res, { items: [], total: 0, offset: 0, limit: 60, hasMore: false, facets: null, categoryCounts: { movie: 0, series: 0, video: 0, episode: 0 }, indexer: { running: false } });
        }
        const entitledProviderIds =
          input.planOnly && subsSnapshot?.entitledProviders?.length
            ? subsSnapshot.entitledProviders.filter((pr) => pr.hasCatalogId).map((pr) => pr.providerId)
            : null;
        const browseRes = store.browseCatalog(acctId, {
          category: String(input.category || 'all'),
          providerId: String(input.providerId || ''),
          genre: String(input.genre || ''),
          language: String(input.language || ''),
          year: String(input.year || ''),
          mediaKind: String(input.mediaKind || ''),
          query: String(input.query || ''),
          sort: String(input.sort || 'recent'),
          entitledProviderIds,
          offset: Number(input.offset || 0),
          limit: Number(input.limit || 60),
          includeFacets: input.includeFacets !== false && Number(input.offset || 0) === 0
        });
        return json(res, {
          ...browseRes,
          categoryCounts: store.getCategoryCounts(acctId),
          indexer: indexer?.getStatus() || { running: false }
        });
      }

      if (p === '/api/ott/item') {
        const key = String(input.key || '');
        const storedItem = store ? store.getCatalogItem(acctId, key) : null;
        let item = storedItem || input.item || null;
        if (!item) problem(404, 'Title not found in catalogue.');

        const targetShowId = item.showId || item.contentId || item.id;
        let episodes = store
          ? store.getLocalSeriesEpisodes(acctId, item.providerId, item.showId || item.id, item.seriesName || item.title)
          : [];
        let seasonList = [];
        let episodeError = '';

        const reqSeason = input.season !== undefined && input.season !== null ? Number(input.season) : 0;
        const metaEntry = store && !input.refresh ? store.getSeriesMetaWithState(acctId, targetShowId, reqSeason) : null;
        let cachedMeta = metaEntry?.meta || null;
        const canServeStaleImmediately = Boolean(
          cachedMeta &&
            !cachedMeta.notFound &&
            !input.refresh &&
            Array.isArray(cachedMeta.episodes) &&
            cachedMeta.episodes.length > 0
        );
        const shouldFetchRemoteMeta =
          Boolean(targetShowId) &&
          Boolean(user?.authToken) &&
          (input.refresh === true || !cachedMeta || (metaEntry?.stale && !canServeStaleImmediately));

        if (metaEntry?.stale && canServeStaleImmediately && Boolean(targetShowId) && Boolean(user?.authToken)) {
          // Serve cached episode list immediately (<15 ms) and refresh stale metadata quietly in background.
          api
            .fetchContentMetadata(user, targetShowId, input.season ?? null, item.providerName)
            .then((fresh) => {
              if (fresh && store) {
                try {
                  store.saveSeriesMeta(acctId, targetShowId, item.providerId, reqSeason, fresh);
                  if (Array.isArray(fresh.episodes) && fresh.episodes.length) {
                    store.upsertCatalogItems(acctId, item.providerId || fresh.show?.providerId, fresh.episodes);
                  }
                } catch {}
              }
            })
            .catch(() => {});
        }

        if (shouldFetchRemoteMeta) {
          try {
            const meta = await api.fetchContentMetadata(user, targetShowId, input.season ?? null, item.providerName);
            if (meta) {
              store?.saveSeriesMeta(acctId, targetShowId, item.providerId, reqSeason, meta);
              cachedMeta = meta;
            }
          } catch (err) {
            if (err.authError) throw err;
            episodeError = err.message || 'Unable to load episode details.';
          }
        }
        if (cachedMeta && !cachedMeta.notFound) {
            if (Array.isArray(cachedMeta.seasonList) && cachedMeta.seasonList.length) {
              seasonList = cachedMeta.seasonList;
            }
            if (Array.isArray(cachedMeta.episodes) && cachedMeta.episodes.length) {
              episodes = cachedMeta.episodes;
              if (store) {
                try {
                  store.upsertCatalogItems(acctId, item.providerId || cachedMeta.show?.providerId, episodes);
                } catch {}
              }
            }
            if (cachedMeta.show) {
              item = {
                ...item,
                description: cachedMeta.show.description || item.description,
                backdropUrl: cachedMeta.show.backdropUrl || item.backdropUrl,
                cast: cachedMeta.show.cast || item.cast,
                director: cachedMeta.show.director || item.director,
                genre: cachedMeta.show.genre || item.genre,
                language: cachedMeta.show.language || item.language,
                maturity: cachedMeta.show.maturity || item.maturity,
                releaseYear: cachedMeta.show.releaseYear || item.releaseYear,
                durationSec: item.durationSec || cachedMeta.show.durationSec || 0,
                isSeries: episodes.length > 0 || Boolean(cachedMeta.show.isSeries) || item.isSeries,
                seasonList
              };
            }
        }

        episodes.sort((a, b) => (Number(a.seasonNumber || 1) - Number(b.seasonNumber || 1)) || (Number(a.episodeNumber || 0) - Number(b.episodeNumber || 0)));
        if (!seasonList.length && episodes.length) {
          seasonList = [...new Set(episodes.map((e) => Number(e.seasonNumber || 1)))].sort((a, b) => a - b);
        }

        const related = store ? store.getRelatedItems(acctId, item, 12) : [];
        const epKeys = episodes.map((e) => `ott:${e.key}`);
        const progressMap = store && epKeys.length ? store.getProgressMapByKeys(acctId, epKeys) : {};
        const progress = store ? store.getProgress(acctId, `ott:${item.key}`) : null;
        return json(res, { item, episodes, seasonList, related, progress, progressMap, episodeError });
      }

      if (p === '/api/ott/season') {
        const contentId = String(input.contentId || '');
        const seasonNum = Number(input.season || 1);
        if (!contentId) problem(400, 'contentId is required.');
        let meta = store && !input.refresh ? store.getSeriesMeta(acctId, contentId, seasonNum) : null;
        if (!meta) {
          meta = await api.fetchContentMetadata(user, contentId, seasonNum, input.providerName || '');
          if (meta) store?.saveSeriesMeta(acctId, contentId, input.providerId || '', seasonNum, meta);
        }
        const episodes = Array.isArray(meta?.episodes) ? meta.episodes : [];
        if (store && episodes.length) {
          try {
            store.upsertCatalogItems(acctId, input.providerId || meta?.show?.providerId || '', episodes);
          } catch {}
        }
        const progressMap = store && episodes.length ? store.getProgressMapByKeys(acctId, episodes.map((e) => `ott:${e.key}`)) : {};
        return json(res, {
          episodes,
          seasonList: meta?.seasonList || [],
          progressMap
        });
      }

      if (p === '/api/search') {
        const q = String(input.query || '').trim();
        if (q && store) store.addSearchHistory(acctId, q);
        const limit = Number(input.limit || 120);
        const ottItems = store
          ? store.searchCatalog(acctId, { query: q, filters: input.filters || {}, limit: Math.max(limit * 3, 250) })
          : [];
        const indexedCount = store ? store.getCatalogCount(acctId) : 0;
        const providers = subsSnapshot?.entitledProviders || [];
        const results = universalSearch({
          query: q,
          channels: [...channels.values()],
          providers,
          ottItems,
          filters: input.filters || {},
          limit
        });
        return json(res, {
          ...results,
          indexedCount,
          indexer: indexer?.getStatus() || { running: false }
        });
      }

      if (p === '/api/search/history') {
        if (input.clear && store) {
          store.clearSearchHistory(acctId);
          return json(res, { history: [] });
        }
        return json(res, { history: store ? store.getSearchHistory(acctId) : [] });
      }

      if (p === '/api/personal/home') {
        const shelves = store
          ? store.getHomeShelves(acctId)
          : { featured: [], movies: [], series: [], documentaries: [], sports: [], kids: [] };
        const totalIndexedOtt = store ? store.getCatalogCount(acctId) : 0;
        const continueWatching = store ? store.getContinueWatching(acctId) : [];
        const watchlist = store ? store.getWatchlist(acctId) : [];
        const favs = store ? store.getFavorites(acctId) : [];
        const recentIds = store ? store.getRecentChannels(acctId) : [];
        const channelList = [...channels.values()];
        const recentChannels = recentIds.map((id) => channels.get(id)).filter(Boolean);
        return json(res, {
          continueWatching,
          watchlist,
          favorites: favs,
          recentChannels,
          providers: subsSnapshot?.entitledProviders || [],
          totalIndexedOtt,
          indexer: indexer?.getStatus() || { running: false },
          shelves: {
            ...shelves,
            recommendedChannels: channelList.slice(0, 24)
          }
        });
      }

      if (p === '/api/personal/progress') {
        if (!store) return json(res, { ok: true });
        if (input.removeKey) {
          store.removeProgress(acctId, input.removeKey);
          return json(res, { ok: true });
        }
        store.saveProgress(acctId, input);
        return json(res, { ok: true });
      }

      if (p === '/api/personal/history/clear') {
        store?.clearHistory(acctId);
        return json(res, { ok: true });
      }

      if (p === '/api/personal/recent-channel') {
        if (input.channelId) store?.recordRecentChannel(acctId, input.channelId);
        return json(res, { ok: true });
      }

      if (p === '/api/personal/watchlist/toggle') {
        const added = store ? store.toggleWatchlist(acctId, input) : false;
        return json(res, { added });
      }

      if (p === '/api/personal/favorite/toggle') {
        const added = store ? store.toggleFavorite(acctId, input) : false;
        return json(res, { added });
      }

      if (p === '/api/prefs/get' || p === '/preferences') {
        if (store) {
          const prefs = store.getPreferences(acctId);
          const favCh = store.getFavorites(acctId, 'channel').map((f) => f.item_id);
          const recCh = store.getRecentChannels(acctId);
          return json(res, { ...prefs, favorites: favCh, recents: recCh });
        }
        return json(res, api.preferences?.() || {});
      }

      if (p === '/api/prefs/save' || p === '/prefs') {
        if (store) {
          store.setPreferences(acctId, {
            artMode: ['saver','high'].includes(input.artMode) ? input.artMode : 'balanced',
            theme: input.theme === 'light' ? 'light' : 'dark',
            classicLive: input.classicLive === true,
            quality: ['auto', '2160', '1080', '720', '576', '540', '480', '360', '270', '240', '144'].includes(String(input.quality))
              ? String(input.quality)
              : 'auto',
            language: typeof input.language === 'string' ? input.language.slice(0, 36) : '',
            subtitleLanguage: typeof input.subtitleLanguage === 'string' ? input.subtitleLanguage.slice(0, 24) : 'en',
            audioLanguage: typeof input.audioLanguage === 'string' && input.audioLanguage ? input.audioLanguage.slice(0, 24) : 'hi',
            subtitleSize: ['small', 'medium', 'large'].includes(input.subtitleSize) ? input.subtitleSize : 'medium',
            subtitleBg: ['box', 'outline'].includes(input.subtitleBg) ? input.subtitleBg : 'box',
            lastSection: typeof input.lastSection === 'string' ? input.lastSection.slice(0, 32) : 'home'
          });
        } else {
          api.save?.(input);
        }
        return json(res, { ok: true });
      }

      if(p==='/api/artwork/clear'){ artworkCache.clear(); return json(res,{ok:true}); }
      if (p === '/api/cache/clear') {
        store?.clearCatalogCache(acctId);
        artworkCache.clear();
        return json(res, { ok: true });
      }

      if (p === '/api/diagnostics/export') {
        const report = {
          app: 'VBX Live',
          version: '2.3.1',
          exportedAt: new Date().toISOString(),
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          channelsLoaded: channels.size,
          entitledProvidersCount: subsSnapshot?.entitledProviders?.length || 0,
          indexedOttCount: store ? store.getCatalogCount(acctId) : 0,
          categoryCounts: store ? store.getCategoryCounts(acctId) : null,
          artworkStats: artworkCache.getStats(),
          downloadsCount: downloads ? downloads.list(acctId).length : 0,
          recentDiagnostics
        };
        return json(res, report);
      }

      if (p === '/api/playback/health') {
        const activePlay = Boolean(input.active);
        const buffering = Boolean(input.buffering) || (activePlay && Number(input.bufferedAheadSec ?? 99) < 4);
        if (buffering) indexer?.pauseForPlayback(12_000);
        else if (!activePlay) indexer?.pauseForPlayback(0);
        downloads?.onPlaybackActivity(acctId, activePlay, buffering);
        return json(res, { ok: true });
      }

      if (p === '/api/downloads/settings') {
        if (!downloads) problem(503, 'Download store unavailable.');
        const settings = input.update
          ? downloads.updateSettings(acctId, input.update)
          : downloads.getSettings(acctId);
        const checkPath = input.checkDir ?? settings.defaultDir;
        const space = checkPath ? checkDestinationSpace(checkPath, Number(input.requiredBytes || 0)) : null;
        return json(res, { settings, space });
      }

      if (p === '/api/downloads/pick-folder') {
        const picked = api.pickFolder
          ? await api.pickFolder(input.initialDir || '')
          : await pickWindowsFolder(input.initialDir || '');
        const space = picked ? checkDestinationSpace(picked, Number(input.requiredBytes || 0)) : null;
        return json(res, { path: picked || '', space });
      }

      if (p === '/api/downloads/space') {
        return json(res, checkDestinationSpace(input.dir || '', Number(input.requiredBytes || 0)));
      }

      if (p === '/api/downloads/check-availability') {
        const list = Array.isArray(input.items) ? input.items : [input.item].filter(Boolean);
        const existingMap = new Map((downloads ? downloads.list(acctId) : []).map((d) => [d.itemKey, d]));
        const results = [];
        if(list.length>32) problem(400,'Check up to 32 episodes at a time.');
        const version=authVersion;
        if(list.some(it=>!it.isPermittedSample)) await ensureFreshSession();
        const metaCache=new Map();
        async function one(raw) {
          const it=compactItem(raw);
          let check;
          if(raw.isPermittedSample && raw.providerId==='vbx-sample' && it.key==='sample:offline:vbx22') {
            check={downloadable:true,mode:'mode_a',isSample:true,modeLabel:'Local test clip',estimatedBytes:20293,
              qualities:[{id:'best',label:'Sample MP4',sizeBytes:20293,url:origin+'/sample-offline.mp4',ext:'mp4'}],
              audios:[{code:'original',name:'Sample audio'}],reason:'Bundled clip for testing only.'};
          } else check=await checkOffer(it,metaCache);
          if(version!==authVersion) problem(409,'Account changed.');
          const dup=existingMap.get(it.key);
          const isDuplicate=Boolean(dup && (dup.status==='completed' && dup.fileExists || ['downloading','queued','paused'].includes(dup.status)));
          const ticket=check.downloadable&&!isDuplicate ? cacheGrant(it,check) : '';
          return {key:it.key,title:it.title,...check,ticket,qualities:check.qualities?.map(({url,...q})=>q),isDuplicate,existingStatus:dup?.status||''};
        }
        for(let i=0;i<list.length;i+=2) results.push(...await Promise.all(list.slice(i,i+2).map(one)));
        const summary = {
          total: results.length,
          eligibleCount: results.filter((r) => r.downloadable).length,
          streamingOnlyCount: results.filter((r) => !r.downloadable && r.subMode !== 'partner_only').length,
          partnerOnlyCount: results.filter((r) => r.subMode === 'partner_only').length,
          duplicateCount: results.filter((r) => r.isDuplicate).length,
          estimatedBytes: results.reduce((acc, r) => acc + Number(r.estimatedBytes || 0), 0)
        };
        return json(res, { results, summary });
      }

      if (p === '/api/downloads/list') {
        const items = downloads ? downloads.list(acctId, input.status || 'all') : [];
        const progKeys = items.map((d) => `off:${d.downloadId}`);
        const progressMap = store && progKeys.length ? store.getProgressMapByKeys(acctId, progKeys) : {};
        return json(res, {
          items,
          progressMap,
          settings: downloads ? downloads.getSettings(acctId) : null,
          pausedForPlayback: Boolean(downloads?.pausedForPlayback)
        });
      }

      if (p === '/api/downloads/enqueue') {
        if (!downloads) problem(503, 'Download store unavailable.');
        const destDir = String(input.destDir || downloads.getSettings(acctId).defaultDir || '');
        if (!destDir) problem(400, 'Select a destination folder first.');
        if (input.rememberDefault) {
          downloads.updateSettings(acctId, { defaultDir: destDir, askEveryTime: false });
        }
        const items = Array.isArray(input.items) ? input.items : [input.item].filter(Boolean);
        const queued = [];
        const version=authVersion;
        if(!items.length || items.length>32)problem(400,'Choose between 1 and 32 items.');
        const jobs=items.map(it=>{
          const grant=grants.get(it.ticket);
          if(!grant || grant.account!==acctId || grant.expires<=Date.now()) problem(409,'Check availability again before downloading.');
          const q=grant.check.qualities.find(q=>q.id===(it.quality||input.quality||'best'));
          if(!q) problem(400,'Select an available quality.');
          const sample=grant.check.isSample;
          return {...grant.it,itemKey:grant.it.key,quality:q.id,sourceUrl:q.url,expectedBytes:q.sizeBytes,ext:q.ext,
            subtitleUrl:sample?origin+'/sample-offline.vtt':'',lookup:sample?undefined:{ticket:it.ticket,it:grant.it},
            destDir,audioLang:'original',subtitleLang:sample?'en':'embedded'};
        });
        for (const job of jobs) {
          if(version!==authVersion)problem(409,'Account changed.');
          const r=await downloads.enqueue(acctId,job,{bypassMeteredCheck:Boolean(input.bypassMetered)});
          queued.push({duplicate:r.duplicate,downloadId:r.record.downloadId});
        }
        return json(res, { queued, items: downloads.list(acctId) });
      }

      if (p === '/api/downloads/action') {
        if (!downloads) problem(503, 'Download store unavailable.');
        const act = String(input.action || '');
        const id = String(input.downloadId || '');
        if (act === 'pause-all') downloads.pauseAll(acctId);
        else if (act === 'resume-all') downloads.resumeAll(acctId);
        else if (act === 'pause' && id) downloads.pause(acctId, id);
        else if (act === 'resume' && id) downloads.resume(acctId, id);
        else if (act === 'restart' && id) downloads.resume(acctId, id, { restartFromZero: true });
        else if (act === 'cancel' || act === 'remove') downloads.remove(acctId, id, false);
        else if (act === 'delete-file' && id) downloads.remove(acctId, id, true);
        else problem(400, 'Unsupported download action.');
        return json(res, { items: downloads.list(acctId) });
      }

      if (p === '/api/downloads/open-folder') {
        const rec = downloads?.list(acctId).find((d) => d.downloadId === String(input.downloadId || ''));
        if (!rec) problem(404, 'Download item not found.');
        return json(res, { opened: openDownloadFolder(rec.filePath, rec.destDir) });
      }

      problem(404, 'Unavailable.');
    } catch (err) {
      if (!err.publicStatus) pushDiag('INTERNAL', err.message || String(err));
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const code = err.publicStatus || 502;
      const msg = err.publicStatus ? err.message : 'Service temporarily unavailable. Check your connection and retry.';
      json(res, { error: redactSecrets(msg) }, code);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  origin = `http://127.0.0.1:${server.address().port}`;
  const timer = setInterval(() => {
    if (!openTabs && nowFn() - alive > (opening ? 55_000 : 9000)) {
      close();
      closeApp(Boolean(opening));
    }
  }, idleCheckMs);

  function close() {
    clearInterval(timer);
    for (const r of sseClients) {
      try { r.end(); } catch {}
    }
    sseClients.clear();
    resetMemory();
    try { store?.close(); } catch {}
    closeHttpAgents();
    server.close();
    server.closeAllConnections();
  }

  return { url: `${origin}/#${opening}`, close };
}
