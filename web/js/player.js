'use strict';

window.VBXPlayer = (() => {
  const $ = (id) => document.getElementById(id);
  const video = () => $('video');
  const scripts = {};

  const ISO_LANGS = {
    hi: 'Hindi', hin: 'Hindi', hindi: 'Hindi',
    en: 'English', eng: 'English', english: 'English',
    pa: 'Punjabi', pan: 'Punjabi', punjabi: 'Punjabi',
    bn: 'Bengali', ben: 'Bengali', bng: 'Bengali', bengali: 'Bengali',
    ta: 'Tamil', tam: 'Tamil', tamil: 'Tamil',
    te: 'Telugu', tel: 'Telugu', telugu: 'Telugu',
    ml: 'Malayalam', mal: 'Malayalam', malayalam: 'Malayalam',
    kn: 'Kannada', kan: 'Kannada', kannada: 'Kannada',
    mr: 'Marathi', mar: 'Marathi', marathi: 'Marathi',
    gu: 'Gujarati', guj: 'Gujarati', gujarati: 'Gujarati',
    or: 'Odia', ori: 'Odia', odia: 'Odia', oriya: 'Odia',
    as: 'Assamese', asm: 'Assamese', assamese: 'Assamese',
    ur: 'Urdu', urd: 'Urdu', urdu: 'Urdu',
    bho: 'Bhojpuri', bhojpuri: 'Bhojpuri',
    fr: 'French', fre: 'French', fra: 'French', french: 'French',
    es: 'Spanish', spa: 'Spanish', spanish: 'Spanish'
  };

  const LANG_TO_KEY = {
    hindi: 'hi', hi: 'hi', hin: 'hi',
    english: 'en', en: 'en', eng: 'en',
    punjabi: 'pa', pa: 'pa', pan: 'pa',
    bengali: 'bn', bn: 'bn', ben: 'bn', bng: 'bn',
    tamil: 'ta', ta: 'ta', tam: 'ta',
    telugu: 'te', te: 'te', tel: 'te',
    malayalam: 'ml', ml: 'ml', mal: 'ml',
    kannada: 'kn', kn: 'kn', kan: 'kn',
    marathi: 'mr', mr: 'mr', mar: 'mr',
    gujarati: 'gu', gu: 'gu', guj: 'gu',
    odia: 'or', oriya: 'or', or: 'or', ori: 'or',
    assamese: 'as', as: 'as', asm: 'as',
    urdu: 'ur', ur: 'ur', urd: 'ur',
    bhojpuri: 'bho', bho: 'bho',
    french: 'fr', fr: 'fr', fre: 'fr', fra: 'fr'
  };

  function resolveLangName(rawName, rawCode) {
    const code = String(rawCode || '').trim().toLowerCase().split(/[-_]/)[0];
    const name = String(rawName || '').trim();
    if (name && !/^[a-z]{2,3}$/i.test(name) && !/^audio\s*\d+$/i.test(name)) {
      return name;
    }
    return ISO_LANGS[code] || ISO_LANGS[name.toLowerCase()] || name || (code ? code.toUpperCase() : 'Default Audio');
  }

  function langKey(rawName, rawCode) {
    const c = String(rawCode || '').trim().toLowerCase().split(/[-_]/)[0];
    if (LANG_TO_KEY[c]) return LANG_TO_KEY[c];
    const n = String(rawName || '').trim().toLowerCase();
    return LANG_TO_KEY[n] || c || n;
  }

  let engine = null;
  let mode = '';
  let serial = 0;
  let loadTimer = null;
  let pendingTune, recoveryTimer, stats, waitingSince, wasInterrupted=false;
  let teardown = Promise.resolve();
  function bufferSeconds(v) {
    for(let i=0;i<v.buffered.length;i++) if(v.buffered.start(i)<=v.currentTime+0.1 && v.buffered.end(i)>=v.currentTime) return v.buffered.end(i)-v.currentTime;
    return 0;
  }
  function watchBuffer(v){
    const left=bufferSeconds(v);
    if(!activeCtx || loadFailed || $('watch').hidden) return;
    const busy=!v.paused && !v.ended && (left<5 || v.readyState<3);
    window.VBXArtworkQueue?.setPaused(busy);
    if(stats) stats.bufferSec=Number(left.toFixed(1));
    if(mode==='hls' && engine?.config && !activeCtx?.channel){
      engine.config.maxBufferLength=(stats?.stalls || navigator.connection?.effectiveType==='3g')?28:18;
    }
  }
  function scheduleRecovery(){
    clearTimeout(recoveryTimer);
    const id=serial;
    recoveryTimer=setTimeout(()=>{
      const v=video();
      if(id!==serial || !activeCtx || !wasInterrupted || !navigator.onLine || !stats || stats.retries>=1 || v.ended || (!v.paused && v.readyState>=3 && !loadFailed))return;
      const ctx={...activeCtx,resumeSec:v.currentTime || activeCtx.resumeSec || 0};
      play(ctx,null,true);
    },900);
  }
  window.addEventListener('offline',()=>{
    wasInterrupted=Boolean(activeCtx && ['ott','live','catchup'].includes(activeCtx.kind) && !video().paused && !video().ended);
  });
  window.addEventListener('online',()=>{if(wasInterrupted)scheduleRecovery()});
  window.vbxPlaybackStats=()=>stats?{...stats}:null;
  let quietTimer = null;
  let volHudTimer = null;
  let progressTimer = null;
  let autoNextTimer = null;
  let loadFailed = false;
  let activeCtx = null;
  let manualAudioPicked = false;
  let autoAudioApplied = false;
  let manualSubPicked = false;
  let qualityInitDone = false;

  let onApi = null;
  let onClose = null;
  let onToast = null;
  let onPrefChange = null;
  let onEpisodeSelect = null;
  let onDownloadReq = null;
  let cdmPersistentPromise = null;

  function checkPersistentLicenseSupport() {
    if (cdmPersistentPromise) return cdmPersistentPromise;
    cdmPersistentPromise = (async () => {
      try {
        if (!navigator.requestMediaKeySystemAccess) return false;
        await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{
          initDataTypes: ['cenc'],
          sessionTypes: ['persistent-license'],
          videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
          audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
        }]);
        return true;
      } catch {
        return false;
      }
    })();
    return cdmPersistentPromise;
  }

  function reportHealth(active, buffering = false) {
    if (!onApi || activeCtx?.kind === 'sample') return;
    const v = video();
    let bufferedAheadSec = 0;
    try {
      if (active && v.buffered?.length) {
        const t = v.currentTime || 0;
        for (let i = 0; i < v.buffered.length; i++) {
          if (v.buffered.start(i) <= t + 0.5 && v.buffered.end(i) >= t) {
            bufferedAheadSec = Math.max(0, v.buffered.end(i) - t);
            break;
          }
        }
      }
    } catch {}
    onApi('api/playback/health', { active, buffering, bufferedAheadSec }).catch(() => {});
  }

  function loadLib(path) {
    return (scripts[path] ??= new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = path;
      s.onload = ok;
      s.onerror = () => {
        delete scripts[path];
        no(new Error('Could not load bundled media engine: ' + path));
      };
      document.head.append(s);
    }));
  }

  function preload() {
    loadLib('/hls.min.js').catch(() => {});
    setTimeout(() => {
      loadLib('/shaka-player.compiled.js').catch(() => {});
    }, 8000);
  }

  function fmtSec(sec, padMin = true) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${padMin ? pad(m) : m}:${pad(r)}`;
  }

  function showChrome() {
    clearTimeout(quietTimer);
    $('watch').classList.remove('quiet');
    if (!$('signal').hidden || video().paused || !$('audioSubMenu').hidden || !$('epDrawer').hidden) return;
    quietTimer = setTimeout(() => $('watch').classList.add('quiet'), 3200);
  }

  function showVolHud() {
    const v = video();
    const pct = v.muted ? 0 : Math.round(v.volume * 100);
    $('volHud').textContent = v.muted ? 'Muted' : `Volume ${pct}%`;
    $('volHud').hidden = false;
    clearTimeout(volHudTimer);
    volHudTimer = setTimeout(() => { $('volHud').hidden = true; }, 1400);
  }

  function notify(text, { retry = false, alternate = false, loading = false } = {}) {
    $('signal').hidden = !text;
    $('notice').textContent = text || '';
    $('again').hidden = !retry;
    $('altFormat').hidden = !alternate;
    $('spinner').hidden = !loading;
    if (text) showChrome();
  }

  function playbackErrorMessage(engineCode, failure) {
    const code = ' [' + [engineCode, failure].filter(Boolean).join(' / ') + ']';
    if (/^LICENSE-/.test(failure || '')) return 'The protected licence request failed.' + code;
    if (/-(401|402|403|451)$/.test(failure || '')) return 'Jio declined this stream for your account or device.' + code;
    if (/-404$/.test(failure || '')) return 'Stream unavailable right now. Try again shortly.' + code;
    if (/-429$/.test(failure || '')) return 'Too many requests. Wait a moment and retry.' + code;
    if (/-TIMEOUT$|-NETWORK$/.test(failure || '')) return 'Could not reach Jio streaming servers. Check your internet.' + code;
    if (engineCode === 'DASH-4012') return 'Protected DRM output restrictions prevent playback in this browser. Try another title or provider.' + code;
    if (engineCode === 'DASH-6007') return 'Widevine licence check failed for this title.' + code;
    if (/^DASH-6|^DASH-EME/.test(engineCode)) return 'Protected DRM playback could not start on this browser.' + code;
    if (/UNSUPPORTED|codec|decode|^DASH-3/i.test(engineCode)) return 'Your device cannot decode this media format.' + code;
    if (/MANIFEST|manifest|^DASH-4/.test(engineCode)) return 'Could not open stream playlist.' + code;
    return 'Playback failed to start.' + code;
  }

  function updateResolutionBadge() {
    const v = video();
    const badge = $('resBadge');
    if (v.videoHeight > 0 && v.videoWidth > 0) {
      badge.textContent = `${v.videoHeight}p`;
      badge.hidden = false;
    } else if (engine && mode === 'hls' && engine.currentLevel >= 0 && engine.levels?.[engine.currentLevel]?.height) {
      badge.textContent = `${engine.levels[engine.currentLevel].height}p`;
      badge.hidden = false;
    } else if (engine && mode === 'dash') {
      const active = (engine.getVariantTracks?.() || []).find((t) => t.active);
      if (active?.height) {
        badge.textContent = `${active.height}p`;
        badge.hidden = false;
      }
    }
  }

  function applySubtitleStyle() {
    const size = activeCtx?.subtitleSize || $('subSizeSel').value || 'medium';
    const bg = activeCtx?.subtitleBg || $('subBgSel').value || 'box';
    $('subSizeSel').value = size;
    $('subBgSel').value = bg;
    const layer = $('subtitlesLayer');
    layer.className = `size-${size} bg-${bg}`;

    let cueStyle = document.getElementById('vbxCueStyle');
    if (!cueStyle) {
      cueStyle = document.createElement('style');
      cueStyle.id = 'vbxCueStyle';
      document.head.append(cueStyle);
    }
    const px = size === 'small' ? '16px' : size === 'large' ? '26px' : '20px';
    const cueBg = bg === 'outline' ? 'transparent' : 'rgba(10,12,16,0.78)';
    cueStyle.textContent = `#video::cue{font-size:${px};background:${cueBg};color:#fff;text-shadow:0 2px 4px #000}`;
  }

  function refreshQualityMenu() {
    if (!engine) return;
    try {
      const isHls = mode === 'hls';
      const levels = isHls ? engine.levels || [] : engine.getVariantTracks?.() || [];
      const heights = [...new Set(levels.map((l) => l.height).filter(Boolean))].sort((a, b) => b - a);
      const qSel = $('quality');
      const prevVal = qualityInitDone ? qSel.value : '';
      qSel.replaceChildren(new Option('Auto', 'auto'), ...heights.map((h) => new Option(`${h}p`, String(h))));

      if (activeCtx?.kind === 'live') {
        qSel.options[0].text = heights.length ? 'Auto (max ' + heights[0] + 'p)' : 'Auto';
      }
      if (!qualityInitDone && heights.length) {
        const prefQ = Number(activeCtx?.defaultQuality || 0);
        const chosen = prefQ ? heights.find((h) => h <= prefQ) || heights[heights.length - 1] || 'auto' : 'auto';
        qSel.value = String(chosen);
        qualityInitDone = true;
        if (chosen !== 'auto') qSel.onchange();
      } else if (prevVal && [...qSel.options].some((o) => o.value === prevVal)) {
        qSel.value = prevVal;
      }
      updateResolutionBadge();
    } catch (err) {
      console.warn('Quality menu refresh failed:', err);
    }
  }

  function getNormalizedAudioTracks() {
    if (activeCtx?.kind === 'offline') {
      const langCode = activeCtx.download?.audioLang || 'hi';
      return [{
        value: langCode,
        idx: 0,
        name: resolveLangName('', langCode),
        key: langKey('', langCode),
        active: true
      }];
    }
    if (!engine) return [];
    if (mode === 'hls') {
      const raw = engine.audioTracks || [];
      return raw.map((a, idx) => ({
        value: String(idx),
        idx,
        rawLang: a.lang || '',
        rawName: a.name || '',
        name: resolveLangName(a.name, a.lang),
        key: langKey(a.name, a.lang),
        active: engine.audioTrack === idx || (engine.audioTrack < 0 && idx === 0)
      }));
    }
    const rawLangs = engine.getAudioLanguages?.() || [];
    const variants = engine.getVariantTracks?.() || [];
    const activeLang = variants.find((t) => t.active)?.language || rawLangs[0] || '';
    const seen = new Set();
    const out = [];
    for (const l of rawLangs) {
      if (!l || seen.has(l)) continue;
      seen.add(l);
      out.push({
        value: l,
        idx: out.length,
        name: resolveLangName('', l),
        key: langKey('', l),
        active: l === activeLang
      });
    }
    return out;
  }

  function applyPreferredAudioIfNeeded(tracks) {
    if (!engine || !tracks.length) return;
    const targetPref = langKey('', activeCtx?.preferredAudio || 'hi');
    if (!targetPref || targetPref === 'original') {
      autoAudioApplied = true;
      return;
    }
    const match = tracks.find((t) => t.key === targetPref || t.name.toLowerCase() === targetPref);
    if (match && !match.active) {
      autoAudioApplied = true;
      if (mode === 'hls') {
        if (typeof engine.setAudioOption === 'function') {
          try { engine.setAudioOption({ lang: match.rawLang || match.key, name: match.rawName || match.name }); } catch {}
        }
        engine.audioTrack = match.idx;
      } else {
        engine.selectAudioLanguage(match.value);
      }
      tracks.forEach((t) => { t.active = t.value === match.value; });
    }
  }

  function selectAudioTrack(track) {
    if (activeCtx?.kind === 'offline') {
      onToast?.(`Offline copy uses embedded ${track.name} track.`);
      return;
    }
    if (!engine || !track) return;
    manualAudioPicked = true;
    autoAudioApplied = true;
    if (mode === 'hls') {
      if (typeof engine.setAudioOption === 'function') {
        try { engine.setAudioOption({ lang: track.rawLang || track.key, name: track.rawName || track.name }); } catch {}
      }
      engine.audioTrack = track.idx;
    } else {
      engine.selectAudioLanguage(track.value);
    }
    if (activeCtx) activeCtx.preferredAudio = track.key;
    onPrefChange?.({ audioLanguage: track.key });
    refreshAudioMenu();
    onToast?.(`Audio: ${track.name}`);
  }

  function refreshAudioMenu() {
    if (!engine && activeCtx?.kind !== 'offline') return;
    try {
      const tracks = getNormalizedAudioTracks();
      applyPreferredAudioIfNeeded(tracks);

      const list = $('audioTrackList');
      list.replaceChildren();
      if (!tracks.length) {
        const empty = document.createElement('span');
        empty.className = 'muted';
        empty.textContent = 'Default stream audio';
        list.append(empty);
        $('audioSubLabel').textContent = 'Audio & Subtitles';
        return;
      }

      const activeTrack = tracks.find((t) => t.active) || tracks[0];
      $('audioSubLabel').textContent = `Audio: ${activeTrack.name}`;

      for (const tr of tracks) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'trackOpt' + (tr.active ? ' active' : '');
        const lbl = document.createElement('span');
        lbl.textContent = tracks.length === 1 ? `${tr.name} (Only audio)` : tr.name;
        const mark = document.createElement('span');
        mark.textContent = tr.active ? '✓' : '';
        btn.append(lbl, mark);
        btn.onclick = () => selectAudioTrack(tr);
        list.append(btn);
      }
    } catch (err) {
      console.warn('Audio menu refresh failed:', err);
    }
  }

  function getNormalizedSubTracks() {
    if (activeCtx?.kind === 'offline') {
      const v = video();
      const tt = [...(v.textTracks || [])];
      return tt.map((t, idx) => ({
        value: String(idx),
        idx,
        name: t.label || resolveLangName('', t.language || 'en'),
        key: langKey(t.label, t.language || 'en'),
        active: t.mode === 'showing'
      }));
    }
    if (!engine) return [];
    if (mode === 'hls') {
      const raw = engine.subtitleTracks || [];
      return raw.map((s, idx) => ({
        value: String(idx),
        idx,
        name: resolveLangName(s.name, s.lang),
        key: langKey(s.name, s.lang),
        active: engine.subtitleTrack === idx && engine.subtitleDisplay !== false
      }));
    }
    const raw = engine.getTextTracks?.() || [];
    const vis = engine.isTextTrackVisible?.();
    return raw.map((t) => ({
      value: String(t.id),
      rawTrack: t,
      name: resolveLangName(t.label, t.language),
      key: langKey(t.label, t.language),
      active: Boolean(vis && t.active)
    }));
  }

  function selectSubTrack(val) {
    if (activeCtx?.kind === 'offline') {
      manualSubPicked = true;
      const tt = [...(video().textTracks || [])];
      const idx = Number(val);
      tt.forEach((t, i) => { t.mode = i === idx ? 'showing' : 'disabled'; });
      const chosen = idx >= 0 && tt[idx] ? langKey(tt[idx].label, tt[idx].language || 'en') : 'off';
      if (activeCtx) activeCtx.preferredSub = chosen;
      onPrefChange?.({ subtitleLanguage: chosen });
      refreshSubtitleMenu();
      return;
    }
    if (!engine) return;
    manualSubPicked = true;
    if (mode === 'hls') {
      const idx = Number(val);
      engine.subtitleTrack = idx;
      engine.subtitleDisplay = idx >= 0;
    } else if (val === '-1') {
      engine.setTextTrackVisibility(false);
    } else {
      const t = (engine.getTextTracks?.() || []).find((x) => String(x.id) === val);
      if (t) {
        engine.selectTextTrack(t);
        engine.setTextTrackVisibility(true);
      }
    }
    const sub = getNormalizedSubTracks().find((x) => x.value === val);
    const subCode = val === '-1' ? 'off' : sub?.key || 'en';
    if (activeCtx) activeCtx.preferredSub = subCode;
    onPrefChange?.({ subtitleLanguage: subCode });
    refreshSubtitleMenu();
  }

  function refreshSubtitleMenu() {
    if (!engine && activeCtx?.kind !== 'offline') return;
    try {
      const subs = getNormalizedSubTracks();
      const v = video();
      const canApplyPrefSub = activeCtx?.kind === 'offline' || (!v.paused && v.readyState >= 2 && v.currentTime > 0.05);
      if (canApplyPrefSub && !manualSubPicked && activeCtx?.preferredSub && activeCtx.preferredSub !== 'off' && subs.length) {
        const prefMatch = subs.find((s) => s.key === activeCtx.preferredSub);
        if (prefMatch && !prefMatch.active) {
          selectSubTrack(prefMatch.value);
          return;
        }
      }

      const list = $('subTrackList');
      list.replaceChildren();
      const anyActive = subs.some((s) => s.active);

      const offBtn = document.createElement('button');
      offBtn.type = 'button';
      offBtn.className = 'trackOpt' + (!anyActive ? ' active' : '');
      offBtn.innerHTML = `<span>Off</span><span>${!anyActive ? '✓' : ''}</span>`;
      offBtn.onclick = () => selectSubTrack('-1');
      list.append(offBtn);

      for (const s of subs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'trackOpt' + (s.active ? ' active' : '');
        const lbl = document.createElement('span');
        lbl.textContent = s.name;
        const mark = document.createElement('span');
        mark.textContent = s.active ? '✓' : '';
        btn.append(lbl, mark);
        btn.onclick = () => selectSubTrack(s.value);
        list.append(btn);
      }

      const audioText = $('audioSubLabel').textContent.replace(/ · CC$/, '');
      $('audioSubLabel').textContent = anyActive ? `${audioText} · CC` : audioText;
    } catch (err) {
      console.warn('Subtitle menu refresh failed:', err);
    }
  }

  function populateTracks() {
    if (engine) refreshQualityMenu();
    refreshAudioMenu();
    refreshSubtitleMenu();
  }

  function populateEpisodeDrawer() {
    const eps = activeCtx?.episodes || [];
    const hasMultiple = Array.isArray(eps) && eps.length > 1;
    $('epListBtn').hidden = !hasMultiple;
    if (!hasMultiple) {
      $('epDrawer').hidden = true;
      return;
    }
    const list = $('epDrawerList');
    list.replaceChildren();
    eps.forEach((ep, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'trackOpt' + (idx === activeCtx.epIndex ? ' active' : '');
      const lbl = document.createElement('span');
      lbl.textContent = `S${ep.seasonNumber || 1} E${ep.episodeNumber || idx + 1} · ${ep.title}`;
      const dur = document.createElement('span');
      dur.textContent = ep.duration ? `${ep.duration}m` : idx === activeCtx.epIndex ? 'Playing' : '';
      btn.append(lbl, dur);
      btn.onclick = () => {
        $('epDrawer').hidden = true;
        onEpisodeSelect?.(idx, activeCtx);
      };
      list.append(btn);
    });
  }

  function saveCurrentProgress(completed = false) {
    if ((!completed && video().ended) || !activeCtx?.mediaKey || !onApi || activeCtx.kind === 'sample') return;
    const v = video();
    const minSec = activeCtx.kind === 'offline' ? 1.5 : 3;
    if (!Number.isFinite(v.currentTime) || v.currentTime < minSec) return;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Number(activeCtx.item?.durationSec || 0);
    onApi('api/personal/progress', {
      mediaKey: activeCtx.mediaKey,
      itemType: activeCtx.episodes?.length ? 'episode' : activeCtx.kind === 'ott' ? 'movie' : 'live',
      providerId: activeCtx.item?.providerId || '',
      seriesId: activeCtx.item?.showId || activeCtx.item?.seriesName || '',
      seasonNum: Number(activeCtx.item?.seasonNumber || 0),
      episodeNum: Number(activeCtx.item?.episodeNumber || 0),
      title: activeCtx.item?.title || activeCtx.channel?.name || 'Untitled',
      subtitle: activeCtx.item?.providerName || activeCtx.channel?.group || '',
      imageUrl: activeCtx.item?.imageUrl || activeCtx.channel?.logoUrl || '',
      positionSec: v.currentTime,
      durationSec: dur,
      completed,
      meta: activeCtx.item || activeCtx.channel || {}
    }).catch(() => {});
  }

  function releaseEngine(){
    teardown=teardown.catch(()=>{}).then(detachEngine);
    return teardown;
  }
  async function detachEngine() {
    clearTimeout(loadTimer);
    clearInterval(progressTimer);
    clearInterval(autoNextTimer);
    $('autoNextBox').hidden = true;
    $('audioSubMenu').hidden = true;
    $('epDrawer').hidden = true;
    const old = engine;
    engine = null;
    mode = '';
    if (old) {
      try { await old.destroy(); } catch {}
    }
    const v = video();
    v.pause();
    for (const tr of v.querySelectorAll('track')) tr.remove();
    v.onerror = null;
    v.removeAttribute('src');
    v.load();
  }

  async function stop() {
    const closing=++serial;
    pendingTune?.abort();
    clearTimeout(recoveryTimer);
    wasInterrupted=false;
    window.VBXArtworkQueue?.setPaused(false);
    saveCurrentProgress(false);
    reportHealth(false, false);
    await releaseEngine();
    if(closing!==serial)return;
    clearTimeout(quietTimer);
    video().loop = false;
    $('watch').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    if (activeCtx?.kind !== 'sample') {
      if(activeCtx?.playTag) onApi?.('api/stop',{tag:activeCtx.playTag}).catch(() => {});
    }
    const cb = onClose;
    activeCtx = null;
    cb?.();
  }

  function updateSeekDisplay() {
    const v = video();
    const isLive = activeCtx?.kind === 'live';
    if (isLive) {
      $('curTime').textContent = 'Live';
      $('remTime').textContent = 'Live TV';
      return;
    }
    const metaDur = Number(activeCtx?.item?.durationSec || (Number(activeCtx?.item?.duration || 0) * 60) || 0);
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : metaDur;
    const cur = Number.isFinite(v.currentTime) ? v.currentTime : 0;
    $('curTime').textContent = fmtSec(cur, true);
    $('remTime').textContent = dur > 0 ? `/ ${fmtSec(dur, true)}` : '--:--';
    if (dur > 0) {
      $('seekBar').max = String(dur);
      $('seekBar').value = String(Math.min(dur, cur));
    }
  }

  async function play(ctx, alternativeTag = null, reconnect=false) {
    if(activeCtx && activeCtx!==ctx && !video().ended) saveCurrentProgress(false);
    pendingTune?.abort();
    const controller=pendingTune=new AbortController();
    clearTimeout(recoveryTimer);
    wasInterrupted=false;
    waitingSince=0;
    const started=performance.now();
    stats={firstFrameMs:null,stalls:0,stallMs:0,retries:reconnect?1:0};
    const slow=navigator.connection?.saveData || ['slow-2g','2g','3g'].includes(navigator.connection?.effectiveType);
    const initialRate=slow?300000:550000;
    activeCtx = ctx;
    $('again').textContent='Retry playback';
    $('again').onclick=()=>activeCtx && play(activeCtx);
    const mySerial = ++serial;
    loadFailed = false;
    manualAudioPicked = false;
    autoAudioApplied = false;
    manualSubPicked = false;
    qualityInitDone = false;

    const v = video();
    const isSample = ctx.kind === 'sample';
    const isLive = ctx.kind === 'live';
    const isOffline = ctx.kind === 'offline';
    const titleText = isSample
      ? 'Offline Playback Verification'
      : isOffline
        ? (ctx.download?.seriesName && ctx.download?.title !== ctx.download?.seriesName
            ? `${ctx.download.seriesName} — ${ctx.download.title}`
            : ctx.download?.title || 'Offline Media')
        : ctx.channel
          ? `${ctx.channel.stbNumber || ctx.channel.id} · ${ctx.channel.name}`
          : ctx.item?.seriesName && ctx.item?.title !== ctx.item?.seriesName
            ? `${ctx.item.seriesName} — ${ctx.item.title}`
            : ctx.item?.title || 'Playing';
    const subText = isSample
      ? '4-second bundled test clip'
      : isOffline
        ? `Offline Copy · ${ctx.download?.providerName || 'Downloaded'}${ctx.download?.seasonNum ? ` · S${ctx.download.seasonNum} E${ctx.download.episodeNum}` : ''}`
        : ctx.kind === 'catchup'
          ? `Replay · ${ctx.programTitle || ''}`
          : ctx.item?.seriesName
            ? `${ctx.item.providerName || ''} · S${ctx.item.seasonNumber || 1} E${ctx.item.episodeNumber || 1}`
            : ctx.item?.providerName || ctx.channel?.group || '';

    // Clear stale UI/error controls synchronously before parallel tune + teardown
    v.pause();
    window.VBXArtworkQueue?.setPaused(true);
    $('watch').hidden = false;
    $('playing').textContent = titleText;
    $('playingSub').textContent = subText;
    $('quality').replaceChildren(new Option(isOffline ? `${ctx.download?.quality || 'Saved'} (Offline)` : 'Auto', 'auto'));
    $('quality').disabled = isOffline;
    $('openChromeBtn').hidden=ctx.kind!=='ott'||$('openChromeBtn').dataset.browser==='yes';
    $('copyPlayerLink').hidden=$('openChromeBtn').hidden;
    $('dlPlayerBtn').hidden = isSample || isLive || isOffline || $('openChromeBtn').dataset.browser==='yes';
    notify(alternativeTag ? 'Trying alternate stream format…' : `Opening ${titleText}…`, { loading: true });

    // Start network tune in parallel with previous engine teardown so channel/episode switches never wait twice
    let tunePromise = null;
    if (!isOffline && !isSample) {
      loadLib('/hls.min.js').catch(()=>{});
      if(!window.shaka && !slow && ctx.item?.isMpd) loadLib('/shaka-player.compiled.js').catch(()=>{});
      const tuneOptions={signal:AbortSignal.any([controller.signal,AbortSignal.timeout(24000)])};
      if (alternativeTag) {
        tunePromise = onApi('api/alternate', { tag: alternativeTag },tuneOptions);
      } else if (ctx.kind === 'ott') {
        tunePromise = onApi('api/tune', {
          id: ctx.item.channelId || ctx.item.contentId || ctx.item.id,
          ott: {
            streamType: ctx.item.streamType || 'provider',
            providerId: ctx.item.providerId,
            contentId: ctx.item.contentId || ctx.item.id,
            subCategoryId: ctx.item.subCategoryId || '',
            channelId: ctx.item.channelId || ctx.item.contentId || ctx.item.id
          }
        },tuneOptions);
      } else {
        tunePromise = onApi('api/tune', { id: ctx.channel.id, classicLive: isLive && ctx.classicLive === true, start: ctx.catchupStartMs || 0 },tuneOptions);
      }
      tunePromise.catch(() => {});
      reportHealth(true, true);
    }

    await releaseEngine();
    if (mySerial !== serial) return;

    v.loop = isSample;
    $('seekRow').hidden = isLive;
    $('returnLive').hidden = ctx.kind !== 'catchup';
    const hasEps = Array.isArray(ctx.episodes) && ctx.episodes.length > 1;
    $('prevEp').hidden = !(hasEps && ctx.epIndex > 0) && !isLive;
    $('nextEp').hidden = !(hasEps && ctx.epIndex < ctx.episodes.length - 1) && !isLive;
    $('prevEp').textContent = isLive ? 'Prev Ch' : 'Prev Ep';
    $('nextEp').textContent = isLive ? 'Next Ch' : 'Next Ep';

    // Reset seek bar & resolution cleanly before new media loads
    $('seekBar').min = '0';
    $('seekBar').max = '100';
    $('seekBar').value = '0';
    $('resBadge').hidden = true;
    $('resBadge').textContent = '';
    $('audioSubLabel').textContent = 'Audio & Subtitles';
    updateSeekDisplay();
    applySubtitleStyle();
    populateEpisodeDrawer();

    let info = null;
    let failed = false;
    const isAlive = () => mySerial === serial && !failed;

    async function handleFail(code) {
      if (!isAlive()) return;
      failed = true;
      loadFailed = true;
      clearTimeout(loadTimer);
      window.VBXArtworkQueue?.setPaused(false);
      if (!isSample && !isOffline) reportHealth(false, false);
      if (isSample) {
        return notify(`Offline test unavailable [${code}]`, { retry: true });
      }
      let detail = {};
      if (info?.tag) {
        try { detail = await onApi('api/playback', { tag: info.tag }); } catch {}
      }
      if (mySerial !== serial) return;
      if (!alternativeTag && info?.alternate && detail.alternate) {
        return play(ctx, info.tag);
      }
      notify(playbackErrorMessage(code, detail.failure), {
        retry: true,
        alternate: Boolean(info?.alternate && detail.alternate)
      });
    }

    const startPlayback = () => {
      if (!isAlive()) return;
      populateTracks();
      const minRes = isOffline ? 1.5 : 5;
      const tailPad = isOffline && Number.isFinite(v.duration) && v.duration < 30 ? 0.5 : 10;
      if (ctx.resumeSec > minRes && !isLive && Number.isFinite(v.duration) && ctx.resumeSec < v.duration - tailPad) {
        v.currentTime = ctx.resumeSec;
      }
      if(v.requestVideoFrameCallback && !isOffline && !isSample) {
        const m=stats;
        const id=v.requestVideoFrameCallback(()=>{if(isAlive())m.firstFrameMs=Math.round(performance.now()-started)});
        controller.signal.addEventListener('abort',()=>v.cancelVideoFrameCallback(id),{once:true});
      }
      v.play().catch((err) => {
        if (!isAlive() || err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') {
          clearTimeout(loadTimer);
          window.VBXArtworkQueue?.setPaused(false);reportHealth(false,false);
          notify('Click Play to begin playback.');
        } else {
          handleFail('VIDEO-DECODE');
        }
      });
    };

    try {
      if (isOffline) {
        const dlId = encodeURIComponent(ctx.download.downloadId);
        const mediaCheck = await fetch(`/offline-media/${dlId}`, { method: 'GET', headers: { Range: 'bytes=0-0' } });
        if (!mediaCheck.ok && mediaCheck.status !== 206) {
          const errJson = await mediaCheck.json().catch(() => ({}));
          clearTimeout(loadTimer);
          loadFailed = true;
          notify(errJson.error || 'Offline file unavailable on disk (drive disconnected or file deleted). Reconnect storage or re-download.', { retry: true });
          return;
        }
        v.onerror = () => {
          if (!isAlive()) return;
          clearTimeout(loadTimer);
          loadFailed = true;
          notify('Could not decode local offline file. Verify the file was not moved or corrupted.', { retry: true });
        };
        if (ctx.download?.sourceMeta?.subtitleUrl) {
          const tr = document.createElement('track');
          tr.kind = 'subtitles';
          tr.label = 'English (VTT)';
          tr.srclang = 'en';
          tr.src = `/offline-sub/${dlId}`;
          tr.default = ctx.preferredSub !== 'off';
          v.append(tr);
        }
        loadTimer = setTimeout(() => handleFail('OFFLINE-START'), 15_000);
        v.src = `/offline-media/${dlId}`;
        v.load();
        startPlayback();
        return;
      }

      if (isSample) {
        info = { src: '/test.m3u8', dash: false };
      } else {
        info = await tunePromise;
      }
      if (!isAlive()) return;

      stats.tuneMs=Math.round(performance.now()-started);
      ctx.playTag=info?.tag;
      if (info?.externalDeepLink && info.deepLinkUrl) {
        window.VBXArtworkQueue?.setPaused(false);reportHealth(false,false);
        $('spinner').hidden = true;
        $('signal').hidden = false;
        $('notice').textContent = 'This partner title uses the official provider player with your Jio pass.';
        $('again').hidden = false;
        $('again').textContent = 'Open Partner Player';
        $('again').onclick = () => window.open(info.deepLinkUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      loadTimer = setTimeout(() => handleFail(info.dash ? 'DASH-START' : 'HLS-START'), 35_000);

      if (info.dash) {
        await loadLib('/shaka-player.compiled.js');
        if (!isAlive()) return;
        shaka.polyfill.installAll();
        if (!shaka.Player.isBrowserSupported()) return handleFail('DASH-UNSUPPORTED');
        if (info.drm && (!window.isSecureContext || !navigator.requestMediaKeySystemAccess)) {
          return handleFail('DASH-EME');
        }
        const p = (engine = new shaka.Player());
        mode = 'dash';
        p.addEventListener('error', (e) => {
          if (e.detail?.severity === shaka.util.Error.Severity.CRITICAL) {
            handleFail('DASH-' + (Number.isInteger(e.detail?.code) ? e.detail.code : 'LOAD'));
          }
        });
        p.addEventListener('trackschanged', populateTracks);
        p.addEventListener('adaptation', updateResolutionBadge);
        p.addEventListener('variantchanged', () => {
          refreshQualityMenu();
          refreshAudioMenu();
        });
        p.addEventListener('textchanged', refreshSubtitleMenu);

        await p.attach(v);
        if (!isAlive()) return;
        const shakaPrefLang = langKey('', ctx.preferredAudio || 'hi');
        p.configure({
          preferredAudioLanguage: shakaPrefLang && shakaPrefLang !== 'original' ? shakaPrefLang : 'hi',
          abr: {
            enabled: true,
            defaultBandwidthEstimate: slow?initialRate:650000,
            switchInterval: 2,
            bandwidthUpgradeTarget: 0.85,
            bandwidthDowngradeTarget: 0.92
          },
          streaming: {
            bufferingGoal: slow?26:18,
            rebufferingGoal: slow?2:1.5,
            bufferBehind: 30,
            lowLatencyMode: false,
            retryParameters: { maxAttempts: 2, baseDelay: 300, backoffFactor: 1.5 }
          },
          ...(info.drm
            ? {
                drm: {
                  servers: { 'com.widevine.alpha': location.origin + info.license },
                  advanced: {
                    'com.widevine.alpha': {
                      videoRobustness: 'SW_SECURE_CRYPTO',
                      audioRobustness: 'SW_SECURE_CRYPTO'
                    }
                  }
                }
              }
            : {})
        });
        p.getNetworkingEngine().registerRequestFilter((kind, req) => {
          if (kind === shaka.net.NetworkingEngine.RequestType.LICENSE) {
            if (!info.drm) throw new Error('Missing licence');
            req.uris = [location.origin + info.license];
            return;
          }
          req.uris = req.uris.map((u) => {
            const abs = new URL(u, location.origin);
            if (abs.protocol === 'data:' || abs.origin === location.origin) return abs.href;
            return `${location.origin}/stream/${info.tag}/part?path=${encodeURIComponent(abs.href)}`;
          });
        });
        await p.load(location.origin + info.src, undefined, 'application/dash+xml');
        startPlayback();
      } else {
        await loadLib('/hls.min.js');
        if (!isAlive()) return;
        if (!Hls.isSupported()) return handleFail('HLS-UNSUPPORTED');
        const prefLang = langKey('', ctx.preferredAudio || 'hi');
        const hlsCfg = {
          enableWorker: true,
          lowLatencyMode: false,
          startFragPrefetch: false,
          abrEwmaDefaultEstimate: initialRate,
          abrBandWidthFactor: 0.92,
          abrBandWidthUpFactor: 0.85,
          maxBufferLength: 18,
          maxMaxBufferLength: 36,
          maxBufferHole: 0.5,
          backBufferLength: 35,
          keyLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 8000,
              maxLoadTimeMs: 12000,
              timeoutRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1000 },
              errorRetry: { maxNumRetry: 1, retryDelayMs: 400, maxRetryDelayMs: 1000 }
            }
          },
          ...(prefLang && prefLang !== 'original' ? { audioPreference: { lang: prefLang } } : {})
        };
        const h = (engine = new Hls(hlsCfg));
        mode = 'hls';
        let recovered = false;
        h.on(Hls.Events.ERROR, (_, d) => {
          if (!isAlive() || !d.fatal) return;
          console.warn('HLS fatal error:', d.type, d.details, d.reason || '');
          if (d.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered && d.details !== 'manifestIncompatibleCodecsError') {
            recovered = true;
            try { h.recoverMediaError(); return; } catch {}
          }
          handleFail('HLS-' + (d.details || 'FAILED'));
        });
        h.on(Hls.Events.MANIFEST_PARSED, startPlayback);
        h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
          applyPreferredAudioIfNeeded(getNormalizedAudioTracks());
          refreshAudioMenu();
        });
        h.on(Hls.Events.AUDIO_TRACK_SWITCHED, refreshAudioMenu);
        h.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, refreshSubtitleMenu);
        h.on(Hls.Events.SUBTITLE_TRACK_SWITCH, refreshSubtitleMenu);
        h.on(Hls.Events.LEVEL_LOADED, refreshQualityMenu);
        h.on(Hls.Events.LEVEL_SWITCHED, updateResolutionBadge);
        h.attachMedia(v);
        h.loadSource(info.src);
      }
    } catch (err) {
      if (!isAlive()) return;
      clearTimeout(loadTimer);
      loadFailed = true;
      window.VBXArtworkQueue?.setPaused(false);reportHealth(false,false);
      notify(controller.signal.aborted?'Connection timed out. Retry playback.':err.message || 'Unable to start playback.', { retry: true });
    }
  }

  function bindControls({ api, toast, onBack, onChannelStep, onEpisodeStep, onPrefUpdate, onDownload, onChrome, chromeWindow }) {
    onApi = api;
    onToast = toast;
    onClose = onBack;
    onPrefChange = onPrefUpdate;
    onDownloadReq = onDownload;
    onEpisodeSelect = (idx, ctx) => {
      const targetIdx = idx;
      if (ctx?.episodes?.[targetIdx]) onEpisodeStep?.(targetIdx - ctx.epIndex, ctx);
    };

    const v = video();
    v.onloadedmetadata = () => {
      updateSeekDisplay();
      updateResolutionBadge();
      const minRes = activeCtx?.kind === 'offline' ? 1.5 : 5;
      const tailPad = activeCtx?.kind === 'offline' && Number.isFinite(v.duration) && v.duration < 30 ? 0.5 : 10;
      if (activeCtx?.resumeSec > minRes && activeCtx.kind !== 'live' && Number.isFinite(v.duration) && v.currentTime < 1.5 && activeCtx.resumeSec < v.duration - tailPad) {
        v.currentTime = activeCtx.resumeSec;
      }
      if (activeCtx?.kind === 'offline' || activeCtx?.kind === 'sample') {
        populateTracks();
      }
    };
    v.onresize = updateResolutionBadge;
    v.onplaying = () => {
      if(waitingSince && stats) stats.stallMs+=Math.round(performance.now()-waitingSince);
      waitingSince=0;
      wasInterrupted=false;
      clearTimeout(loadTimer);
      loadFailed = false;
      notify('');
      showChrome();
      updateResolutionBadge();
      watchBuffer(v);
      refreshSubtitleMenu();
      if (activeCtx?.kind !== 'sample' && activeCtx?.kind !== 'offline') reportHealth(true, false);
      $('playPause').innerHTML = '<svg><use href="#i-pause"/></svg>';
      if (activeCtx?.channel && activeCtx.kind !== 'sample') {
        api('api/personal/recent-channel', { channelId: activeCtx.channel.id }).catch(() => {});
      }
      clearInterval(progressTimer);
      progressTimer = setInterval(() => {
        watchBuffer(v);
        saveCurrentProgress(false);
        if (activeCtx?.kind !== 'sample' && activeCtx?.kind !== 'offline') reportHealth(true, false);
      }, 5000);
    };
    v.onpause = () => {
      clearInterval(progressTimer);
      if(!v.ended && v.readyState>=3) wasInterrupted=false;
      $('playPause').innerHTML = '<svg><use href="#i-play"/></svg>';
      if(!loadFailed && !v.ended && v.readyState>=2 && stats?.firstFrameMs!=null){
        reportHealth(false,false);
        window.VBXArtworkQueue?.setPaused(false);
        saveCurrentProgress(false);
      }
      showChrome();
    };
    v.onwaiting = () => {
      if (!loadFailed && !$('watch').hidden && !v.paused && v.readyState < 3) {
        notify('Buffering…', { loading: true });
        if (activeCtx?.kind !== 'sample' && activeCtx?.kind !== 'offline') reportHealth(true, true);
      }
    };
    v.ontimeupdate = updateSeekDisplay;
    v.onended = () => {
      window.VBXArtworkQueue?.setPaused(false);
      saveCurrentProgress(true);
      clearInterval(progressTimer);
      reportHealth(false,false);
      if (activeCtx?.episodes?.length && activeCtx.epIndex < activeCtx.episodes.length - 1) {
        let secs = 6;
        $('autoNextBox').hidden = false;
        $('autoNextLabel').textContent = `Next episode in ${secs}s…`;
        clearInterval(autoNextTimer);
        autoNextTimer = setInterval(() => {
          secs--;
          if (secs <= 0) {
            clearInterval(autoNextTimer);
            $('autoNextBox').hidden = true;
            onEpisodeStep?.(1, activeCtx);
          } else {
            $('autoNextLabel').textContent = `Next episode in ${secs}s…`;
          }
        }, 1000);
      }
    };

    $('watch').onmousemove = showChrome;
    $('watch').onfocusin = showChrome;
    $('back').onclick = stop;
    $('again').onclick = () => { $('again').textContent = 'Retry playback'; activeCtx && play(activeCtx); };
    $('altFormat').onclick = () => activeCtx && play(activeCtx);
    $('playPause').onclick = () => (v.paused ? v.play().catch(() => {}) : v.pause());
    $('rw10').onclick = () => { if (Number.isFinite(v.currentTime)) v.currentTime = Math.max(0, v.currentTime - 10); };
    $('fw10').onclick = () => { if (Number.isFinite(v.currentTime)) v.currentTime = v.currentTime + 10; };
    $('seekBar').oninput = () => { v.currentTime = Number($('seekBar').value); updateSeekDisplay(); };
    $('muteBtn').onclick = () => {
      v.muted = !v.muted;
      $('muteBtn').innerHTML = `<svg><use href="#i-${v.muted ? 'mute' : 'vol'}"/></svg>`;
      showVolHud();
    };
    $('volSlider').oninput = () => {
      v.volume = Number($('volSlider').value);
      v.muted = v.volume === 0;
      $('muteBtn').innerHTML = `<svg><use href="#i-${v.muted ? 'mute' : 'vol'}"/></svg>`;
      showVolHud();
    };
    $('speedSel').onchange = () => { v.playbackRate = Number($('speedSel').value || 1); };
    $('quality').onchange = () => {
      if (!engine) return;
      const h = Number($('quality').value);
      if (mode === 'hls') {
        const idx = h ? engine.levels.findIndex((e) => e.height === h) : -1;
        engine.nextLevel = idx;
        engine.loadLevel = idx;
        if (idx >= 0 && video().readyState >= 2) {
          engine.currentLevel = idx;
        }
      } else {
        engine.configure({ abr: { enabled: !h } });
        if (h) {
          const list = engine.getVariantTracks();
          const lang = list.find((t) => t.active)?.language;
          const track = list.find((t) => t.height === h && t.language === lang) || list.find((t) => t.height === h);
          if (track) engine.selectVariantTrack(track, true);
        }
      }
      updateResolutionBadge();
    };
    $('audioSubBtn').onclick = () => {
      $('epDrawer').hidden = true;
      $('audioSubMenu').hidden = !$('audioSubMenu').hidden;
      if (!$('audioSubMenu').hidden) {
        refreshAudioMenu();
        refreshSubtitleMenu();
      }
      showChrome();
    };
    $('closeAudioSub').onclick = () => { $('audioSubMenu').hidden = true; showChrome(); };
    $('epListBtn').onclick = () => {
      $('audioSubMenu').hidden = true;
      $('epDrawer').hidden = !$('epDrawer').hidden;
      showChrome();
    };
    $('closeEpDrawer').onclick = () => { $('epDrawer').hidden = true; showChrome(); };

    $('subSizeSel').onchange = () => {
      if (activeCtx) activeCtx.subtitleSize = $('subSizeSel').value;
      applySubtitleStyle();
      onPrefChange?.({ subtitleSize: $('subSizeSel').value });
    };
    $('subBgSel').onchange = () => {
      if (activeCtx) activeCtx.subtitleBg = $('subBgSel').value;
      applySubtitleStyle();
      onPrefChange?.({ subtitleBg: $('subBgSel').value });
    };

    $('pip').hidden = !document.pictureInPictureEnabled;
    $('openChromeBtn').dataset.browser=chromeWindow?'yes':'no';
    $('copyPlayerLink').onclick=()=>{if(activeCtx?.kind==='ott')onChrome(activeCtx.item,v.currentTime||activeCtx.resumeSec||0,true)};
    $('openChromeBtn').onclick=async()=>{
      const b=$('openChromeBtn');
      b.disabled=true;
      try{if(activeCtx?.kind==='ott')await onChrome(activeCtx.item,v.currentTime||activeCtx.resumeSec||0)}
      finally{b.disabled=false}
    };
    $('dlPlayerBtn').onclick = () => {
      if (activeCtx?.item) onDownloadReq?.(activeCtx.item, activeCtx.episodes || []);
    };
    $('pip').onclick = () =>
      (document.pictureInPictureElement ? document.exitPictureInPicture() : v.requestPictureInPicture()).catch(() =>
        onToast?.('Picture-in-Picture unavailable.')
      );
    $('full').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else $('watch').requestFullscreen().catch(() => onToast?.('Fullscreen unavailable.'));
    };
    $('prevEp').onclick = () => {
      if (activeCtx?.kind === 'live') onChannelStep?.(-1, activeCtx);
      else onEpisodeStep?.(-1, activeCtx);
    };
    $('nextEp').onclick = () => {
      if (activeCtx?.kind === 'live') onChannelStep?.(1, activeCtx);
      else onEpisodeStep?.(1, activeCtx);
    };
    $('returnLive').onclick = () => {
      if (activeCtx?.channel) play({ ...activeCtx, kind: 'live', catchupStartMs: 0 });
    };
    $('playNextNow').onclick = () => {
      clearInterval(autoNextTimer);
      $('autoNextBox').hidden = true;
      onEpisodeStep?.(1, activeCtx);
    };
    $('cancelAutoNext').onclick = () => {
      clearInterval(autoNextTimer);
      $('autoNextBox').hidden = true;
    };
  }

  return {
    play,
    stop,
    preload,
    bindControls,
    checkPersistentLicenseSupport,
    isOpen: () => !$('watch').hidden,
    handleKey(e) {
      if ($('watch').hidden) return false;
      const tag = e.target?.tagName;
      if ((tag === 'INPUT' && e.target.type !== 'range') || tag === 'SELECT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') e.target.blur();
        return false;
      }
      const k = e.key.toLowerCase();
      const v = video();
      if (k === 'escape') {
        if (!$('audioSubMenu').hidden) { $('audioSubMenu').hidden = true; return true; }
        if (!$('epDrawer').hidden) { $('epDrawer').hidden = true; return true; }
        if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return true; }
        stop();
        return true;
      }
      if (k === ' ') { v.paused ? v.play().catch(() => {}) : v.pause(); showChrome(); return true; }
      if (k === 'f') { $('full').click(); return true; }
      if (k === 'm') { $('muteBtn').click(); return true; }
      if (k === 'arrowleft') { $('rw10').click(); showChrome(); return true; }
      if (k === 'arrowright') { $('fw10').click(); showChrome(); return true; }
      if (k === 'arrowup') {
        v.muted = false;
        v.volume = Math.min(1, Math.round((v.volume + 0.1) * 100) / 100);
        $('volSlider').value = String(v.volume);
        $('muteBtn').innerHTML = '<svg><use href="#i-vol"/></svg>';
        showVolHud();
        return true;
      }
      if (k === 'arrowdown') {
        v.volume = Math.max(0, Math.round((v.volume - 0.1) * 100) / 100);
        v.muted = v.volume === 0;
        $('volSlider').value = String(v.volume);
        $('muteBtn').innerHTML = `<svg><use href="#i-${v.muted ? 'mute' : 'vol'}"/></svg>`;
        showVolHud();
        return true;
      }
      if (k === 'n') { if (!$('nextEp').hidden) $('nextEp').click(); return true; }
      if (k === 'p') { if (!$('prevEp').hidden) $('prevEp').click(); return true; }
      return false;
    }
  };
})();
