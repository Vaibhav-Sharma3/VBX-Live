'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls = '', text = '') => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null && text !== '') n.textContent = String(text);
    return n;
  };
  const label = (id, v) => { $(id).textContent = v; };
  const visible = (id, show) => { $(id).hidden = !show; };

  const state = {
    signedIn: false,
    step: 'send',
    otpReadyAt: 0,
    channels: [],
    subscriptions: { plans: [], entitledProviders: [], directoryProviders: [] },
    prefs: { theme: 'dark', quality: 'auto', language: '', audioLanguage: 'hi', subtitleLanguage: 'en', subtitleSize: 'medium', subtitleBg: 'box', favorites: [], recents: [] },
    homeData: null,
    homePrefetchedAt: 0,
    indexer: { running: false },
    section: 'home',
    history: [], // { view, params, scrollTop }
    navSeq: 0,
    viewAbort: null,
    downloads: [],
    dlProgressMap: {},
    dlSettings: null,
    dlPausedForPlayback: false,
    dlFilter: 'all',
    dlShowSettings: false,
    liveState: { grouping: 'All channels', hdOnly: false, planOnly: false, selected: null, search: '' },
    providerState: { provider: null, items: [], filters: [], genre: '', language: '', type: '', query: '', rendered: 0 },
    toastTimer: null,
    suggestTimer: null,
    channelDigits: '',
    channelDigitTimer: null
  };

  const ARTWORK_HOSTS = new Set([
    'img.media.jio.com',
    'jiotvimages.cdn.jio.com',
    'jiotv.catchup.cdn.jio.com',
    'jiotv.data.cdn.jio.com'
  ]);

  function toArtworkSrc(url, fallbackUrl = '', width = 320) {
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (raw.startsWith('/')) return raw;
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && ARTWORK_HOSTS.has(u.hostname.toLowerCase())) {
        if (u.hostname.toLowerCase() === 'img.media.jio.com' && /^\/z0229_logo\./i.test(u.pathname)) {
          return '/logo-etvwin.svg';
        }
        width = Math.min(960,Math.max(96, Math.round(width * (state.prefs.artMode==='saver'?0.55:state.prefs.artMode==='high'?1.4:1))));
        let out = `/artwork?u=${encodeURIComponent(raw)}&w=${width || 320}`;
        if (fallbackUrl && /^https:\/\//i.test(fallbackUrl)) {
          try {
            const fu = new URL(fallbackUrl);
            if (ARTWORK_HOSTS.has(fu.hostname.toLowerCase())) out += `&f=${encodeURIComponent(fallbackUrl)}`;
          } catch {}
        }
        return out;
      }
    } catch {}
    return raw;
  }

  function shortProviderBadge(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return 'OTT';
    if (words.length === 1) return words[0].slice(0, 6).toUpperCase();
    return words.slice(0, 2).map((w) => w.slice(0, 3)).join(' ').toUpperCase();
  }

  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const showNum = (c) => String(c.stbNumber || c.channelNumber || c.id);

  function toast(msg) {
    clearTimeout(state.toastTimer);
    label('toast', msg);
    visible('toast', true);
    state.toastTimer = setTimeout(() => visible('toast', false), 3200);
  }

  function updateClock() {
    $('clock').replaceChildren(fmtTime(Date.now()), el('span', '', fmtDate(Date.now())));
  }

  async function api(route, body = {}, opts = {}) {
    const res = await fetch('/' + route.replace(/^\/+/, ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(opts.signal ? { signal: opts.signal } : {})
    }).catch((err) => {
      if (err?.name === 'AbortError') throw err;
      throw new Error('VBX Live local service is offline. Reopen the application.');
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && state.signedIn) {
        resetToLogin(data.error || 'Session expired. Please sign in again.');
      }
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  const MAX_ARTWORK_INFLIGHT = 3;
  const artworkQueue = [];
  const activeImages = new Set();
  let artworkInFlight = 0;
  let artworkPaused = false;
  let artworkEpoch = 0;
  const artworkObserver =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const img = entry.target;
              artworkObserver.unobserve(img);
              if (img.dataset.vbxQueued) continue;
              img.dataset.vbxQueued = '1';
              enqueueArtworkImg(img, false);
            }
          },
          { rootMargin: '220px' }
        )
      : null;

  function enqueueArtworkImg(img, eager = false) {
    if (!img.dataset.vbxSrc) return;
    if (eager) artworkQueue.unshift(img);
    else artworkQueue.push(img);
    pumpArtworkQueue();
  }

  function pumpArtworkQueue() {
    if (artworkPaused) return;
    while (artworkInFlight < (state.prefs.artMode==="saver"?2:MAX_ARTWORK_INFLIGHT) && artworkQueue.length > 0) {
      const img = artworkQueue.shift();
      if (!img || !img.dataset.vbxSrc) continue;
      if (Number(img.dataset.vbxSeq || 0) !== state.navSeq) continue;
      const srcUrl = img.dataset.vbxSrc;
      const myEpoch = artworkEpoch;
      delete img.dataset.vbxSrc;
      artworkInFlight++;
      activeImages.add(img);
      let settled = false;
      let timer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        activeImages.delete(img);
        clearTimeout(timer);
        if (myEpoch === artworkEpoch) {
          artworkInFlight = Math.max(0, artworkInFlight - 1);
          pumpArtworkQueue();
        }
      };
      timer = setTimeout(done, 10_000);
      img.addEventListener('load', () => { img.style.visibility = ''; done(); }, { once: true });
      img.addEventListener('error', () => { img.style.visibility = ''; done(); }, { once: true });
      img.src = srcUrl;
    }
  }

  window.VBXArtworkQueue = {
    setPaused(flag) {
      artworkPaused = Boolean(flag);
      if (!artworkPaused) pumpArtworkQueue();
    }
  };

  function safeImg(url, alt, fallbackText = '', fallbackUrl = '', { lazy = true, isLogo = false, width = 320 } = {}) {
    const makeFallback = () =>
      isLogo ? el('span', 'provLogoBadge', fallbackText || shortProviderBadge(alt)) : el('span', 'muted', fallbackText || alt.slice(0, 3));
    const resolved = toArtworkSrc(url, fallbackUrl, width);
    const resolvedFallback = toArtworkSrc(fallbackUrl, '', width);
    if (!resolved || (!resolved.startsWith('/') && !/^https?:\/\//i.test(resolved))) {
      if (resolvedFallback && (resolvedFallback.startsWith('/') || /^https?:\/\//i.test(resolvedFallback))) {
        return safeImg(fallbackUrl, alt, fallbackText, '', { lazy, isLogo, width });
      }
      return makeFallback();
    }
    const img = el('img');
    img.decoding = 'async';
    img.alt = alt;
    let triedFallback = false;
    img.onerror = () => {
      if (!triedFallback && resolvedFallback && resolvedFallback !== resolved) {
        triedFallback = true;
        img.src = resolvedFallback;
      } else {
        img.onerror = null;
        img.replaceWith(makeFallback());
      }
    };
    if (resolved.startsWith('/artwork')) {
      img.style.visibility = 'hidden';
      img.dataset.vbxSrc = resolved;
      img.dataset.vbxSeq = String(state.navSeq);
      if (!lazy || !artworkObserver) {
        img.dataset.vbxQueued = '1';
        enqueueArtworkImg(img, !lazy);
      } else {
        artworkObserver.observe(img);
      }
    } else {
      if (lazy) img.loading = 'lazy';
      img.src = resolved;
    }
    return img;
  }

  // --- Login & Auth ---
  function drawLogin() {
    const verify = state.step === 'verify';
    visible('numBox', !verify);
    visible('codeBox', verify);
    visible('change', verify);
    label('step', verify ? 'Verify OTP' : 'Sign in to watch');
    label(
      'help',
      verify
        ? `Enter the OTP sent to +91 ••••••${$('phone').value.slice(-4)}.`
        : 'Enter the mobile number linked to your active Jio plan.'
    );
    label('digits', verify ? 'One-time password' : 'Jio mobile number');
    $('digits').htmlFor = verify ? 'code' : 'phone';
    label('next', verify ? 'Verify & Sign In' : 'Send OTP');
    $('next').disabled = false;
    $(verify ? 'code' : 'phone').focus();
  }

  function resetToLogin(msg = '') {
    state.signedIn = false;
    state.step = 'send';
    state.channels = [];
    state.history = [];
    if (window.VBXPlayer.isOpen()) window.VBXPlayer.stop();
    visible('app', false);
    visible('welcome', true);
    $('phone').value = '';
    $('code').value = '';
    label('message', msg);
    drawLogin();
  }

  for (const id of ['phone', 'code']) {
    $(id).oninput = () => {
      $(id).value = $(id).value.replace(/\D/g, '');
      label('message', '');
    };
  }
  $('change').onclick = () => {
    state.step = 'send';
    $('code').value = '';
    label('message', '');
    drawLogin();
  };

  $('login').onsubmit = async (e) => {
    e.preventDefault();
    if ($('next').disabled) return;
    const isSend = state.step === 'send';
    const mobile = $('phone').value.trim();
    const otp = $('code').value.trim();

    if (isSend && !/^[6-9]\d{9}$/.test(mobile)) return label('message', 'Enter a valid 10-digit Jio mobile number.');
    if (isSend && Date.now() < state.otpReadyAt) {
      return label('message', `Wait ${Math.ceil((state.otpReadyAt - Date.now()) / 1000)}s before requesting another OTP.`);
    }
    if (!isSend && !/^\d{4,8}$/.test(otp)) return label('message', 'Enter the numeric OTP code.');

    $('next').disabled = $('remember').disabled = $('change').disabled = $('phone').disabled = $('code').disabled = true;
    label('next', isSend ? 'Sending OTP…' : 'Verifying…');
    label('message', '');

    try {
      const res = await api(isSend ? 'api/auth/send' : 'api/auth/verify', isSend ? { mobile } : { otp, remember: $('remember').checked });
      if (isSend) {
        state.step = 'verify';
        state.otpReadyAt = Date.now() + 30_000;
      } else {
        $('phone').value = '';
        $('code').value = '';
        await enterApp();
        if (res.warning) toast(res.warning);
      }
    } catch (err) {
      label('message', err.message);
    } finally {
      $('remember').disabled = $('change').disabled = $('phone').disabled = $('code').disabled = false;
      if (!state.signedIn) drawLogin();
    }
  };

  $('tryVideo').onclick = () => {
    window.VBXPlayer.play({ kind: 'sample' });
  };

  for (const b of document.querySelectorAll('.legal')) {
    b.onclick = async () => {
      $('about').showModal();
      label('copy', await fetch('/licences.txt').then((r) => r.text()).catch(() => 'Unable to load licences.'));
    };
  }
  $('closeAbout').onclick = () => $('about').close();

  // --- Navigation & View Management ---
  function setNavActive(navId) {
    for (const btn of $('sideNav').querySelectorAll('button[data-nav]')) {
      btn.classList.toggle('chosen', btn.dataset.nav === navId);
    }
  }

  function navigate(view, params = {}, { pushHistory = true, restoreScroll = 0 } = {}) {
    state.navSeq++;
    artworkEpoch++;
    artworkObserver?.disconnect();
    for(const img of activeImages){img.onerror=null;img.removeAttribute('src');}
    activeImages.clear();
    artworkQueue.length = 0;
    artworkInFlight = 0;
    if (state.viewAbort) {
      try { state.viewAbort.abort(); } catch {}
    }
    state.viewAbort = new AbortController();
    const mySeq = state.navSeq;

    if (pushHistory && state.section) {
      state.history.push({ view: state.section, params: state.viewParams || {}, scrollTop: $('viewport').scrollTop });
      if (state.history.length > 30) state.history.shift();
    }
    state.section = view;
    state.viewParams = params;
    visible('searchSuggest', false);
    if (view !== 'search' && view !== 'detail') {
      $('globalSearch').value = '';
    }
    visible('backBtn', state.history.length > 0);
    setNavActive(view === 'provider' ? 'ott' : view === 'detail' ? params.fromNav || 'home' : view);
    renderCurrentView(mySeq, state.viewAbort.signal).then(() => {
      if (mySeq === state.navSeq) $('viewport').scrollTop = restoreScroll || 0;
    }).catch((err) => {
      if (err?.name !== 'AbortError' && mySeq === state.navSeq) console.warn(err);
    });
  }

  $('backBtn').onclick = () => {
    const prev = state.history.pop();
    if (!prev) return;
    navigate(prev.view, prev.params, { pushHistory: false, restoreScroll: prev.scrollTop });
  };
  $('logoHome').onclick = () => {
    state.history = [];
    navigate('home', {}, { pushHistory: false });
  };

  for (const btn of $('sideNav').querySelectorAll('button[data-nav]')) {
    btn.onclick = () => {
      state.history = [];
      navigate(btn.dataset.nav, {}, { pushHistory: false });
    };
  }

  // --- App Entry & Background OTT Sync (Offline-first for Downloads) ---
  function refreshDlNavBadge() {
    const activeCount = state.downloads.filter((d) => d.status === 'downloading' || d.status === 'queued').length;
    const readyCount = state.downloads.filter((d) => d.status === 'completed').length;
    const badge = $('dlNavBadge');
    const shown = activeCount > 0 ? activeCount : readyCount;
    badge.textContent = String(shown);
    badge.hidden = shown === 0;
  }

  async function enterApp() {
    state.signedIn = true;
    visible('welcome', false);
    visible('app', true);
    updateClock();
    $('viewContainer').replaceChildren(el('p', 'muted', 'Loading your VBX Live experience…'));

    // Load local preferences and SQLite downloads queue first (works 100% offline!)
    const [prefs, dlRes] = await Promise.all([
      api('api/prefs/get').catch(() => ({})),
      api('api/downloads/list').catch(() => ({ items: [], settings: null }))
    ]);
    if (!state.signedIn) return;

    state.prefs = { theme: 'dark', quality: 'auto', language: '', audioLanguage: 'hi', subtitleLanguage: 'en', subtitleSize: 'medium', subtitleBg: 'box', favorites: [], recents: [], ...prefs };
    document.body.classList.toggle('light', state.prefs.theme === 'light');
    state.downloads = Array.isArray(dlRes.items) ? dlRes.items : [];
    state.dlProgressMap = dlRes.progressMap || {};
    state.dlSettings = dlRes.settings || null;
    state.dlPausedForPlayback = Boolean(dlRes.pausedForPlayback);
    refreshDlNavBadge();

    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const hasCompletedOffline = state.downloads.some((d) => d.status === 'completed' && d.fileExists);
    if (isBrowserOffline && hasCompletedOffline) {
      navigate('downloads', { offlineBanner: true }, { pushHistory: false });
      return;
    }

    const probePromise = hasCompletedOffline
      ? api('api/network/probe').catch(() => ({ online: false }))
      : Promise.resolve({ online: true });

    const [netProbe, channels, subs] = await Promise.all([
      probePromise,
      api('api/channels').catch(() => []),
      api('api/subscriptions').catch(() => ({ plans: [], entitledProviders: [], directoryProviders: [] }))
    ]);

    if (!state.signedIn) return;
    if (hasCompletedOffline && netProbe && netProbe.online === false) {
      navigate('downloads', { offlineBanner: true }, { pushHistory: false });
      return;
    }
    state.channels = Array.isArray(channels) ? channels : [];
    state.subscriptions = subs;

    // If completely offline (no channels and no active plans) and offline downloads exist, open straight into Downloads
    if (!state.channels.length && !state.subscriptions.entitledProviders?.length && state.downloads.length > 0) {
      navigate('downloads', { offlineBanner: true }, { pushHistory: false });
      return;
    }

    state.homeData = await api('api/personal/home').catch(() => null);
    state.homePrefetchedAt = Date.now();
    navigate('home', {}, { pushHistory: false });
    setTimeout(() => window.VBXPlayer.preload?.(), 400);
    // Defer non-urgent background catalog indexing slightly so initial Home & first playback start without contention
    if (subs.entitledProviders?.length) {
      setTimeout(() => {
        if (state.signedIn) api('api/ott/sync', { refresh: false }).catch(() => {});
      }, 3500);
    }
  }

  // --- Reusable Card Builders ---
  function ottCard(item, { poster = true, progress = null, onRemove = null, showDownloadAction = false, eager = false } = {}) {
    const card = el('button', 'card');
    const thumb = el('div', 'cardThumb' + (poster ? ' poster' : ''));
    thumb.append(safeImg(item.imageUrl, item.title || 'Title', '', '', { lazy: !eager, width: poster ? 260 : 320 }));
    if (item.providerName) thumb.append(el('span', 'cardBadge', item.providerName));
    const offlineCopy = state.downloads.find((d) => d.itemKey === item.key && d.status === 'completed' && d.fileExists);
    if (offlineCopy) {
      const dlTag = el('span', 'cardDlTag', 'Offline');
      thumb.append(dlTag);
    } else if (showDownloadAction) {
      const dlTag = el('span', 'cardDlTag', 'Save');
      dlTag.title = 'Check download / offline availability';
      dlTag.onclick = (e) => {
        e.stopPropagation();
        openDownloadModal(item, []);
      };
      thumb.append(dlTag);
    }
    if (progress && progress.duration_sec > 0) {
      const bar = el('div', 'cardProg');
      const fill = el('i');
      fill.style.width = `${Math.min(100, Math.round((progress.position_sec / progress.duration_sec) * 100))}%`;
      bar.append(fill);
      thumb.append(bar);
    }
    const body = el('div', 'cardBody');
    body.append(el('div', 'cardTitle', item.title), el('div', 'cardMeta', item.subtitle || item.contentType || item.genre || 'OTT'));
    card.append(thumb, body);
    card.onclick = () => openOttDetail(item);
    if (onRemove) {
      card.oncontextmenu = (e) => {
        e.preventDefault();
        onRemove();
      };
    }
    return card;
  }

  function channelCard(ch) {
    const card = el('button', 'card');
    const thumb = el('div', 'cardThumb logo');
    thumb.append(safeImg(ch.logoUrl, ch.name, showNum(ch)));
    if (ch.isHd) thumb.append(el('span', 'cardBadge', 'HD'));
    const body = el('div', 'cardBody');
    body.append(el('div', 'cardTitle', ch.name), el('div', 'cardMeta', `${showNum(ch)} · ${ch.group} · ${ch.language}`));
    card.append(thumb, body);
    card.onclick = () => playChannel(ch);
    return card;
  }

  function renderShelf(container, title, nodes, { horizontal = true, action = null } = {}) {
    if (!nodes.length) return;
    const head = el('div', 'sectionHead');
    head.append(el('h2', '', title));
    if (action) head.append(action);
    const grid = el('div', horizontal ? 'hShelf' : 'shelf');
    grid.append(...nodes);
    container.append(head, grid);
  }

  // --- Playback Launchers ---
  function playChannel(ch, catchupStartMs = 0, programTitle = '') {
    window.VBXPlayer.play({
      kind: catchupStartMs ? 'catchup' : 'live',
      channel: ch,
      catchupStartMs,
      programTitle,
      mediaKey: `ch:${ch.id}`,
      classicLive: state.prefs.classicLive === true,
      defaultQuality: state.prefs.quality,
      preferredAudio: state.prefs.audioLanguage || 'hi',
      preferredSub: state.prefs.subtitleLanguage || 'en',
      subtitleSize: state.prefs.subtitleSize || 'medium',
      subtitleBg: state.prefs.subtitleBg || 'box'
    });
  }

  const chromeWindow=location.hash.startsWith('#watch=');
  async function openInChrome(item,resumeSec=0,copy=false) {
    if(!item)return;
    const safe={};
    for(const field of ['key','id','title','providerId','providerName','seriesName','showId','contentId','channelId','streamType','subCategoryId','seasonNumber','episodeNumber','durationSec'])safe[field]=item[field];
    try {
      if(copy){
        const {link}=await api('api/chrome/link',{item:safe,resumeSec});
        const dlg=$('linkDialog'), field=$('watchUrl');
        field.value=link;
        $('linkStatus').textContent='Select and copy this link.';
        dlg.showModal();field.focus();field.select();
        const copyLink=async()=>{
          try{await navigator.clipboard.writeText(link);$('linkStatus').textContent='Link copied. Paste into your preferred Chrome profile.'}
          catch{field.focus();field.select();$('linkStatus').textContent='Press Ctrl+C to copy.'}
        };
        $('copyWatch').onclick=copyLink;
        $('closeWatch').onclick=()=>dlg.close();
        dlg.onclose=()=>{field.value='';$('copyWatch').onclick=null};
        await copyLink();return;
      }
      await api('api/chrome/open',{item:safe,resumeSec});
      if(window.VBXPlayer.isOpen()) await window.VBXPlayer.stop();
      toast('Opening in Chrome. Press Play if prompted.');
    }catch(e){toast(e.message)}
  }
  function chromeButton(item,resumeSec){
    const button=el('button','iconBtn chromeLaunch','Open in Chrome');
    button.hidden=chromeWindow;
    button.title='Open '+item.title+' in regular Google Chrome';
    button.onclick=async()=>{button.disabled=true;try{await openInChrome(item,resumeSec)}finally{button.disabled=false}};
    const group=el('div','row browserActions');
    const copy=el('button','iconBtn','Copy playback link');
    copy.onclick=()=>openInChrome(item,resumeSec,true);
    group.append(button,copy);
    return group;
  }

  function playOttItem(item, episodes = [], epIndex = 0, resumeSec = 0) {
    window.VBXPlayer.play({
      kind: 'ott',
      item,
      episodes,
      epIndex,
      resumeSec,
      mediaKey: `ott:${item.key}`,
      defaultQuality: state.prefs.quality,
      preferredAudio: state.prefs.audioLanguage || 'hi',
      preferredSub: state.prefs.subtitleLanguage || 'en',
      subtitleSize: state.prefs.subtitleSize || 'medium',
      subtitleBg: state.prefs.subtitleBg || 'box'
    });
  }

  // --- Views ---
  async function renderCurrentView(mySeq = state.navSeq, signal = null) {
    const vc = $('viewContainer');
    for (const oldImg of vc.querySelectorAll('img')) {
      if (!oldImg.complete) oldImg.removeAttribute('src');
    }
    vc.replaceChildren();
    const guard = { isStale: () => mySeq !== state.navSeq, signal };
    switch (state.section) {
      case 'home': return renderHome(vc, guard);
      case 'live': return renderLiveTv(vc, false);
      case 'guide': return renderLiveTv(vc, true);
      case 'movies': return renderOttCategoryView(vc, 'Movies', 'movies', guard);
      case 'series': return renderOttCategoryView(vc, 'Web Series & Shows', 'series', guard);
      case 'videos': return renderOttCategoryView(vc, 'Videos & Extras', 'videos', guard);
      case 'sports': return renderCombinedCategory(vc, 'Sports', 'Sports', 'sports', guard);
      case 'kids': return renderCombinedCategory(vc, 'Kids', 'Kids', 'kids', guard);
      case 'docs': return renderCombinedCategory(vc, 'Documentaries & Infotainment', 'Infotainment', 'documentaries', guard);
      case 'ott': return renderOttProvidersHub(vc);
      case 'provider': return renderProviderCatalog(vc, state.viewParams.provider, guard);
      case 'detail': return renderItemDetail(vc, state.viewParams.item, false, guard);
      case 'search': return renderSearchView(vc, state.viewParams.query || '', guard);
      case 'downloads': return renderDownloadsView(vc, guard, state.viewParams.offlineBanner);
      case 'continue': return renderContinueWatching(vc);
      case 'watchlist': return renderWatchlist(vc);
      case 'favorites': return renderFavorites(vc);
      case 'account': return renderAccount(vc);
      case 'settings': return renderSettings(vc);
      default: return renderHome(vc, guard);
    }
  }

  async function renderHome(vc, guard = { isStale: () => false }) {
    const usePrefetched = state.homeData && Date.now() - state.homePrefetchedAt < 3000;
    const home = usePrefetched
      ? state.homeData
      : (state.homeData = await api('api/personal/home', {}, { signal: guard.signal }).catch(() => state.homeData || {}));
    if (guard.isStale()) return;
    state.homePrefetchedAt = 0;
    const featured = home?.shelves?.featured?.[0];
    const hero = el('section', 'heroBanner');
    const copy = el('div', 'heroCopy');
    if (featured) {
      copy.append(
        el('span', 'heroTag', `${featured.providerName || 'Featured'} · ${featured.genre || 'On Demand'}`),
        el('h1', '', featured.title),
        el('p', '', featured.description || 'Stream eligible on-demand entertainment and Live TV inside VBX Live 2.3.')
      );
      const btns = el('div', 'row');
      const watchBtn = el('button', 'primary', 'Watch Now');
      watchBtn.onclick = () => openOttDetail(featured);
      const browseBtn = el('button', 'iconBtn', 'Browse OTT Add-ons');
      browseBtn.onclick = () => navigate('ott');
      btns.append(watchBtn, browseBtn);
      copy.append(btns);
    } else {
      copy.append(
        el('span', 'heroTag', 'VBX Live 2.3'),
        el('h1', '', 'Live TV & OTT Subscriptions'),
        el('p', '', state.indexer.running ? 'Indexing your eligible OTT catalogues in the background…' : 'Browse hundreds of Live TV channels and your active OTT add-ons in one place.')
      );
      const btns = el('div', 'row');
      const liveBtn = el('button', 'primary', 'Open Live TV');
      liveBtn.onclick = () => navigate('live');
      const ottBtn = el('button', 'iconBtn', 'Explore OTT Add-ons');
      ottBtn.onclick = () => navigate('ott');
      btns.append(liveBtn, ottBtn);
      copy.append(btns);
    }
    const art = el('div', 'heroArt');
    if (featured?.backdropUrl || featured?.imageUrl) {
      art.append(safeImg(featured.backdropUrl || featured.imageUrl, featured.title, '', featured.imageUrl || '', { lazy: false }));
    } else {
      art.append(el('img', '', ''));
      art.firstChild.src = '/vbx.png';
      art.firstChild.style.objectFit = 'contain';
      art.firstChild.style.padding = '36px';
    }
    hero.append(copy, art);
    vc.append(hero);

    if (home?.continueWatching?.length) {
      renderShelf(
        vc,
        'Continue Watching',
        home.continueWatching.map((cw, idx) =>
          ottCard(
            { ...(cw.meta || {}), key: cw.media_key.replace(/^ott:/, ''), title: cw.title, imageUrl: cw.image_url, providerName: cw.subtitle },
            { poster: false, progress: cw, eager: idx < 8 }
          )
        )
      );
    }

    if (state.subscriptions.entitledProviders?.length) {
      const head = el('div', 'sectionHead');
      head.append(el('h2', '', `My OTT Subscriptions (${state.subscriptions.entitledProviders.length})`));
      const allBtn = el('button', 'iconBtn', 'View all');
      allBtn.onclick = () => navigate('ott');
      head.append(allBtn);
      const grid = el('div', 'hShelf');
      for (const p of state.subscriptions.entitledProviders) {
        grid.append(providerCard(p));
      }
      vc.append(head, grid);
    }

    if (home?.recentChannels?.length) {
      renderShelf(vc, 'Recently Watched Channels', home.recentChannels.map(channelCard));
    }
    if (home?.shelves?.recommendedChannels?.length) {
      renderShelf(vc, 'Recommended Live TV', home.shelves.recommendedChannels.map(channelCard));
    }
    if (home?.shelves?.movies?.length) {
      renderShelf(vc, 'Movies from Your Add-ons', home.shelves.movies.map((m, idx) => ottCard(m, { eager: idx < 8 })));
    }
    if (home?.shelves?.series?.length) {
      renderShelf(vc, 'Web Series & Shows', home.shelves.series.map((s, idx) => ottCard(s, { eager: idx < 8 })));
    }
    if (home?.shelves?.documentaries?.length) {
      renderShelf(vc, 'Documentaries & Discovery', home.shelves.documentaries.map((d) => ottCard(d)));
    }
    if (home?.shelves?.sports?.length) {
      renderShelf(vc, 'Sports', home.shelves.sports.map((s) => ottCard(s)));
    }
  }

  function providerCard(p) {
    const card = el('button', 'provCard');
    const logo = el('div', 'provLogo');
    logo.append(safeImg(p.image, p.name, shortProviderBadge(p.name), p.imageFallback || '', { lazy: true, isLogo: true, width: 128 }));
    const badge = el(
      'span',
      'statusTag' + (p.entitled ? '' : ' warn'),
      p.isLiveBundle ? 'Live TV Bundle' : p.entitled ? 'Included in plan' : 'Explore catalogue'
    );
    const countLabel = p.isLiveBundle
      ? 'Included in Live TV'
      : p.indexedCount > 0
        ? `${p.indexedCount.toLocaleString()} titles indexed`
        : 'Tap to browse catalogue';
    card.append(logo, el('b', '', p.name), badge, el('small', 'muted', countLabel));
    card.onclick = () => (p.isLiveBundle ? navigate('live') : navigate('provider', { provider: p }));
    return card;
  }

  async function renderOttProvidersHub(vc) {
    const head = el('div', 'sectionHead');
    head.append(el('h2', '', 'OTT Add-ons & Partners'));
    const actions = el('div', 'row');
    const syncBtn = el('button', 'primary', state.indexer.running ? 'Indexing…' : 'Sync All Catalogues');
    syncBtn.disabled = state.indexer.running;
    syncBtn.onclick = async () => {
      syncBtn.disabled = true;
      await api('api/ott/sync', { refresh: true }).catch((e) => toast(e.message));
      toast('Started full OTT catalogue sync in background.');
    };
    const refBtn = el('button', 'iconBtn', 'Refresh Subscriptions');
    refBtn.onclick = async () => {
      state.subscriptions = await api('api/subscriptions', { refresh: true });
      renderCurrentView();
    };
    actions.append(syncBtn, refBtn);
    head.append(actions);
    vc.append(head);

    const entitledVod = (state.subscriptions.entitledProviders || []).filter((p) => !p.isLiveBundle);
    const entitledBundles = (state.subscriptions.entitledProviders || []).filter((p) => p.isLiveBundle);
    if (entitledVod.length) {
      vc.append(el('h3', '', `Active OTT Add-ons (${entitledVod.length})`));
      const g1 = el('div', 'provGrid');
      g1.style.margin = '12px 0 24px';
      entitledVod.forEach((p) => g1.append(providerCard(p)));
      vc.append(g1);
    }
    if (entitledBundles.length) {
      vc.append(el('h3', '', `Active Live TV Channel Bundles (${entitledBundles.length})`));
      const gb = el('div', 'provGrid');
      gb.style.margin = '12px 0 24px';
      entitledBundles.forEach((p) => gb.append(providerCard(p)));
      vc.append(gb);
    }
    if (!entitledVod.length && !entitledBundles.length) {
      vc.append(el('div', 'panelBox', 'No active OTT add-ons detected on your current plan. You can still browse available partner catalogues below if permitted by Jio.'));
    }

    const entitledIds = new Set((state.subscriptions.entitledProviders || []).map((e) => e.providerId));
    const others = (state.subscriptions.directoryProviders || [])
      .filter((d) => !entitledIds.has(d.providerId))
      .map((d) => ({ id: d.providerId, providerId: d.providerId, name: d.provider, image: d.image, entitled: false, hasCatalogId: true }));

    if (others.length) {
      vc.append(el('h3', '', `Other JioTV OTT Partners (${others.length})`));
      const g2 = el('div', 'provGrid');
      g2.style.marginTop = '12px';
      others.forEach((p) => g2.append(providerCard(p)));
      vc.append(g2);
    }
  }

  async function renderProviderCatalog(vc, provider, guard = { isStale: () => false }) {
    if (!provider) return navigate('ott');
    const PAGE_SIZE = 60;
    const head = el('div', 'sectionHead');
    const left = el('div', 'row');
    left.append(el('h2', '', provider.name), el('span', 'statusTag' + (provider.entitled ? '' : ' warn'), provider.entitled ? 'Active Plan' : 'Partner Catalogue'));
    const refBtn = el('button', 'iconBtn', 'Refresh Full Catalogue');
    head.append(left, refBtn);
    vc.append(head);

    const fBar = el('div', 'filterBar');
    const qInput = el('input');
    qInput.type = 'search';
    qInput.placeholder = `Search inside ${provider.name}…`;
    const typeSel = el('select');
    typeSel.append(new Option('All Formats', ''), new Option('Movies', 'movie'), new Option('Web Series & Shows', 'series'), new Option('Videos & Extras', 'video'));
    const genreSel = el('select');
    genreSel.append(new Option('All Genres', ''));
    const langSel = el('select');
    langSel.append(new Option('All Languages', ''));
    const sortSel = el('select');
    sortSel.append(new Option('Recently Synced', 'recent'), new Option('Title A–Z', 'title'), new Option('Release Year', 'year'));
    const countLabel = el('span', 'muted', 'Loading catalogue…');
    fBar.append(qInput, typeSel, genreSel, langSel, sortSel, countLabel);
    vc.append(fBar);

    const stateBox = el('div');
    const grid = el('div', 'shelf');
    const loadMoreWrap = el('div', 'row');
    loadMoreWrap.style.marginTop = '18px';
    const loadMoreBtn = el('button', 'iconBtn', 'Load more');
    loadMoreBtn.hidden = true;
    loadMoreWrap.append(loadMoreBtn);
    vc.append(stateBox, grid, loadMoreWrap);

    let offset = 0;
    let total = 0;
    let rawTotal = 0;
    let loading = false;
    let searchTimer = null;
    let reqGen = 0;

    function applyFacets(facets) {
      if (!facets) return;
      const curG = genreSel.value;
      const curL = langSel.value;
      if (facets.genres?.length) {
        genreSel.replaceChildren(new Option('All Genres', ''), ...facets.genres.map((g) => new Option(g, g)));
        if ([...genreSel.options].some((o) => o.value === curG)) genreSel.value = curG;
      }
      if (facets.languages?.length) {
        langSel.replaceChildren(new Option('All Languages', ''), ...facets.languages.map((l) => new Option(l, l)));
        if ([...langSel.options].some((o) => o.value === curL)) langSel.value = curL;
      }
    }

    function appendCards(items) {
      const frag = document.createDocumentFragment();
      const firstPage = offset === 0;
      items.forEach((it, idx) => frag.append(ottCard(it, { eager: firstPage && idx < 16 })));
      grid.append(frag);
    }

    async function loadPage(reset = false, forceRefresh = false) {
      if (loading && !reset) return;
      const myGen = ++reqGen;
      if (reset) {
        offset = 0;
        grid.replaceChildren();
        stateBox.replaceChildren();
        loadMoreBtn.hidden = true;
      }
      loading = true;
      loadMoreBtn.disabled = true;
      loadMoreBtn.textContent = 'Loading…';
      if (offset === 0) {
        countLabel.textContent = forceRefresh ? 'Crawling all pages and filter collections…' : 'Loading catalogue…';
      }
      try {
        const res = await api('api/ott/catalog', {
          providerId: provider.providerId,
          providerName: provider.name,
          refresh: forceRefresh,
          query: qInput.value.trim(),
          mediaKind: typeSel.value,
          genre: genreSel.value,
          language: langSel.value,
          sort: sortSel.value,
          offset,
          limit: PAGE_SIZE,
          includeFacets: offset === 0
        }, { signal: guard.signal });
        if (guard.isStale() || myGen !== reqGen) return;

        const items = res.items || [];
        total = Number(res.total || 0);
        rawTotal = Number(res.rawTotal ?? total);
        if (offset === 0) applyFacets(res.facets);
        appendCards(items);
        offset += items.length;

        const filteredSuffix = total !== rawTotal && rawTotal > 0 ? ` (${rawTotal.toLocaleString()} total in ${provider.name})` : '';
        countLabel.textContent = `Showing ${offset.toLocaleString()} of ${total.toLocaleString()} titles${filteredSuffix}`;
        loadMoreBtn.hidden = !res.hasMore && offset >= total;
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = `Load next ${Math.min(PAGE_SIZE, total - offset)} (${(total - offset).toLocaleString()} remaining)`;

        if (offset === 0 && total === 0) {
          const msg = state.indexer.running
            ? `Background indexing is still running (${state.indexer.currentProvider || 'OTT'}). Results will update automatically.`
            : rawTotal > 0
              ? 'No titles match the selected filters.'
              : 'This provider did not return any streamable titles for your account.';
          stateBox.append(el('div', 'panelBox', msg));
        }
      } catch (err) {
        if (err?.name === 'AbortError' || guard.isStale() || myGen !== reqGen) return;
        countLabel.textContent = 'Catalogue error';
        const errBox = el('div', 'panelBox');
        const rBtn = el('button', 'iconBtn', 'Retry');
        rBtn.style.marginTop = '10px';
        rBtn.onclick = () => loadPage(offset === 0, false);
        errBox.append(el('p', '', err.message || 'Could not load provider catalogue.'), rBtn);
        stateBox.replaceChildren(errBox);
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = 'Retry load more';
      } finally {
        if (myGen === reqGen) loading = false;
      }
    }

    refBtn.onclick = () => loadPage(true, true);
    qInput.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadPage(true, false), 180);
    };
    typeSel.onchange = () => loadPage(true, false);
    genreSel.onchange = () => loadPage(true, false);
    langSel.onchange = () => loadPage(true, false);
    sortSel.onchange = () => loadPage(true, false);
    loadMoreBtn.onclick = () => loadPage(false, false);
    await loadPage(true, false);
  }

  async function openOttDetail(item) {
    navigate('detail', { item, fromNav: state.section });
  }

  async function renderItemDetail(vc, item, forceRefresh = false, guard = { isStale: () => false }) {
    if (!item) return navigate('home');
    vc.replaceChildren(el('p', 'muted', 'Loading title details & episodes…'));

    let detail = { item, episodes: [], seasonList: [], related: [], progress: null, progressMap: {}, episodeError: '' };
    let loadErr = '';
    try {
      detail = await api('api/ott/item', { key: item.key, item, refresh: forceRefresh }, { signal: guard.signal });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      loadErr = e.message || 'Could not load title metadata.';
    }
    if (guard.isStale()) return;
    vc.replaceChildren();

    const info = detail.item || item;
    let episodes = Array.isArray(detail.episodes) ? [...detail.episodes] : [];
    const seasonList = Array.isArray(detail.seasonList) && detail.seasonList.length
      ? detail.seasonList
      : [...new Set(episodes.map((e) => Number(e.seasonNumber || 1)))].sort((a, b) => a - b);
    const progressMap = { ...(detail.progressMap || {}) };
    const episodeError = detail.episodeError || loadErr;

    const hero = el('section', 'detailHero');
    if (info.backdropUrl || info.imageUrl) {
      const bg = el('div', 'detailBackdrop');
      bg.style.backgroundImage = `url("${toArtworkSrc(info.backdropUrl || info.imageUrl).replace(/"/g, '')}")`;
      hero.append(bg);
    }
    const poster = el('div', 'detailPoster');
    poster.append(safeImg(info.imageUrl || info.posterUrl, info.title, info.title.slice(0, 3), info.backdropUrl || '', { lazy: false }));
    const right = el('div');

    const chips = el('div', 'chipRow');
    if (info.providerName) chips.append(el('span', 'metaChip accent', info.providerName));
    if (seasonList.length > 0) chips.append(el('span', 'metaChip', `${seasonList.length} ${seasonList.length === 1 ? 'Season' : 'Seasons'}`));
    if (episodes.length > 0) chips.append(el('span', 'metaChip', `${episodes.length}${seasonList.length > 1 ? '+' : ''} Episodes`));
    if (info.releaseYear) chips.append(el('span', 'metaChip', info.releaseYear));
    if (info.duration && !episodes.length) chips.append(el('span', 'metaChip', `${info.duration} min`));
    if (info.language) chips.append(el('span', 'metaChip', info.language));
    if (info.genre) chips.append(el('span', 'metaChip', info.genre));
    if (info.maturity) chips.append(el('span', 'metaChip', info.maturity));

    right.append(
      el('h1', '', info.title),
      chips,
      el('p', '', info.description || 'No synopsis provided by the content partner.')
    );
    if (info.cast || info.director) {
      const credits = el('p', 'muted', [info.director ? `Director: ${info.director}` : '', info.cast ? `Cast: ${info.cast}` : ''].filter(Boolean).join(' · '));
      credits.style.marginTop = '10px';
      right.append(credits);
    }

    // Pick best resume episode across episodes if available
    let primaryTarget = episodes.length ? episodes[0] : info;
    let primaryIndex = 0;
    let primaryResumeSec = detail.progress?.position_sec || 0;
    let bestRecentTime = 0;
    if (episodes.length) {
      episodes.forEach((ep, idx) => {
        const p = progressMap[`ott:${ep.key}`];
        if (p && !p.completed && p.position_sec > 5 && (p.updated_at || 0) >= bestRecentTime) {
          bestRecentTime = p.updated_at || 1;
          primaryTarget = ep;
          primaryIndex = idx;
          primaryResumeSec = p.position_sec;
        }
      });
    }

    const btns = el('div', 'row');
    btns.style.marginTop = '16px';
    const playLabel = primaryResumeSec > 10
      ? episodes.length
        ? `Resume S${primaryTarget.seasonNumber || 1} E${primaryTarget.episodeNumber || primaryIndex + 1} (${Math.floor(primaryResumeSec / 60)}m)`
        : `Resume (${Math.floor(primaryResumeSec / 60)}m)`
      : episodes.length
        ? `Play S${primaryTarget.seasonNumber || 1} E${primaryTarget.episodeNumber || 1}`
        : 'Watch Now';

    const playBtn = el('button', 'primary', playLabel);
    playBtn.onclick = () => playOttItem(primaryTarget, episodes, primaryIndex, primaryResumeSec);
    const wlBtn = el('button', 'iconBtn', 'Watchlist');
    wlBtn.onclick = async () => {
      const r = await api('api/personal/watchlist/toggle', {
        itemId: info.key,
        providerId: info.providerId,
        title: info.title,
        imageUrl: info.imageUrl,
        contentType: info.contentType,
        meta: info
      });
      toast(r.added ? 'Added to Watchlist' : 'Removed from Watchlist');
    };
    const favBtn = el('button', 'iconBtn', 'Favourite');
    favBtn.onclick = async () => {
      const r = await api('api/personal/favorite/toggle', {
        itemType: 'ott',
        itemId: info.key,
        providerId: info.providerId,
        title: info.title,
        imageUrl: info.imageUrl,
        meta: info
      });
      toast(r.added ? 'Added to Favourites' : 'Removed from Favourites');
    };
    const dlMainBtn = el('button', 'iconBtn', episodes.length ? 'Download Season / Batch' : 'Check Offline / Download');
    dlMainBtn.onclick = () => openDownloadModal(info, episodes, seasonList[0] || 1);
    btns.append(playBtn, chromeButton(primaryTarget,primaryResumeSec), wlBtn, favBtn, dlMainBtn);
    right.append(btns);
    hero.append(poster, right);
    vc.append(hero);

    if (episodes.length || seasonList.length || episodeError) {
      const sHead = el('div', 'sectionHead');
      const heading = el('h2', '', episodes.length ? `Episodes (${episodes.length})` : 'Episodes');
      sHead.append(heading);

      dlMainBtn.onclick=()=>openDownloadModal(info, [...episodes], activeSeason, null, seasonList);
      let activeSeason = seasonList.includes(Number(primaryTarget.seasonNumber))
        ? Number(primaryTarget.seasonNumber)
        : (seasonList[0] || 1);

      const sTabs = el('div', 'seasonTabs');
      const epList = el('div');

      const drawSeason = () => {
        for (const tab of sTabs.querySelectorAll('.seasonTab')) {
          tab.classList.toggle('active', Number(tab.dataset.season) === activeSeason);
        }
        const list = episodes.filter((e) => Number(e.seasonNumber || 1) === activeSeason);
        heading.textContent = seasonList.length > 1
          ? `Season ${activeSeason} Episodes (${list.length})`
          : `Episodes (${list.length})`;
        epList.replaceChildren();

        if (!list.length && episodeError) {
          const errBox = el('div', 'panelBox');
          const rBtn = el('button', 'iconBtn', 'Retry Loading Episodes');
          rBtn.style.marginTop = '10px';
          rBtn.onclick = () => renderItemDetail(vc, info, true);
          errBox.append(el('p', 'muted', episodeError), rBtn);
          epList.append(errBox);
          return;
        }
        if (!list.length) {
          epList.append(el('p', 'muted', 'Loading episodes for this season…'));
          return;
        }

        list.forEach((ep, epIdx) => {
          const epProg = progressMap[`ott:${ep.key}`];
          const resumeAt = epProg && !epProg.completed && epProg.position_sec > 5 ? epProg.position_sec : 0;
          const row = el('div', 'epRow');
          const thumb = el('div', 'epThumb');
          const epFallback = info.backdropUrl || info.imageUrl || '';
          thumb.append(safeImg(ep.imageUrl || epFallback, ep.title, `E${ep.episodeNumber || ''}`, epFallback, { lazy: epIdx > 3 }));
          if (ep.duration) thumb.append(el('span', 'epDur', `${ep.duration} min`));
          if (epProg && epProg.duration_sec > 0 && epProg.position_sec > 3) {
            const bar = el('div', 'cardProg');
            const fill = el('i');
            fill.style.width = `${epProg.completed ? 100 : Math.min(100, Math.round((epProg.position_sec / epProg.duration_sec) * 100))}%`;
            bar.append(fill);
            thumb.append(bar);
          }

          const txt = el('div');
          const titleRow = el('div');
          const epNum = ep.episodeNumber ? `E${ep.episodeNumber} · ` : '';
          titleRow.append(el('b', '', `${epNum}${ep.title}`));
          if (epProg?.completed) titleRow.append(el('span', 'epDone', '✓ Watched'));
          txt.append(
            titleRow,
            el('div', 'epDesc', ep.description || ep.subtitle || '')
          );

          const actWrap = el('div', 'row');
          const epDlBtn = el('button', 'iconBtn', 'Offline');
          epDlBtn.title = 'Check download / Save episode';
          epDlBtn.onclick = () => openDownloadModal(ep, episodes, activeSeason, [ep]);
          const pBtn = el('button', 'primary', resumeAt ? `Resume (${Math.floor(resumeAt / 60)}m)` : 'Play');
          pBtn.onclick = () => playOttItem(ep, episodes, episodes.indexOf(ep), resumeAt);
          actWrap.append(chromeButton(ep,resumeAt), epDlBtn, pBtn);
          row.append(thumb, txt, actWrap);
          epList.append(row);
        });
      };

      seasonList.forEach((s) => {
        const b = el('button', 'seasonTab' + (s === activeSeason ? ' active' : ''), `Season ${s}`);
        b.dataset.season = String(s);
        b.onclick = async () => {
          activeSeason = s;
          drawSeason();
          const alreadyHave = episodes.some((e) => Number(e.seasonNumber || 1) === s);
          if (!alreadyHave) {
            try {
              const sRes = await api('api/ott/season', {
                contentId: info.showId || info.contentId || info.id,
                season: s,
                providerId: info.providerId,
                providerName: info.providerName
              });
              if (Array.isArray(sRes.episodes) && sRes.episodes.length) {
                const seen = new Set(episodes.map((x) => x.key));
                for (const ne of sRes.episodes) {
                  if (!seen.has(ne.key)) episodes.push(ne);
                }
                episodes.sort((a, b) => (Number(a.seasonNumber || 1) - Number(b.seasonNumber || 1)) || (Number(a.episodeNumber || 0) - Number(b.episodeNumber || 0)));
                Object.assign(progressMap, sRes.progressMap || {});
              }
            } catch (err) {
              toast(err.message || 'Could not load season episodes.');
            }
            drawSeason();
          }
        };
        sTabs.append(b);
      });
      if (seasonList.length) sHead.append(sTabs);
      vc.append(sHead, epList);
      drawSeason();
    }

    if (detail.related?.length) {
      renderShelf(vc, 'More Like This', detail.related.map((r) => ottCard(r)));
    }
  }

  async function renderLiveTv(vc, isGuideMode) {
    const fBar = el('div', 'filterBar');
    const qIn = el('input');
    qIn.type = 'search';
    qIn.placeholder = 'Filter channels by name, number or language…';
    qIn.value = state.liveState.search;
    const langSel = el('select');
    const langs = [...new Set(state.channels.map((c) => c.language).filter(Boolean))].sort();
    langSel.append(new Option('All Languages', ''), ...langs.map((l) => new Option(l, l)));
    langSel.value = state.prefs.language || '';
    const hdBtn = el('button', 'iconBtn' + (state.liveState.hdOnly ? ' chosen' : ''), 'HD Only');
    const planBtn = el('button', 'iconBtn' + (state.liveState.planOnly ? ' chosen' : ''), 'Included in Plan');
    const refBtn = el('button', 'iconBtn', 'Refresh Channels');
    fBar.append(qIn, langSel, hdBtn, planBtn, refBtn);
    vc.append(fBar);

    const grid = el('div', 'liveGrid');
    const catPane = el('div', 'livePane');
    const chPane = el('div', 'livePane');
    const detPane = el('div', 'livePane');
    grid.append(catPane, chPane, detPane);
    vc.append(grid);

    const favSet = new Set(state.prefs.favorites || []);

    function drawList() {
      const q = qIn.value.trim().toLowerCase();
      const lang = langSel.value;
      const list = state.channels.filter(
        (c) =>
          (!lang || c.language === lang) &&
          (!state.liveState.hdOnly || c.isHd) &&
          (!state.liveState.planOnly || !c.requiresSubscription) &&
          (!q || [c.name, showNum(c), c.group, c.language].join(' ').toLowerCase().includes(q))
      );

      const sets = new Map([
        ['All channels', list],
        ['Favourites', list.filter((c) => favSet.has(c.id))],
        ['Recent', (state.prefs.recents || []).map((id) => list.find((c) => c.id === id)).filter(Boolean)]
      ]);
      for (const g of [...new Set(list.map((c) => c.group))].sort()) {
        sets.set(g, list.filter((c) => c.group === g));
      }
      if (!sets.has(state.liveState.grouping)) state.liveState.grouping = 'All channels';

      catPane.replaceChildren();
      for (const [g, items] of sets) {
        const b = el('button', 'catBtn' + (g === state.liveState.grouping ? ' chosen' : ''));
        b.append(el('span', '', g), el('small', '', String(items.length)));
        b.onclick = () => { state.liveState.grouping = g; drawList(); };
        catPane.append(b);
      }

      const shown = sets.get(state.liveState.grouping) || [];
      chPane.replaceChildren();
      if (!shown.length) {
        chPane.append(el('p', 'muted', 'No channels match the current filters.'));
        detPane.replaceChildren(el('p', 'muted', 'Select a channel to view guide and stream options.'));
        return;
      }

      const selected = shown.find((c) => c.id === state.liveState.selected?.id) || shown[0];
      state.liveState.selected = selected;

      const frag = document.createDocumentFragment();
      for (const c of shown) {
        const row = el('button', 'chRow' + (c.id === selected.id ? ' active' : ''));
        const lg = el('span', 'chLogo');
        lg.append(safeImg(c.logoUrl, c.name, c.name.slice(0, 3)));
        const tx = el('span', 'chText');
        tx.append(el('b', '', c.name), el('small', '', `${c.group} · ${c.language}${c.isHd ? ' · HD' : ''}${c.isCatchup ? ' · Catch-up' : ''}`));
        row.append(el('span', 'chNum', showNum(c)), lg, tx);
        row.onclick = () => {
          state.liveState.selected = c;
          if (isGuideMode) drawList();
          else playChannel(c);
        };
        frag.append(row);
      }
      chPane.append(frag);
      drawChannelDetail(selected);
    }

    async function drawChannelDetail(ch) {
      detPane.replaceChildren(
        el('h3', '', `${showNum(ch)} · ${ch.name}`),
        el('p', 'muted', `${ch.group} · ${ch.language}${ch.requiresSubscription ? ' · Premium Pack' : ''}`)
      );
      const actRow = el('div', 'row');
      actRow.style.margin = '12px 0';
      const watchBtn = el('button', 'primary', 'Watch Live');
      watchBtn.onclick = () => playChannel(ch);
      const favBtn = el('button', 'iconBtn', favSet.has(ch.id) ? 'Unfavourite' : 'Favourite');
      favBtn.onclick = async () => {
        const r = await api('api/personal/favorite/toggle', { itemType: 'channel', itemId: ch.id, title: ch.name, imageUrl: ch.logoUrl });
        if (r.added) favSet.add(ch.id); else favSet.delete(ch.id);
        state.prefs.favorites = [...favSet];
        drawList();
      };
      actRow.append(watchBtn, favBtn);
      detPane.append(actRow, el('p', 'muted', 'Loading TV Guide…'));

      const epg = await api('api/guide', { id: ch.id, replay: isGuideMode || ch.isCatchup }).catch(() => []);
      if (state.liveState.selected?.id !== ch.id) return;
      detPane.lastChild.remove();

      const now = Date.now();
      const liveNow = epg.find((p) => p.startMs <= now && p.stopMs > now);
      if (liveNow) {
        const box = el('div', 'panelBox');
        box.append(el('small', 'muted', `NOW · ${fmtTime(liveNow.startMs)} – ${fmtTime(liveNow.stopMs)}`), el('h4', '', liveNow.title), el('p', 'muted', liveNow.description || ''));
        detPane.append(box);
      }

      const list = epg.filter((p) => p.startMs > now || (p.stopMs <= now && p.catchup && p.srno)).slice(0, isGuideMode ? 80 : 12);
      if (!list.length) detPane.append(el('p', 'muted', 'No EPG schedule available.'));
      for (const s of list) {
        const isPast = s.startMs <= now;
        const row = el('div', 'row');
        row.style.padding = '6px 0';
        row.style.borderBottom = '1px solid var(--soft)';
        row.append(el('small', 'muted', `${fmtDate(s.startMs)} ${fmtTime(s.startMs)}`), el('span', '', s.title));
        if (isPast) {
          const rep = el('button', 'iconBtn', 'Replay');
          rep.style.marginLeft = 'auto';
          rep.onclick = () => playChannel(ch, s.startMs, s.title);
          row.append(rep);
        }
        detPane.append(row);
      }
    }

    qIn.oninput = () => { state.liveState.search = qIn.value; drawList(); };
    langSel.onchange = () => { state.prefs.language = langSel.value; api('api/prefs/save', state.prefs).catch(() => {}); drawList(); };
    hdBtn.onclick = () => { state.liveState.hdOnly = !state.liveState.hdOnly; hdBtn.classList.toggle('chosen', state.liveState.hdOnly); drawList(); };
    planBtn.onclick = () => { state.liveState.planOnly = !state.liveState.planOnly; planBtn.classList.toggle('chosen', state.liveState.planOnly); drawList(); };
    refBtn.onclick = async () => {
      state.channels = await api('api/channels', { refresh: true }).catch(() => state.channels);
      drawList();
      toast('Channel list refreshed.');
    };
    drawList();
  }

  async function mountPaginatedBrowse(container, category, guard, emptyHint) {
    const PAGE_SIZE = 60;
    const fBar = el('div', 'filterBar');
    const qInput = el('input');
    qInput.type = 'search';
    qInput.placeholder = 'Filter by title, cast, director…';
    const provSel = el('select');
    provSel.append(new Option('All Providers', ''));
    const genreSel = el('select');
    genreSel.append(new Option('All Genres', ''));
    const langSel = el('select');
    langSel.append(new Option('All Languages', ''));
    const yearSel = el('select');
    yearSel.append(new Option('All Years', ''));
    const sortSel = el('select');
    sortSel.append(new Option('Recently Updated', 'recent'), new Option('Title A–Z', 'title'), new Option('Release Year', 'year'));
    const planBtn = el('button', 'iconBtn', 'Included in Plan');
    const countLabel = el('span', 'muted', 'Loading…');
    fBar.append(qInput, provSel, genreSel, langSel, yearSel, sortSel, planBtn, countLabel);
    container.append(fBar);

    const statusBox = el('div');
    const grid = el('div', 'shelf');
    const moreWrap = el('div', 'row');
    moreWrap.style.marginTop = '18px';
    const loadMoreBtn = el('button', 'iconBtn', 'Load more');
    loadMoreBtn.hidden = true;
    moreWrap.append(loadMoreBtn);
    container.append(statusBox, grid, moreWrap);

    let offset = 0;
    let total = 0;
    let planOnly = false;
    let loading = false;
    let reqGen = 0;
    let timer = null;

    function fillFacets(facets) {
      if (!facets) return;
      const keep = (sel, opts) => {
        const cur = sel.value;
        sel.replaceChildren(opts[0], ...opts.slice(1));
        if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
      };
      if (facets.providers?.length) {
        keep(provSel, [new Option('All Providers', ''), ...facets.providers.map((p) => new Option(`${p.name} (${p.cnt.toLocaleString()})`, p.id))]);
      }
      if (facets.genres?.length) {
        keep(genreSel, [new Option('All Genres', ''), ...facets.genres.map((g) => new Option(g, g))]);
      }
      if (facets.languages?.length) {
        keep(langSel, [new Option('All Languages', ''), ...facets.languages.map((l) => new Option(l, l))]);
      }
      if (facets.years?.length) {
        keep(yearSel, [new Option('All Years', ''), ...facets.years.map((y) => new Option(y, y))]);
      }
    }

    async function fetchPage(reset = false) {
      if (loading && !reset) return;
      const myGen = ++reqGen;
      if (reset) {
        offset = 0;
        grid.replaceChildren();
        statusBox.replaceChildren();
        loadMoreBtn.hidden = true;
      }
      loading = true;
      loadMoreBtn.disabled = true;
      if (offset === 0) countLabel.textContent = 'Loading catalogue…';
      else loadMoreBtn.textContent = 'Loading…';

      try {
        const res = await api('api/ott/browse', {
          category,
          providerId: provSel.value,
          genre: genreSel.value,
          language: langSel.value,
          year: yearSel.value,
          query: qInput.value.trim(),
          sort: sortSel.value,
          planOnly,
          offset,
          limit: PAGE_SIZE,
          includeFacets: offset === 0
        }, { signal: guard.signal });
        if (guard.isStale() || myGen !== reqGen) return;

        const items = res.items || [];
        total = Number(res.total || 0);
        if (offset === 0) fillFacets(res.facets);

        const frag = document.createDocumentFragment();
        const firstPage = offset === 0;
        items.forEach((it, idx) => frag.append(ottCard(it, { eager: firstPage && idx < 16 })));
        grid.append(frag);
        offset += items.length;

        const partialTag = res.indexer?.running ? ' · Indexing more…' : '';
        countLabel.textContent = `Showing ${offset.toLocaleString()} of ${total.toLocaleString()} titles${partialTag}`;
        loadMoreBtn.hidden = !res.hasMore && offset >= total;
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = `Load next ${Math.min(PAGE_SIZE, total - offset)} (${(total - offset).toLocaleString()} remaining)`;

        if (offset === 0 && total === 0) {
          const msg = res.indexer?.running
            ? `Background indexing in progress (${res.indexer.currentProvider || 'OTT'}). Titles will appear automatically.`
            : emptyHint;
          const box = el('div', 'panelBox');
          box.append(el('p', '', msg));
          if (!res.indexer?.running && (provSel.value || genreSel.value || langSel.value || yearSel.value || qInput.value.trim() || planOnly)) {
            const clr = el('button', 'iconBtn', 'Reset Filters');
            clr.style.marginTop = '10px';
            clr.onclick = () => {
              provSel.value = ''; genreSel.value = ''; langSel.value = ''; yearSel.value = ''; qInput.value = ''; planOnly = false;
              planBtn.classList.remove('chosen');
              fetchPage(true);
            };
            box.append(clr);
          }
          statusBox.replaceChildren(box);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || guard.isStale() || myGen !== reqGen) return;
        countLabel.textContent = 'Load failed';
        const errBox = el('div', 'panelBox');
        const rBtn = el('button', 'iconBtn', 'Retry');
        rBtn.style.marginTop = '10px';
        rBtn.onclick = () => fetchPage(offset === 0);
        errBox.append(el('p', '', err.message || 'Could not load titles.'), rBtn);
        statusBox.replaceChildren(errBox);
        loadMoreBtn.disabled = false;
      } finally {
        if (myGen === reqGen) loading = false;
      }
      return { total };
    }

    qInput.oninput = () => { clearTimeout(timer); timer = setTimeout(() => fetchPage(true), 180); };
    provSel.onchange = () => fetchPage(true);
    genreSel.onchange = () => fetchPage(true);
    langSel.onchange = () => fetchPage(true);
    yearSel.onchange = () => fetchPage(true);
    sortSel.onchange = () => fetchPage(true);
    planBtn.onclick = () => { planOnly = !planOnly; planBtn.classList.toggle('chosen', planOnly); fetchPage(true); };
    loadMoreBtn.onclick = () => fetchPage(false);
    return fetchPage(true);
  }

  async function renderOttCategoryView(vc, title, category, guard = { isStale: () => false }) {
    const head = el('div', 'sectionHead');
    const titleEl = el('h2', '', title);
    head.append(titleEl);
    vc.append(head);
    const res = await mountPaginatedBrowse(
      vc,
      category,
      guard,
      'No indexed titles match this category yet. Open OTT Add-ons to sync your active providers.'
    );
    if (!guard.isStale() && res) {
      titleEl.textContent = `${title} (${res.total.toLocaleString()})`;
    }
  }

  async function renderCombinedCategory(vc, title, channelGroup, category, guard = { isStale: () => false }) {
    const chs = state.channels.filter((c) => c.group.toLowerCase().includes(channelGroup.toLowerCase()));
    vc.append(el('h2', '', title));
    if (chs.length) renderShelf(vc, `${title} Live Channels`, chs.map(channelCard), { horizontal: true });
    const ottHead = el('div', 'sectionHead');
    const h3 = el('h2', '', `${title} On Demand`);
    ottHead.append(h3);
    vc.append(ottHead);
    const res = await mountPaginatedBrowse(
      vc,
      category,
      guard,
      'No on-demand titles match the selected filters in this category.'
    );
    if (!guard.isStale() && res) {
      h3.textContent = `${title} On Demand (${res.total.toLocaleString()})`;
    }
  }

  // --- Universal Search ---
  async function renderSearchView(vc, query, guard = { isStale: () => false }) {
    const fBar = el('div', 'filterBar');
    const qIn = el('input');
    qIn.type = 'search';
    qIn.value = query;
    qIn.placeholder = 'Search movies, series, documentaries, channels, cast, directors…';
    qIn.style.minWidth = '320px';
    const typeSel = el('select');
    typeSel.append(new Option('All Types', ''), new Option('Live TV', 'live'), new Option('Movies', 'movie'), new Option('Series', 'series'), new Option('Documentaries', 'doc'));
    const langSel = el('select');
    langSel.append(new Option('All Languages', ''), ...['English', 'Hindi', 'Tamil', 'Telugu', 'Bengali', 'Marathi', 'Malayalam', 'Kannada', 'Punjabi'].map((l) => new Option(l, l)));
    const statusSpan = el('span', 'muted', '');
    fBar.append(qIn, typeSel, langSel, statusSpan);
    vc.append(fBar);

    const histBox = el('div', 'row');
    const out = el('div');
    vc.append(histBox, out);

    async function run() {
      const q = qIn.value.trim();
      const [res, hist] = await Promise.all([
        api('api/search', { query: q, filters: { contentType: typeSel.value, language: langSel.value }, limit: 150 }, { signal: guard.signal }),
        api('api/search/history', {}, { signal: guard.signal }).catch(() => ({ history: [] }))
      ]);
      if (guard.isStale()) return;
      statusSpan.textContent = `${res.totalMatches || 0} results · ${res.indexedCount || 0} OTT titles indexed${res.indexer?.running ? ' (indexing…)' : ''}`;
      histBox.replaceChildren();
      if (hist.history?.length) {
        histBox.append(el('small', 'muted', 'Recent:'));
        hist.history.slice(0, 8).forEach((h) => {
          const b = el('button', 'iconBtn', h.query);
          b.onclick = () => { qIn.value = h.query; run(); };
          histBox.append(b);
        });
        const clr = el('button', 'iconBtn', 'Clear');
        clr.onclick = async () => { await api('api/search/history', { clear: true }); run(); };
        histBox.append(clr);
      }

      out.replaceChildren();
      if (res.providers?.length) renderShelf(out, 'Matching OTT Providers', res.providers.map(providerCard));
      if (res.channels?.length) renderShelf(out, `Live TV Channels (${res.channels.length})`, res.channels.map(channelCard));
      if (res.items?.length) renderShelf(out, `OTT Movies, Series & Documentaries (${res.items.length})`, res.items.map((it) => ottCard(it)), { horizontal: false });
      if (!res.totalMatches) out.append(el('p', 'muted', q ? 'No matches found. Try partial keywords or sync OTT add-ons.' : 'Type a keyword above to search across all Live TV & OTT catalogues.'));
    }

    qIn.oninput = run;
    typeSel.onchange = run;
    langSel.onchange = run;
    await run();
  }

  $('globalSearch').oninput = () => {
    clearTimeout(state.suggestTimer);
    const q = $('globalSearch').value.trim();
    if (!q) { visible('searchSuggest', false); return; }
    state.suggestTimer = setTimeout(async () => {
      const res = await api('api/search', { query: q, limit: 8 }).catch(() => null);
      if (!res || !$('globalSearch').value.trim()) return;
      const box = $('searchSuggest');
      box.replaceChildren();
      for (const p of (res.providers || []).slice(0, 2)) {
        const b = el('button', 'suggestItem', p.name);
        b.append(el('small', '', 'OTT Provider'));
        b.onclick = () => { visible('searchSuggest', false); navigate('provider', { provider: p }); };
        box.append(b);
      }
      for (const c of (res.channels || []).slice(0, 4)) {
        const b = el('button', 'suggestItem', `${showNum(c)} · ${c.name}`);
        b.append(el('small', '', 'Live TV'));
        b.onclick = () => { visible('searchSuggest', false); playChannel(c); };
        box.append(b);
      }
      for (const it of (res.items || []).slice(0, 6)) {
        const b = el('button', 'suggestItem', it.title);
        b.append(el('small', '', it.providerName || 'OTT'));
        b.onclick = () => { visible('searchSuggest', false); openOttDetail(it); };
        box.append(b);
      }
      visible('searchSuggest', box.children.length > 0);
    }, 140);
  };
  $('globalSearch').onkeydown = (e) => {
    if (e.key === 'Enter') {
      visible('searchSuggest', false);
      navigate('search', { query: $('globalSearch').value.trim() });
    }
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.searchWrap')) visible('searchSuggest', false);
  });

  // --- Continue Watching, Watchlist, Favourites ---
  async function renderContinueWatching(vc) {
    const home = await api('api/personal/home').catch(() => ({ continueWatching: [] }));
    const head = el('div', 'sectionHead');
    head.append(el('h2', '', 'Continue Watching'));
    const clr = el('button', 'iconBtn', 'Clear History');
    clr.onclick = async () => { await api('api/personal/history/clear'); renderCurrentView(); };
    head.append(clr);
    vc.append(head);

    if (!home.continueWatching?.length) return vc.append(el('p', 'muted', 'Nothing in Continue Watching yet.'));
    const grid = el('div', 'shelf');
    home.continueWatching.forEach((cw) => {
      grid.append(
        ottCard(
          { ...(cw.meta || {}), key: cw.media_key.replace(/^ott:/, ''), title: cw.title, imageUrl: cw.image_url, providerName: cw.subtitle },
          {
            poster: false,
            progress: cw,
            showDownloadAction: true,
            onRemove: async () => {
              await api('api/personal/progress', { removeKey: cw.media_key });
              renderCurrentView();
            }
          }
        )
      );
    });
    vc.append(grid);
  }

  async function renderWatchlist(vc) {
    const home = await api('api/personal/home').catch(() => ({ watchlist: [] }));
    vc.append(el('h2', '', 'My Watchlist'));
    if (!home.watchlist?.length) return vc.append(el('p', 'muted', 'Save movies, series, or documentaries to watch later.'));
    const grid = el('div', 'shelf');
    grid.style.marginTop = '14px';
    home.watchlist.forEach((w) => grid.append(ottCard({ ...(w.meta || {}), key: w.item_id, title: w.title, imageUrl: w.image_url })));
    vc.append(grid);
  }

  async function renderFavorites(vc) {
    const home = await api('api/personal/home').catch(() => ({ favorites: [] }));
    vc.append(el('h2', '', 'Favourites'));
    const chFavs = (home.favorites || []).filter((f) => f.item_type === 'channel').map((f) => state.channels.find((c) => c.id === f.item_id)).filter(Boolean);
    const ottFavs = (home.favorites || []).filter((f) => f.item_type === 'ott').map((f) => ({ ...(f.meta || {}), key: f.item_id, title: f.title, imageUrl: f.image_url }));
    if (chFavs.length) renderShelf(vc, 'Favourite Channels', chFavs.map(channelCard));
    if (ottFavs.length) renderShelf(vc, 'Favourite OTT Titles', ottFavs.map((it) => ottCard(it)), { horizontal: false });
    if (!chFavs.length && !ottFavs.length) vc.append(el('p', 'muted', 'No favourites added yet.'));
  }

  // --- Account & Settings ---
  async function renderAccount(vc) {
    const subs = (state.subscriptions = await api('api/subscriptions').catch(() => state.subscriptions));
    vc.append(el('h2', '', 'My Jio Account & Subscriptions'));

    const actRow = el('div', 'row');
    actRow.style.margin = '12px 0';
    const refBtn = el('button', 'primary', 'Refresh Subscriptions');
    refBtn.onclick = async () => { state.subscriptions = await api('api/subscriptions', { refresh: true }); renderCurrentView(); };
    const switchBtn = el('button', 'iconBtn', 'Switch Account / Sign Out');
    switchBtn.onclick = async () => { await api('api/auth/logout'); resetToLogin(); };
    actRow.append(refBtn, switchBtn);
    vc.append(actRow);

    if (subs.plans?.length) {
      for (const p of subs.plans) {
        const box = el('div', 'panelBox');
        box.append(
          el('h3', '', p.name || 'Active Jio Plan'),
          el('p', 'muted', `Status: ${p.status || 'Active'}${p.validTill ? ` · Valid till: ${p.validTill}` : ''} · ${p.providerCount || 0} OTT partners`)
        );
        vc.append(box);
      }
    } else {
      vc.append(el('div', 'panelBox', 'Signed in with your Jio account. No extra premium OTT bundle metadata was returned by the plans endpoint.'));
    }

    if (subs.entitledProviders?.length) {
      renderShelf(vc, 'Eligible OTT Add-ons', subs.entitledProviders.map(providerCard), { horizontal: false });
    }
  }

  async function renderSettings(vc) {
    vc.append(el('h2', '', 'Settings & Diagnostics'));
    const box = el('div', 'panelBox');
    box.style.maxWidth = '520px';
    box.style.marginTop = '14px';

    const themeSel = el('select');
    themeSel.append(new Option('Dark Theme', 'dark'), new Option('Light Theme', 'light'));
    themeSel.value = state.prefs.theme || 'dark';
    themeSel.onchange = () => {
      state.prefs.theme = themeSel.value;
      document.body.classList.toggle('light', state.prefs.theme === 'light');
      api('api/prefs/save', state.prefs).catch(() => {});
    };

    const liveSource = el('select');
    liveSource.setAttribute('aria-label','Live TV Stream');
    liveSource.append(new Option('Standard (2.3.0)', 'standard'), new Option('Classic (1.3.1)', 'classic'));
    liveSource.value = state.prefs.classicLive === true ? 'classic' : 'standard';
    liveSource.onchange = async () => {
      const prev = state.prefs.classicLive === true;
      liveSource.disabled = true;
      state.prefs.classicLive = liveSource.value === 'classic';
      try { await api('api/prefs/save',state.prefs); }
      catch { state.prefs.classicLive = prev; liveSource.value = prev ? 'classic' : 'standard'; window.alert('Could not save Live TV Stream. Please retry.'); }
      finally { liveSource.disabled = false; }
    };
    const qSel = el('select');
    ['auto', '1080', '720', '480', '360', '270', '240'].forEach((q) => qSel.append(new Option(q === 'auto' ? 'Auto Quality' : `${q}p`, q)));
    qSel.value = state.prefs.quality || 'auto';
    qSel.onchange = () => { state.prefs.quality = qSel.value; api('api/prefs/save', state.prefs).catch(() => {}); };

    const audioSel = el('select');
    [
      ['hi', 'Hindi (Default)'],
      ['en', 'English'],
      ['pa', 'Punjabi'],
      ['bn', 'Bengali'],
      ['ta', 'Tamil'],
      ['te', 'Telugu'],
      ['ml', 'Malayalam'],
      ['kn', 'Kannada'],
      ['mr', 'Marathi'],
      ['original', 'Stream Default / Original']
    ].forEach(([code, labelText]) => audioSel.append(new Option(labelText, code)));
    audioSel.value = state.prefs.audioLanguage || 'hi';
    audioSel.onchange = () => { state.prefs.audioLanguage = audioSel.value; api('api/prefs/save', state.prefs).catch(() => {}); };

    const subSel = el('select');
    [['en', 'English'], ['hi', 'Hindi'], ['off', 'Off']].forEach(([code, labelText]) => subSel.append(new Option(labelText, code)));
    subSel.value = state.prefs.subtitleLanguage || 'en';
    subSel.onchange = () => { state.prefs.subtitleLanguage = subSel.value; api('api/prefs/save', state.prefs).catch(() => {}); };

    const clrCacheBtn = el('button', 'iconBtn', 'Clear OTT Catalogue Cache');
    clrCacheBtn.onclick = async () => { await api('api/cache/clear'); toast('Catalogue cache cleared.'); };

    const diagBtn = el('button', 'iconBtn', 'Export Redacted Diagnostic Report');
    diagBtn.onclick = async () => {
      const rep = await api('api/diagnostics/export');
      rep.playbackTiming=window.vbxPlaybackStats?.();
      const blob = new Blob([JSON.stringify(rep, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'vbx-live-diagnostics.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    };

    const aboutBtn = el('button', 'iconBtn', 'About & Third-Party Licences');
    aboutBtn.onclick = async () => {
      $('about').showModal();
      label('copy', await fetch('/licences.txt').then((r) => r.text()).catch(() => ''));
    };

    const art = el('select');
    for(const [value,name] of [['saver','Data Saver'],['balanced','Balanced'],['high','High Quality']]) art.append(new Option(name,value));
    art.value=state.prefs.artMode || 'balanced';
    art.onchange=async()=>{
      const prior=state.prefs.artMode||'balanced';
      state.prefs.artMode=art.value;
      try{await api('api/prefs/save',state.prefs);toast('Image quality saved for the next page.');}
      catch(e){art.value=state.prefs.artMode=prior;toast(e.message);}
    };
    const clearImages=el('button','iconBtn','Clear cached images');
    clearImages.onclick=async()=>{try{await api('api/artwork/clear');toast('Disk image cache cleared.');}catch(e){toast(e.message)}};
    box.append(
      el('label','','Poster and logo quality'), art, clearImages,
      el('label', '', 'Appearance'), themeSel,
      el('div', '', ''), el('label', '', 'Default Picture Quality'), qSel,
      el('div', '', ''), el('label', '', 'Live TV Stream'), liveSource,
      el('div', '', ''), el('label', '', 'Preferred Audio Language'), audioSel,
      el('div', '', ''), el('label', '', 'Preferred Subtitle Language'), subSel,
      el('div', 'row', ''), clrCacheBtn, diagBtn, aboutBtn
    );
    vc.append(box);
  }

  // --- Downloads Manager, Availability Checker & Offline Playback ---
  function fmtBytes(bytes) {
    const n = Number(bytes || 0);
    if (!n || n <= 0) return 'Unknown';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function fmtEta(sec) {
    const s = Number(sec || 0);
    if (!s || s <= 0) return '';
    if (s < 60) return `${s}s left`;
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}m ${r}s left`;
  }

  async function playOfflineDownload(dl) {
    if (!dl || dl.status === 'expired') {
      toast('Offline licence expired. Reconnect to internet to renew.');
      return;
    }
    const seriesPeers = dl.seriesName
      ? state.downloads
          .filter((d) => d.status === 'completed' && d.fileExists && d.seriesName === dl.seriesName)
          .sort((a, b) => (a.seasonNum - b.seasonNum) || (a.episodeNum - b.episodeNum))
      : [];
    const epIdx = Math.max(0, seriesPeers.findIndex((p) => p.downloadId === dl.downloadId));
    const prog = state.dlProgressMap?.[`off:${dl.downloadId}`];
    const resumeAt = prog && !prog.completed && prog.position_sec > 2 ? prog.position_sec : 0;
    window.VBXPlayer.play({
      kind: 'offline',
      download: dl,
      item: { title: dl.title, seriesName: dl.seriesName, providerId: dl.providerId, providerName: dl.providerName, durationSec: dl.durationSec, imageUrl: dl.posterUrl, seasonNumber: dl.seasonNum, episodeNumber: dl.episodeNum },
      episodes: seriesPeers,
      epIndex: epIdx,
      resumeSec: resumeAt,
      mediaKey: `off:${dl.downloadId}`,
      preferredAudio: dl.audioLang || state.prefs.audioLanguage || 'hi',
      preferredSub: dl.subtitleLang || state.prefs.subtitleLanguage || 'en',
      subtitleSize: state.prefs.subtitleSize || 'medium',
      subtitleBg: state.prefs.subtitleBg || 'box'
    });
  }

  $('dlDlgClose').onclick = () => $('dlDialog').close();

  let dlSequence=0;
  async function openDownloadModal(item, allEpisodes = [], activeSeason = 1, initialSubset = null, seasonIds=[]) {
    let seq=++dlSequence;
    let selected=new Set();
    const dlg = $('dlDialog');
    const body = $('dlDlgBody');
    const startBtn = $('dlDlgStart');
    $('dlDlgTitle').textContent = allEpisodes.length > 1 && !initialSubset ? `Download ${item.seriesName || item.title}` : `Download · ${item.title}`;
    startBtn.hidden = true;
    body.replaceChildren(el('p', 'muted', 'Checking provider download permissions and Windows CDM capabilities…'));
    if (!dlg.open) dlg.showModal();

    const isSeriesBatch = allEpisodes.length > 0 || seasonIds.length>0;
    let scope = initialSubset ? 'selected' : isSeriesBatch ? 'season' : 'single';
    let destDir = state.dlSettings?.askEveryTime ? '' : state.dlSettings?.defaultDir || '';
    let rememberDefault = state.dlSettings?.askEveryTime===false;
    let chosenQuality = 'best';
    
    let spaceInfo = null;
    let availData = null;

    const resolveTargetList = () => {
      if (initialSubset && scope === 'selected') return initialSubset;
      if (!isSeriesBatch) return [item];
      if (scope === 'season') return allEpisodes.filter((e) => Number(e.seasonNumber || 1) === Number(activeSeason));
      if (scope === 'all') return allEpisodes;
      return [allEpisodes[0] || item];
    };

    async function inspect() {
      const version=seq=++dlSequence;
      startBtn.hidden = true;
      body.replaceChildren(el('p', 'muted', 'Checking live download rights and offline licence availability…'));
      try {
        if(scope==='all' && seasonIds.length>1) {
          for(const season of seasonIds) {
            if(!dlg.open||version!==dlSequence) return;
            if(allEpisodes.some(e=>Number(e.seasonNumber||1)===Number(season))) continue;
            body.textContent='Loading episodes for season '+season+'…';
            const page=await api('api/ott/season',{contentId:item.showId||item.contentId||item.id,providerId:item.providerId,providerName:item.providerName,season});
            if(!page.episodes?.length)throw Error('Could not load season '+season+'. Retry or choose one season.');
            const ids=new Set(allEpisodes.map(e=>e.key));
            for(const ep of page.episodes) if(!ids.has(ep.key)) allEpisodes.push(ep);
          }
        }
        const targets=resolveTargetList();
        if(!targets.length) throw Error('No episodes loaded for this season yet. Retry when available.');
        const dlSettingsRes=await api('api/downloads/settings',{checkDir:destDir||undefined});
        if(dlSettingsRes.settings)state.dlSettings=dlSettingsRes.settings;
        if(!destDir && !dlSettingsRes.settings?.askEveryTime)destDir=dlSettingsRes.settings?.defaultDir||'';
        const results=[];
        for(let i=0;i<targets.length;i+=8) {
          if(!dlg.open||version!==dlSequence)return;
          body.textContent='Checking download availability · '+(i+1)+'–'+Math.min(i+8,targets.length)+' of '+targets.length;
          const items=targets.slice(i,i+8).map(t=>Object.fromEntries(['key','id','title','providerId','providerName','seriesName','showId','contentId','channelId','streamType','subCategoryId','seasonNumber','episodeNumber','durationSec','isPermittedSample'].map(k=>[k,t[k]])));
          const page=await api('api/downloads/check-availability',{items});
          results.push(...page.results);
        }
        if(!dlg.open||version!==dlSequence)return;
        const ready=results.filter(r=>r.downloadable&&!r.isDuplicate);
        selected=new Set(ready.map(r=>r.ticket));
        const summary={eligibleCount:ready.length,duplicateCount:results.filter(r=>r.isDuplicate).length,streamingOnlyCount:results.filter(r=>!r.downloadable&&!r.isDuplicate).length,partnerOnlyCount:0,estimatedBytes:ready.reduce((n,r)=>n+r.estimatedBytes,0)};
        availData={results,summary};
        spaceInfo=destDir?await api('api/downloads/space',{dir:destDir,requiredBytes:0}).catch(()=>null):null;
        if(!dlg.open||version!==dlSequence)return;
        renderModal();
      } catch (err) {
        if(!dlg.open||version!==dlSequence)return;
        body.replaceChildren();
        const box = el('div', 'panelBox');
        box.append(el('p', '', err.message || 'Could not verify availability right now.'));
        const retry = el('button', 'iconBtn', 'Check Availability Again');
        retry.style.marginTop = '10px';
        retry.onclick = inspect;
        box.append(retry);
        body.append(box);
      }
    }

    function renderModal() {
      body.replaceChildren();
      const { results = [], summary = {} } = availData || {};

      if (isSeriesBatch && (allEpisodes.length > 1 || seasonIds.length>1)) {
        const scopeRow = el('div', 'row');
        scopeRow.style.marginBottom = '12px';
        const scopeSel = el('select');
        if (initialSubset) scopeSel.append(new Option(`Selected (${initialSubset.length})`, 'selected'));
        scopeSel.append(new Option(`Season ${activeSeason}`, 'season'), new Option(seasonIds.length>1?'All seasons':'All loaded episodes', 'all'));
        scopeSel.value = scope;
        scopeSel.onchange = () => { scope = scopeSel.value; inspect(); };
        scopeRow.append(el('label', '', 'Scope:'), scopeSel);
        body.append(scopeRow);
      }

      const first = results.find(r=>r.downloadable&&!r.isDuplicate) || results[0] || {};
      const badgeCls = summary.eligibleCount > 0 ? 'statusTag' : first.subMode === 'partner_only' ? 'statusTag warn' : 'statusTag err';
      const modeHeadline =
        summary.eligibleCount > 0
          ? `${summary.eligibleCount} downloadable · ${summary.streamingOnlyCount + summary.partnerOnlyCount} unavailable · ${summary.duplicateCount} already saved`
          : first.modeLabel || 'Streaming Only on Windows (Mode C)';

      const infoBox = el('div', 'panelBox');
      infoBox.append(el('span', badgeCls, modeHeadline));
      const pReason = el('p', '', results.every(x=>x.isDuplicate)?'Already in Downloads. Open Downloads to play or resume.':first.reason || 'Selected titles can be saved to disk.');
      pReason.style.marginTop = '10px';
      infoBox.append(pReason);

      const actSubRow = el('div', 'row');
      actSubRow.style.marginTop = '10px';
      const recheckBtn = el('button', 'iconBtn', 'Check Availability (Retry)');
      recheckBtn.onclick = inspect;
      actSubRow.append(recheckBtn);
      if (first.externalUrl) {
        const extBtn = el('button', 'iconBtn', `Open ${item.providerName || 'Partner'} Website`);
        extBtn.onclick = () => window.open(first.externalUrl, '_blank', 'noopener,noreferrer');
        actSubRow.append(extBtn);
      }
      infoBox.append(actSubRow);
      body.append(infoBox);

      // Item-by-item breakdown for multi-item batches
      if (results.length > 1) {
        const listBox = el('div', 'panelBox');
        listBox.style.maxHeight = '160px';
        listBox.style.overflow = 'auto';
        listBox.append(el('h4', '', `Batch Summary (${results.length} items)`));
        for (const r of results) {
          const row = el('div', 'dlMetaRow');
          row.style.marginTop = '6px';
          if(r.downloadable&&!r.isDuplicate) {
            const cb=el('input');cb.type='checkbox';cb.checked=selected.has(r.ticket);
            cb.setAttribute('aria-label','Download '+r.title);
            cb.onchange=()=>{if(cb.checked)selected.add(r.ticket);else selected.delete(r.ticket);refreshChoice()};
            row.append(cb);
          }
          row.append(
            el('b', '', r.title),
            el('span', '', r.isDuplicate ? 'Already saved' : r.downloadable ? `Ready (${fmtBytes(r.estimatedBytes)})` : (r.subMode === 'partner_only' ? 'Partner App' : r.recoverable?'Retry':'Unavailable'))
          );
          listBox.append(row);
        }
        body.append(listBox);
      }

      const eligibleResults=results.filter(r=>r.downloadable&&!r.isDuplicate);
      if(!eligibleResults.length){startBtn.hidden=true;return}
      startBtn.hidden=false;
      const optBox=el('div','panelBox');
      const qSel=el('select');
      qSel.append(new Option('Best available per title','best'));
      for(const q of first.qualities || []) {
        if(q.id!=='best' && eligibleResults.every(r=>r.qualities.some(x=>x.id===q.id))) qSel.append(new Option(q.label,q.id));
      }
      if(![...qSel.options].some(o=>o.value===chosenQuality))chosenQuality='best';
      qSel.value=chosenQuality;
      qSel.onchange=()=>{chosenQuality=qSel.value;refreshChoice()};
      const aSel=el('div','muted','Includes the tracks supplied with each file.');
      const qualityFor=r=>chosenQuality==='best'?r.qualities[0]:r.qualities.find(q=>q.id===chosenQuality);
      const folderRow = el('div', 'row');
      folderRow.style.marginTop = '10px';
      const pathInput = el('input');
      pathInput.type = 'text';
      pathInput.placeholder = 'Choose folder (E:, F:, custom directory)…';
      pathInput.value = destDir;
      pathInput.style.flex = '1';
      pathInput.onchange = async () => {
        destDir = pathInput.value.trim();
        spaceInfo = destDir ? await api('api/downloads/space', { dir: destDir, requiredBytes: 0 }).catch(() => null) : null;
        renderModal();
      };
      const browseBtn = el('button', 'iconBtn', 'Browse Folder…');
      browseBtn.onclick = async () => {
        const picked = await api('api/downloads/pick-folder', { initialDir: destDir, requiredBytes: 0 }).catch((e) => { toast(e.message); return null; });
        if (picked?.path) {
          destDir = picked.path;
          spaceInfo = picked.space;
          renderModal();
        }
      };
      folderRow.append(pathInput, browseBtn);

      const remLabel = el('label', 'remember');
      const remChk = el('input');
      remChk.type = 'checkbox';
      remChk.checked = rememberDefault;
      remChk.onchange = () => { rememberDefault = remChk.checked; };
      remLabel.append(remChk, el('span', '', 'Remember this folder as default'));

      const spaceText = spaceInfo
        ? spaceInfo.ok
          ? `Free disk space: ${fmtBytes(spaceInfo.freeBytes)} · Est. download: ${fmtBytes(summary.estimatedBytes)}`
          : `Folder warning: ${spaceInfo.message}`
        : `Est. download size: ${fmtBytes(summary.estimatedBytes)}`;

      optBox.append(
        el('label', '', 'Quality & Estimated Size'), qSel,
        el('div', '', ''), el('label', '', 'Audio Language'), aSel,
        folderRow,
        el('p', spaceInfo && !spaceInfo.ok ? '' : 'muted', spaceText),
        remLabel
      );
      body.append(optBox);

      function refreshChoice(){
        const chosen=eligibleResults.filter(r=>selected.has(r.ticket));
        const sizes=chosen.map(r=>qualityFor(r).sizeBytes);
        const total=sizes.reduce((a,b)=>a+b,0);
        const known=sizes.every(x=>x>0);
        const low=spaceInfo && spaceInfo.freeBytes<total;
        if(spaceInfo&&!spaceInfo.ok){optBox.querySelector("p").textContent=spaceInfo.message;startBtn.disabled=true;return}
        optBox.querySelector('p').textContent=(spaceInfo?'Free: '+fmtBytes(spaceInfo.freeBytes)+' · ':'')+'Selected: '+chosen.length+' · Size: '+(known?fmtBytes(total):'Unknown')+(low?' · Insufficient space':'');
        startBtn.disabled=!destDir||!chosen.length||low||Boolean(spaceInfo&&!spaceInfo.ok);
        startBtn.textContent='Download selected ('+chosen.length+')';
      }
      refreshChoice();
      startBtn.onclick=async()=>{
        const payloadItems=eligibleResults.filter(r=>selected.has(r.ticket)).map(r=>({ticket:r.ticket,quality:qualityFor(r).id}));
        if(!payloadItems.length||!destDir)return;
        let done=0;
        const runEnqueue=async (bypassMetered=false)=>{
          startBtn.disabled=true;
          try {
            while(done<payloadItems.length){
              if(!dlg.open||seq!==dlSequence)return;
              const batch=payloadItems.slice(done,done+16);
              const res=await api('api/downloads/enqueue',{items:batch,destDir,rememberDefault,bypassMetered});
              state.downloads=res.items||state.downloads;
              done+=batch.length;
            }
            refreshDlNavBadge();
            dlg.close();
            toast('Queued '+done+' offline download(s)');
          } finally {if(dlg.open && seq===dlSequence) refreshChoice()}
        };
        try {
          await runEnqueue(false);
        } catch (err) {
          if (/metered/i.test(err.message || '')) {
            const ovBox = el('div', 'panelBox');
            ovBox.style.marginTop = '10px';
            const ovBtn = el('button', 'primary', 'Download Anyway on Metered Connection');
            ovBtn.style.marginTop = '8px';
            ovBtn.onclick = async () => {
              try { await runEnqueue(true); } catch (e2) { toast(e2.message); }
            };
            ovBox.append(el('p', '', err.message), ovBtn);
            body.append(ovBox);
          } else {
            toast(err.message);
          }
        }
      };
    }

    await inspect();
  }

  async function renderDownloadsView(vc, guard = { isStale: () => false }, offlineBanner = false) {
    const res = await api('api/downloads/list', {}, { signal: guard.signal }).catch(() => ({ items: state.downloads, settings: state.dlSettings }));
    if (guard.isStale()) return;
    state.downloads = Array.isArray(res.items) ? res.items : [];
    if (res.progressMap) state.dlProgressMap = res.progressMap;
    state.dlSettings = res.settings || state.dlSettings;
    state.dlPausedForPlayback = Boolean(res.pausedForPlayback);
    refreshDlNavBadge();

    if (offlineBanner) {
      const offNotice = el('div', 'panelBox');
      offNotice.append(el('span', 'statusTag warn', 'Offline Mode'), el('p', '', 'Showing your locally saved downloads. Playback and seeking work without an internet connection.'));
      vc.append(offNotice);
    }

    const head = el('div', 'sectionHead');
    head.append(el('h2', '', `Downloads (${state.downloads.length})`));
    const topBtns = el('div', 'row');
    const pAll = el('button', 'iconBtn', 'Pause All');
    pAll.onclick = async () => { state.downloads = (await api('api/downloads/action', { action: 'pause-all' })).items; refreshDlNavBadge(); renderDownloadsView(vc, guard); };
    const rAll = el('button', 'iconBtn', 'Resume All');
    rAll.onclick = async () => { state.downloads = (await api('api/downloads/action', { action: 'resume-all' })).items; refreshDlNavBadge(); renderDownloadsView(vc, guard); };
    const setToggle = el('button', 'iconBtn' + (state.dlShowSettings ? ' chosen' : ''), 'Download Settings');
    setToggle.onclick = () => { state.dlShowSettings = !state.dlShowSettings; renderDownloadsView(vc, guard); };
    const sampleBtn = el('button', 'iconBtn', 'Download Sample Clip');
    sampleBtn.title = 'Download Permitted Offline Test Sample (Not Jio OTT)';
    sampleBtn.onclick = () => openDownloadModal({
      isPermittedSample: true,
      key: 'sample:offline:vbx22',
      providerId: 'vbx-sample',
      providerName: 'VBX Permitted Sample',
      title: 'Offline Playback Verification Sample',
      durationSec: 6,
      downloadUrl: `${location.origin}/sample-offline.mp4`,
      subtitleUrl: `${location.origin}/sample-offline.vtt`,
      sizeBytes: 20293,
      availableAudios: [{ code: 'hi', name: 'Hindi (Sample Track)' }, { code: 'en', name: 'English (Sample Track)' }]
    });
    topBtns.append(pAll, rAll, setToggle, sampleBtn);
    head.append(topBtns);
    vc.append(head);

    if (state.dlShowSettings && state.dlSettings) {
      const s = state.dlSettings;
      const box = el('div', 'panelBox');
      const dInput = el('input');
      dInput.type = 'text';
      dInput.value = s.defaultDir || '';
      dInput.placeholder = 'Default download folder (or choose "Ask every time")';
      dInput.style.minWidth = '280px';
      const brBtn = el('button', 'iconBtn', 'Choose Folder…');
      brBtn.onclick = async () => {
        const p = await api('api/downloads/pick-folder', { initialDir: dInput.value }).catch(() => null);
        if (p?.path) {
          dInput.value = p.path;
          await api('api/downloads/settings', { update: { defaultDir: p.path } });
          renderDownloadsView(vc, guard);
        }
      };
      const concSel = el('select');
      [1, 2, 3, 4].forEach((n) => concSel.append(new Option(`${n} simultaneous`, String(n))));
      concSel.value = String(s.concurrency || 2);
      concSel.onchange = () => api('api/downloads/settings', { update: { concurrency: Number(concSel.value) } });
      const bwSel = el('select');
      [[0, 'Unlimited speed'], [512, '512 KB/s'], [1024, '1 MB/s'], [2048, '2 MB/s'], [5120, '5 MB/s']].forEach(([v, lbl]) => bwSel.append(new Option(lbl, String(v))));
      bwSel.value = String(s.maxKbps || 0);
      bwSel.onchange = () => api('api/downloads/settings', { update: { maxKbps: Number(bwSel.value) } });

      const askLabel = el('label', 'remember');
      const askChk = el('input');
      askChk.type = 'checkbox';
      askChk.checked = Boolean(s.askEveryTime);
      askChk.onchange = () => api('api/downloads/settings', { update: { askEveryTime: askChk.checked } });
      askLabel.append(askChk, el('span', '', 'Ask for destination folder every time'));

      const metLabel = el('label', 'remember');
      const metChk = el('input');
      metChk.type = 'checkbox';
      metChk.checked = Boolean(s.respectMetered);
      metChk.onchange = () => api('api/downloads/settings', { update: { respectMetered: metChk.checked } });
      metLabel.append(metChk, el('span', '', 'Pause on metered Windows networks'));

      const r1 = el('div', 'row');
      r1.append(dInput, brBtn, concSel, bwSel);
      box.append(r1, askLabel, metLabel);
      vc.append(box);
    }

    const filters = [
      ['all', 'All'],
      ['active', 'Active'],
      ['queued', 'Queued'],
      ['paused', 'Paused'],
      ['completed', 'Completed'],
      ['failed', 'Failed'],
      ['expired', 'Expired']
    ];
    const tabs = el('div', 'seasonTabs');
    tabs.style.marginBottom = '16px';
    for (const [k, labelText] of filters) {
      const cnt = k === 'all' ? state.downloads.length : k === 'active' ? state.downloads.filter((d) => d.status === 'downloading').length : state.downloads.filter((d) => d.status === k).length;
      const b = el('button', 'seasonTab' + (state.dlFilter === k ? ' active' : ''), `${labelText} (${cnt})`);
      b.onclick = () => { state.dlFilter = k; renderDownloadsView(vc, guard); };
      tabs.append(b);
    }
    vc.append(tabs);

    const shown =
      state.dlFilter === 'all'
        ? state.downloads
        : state.dlFilter === 'active'
          ? state.downloads.filter((d) => d.status === 'downloading')
          : state.downloads.filter((d) => d.status === state.dlFilter);

    if (!shown.length) {
      const emptyBox = el('div', 'panelBox');
      emptyBox.append(el('p', 'muted', 'No items in this view. Open any movie or series to check provider download availability, or use "Download Sample Clip" to test Mode A offline playback on any drive.'));
      vc.append(emptyBox);
      return;
    }

    for (const d of shown) {
      const row = el('div', 'dlRow');
      const thumb = el('div', 'epThumb');
      thumb.append(safeImg(d.posterUrl || '/vbx.png', d.title, d.providerName || 'DL'));
      const mid = el('div');
      const titleLine = el('div', 'row');
      const epTag = d.seasonNum || d.episodeNum ? `S${String(d.seasonNum || 1).padStart(2, '0')}E${String(d.episodeNum || 1).padStart(2, '0')} · ` : '';
      titleLine.append(el('b', '', `${epTag}${d.title}`), el('span', 'statusTag' + (d.status === 'failed' || d.status === 'expired' ? ' err' : d.status === 'paused' || d.status === 'queued' ? ' warn' : ''), d.status.toUpperCase()));
      const barWrap = el('div', 'dlBarWrap');
      const fill = el('div', 'dlBarFill');
      const pct = d.totalBytes > 0 ? Math.min(100, Math.round((d.downloadedBytes / d.totalBytes) * 100)) : d.status === 'completed' ? 100 : 0;
      fill.style.width = `${pct}%`;
      barWrap.append(fill);

      const meta = el('div', 'dlMetaRow');
      const metaNodes = [
        el('span', '', `${fmtBytes(d.downloadedBytes)} / ${fmtBytes(d.totalBytes)} (${pct}%)`),
        d.speedBps > 0 ? el('span', '', `${fmtBytes(d.speedBps)}/s`) : null,
        d.etaSec > 0 ? el('span', '', fmtEta(d.etaSec)) : null,
        el('span', '', `${d.audioLang?.toUpperCase() || 'HI'} · ${d.quality}`),
        el('span', '', d.filePath || d.destDir)
      ].filter(Boolean);
      meta.append(...metaNodes);
      mid.append(titleLine, barWrap, meta);
      if (d.errorMessage || d.availabilityReason) {
        const msg = el('small', 'muted', d.errorMessage || d.availabilityReason);
        msg.style.display = 'block';
        msg.style.marginTop = '4px';
        mid.append(msg);
      }

      const acts = el('div', 'row');
      if (d.status === 'completed') {
        const playOff = el('button', 'primary', d.fileExists ? 'Play Offline' : 'File Missing');
        playOff.onclick = () => playOfflineDownload(d);
        acts.append(playOff);
      } else if (d.status === 'downloading' || d.status === 'queued') {
        const pauseB = el('button', 'iconBtn', 'Pause');
        pauseB.onclick = async () => { state.downloads = (await api('api/downloads/action', { action: 'pause', downloadId: d.downloadId })).items; refreshDlNavBadge(); renderDownloadsView(vc, guard); };
        acts.append(pauseB);
      } else if (d.status === 'paused' || d.status === 'failed') {
        const resB = el('button', 'iconBtn', d.errorCode === 'NO_RANGE_RESUME' ? 'Restart Download' : d.status === 'failed' ? 'Retry' : 'Resume');
        resB.onclick = async () => {
          const act = d.errorCode === 'NO_RANGE_RESUME' ? 'restart' : 'resume';
          state.downloads = (await api('api/downloads/action', { action: act, downloadId: d.downloadId })).items;
          refreshDlNavBadge();
          renderDownloadsView(vc, guard);
        };
        acts.append(resB);
      }

      const openF = el('button', 'iconBtn', 'Open Folder');
      openF.onclick = () => api('api/downloads/open-folder', { downloadId: d.downloadId }).catch((e) => toast(e.message));
      const remB = el('button', 'iconBtn', 'Remove');
      remB.title = 'Remove entry from list (keeps file on disk)';
      remB.onclick = async () => {
        state.downloads = (await api('api/downloads/action', { action: 'remove', downloadId: d.downloadId })).items;
        refreshDlNavBadge();
        renderDownloadsView(vc, guard);
      };
      const delB = el('button', 'iconBtn', 'Delete File');
      delB.onclick = async () => {
        if (!window.confirm(`Delete downloaded media file "${d.title}" from "${d.destDir}"?\nOther files and folders will not be modified.`)) return;
        state.downloads = (await api('api/downloads/action', { action: 'delete-file', downloadId: d.downloadId })).items;
        refreshDlNavBadge();
        renderDownloadsView(vc, guard);
      };
      acts.append(openF, remB, delB);
      row.append(thumb, mid, acts);
      vc.append(row);
    }
  }

  // --- Global Keyboard & SSE Boot ---
  window.VBXPlayer.bindControls({
    api,
    toast,
    onPrefUpdate: (patch) => {
      state.prefs = { ...state.prefs, ...patch };
      api('api/prefs/save', state.prefs).catch(() => {});
    },
    onChrome: openInChrome,
    chromeWindow,
    onDownload: (item, episodes) => {
      openDownloadModal(item, episodes || [], item.seasonNumber || 1, episodes?.length ? [item] : null);
    },
    onBack: () => {
      if(chromeWindow){showLinkMessage('Playback closed. Choose another episode in VBX Live.');return;}
      if (state.section === 'detail' || state.section === 'continue' || state.section === 'home') {
        const scroll = $('viewport').scrollTop;
        renderCurrentView().then(() => { $('viewport').scrollTop = scroll; });
      }
    },
    onChannelStep: (delta, ctx) => {
      const idx = state.channels.findIndex((c) => c.id === ctx.channel?.id);
      if (idx < 0) return;
      const next = state.channels[(idx + delta + state.channels.length) % state.channels.length];
      playChannel(next);
    },
    onEpisodeStep: (delta, ctx) => {
      const nextIdx = ctx.epIndex + delta;
      if (!ctx.episodes || nextIdx < 0 || nextIdx >= ctx.episodes.length) return;
      if (ctx.kind === 'offline') {
        playOfflineDownload(ctx.episodes[nextIdx]);
        return;
      }
      playOttItem(ctx.episodes[nextIdx], ctx.episodes, nextIdx, 0);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (window.VBXPlayer.handleKey(e)) {
      e.preventDefault();
      return;
    }
    if (!state.signedIn || document.querySelector('dialog[open]')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    if (e.key === '/') {
      e.preventDefault();
      $('globalSearch').focus();
    } else if (/^\d$/.test(e.key) && (state.section === 'live' || state.section === 'guide')) {
      clearTimeout(state.channelDigitTimer);
      state.channelDigits = (state.channelDigits + e.key).slice(-5);
      toast('Channel ' + state.channelDigits);
      state.channelDigitTimer = setTimeout(() => {
        const d = state.channelDigits;
        state.channelDigits = '';
        const ch = state.channels.find((c) => showNum(c) === d || c.id === d);
        if (ch) playChannel(ch);
        else toast('Channel ' + d + ' not found.');
      }, 900);
    }
  });

  function showLinkMessage(msg){
    visible('welcome',true);
    $('login').replaceChildren(el('h2','','VBX Live'),el('p','',msg));
  }

  async function boot() {
    const token = location.hash.slice(1);
    history.replaceState(null, '', '/');
    try {
      if(chromeWindow){
        showLinkMessage('Opening your video...');
        try{
          const pending=await api('api/chrome/claim',{key:token.slice(6)});
          state.prefs={...state.prefs,...pending.prefs};
          document.title=pending.item.title+' - VBX Live';
          visible('welcome',false);
          playOttItem(pending.item,[],0,pending.resumeSec);
        }catch(e){showLinkMessage(e.message)}
        return;
      }
      if (token) {
        const r = await fetch('/open', { method: 'POST', body: token });
        if (!r.ok) throw new Error('Close this window and reopen VBX Live.');
      }
      const ev = new EventSource('/live');
      ev.addEventListener('index-status', (msg) => {
        const st = JSON.parse(msg.data);
        state.indexer = st;
        visible('syncBadge', Boolean(st.running));
        if (st.running) {
          label('syncBadge', `Indexing ${st.currentProvider || 'OTT'} (${st.completedProviders}/${st.totalProviders})`);
        }
      });
      ev.addEventListener('download-list', (msg) => {
        const data = JSON.parse(msg.data);
        state.downloads = Array.isArray(data.items) ? data.items : [];
        refreshDlNavBadge();
        const tag = document.activeElement?.tagName;
        if (state.section === 'downloads' && !document.querySelector('dialog[open]') && tag !== 'INPUT' && tag !== 'SELECT') {
          const scroll = $('viewport').scrollTop;
          renderCurrentView().then(() => { $('viewport').scrollTop = scroll; });
        }
      });
      ev.onerror = () => {
        if (ev.readyState === 2) toast('Connection to local service ended. Reopen VBX Live.');
      };

      const st = await api('api/state');
      $('tryVideo').disabled = false;
      if(st.signedIn) await enterApp();
      else drawLogin();
      if (st.warning) toast(st.warning);
      setInterval(updateClock, 15_000);
    } catch (err) {
      label('message', err.message);
      label('next', 'Reopen VBX Live');
    }
  }

  boot();
})();
