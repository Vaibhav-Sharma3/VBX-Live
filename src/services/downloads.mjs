import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DEFAULT_CONCURRENCY = 2;
const LARGE_RESTART_WARNING_BYTES = 2 * 1024 * 1024;
const LOW_SPACE_MARGIN_BYTES = 80 * 1024 * 1024;
const UNKNOWN_SIZE_MIN_FREE_BYTES = 250 * 1024 * 1024;

/**
 * Sanitizes a single path segment safely for Windows (handles spaces, Unicode, reserved names, invalid chars).
 */
export function sanitizePathSegment(raw, fallback = 'Untitled') {
  let clean = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!clean) clean = fallback;
  const baseName = clean.split('.')[0];
  if (WINDOWS_RESERVED_RE.test(baseName)) clean = `_${clean}`;
  if (clean.length > 96) clean = clean.slice(0, 96).trim().replace(/[. ]+$/g, '');
  return clean || fallback;
}

/**
 * Computes destination folder layout and sanitized target file path inside a chosen root folder.
 * Strictly blocks any traversal outside destRoot.
 */
export function resolveDownloadFilePaths(destRoot, item, ext = 'mp4') {
  const rootResolved = path.resolve(String(destRoot || '').trim());
  if (!path.isAbsolute(String(destRoot || "").trim())) {
    throw Object.assign(new Error('Choose a valid absolute destination folder.'), { code: 'INVALID_DEST' });
  }
  const provider = sanitizePathSegment(item.providerName || item.providerId || 'VBX Downloads', 'VBX Downloads');
  const title = sanitizePathSegment(item.title || 'Title', 'Title');
  const isEp = Boolean(item.seriesName || Number(item.episodeNumber || item.episodeNum || 0) > 0);
  const safeExt = /^[a-z0-9]{2,5}$/i.test(ext) ? ext.toLowerCase() : 'mp4';

  let relSegments;
  if (isEp) {
    const series = sanitizePathSegment(item.seriesName || title, 'Series');
    const sNum = Math.max(1, Number(item.seasonNumber ?? item.seasonNum ?? 1) || 1);
    const eNum = Math.max(1, Number(item.episodeNumber ?? item.episodeNum ?? 1) || 1);
    const seasonDir = `Season ${String(sNum).padStart(2, '0')}`;
    const epFile = `S${String(sNum).padStart(2, '0')}E${String(eNum).padStart(2, '0')} - ${title}.${safeExt}`;
    relSegments = [provider, series, seasonDir, epFile];
  } else {
    relSegments = [provider, 'Movies', `${title}.${safeExt}`];
  }

  const filePath = path.resolve(rootResolved, ...relSegments);
  const rootLower = rootResolved.toLowerCase().endsWith(path.sep) ? rootResolved.toLowerCase() : rootResolved.toLowerCase() + path.sep;
  if (!filePath.toLowerCase().startsWith(rootLower)) {
    throw Object.assign(new Error('Resolved path escapes the chosen folder.'), { code: 'PATH_TRAVERSAL' });
  }
  const partPath = `${filePath}.vbxpart`;
  return { rootResolved, dirPath: path.dirname(filePath), filePath, partPath };
}

/**
 * Computes a deterministic download identity for duplicate detection across restarts.
 */
export function buildDownloadId(accountId, item, quality = 'best', audioLang = 'hi') {
  const key = [
    String(accountId || 'default'),
    String(item?.providerId || ''),
    String(item?.key || item?.itemKey || item?.contentId || item?.id || item?.title || ''),
    String(item?.seasonNumber ?? item?.seasonNum ?? 0),
    String(item?.episodeNumber ?? item?.episodeNum ?? 0),
    String(quality || 'best').toLowerCase(),
    String(audioLang || 'hi').toLowerCase()
  ].join('|');
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

/**
 * Checks destination directory accessibility and free bytes without silently falling back to C:.
 */
export function checkDestinationSpace(destRoot, requiredBytes = 0) {
  const resolved = path.resolve(String(destRoot || '').trim());
  if (!path.isAbsolute(String(destRoot || "").trim())) {
    return { ok: false, errorCode: 'NO_DEST', message: 'Select a destination folder first.' };
  }
  const parsed = path.parse(resolved);
  if (parsed.root && !fs.existsSync(parsed.root)) {
    return { ok: false, errorCode: 'DRIVE_UNAVAILABLE', message: `Drive ${parsed.root} is disconnected or unavailable.` };
  }
  let statTarget = resolved;
  while (statTarget && !fs.existsSync(statTarget)) {
    const parent = path.dirname(statTarget);
    if (parent === statTarget) break;
    statTarget = parent;
  }
  if (!statTarget || !fs.existsSync(statTarget)) {
    return { ok: false, errorCode: 'DEST_MISSING', message: 'Destination folder path cannot be accessed.' };
  }
  try {
    fs.accessSync(statTarget, fs.constants.W_OK);
  } catch {
    return { ok: false, errorCode: 'DEST_READONLY', message: `Folder "${resolved}" is read-only or requires write permission.` };
  }
  let freeBytes = 0;
  try {
    const st = fs.statfsSync(statTarget);
    freeBytes = Number(st.bavail) * Number(st.bsize);
  } catch {
    return { ok: false, errorCode: 'SPACE_CHECK_FAILED', message: `Could not read free disk space on ${parsed.root || resolved}.` };
  }
  const needed = requiredBytes > 0 ? requiredBytes + LOW_SPACE_MARGIN_BYTES : UNKNOWN_SIZE_MIN_FREE_BYTES;
  if (freeBytes < needed) {
    const needMb = Math.ceil(needed / (1024 * 1024));
    const freeMb = Math.floor(freeBytes / (1024 * 1024));
    return {
      ok: false,
      freeBytes,
      errorCode: 'INSUFFICIENT_SPACE',
      message: `Insufficient space in "${resolved}" (${freeMb} MB free, ~${needMb} MB needed). Free up space or select another drive.`
    };
  }
  return { ok: true, freeBytes };
}

/**
 * Prompts Windows user for a folder via native FolderBrowserDialog (supports C:, D:, E:, F:, Spaces, Unicode).
 */
export async function pickWindowsFolder(initialDir = '') {
  const safeInit = String(initialDir || '').replace(/['`\r\n]/g, '');
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$d.Description = 'Choose folder for VBX Live offline downloads'",
    '$d.ShowNewFolderButton = $true',
    safeInit && fs.existsSync(safeInit) ? `$d.SelectedPath = '${safeInit}'` : '',
    '$top = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Width = 0; Height = 0 }',
    '$r = $d.ShowDialog($top)',
    '$top.Dispose()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }'
  ].filter(Boolean).join('; ');

  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Sta', '-Command', script],
    { windowsHide: false, timeout: 120_000 }
  );
  return String(stdout || '').trim();
}

/**
 * Opens Windows Explorer pointing at a downloaded file (or its parent folder).
 */
export function openDownloadFolder(filePath, destDir = '') {
  const cleanFile = String(filePath || '').trim();
  const cleanDest = String(destDir || '').trim();
  if (cleanFile && fs.existsSync(cleanFile)) {
    const ch = spawn('explorer.exe', ['/select,' + path.resolve(cleanFile)], { detached: true, stdio: 'ignore' });
    ch.unref();
    return true;
  }
  const targetDir = cleanFile && fs.existsSync(path.dirname(cleanFile)) ? path.dirname(cleanFile) : cleanDest;
  if (targetDir && fs.existsSync(targetDir)) {
    const ch = spawn('explorer.exe', [path.resolve(targetDir)], { detached: true, stdio: 'ignore' });
    ch.unref();
    return true;
  }
  return false;
}

/**
 * Checks whether the current active network connection in Windows is marked Metered.
 */
export async function isMeteredConnection() {
  try {
    const ps = 'try { Add-Type -AssemblyName System.Runtime.WindowsRuntime; $null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType=WindowsRuntime]; $p = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile(); if ($p) { $c = $p.GetConnectionCost(); Write-Output ($c.NetworkCostType -ne "Unrestricted") } else { Write-Output "False" } } catch { Write-Output "False" }';
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 3000
    });
    return String(stdout || '').trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

/**
 * Inspects real download eligibility for any Jio OTT item or permitted direct media sample.
 * Enforces strict separation between:
 * - mode_a: explicit provider-authorized downloadable media file
 * - mode_b: app-managed persistent DRM offline license (requires provider + CDM support)
 * - mode_c: streaming-only / partner-only on Windows (honest, never bypasses DRM or stream keys)
 */
export async function inspectTitleDownloadAvailability(item, auth, deps = {}) {
  if (!item) {
    return { downloadable: false, mode: 'mode_c', subMode: 'unknown', recoverable: true, reason: 'Missing title details.' };
  }

  const cid = String(item.contentId || item.channelId || item.id || '');
  const pid = String(item.providerId || '');
  const unavailable=(subMode,reason,recoverable=false)=>({downloadable:false, mode:'mode_c',subMode,reason,recoverable,
    modeLabel:recoverable?'Check again':'Offline copy unavailable'});
  if(!auth?.ssoToken || !cid || !pid) return unavailable('auth_required','Sign in and reopen this title.',true);
  let stream, meta, failed=false;
  const showId=String(item.showId || cid);
  const season=Number(item.seasonNumber) || null;
  // Only fresh provider responses count. A season-level flag cannot grant its children permission.
  try {
    stream=await deps.getStreamData(cid,auth,{checkDownload:true,ott:{
      streamType:item.streamType || 'provider', providerId:pid, contentId:cid,channelId:cid,subCategoryId:item.subCategoryId||''}});
  } catch(e) {
    if(e.status===403) return unavailable('subscription_restricted','Provider declined access for this account.');
    if(e.status===401||e.status===419) return unavailable('auth_required','Session expired. Reconnect, then retry.',true);
    failed=true;
  }
  if(stream?.externalDeepLink) return {...unavailable('partner_only','This title opens in the partner player.'),externalUrl:stream.deepLinkUrl};
  const fetchMeta=async(id,s)=>{
    const key=JSON.stringify([pid,id,s]);
    const pending=deps.metaCache?.get(key) || deps.fetchContentMetadata(auth,id,s,item.providerName);
    deps.metaCache?.set(key,pending);
    const data=await pending;
    if(data?.status>=500 || data?.status===429) failed=true;
    if(data?.show?.providerId && String(data.show.providerId)!==pid) return;
    const match=(r)=>r && (!r.providerId||String(r.providerId)===pid) && String(r.contentId||r.id)===cid;
    const ep=data?.episodes?.find(match);
    return ep?.fileOffer || (match(data?.show) ? data.show.fileOffer : undefined);
  };
  if(deps.fetchContentMetadata && auth.authToken) {
    try {
      if(showId!==cid) meta=await fetchMeta(showId,season);
      if(!meta) meta=await fetchMeta(cid,null);
    } catch { failed=true; }
  }
  const live=stream?.fileOffer;
  if(meta?.denied || live?.denied) return unavailable('streaming_only','No permitted standalone file for this device.');
  // Each file needs an explicit grant in its own response.
  const offer=[live,meta].find(o=>o?.permitted && o.qualities?.length);
  if(offer && stream) return {
    downloadable:true,mode:'mode_a', modeLabel:'Download available',
    qualities:offer.qualities, estimatedBytes:offer.qualities[0].sizeBytes,
    audios:[{code:'original',name:'Audio included in file'}],
    reason:'Saves the file supplied by the provider. Audio and subtitles depend on the file.'
  };
  if(failed) return unavailable('temporary_failure','Could not verify download availability. Retry when connected.',true);
  if(stream?.licenseUrl && (meta?.permitted||live?.permitted))
    return unavailable('cdm_unsupported','This build cannot store a protected offline licence for this title.');
  return unavailable('streaming_only','No authorized Windows download file was supplied for this title. Online playback is separate.');
}

/**
 * Persistent SQLite-backed download manager handling Mode A files, HTTP Range resume,
 * concurrency (default 2), bandwidth limits, playback yield, metered check, and atomic completion.
 */
export class DownloadManager {
  constructor(store, onEvent = () => {}, deps = {}) {
    this.store = store;
    this.resolveOffline = deps.resolveOffline;
    this.onEvent = onEvent;
    this.fetchFn = typeof deps.fetch === 'function' ? deps.fetch : (...a) => globalThis.fetch(...a);
    this.checkMeteredFn = typeof deps.isMetered === 'function' ? deps.isMetered : isMeteredConnection;
    this.meteredCache = { at: 0, value: false };
    this.activeControllers = new Map();
    this.activeJobs = new Set();
    this.pausedForPlayback = false;
    this.playbackResumeTimer = null;
    this.maxConcurrent = DEFAULT_CONCURRENCY;
    this.maxKbps = 0; // 0 = unlimited (KB/s)
    this.respectMetered = true;
    this.pumping = false;
  }

  getSettings(accountId) {
    const prefs = this.store ? this.store.getPreferences(accountId) : {};
    return {
      defaultDir: prefs.dlDefaultDir || '',
      askEveryTime: prefs.dlAskEveryTime !== false,
      concurrency: Math.max(1, Math.min(4, Number(prefs.dlConcurrency || DEFAULT_CONCURRENCY))),
      maxKbps: Math.max(0, Number(prefs.dlMaxKbps || 0)),
      respectMetered: prefs.dlRespectMetered !== false
    };
  }

  updateSettings(accountId, patch = {}) {
    if (!this.store || !accountId) return this.getSettings(accountId);
    const out = {};
    if (typeof patch.defaultDir === 'string') out.dlDefaultDir = patch.defaultDir;
    if (typeof patch.askEveryTime === 'boolean') out.dlAskEveryTime = patch.askEveryTime;
    if (patch.concurrency !== undefined) {
      this.maxConcurrent = Math.max(1, Math.min(4, Number(patch.concurrency) || DEFAULT_CONCURRENCY));
      out.dlConcurrency = this.maxConcurrent;
    }
    if (patch.maxKbps !== undefined) {
      this.maxKbps = Math.max(0, Number(patch.maxKbps) || 0);
      out.dlMaxKbps = this.maxKbps;
    }
    if (typeof patch.respectMetered === 'boolean') {
      this.respectMetered = patch.respectMetered;
      out.dlRespectMetered = this.respectMetered;
    }
    this.store.setPreferences(accountId, out);
    return this.getSettings(accountId);
  }

  /**
   * Yields download bandwidth or pauses transfers when active video playback starts or buffers.
   */
  onPlaybackActivity(accountId, active = true, buffering = false) {
    clearTimeout(this.playbackResumeTimer);
    if (active && buffering) {
      if (!this.pausedForPlayback) {
        this.pausedForPlayback = true;
        for (const [, ac] of this.activeControllers) {
          try { ac.abort('playback-yield'); } catch {}
        }
        this.onEvent('download-status', { pausedForPlayback: true });
      }
      this.playbackResumeTimer = setTimeout(() => {
        this.pausedForPlayback = false;
        this.onEvent('download-status', { pausedForPlayback: false });
        this.pumpQueue(accountId);
      }, 15_000);
    } else if ((!active || !buffering) && this.pausedForPlayback) {
      this.pausedForPlayback = false;
      this.onEvent('download-status', { pausedForPlayback: false });
      this.pumpQueue(accountId);
    }
  }

  list(accountId, statusFilter = 'all') {
    if (!this.store) return [];
    const rows = this.store.getDownloads(accountId);
    const now = Date.now();
    const enriched = rows.map((r) => {
      let status = r.status;
      if (status === 'completed' && r.expiresAt > 0 && r.expiresAt < now) {
        status = 'expired';
      }
      const fileExists = status === 'completed' || status === 'expired' ? Boolean(r.filePath && fs.existsSync(r.filePath)) : false;
      return { ...r, status, fileExists };
    });
    if (statusFilter === 'all' || !statusFilter) return enriched;
    if (statusFilter === 'active') return enriched.filter((d) => d.status === 'downloading');
    return enriched.filter((d) => d.status === statusFilter);
  }

  async enqueue(accountId, reqItem, { bypassMeteredCheck = false } = {}) {
    if (!this.store || !accountId) throw new Error('Store unavailable');
    const settings = this.getSettings(accountId);
    this.maxConcurrent = settings.concurrency;
    this.maxKbps = settings.maxKbps;
    this.respectMetered = settings.respectMetered;

    const quality = String(reqItem.quality || 'best');
    const audioLang = String(reqItem.audioLang || 'hi');
    const subtitleLang = String(reqItem.subtitleLang || 'en');
    const downloadId = buildDownloadId(accountId, reqItem, quality, audioLang);

    // Duplicate check
    const existing = this.store.getDownload(accountId, downloadId);
    if (existing && (existing.status === 'downloading' || existing.status === 'queued' || (existing.status === 'completed' && fs.existsSync(existing.filePath)))) {
      return { duplicate: true, record: existing };
    }

    const destRoot = reqItem.destDir || settings.defaultDir;
    const expectedBytes = Number(reqItem.expectedBytes || 0);
    const spaceCheck = checkDestinationSpace(destRoot, expectedBytes);
    if (!spaceCheck.ok) {
      throw Object.assign(new Error(spaceCheck.message), { publicStatus: 400, code: spaceCheck.errorCode });
    }

    const cleanSrc = String(reqItem.sourceUrl || '').trim();
    let parsedSrc;
    try {
      parsedSrc = new URL(cleanSrc);
    } catch {
      throw Object.assign(new Error('Invalid download media address.'), { publicStatus: 400, code: 'INVALID_SOURCE' });
    }
    const isLocalLoopback = parsedSrc.protocol === 'http:' && (parsedSrc.hostname === '127.0.0.1' || parsedSrc.hostname === 'localhost');
    if (parsedSrc.protocol !== 'https:' && !isLocalLoopback) {
      throw Object.assign(new Error('Only HTTPS or local test sample sources are permitted.'), { publicStatus: 403, code: 'UNSAFE_SOURCE' });
    }

    if (!bypassMeteredCheck && this.respectMetered) {
      if (Date.now() - this.meteredCache.at > 30_000) {
        this.meteredCache = { at: Date.now(), value: await this.checkMeteredFn() };
      }
      if (this.meteredCache.value) {
        throw Object.assign(
          new Error('Your Windows Wi-Fi/cellular connection is marked Metered. Disable "Pause on metered connections" in Download Settings or override to continue.'),
          { publicStatus: 409, code: 'METERED_NETWORK' }
        );
      }
    }

    const paths = resolveDownloadFilePaths(destRoot, reqItem, reqItem.ext || 'mp4');
    // Collision prevention if an unrelated file already exists with same filename
    let finalFile = paths.filePath;
    let finalPart = paths.partPath;
    const reserved=new Set(this.store.getDownloads(accountId).filter(r=>r.downloadId!==downloadId).map(r=>r.filePath.toLowerCase()));
    const busy=(file)=>reserved.has(file.toLowerCase())||fs.existsSync(file)||(fs.existsSync(file+'.vbxpart')&&existing?.partPath!==file+'.vbxpart');
    if (busy(finalFile)) {
      const parsed = path.parse(finalFile);
      let n = 2;
      while (busy(path.join(parsed.dir, `${parsed.name} (${n})${parsed.ext}`))) n++;
      finalFile = path.join(parsed.dir, `${parsed.name} (${n})${parsed.ext}`);
      finalPart = `${finalFile}.vbxpart`;
    }

    const rec = {
      downloadId,
      itemKey: reqItem.itemKey || reqItem.key || '',
      providerId: String(reqItem.providerId || ''),
      providerName: reqItem.providerName || '',
      title: reqItem.title || 'Untitled',
      seriesName: reqItem.seriesName || '',
      showId: reqItem.showId || '',
      seasonNum: Number(reqItem.seasonNumber ?? reqItem.seasonNum ?? 0),
      episodeNum: Number(reqItem.episodeNumber ?? reqItem.episodeNum ?? 0),
      mediaMode: reqItem.mediaMode || 'mode_a',
      status: 'queued',
      quality,
      audioLang,
      subtitleLang,
      destDir: paths.rootResolved,
      filePath: finalFile,
      partPath: finalPart,
      posterUrl: reqItem.posterUrl || reqItem.imageUrl || '',
      totalBytes: expectedBytes,
      downloadedBytes: existing?.partPath === finalPart && fs.existsSync(finalPart) ? fs.statSync(finalPart).size : 0,
      durationSec: Number(reqItem.durationSec || 0),
      speedBps: 0,
      etaSec: 0,
      acceptRanges: false,
      etag: existing?.etag || '',
      sourceUrl: reqItem.lookup ? '' : reqItem.sourceUrl || '',
      sourceMeta: { lookup:reqItem.lookup, subtitleUrl: reqItem.subtitleUrl || '', ext: reqItem.ext || 'mp4' },
      errorCode: '',
      errorMessage: '',
      availabilityReason: '',
      expiresAt: Number(reqItem.expiresAt || 0),
      createdAt: existing?.createdAt || Date.now(),
      completedAt: 0
    };

    this.store.upsertDownload(accountId, rec);
    this.emitUpdate(accountId);
    this.pumpQueue(accountId);
    return { duplicate: false, record: rec };
  }

  pause(accountId, downloadId) {
    const rec = this.store.getDownload(accountId, downloadId);
    if (!rec) return null;
    const ac = this.activeControllers.get(downloadId);
    if (ac) {
      try { ac.abort('user-paused'); } catch {}
    }
    if (['downloading', 'queued'].includes(rec.status)) {
      rec.status = 'paused';
      rec.speedBps = 0;
      rec.etaSec = 0;
      this.store.upsertDownload(accountId, rec);
      this.emitUpdate(accountId);
    }
    return rec;
  }

  resume(accountId, downloadId, { restartFromZero = false } = {}) {
    const rec = this.store.getDownload(accountId, downloadId);
    if (!rec) return null;
    if (restartFromZero) {
      try { if (rec.partPath && fs.existsSync(rec.partPath)) fs.unlinkSync(rec.partPath); } catch {}
      rec.downloadedBytes = 0;
      rec.etag = '';
    }
    rec.status = 'queued';
    rec.errorCode = '';
    rec.errorMessage = '';
    rec.speedBps = 0;
    this.store.upsertDownload(accountId, rec);
    this.emitUpdate(accountId);
    this.pumpQueue(accountId);
    return rec;
  }

  pauseAll(accountId) {
    for (const d of this.list(accountId)) {
      if (d.status === 'downloading' || d.status === 'queued') this.pause(accountId, d.downloadId);
    }
  }

  resumeAll(accountId) {
    for (const d of this.list(accountId)) {
      if (d.status === 'paused' || d.status === 'failed') this.resume(accountId, d.downloadId);
    }
  }

  remove(accountId, downloadId, deleteMedia = false) {
    const rec = this.store.getDownload(accountId, downloadId);
    if (!rec) return false;
    const ac = this.activeControllers.get(downloadId);
    if (ac) {
      try { ac.abort('user-cancelled'); } catch {}
    }
    try { if (rec.partPath && fs.existsSync(rec.partPath)) fs.unlinkSync(rec.partPath); } catch {}
    if (deleteMedia && rec.filePath && rec.completedAt) {
      // ONLY delete the single tracked downloaded media file (+ matching companion .vtt), NEVER a folder!
      try {
        const resolvedRoot = path.resolve(rec.destDir);
        const resolvedFile = path.resolve(rec.filePath);
        if (resolvedFile.toLowerCase().startsWith((resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot+path.sep).toLowerCase()) && fs.existsSync(resolvedFile)) {
          fs.unlinkSync(resolvedFile);
        }
        const vtt = resolvedFile.replace(/\.[^.]+$/, '.vtt');
        if (rec.sourceMeta?.ownsVtt && fs.existsSync(vtt)) fs.unlinkSync(vtt);
      } catch {}
    }
    this.store.deleteDownload(accountId, downloadId);
    this.emitUpdate(accountId);
    return true;
  }

  shutdown() {
    clearTimeout(this.playbackResumeTimer);
    for (const [, ac] of this.activeControllers) {
      try { ac.abort('app-shutdown'); } catch {}
    }
    this.activeControllers.clear();
  }

  emitUpdate(accountId) {
    this.onEvent('download-list', { accountId, items: this.list(accountId) });
  }

  pumpQueue(accountId) {
    if (this.pausedForPlayback || !this.store || !accountId) return;
    const queued = this.store.getDownloads(accountId, 'queued').reverse(); // FIFO
    while (this.activeJobs.size < this.maxConcurrent && queued.length > 0) {
      const next = queued.shift();
      if (this.activeControllers.has(next.downloadId)) continue;
      this.activeJobs.add(next.downloadId);
      this.#runTransfer(accountId, next)
        .catch(() => {})
        .finally(() => {
          this.activeJobs.delete(next.downloadId);
          this.activeControllers.delete(next.downloadId);
          this.pumpQueue(accountId);
        });
    }
  }

  async #runTransfer(accountId, rec) {
    const ac = new AbortController();
    this.activeControllers.set(rec.downloadId, ac);

    try {
      const spaceCheck = checkDestinationSpace(rec.destDir, Math.max(0, (rec.totalBytes || 0) - (rec.downloadedBytes || 0)));
      if (!spaceCheck.ok) {
        rec.status = 'failed';
        rec.errorCode = spaceCheck.errorCode;
        rec.errorMessage = spaceCheck.message;
        this.store.upsertDownload(accountId, rec);
        this.emitUpdate(accountId);
        return;
      }

      fs.mkdirSync(path.dirname(rec.filePath), { recursive: true });
      let existingBytes = fs.existsSync(rec.partPath) ? fs.statSync(rec.partPath).size : 0;

      const reqHeaders = {};
      if (existingBytes > 0) {
        reqHeaders.Range = `bytes=${existingBytes}-`;
        if (rec.etag) reqHeaders['If-Range'] = rec.etag;
      }

      rec.status = 'downloading';
      rec.downloadedBytes = existingBytes;
      this.store.upsertDownload(accountId, rec);
      this.emitUpdate(accountId);

      const source=rec.sourceMeta?.lookup ? await this.resolveOffline(accountId,rec) : rec.sourceUrl;
      ac.signal.throwIfAborted();
      const res = await this.fetchFn(source, {
        redirect:'error',
        method: 'GET',
        headers: reqHeaders,
        signal: ac.signal
      });

      const rejectTransfer=async(message)=>{
        await res.body?.cancel?.();
        throw new Error(message);
      };
      if(res.status===416) return await rejectTransfer('Partial file could not be confirmed. Restart this download.');
      if(res.ok && rec.sourceMeta?.lookup && !/^(video\/(mp4|webm|x-matroska)|application\/octet-stream)(;|$)/i.test(res.headers.get('content-type')||''))
        return await rejectTransfer('The provider returned an unexpected file type.');
      if(res.status===206){
        const range=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(res.headers.get('content-range')||'');
        const validator=res.headers.get('etag')||res.headers.get('last-modified');
        if(!range||Number(range[1])!==existingBytes||Number(range[2])+1!==Number(range[3])||
            (existingBytes && rec.etag && validator && validator!==rec.etag))
          return await rejectTransfer('The file changed or the byte range was invalid. Restart this download.');
      }

      if (existingBytes > 0 && res.status === 200) {
        if (existingBytes > LARGE_RESTART_WARNING_BYTES) {
          await res.body?.cancel?.();
          rec.status = 'paused';
          rec.errorCode = 'NO_RANGE_RESUME';
          rec.errorMessage = 'Server did not honor HTTP Range resume (sent full 200 response). Click Restart Download to begin cleanly from 0 bytes.';
          rec.speedBps = 0;
          this.store.upsertDownload(accountId, rec);
          this.emitUpdate(accountId);
          return;
        }
        // Small file < 2MB: clean overwrite restart
        existingBytes = 0;
        rec.downloadedBytes = 0;
        try { if (fs.existsSync(rec.partPath)) fs.unlinkSync(rec.partPath); } catch {}
      } else if (!res.ok && res.status !== 206) {
        await res.body?.cancel?.();
        rec.status = 'failed';
        rec.errorCode = `HTTP_${res.status}`;
        rec.errorMessage = `Download rejected by media host (HTTP ${res.status}).`;
        this.store.upsertDownload(accountId, rec);
        this.emitUpdate(accountId);
        return;
      }

      const contentLen = Number(res.headers.get('content-length') || 0);
      const isPartial = res.status === 206;
      const contentRange = res.headers.get('content-range') || '';
      const rangeTotalMatch = /\/(\d+)$/.exec(contentRange);
      const fullTotal = rangeTotalMatch ? Number(rangeTotalMatch[1]) : (isPartial ? existingBytes + contentLen : contentLen);
      rec.totalBytes = fullTotal || rec.totalBytes;
      rec.acceptRanges = isPartial || /bytes/i.test(res.headers.get('accept-ranges') || '');
      const nextEtag = res.headers.get('etag') || res.headers.get('last-modified') || '';
      if (nextEtag) rec.etag = nextEtag;

      // Re-verify disk space with exact server-reported size
      if (fullTotal > existingBytes) {
        const exactSpace = checkDestinationSpace(rec.destDir, fullTotal - existingBytes);
        if (!exactSpace.ok) {
          await res.body?.cancel?.();
          rec.status = 'failed';
          rec.errorCode = exactSpace.errorCode;
          rec.errorMessage = exactSpace.message;
          this.store.upsertDownload(accountId, rec);
          this.emitUpdate(accountId);
          return;
        }
      }

      let received = existingBytes;
      let lastReportAt = Date.now();
      let lastReportBytes = received;
      let windowStart = Date.now();
      let windowBytes = 0;

      const fd = fs.openSync(rec.partPath, isPartial && existingBytes > 0 ? 'a' : 'w');
      try {
        for await (const rawChunk of res.body) {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          if (chunk.length > 0) {
            fs.writeSync(fd, chunk, 0, chunk.length);
            received += chunk.length;
            rec.downloadedBytes = received;
          }
          const now = Date.now();
          if (now - lastReportAt >= 500) {
            const dtSec = Math.max(0.1, (now - lastReportAt) / 1000);
            rec.speedBps = Math.round((received - lastReportBytes) / dtSec);
            rec.etaSec = rec.speedBps > 0 && rec.totalBytes > received ? Math.ceil((rec.totalBytes - received) / rec.speedBps) : 0;
            lastReportAt = now;
            lastReportBytes = received;
            this.store.upsertDownload(accountId, rec);
            this.emitUpdate(accountId);
          }
          if (this.maxKbps > 0) {
            windowBytes += chunk.length;
            const elapsedMs = Date.now() - windowStart;
            const allowedMs = (windowBytes / (this.maxKbps * 1024)) * 1000;
            if (allowedMs > elapsedMs) {
              await new Promise((r) => setTimeout(r, Math.min(1000, allowedMs - elapsedMs)));
            }
            if (Date.now() - windowStart > 1000) {
              windowStart = Date.now();
              windowBytes = 0;
            }
          }
        }
      } finally {
        try { fs.closeSync(fd); } catch {}
      }

      const finalSize = fs.existsSync(rec.partPath) ? fs.statSync(rec.partPath).size : 0;
      if (finalSize === 0 || (rec.totalBytes > 0 && finalSize !== rec.totalBytes)) {
        rec.status = 'failed';
        rec.errorCode = 'INCOMPLETE_FILE';
        rec.errorMessage = `Downloaded ${finalSize} of ${rec.totalBytes} bytes before stream closed.`;
        rec.downloadedBytes = finalSize;
        rec.speedBps = 0;
        this.store.upsertDownload(accountId, rec);
        this.emitUpdate(accountId);
        return;
      }

      ac.signal.throwIfAborted();
      if(rec.sourceMeta?.lookup) {
        const header=Buffer.alloc(12);
        const handle=fs.openSync(rec.partPath,'r');
        try {fs.readSync(handle,header,0,12,0)} finally {fs.closeSync(handle)}
        const valid=rec.sourceMeta.ext==='mp4' ? header.toString('ascii',4,8)==='ftyp' : header.readUInt32BE(0)===0x1a45dfa3;
        if(!valid) throw new Error('Invalid video file. Retry from the episode page.');
      }
      // Download optional subtitle sidecar if supplied
      if (rec.sourceMeta?.subtitleUrl) {
        try {
          const subRes = await this.fetchFn(rec.sourceMeta.subtitleUrl, { signal: AbortSignal.timeout(10_000) });
          if (subRes.ok) {
            const vttPath = rec.filePath.replace(/\.[^.]+$/, '.vtt');
            fs.writeFileSync(vttPath, await subRes.text(), {encoding:'utf8',flag:'wx'});
            rec.sourceMeta.ownsVtt=true;
          }
        } catch {}
      }

      // Atomic completion rename
      ac.signal.throwIfAborted();
      if(fs.existsSync(rec.filePath)) throw new Error('Destination file already exists. Choose another folder.');
      fs.renameSync(rec.partPath, rec.filePath);
      rec.downloadedBytes = finalSize;
      rec.totalBytes = finalSize;
      rec.status = 'completed';
      rec.speedBps = 0;
      rec.etaSec = 0;
      rec.completedAt = Date.now();
      this.store.upsertDownload(accountId, rec);
      this.emitUpdate(accountId);
    } catch (err) {
      if (ac.signal.aborted) {
        const reason = String(ac.signal.reason || '');
        if (reason === 'playback-yield') {
          rec.status = 'queued';
          rec.availabilityReason = 'Waiting for active video playback to stabilize';
        } else if (reason === 'app-shutdown' || reason === 'user-paused') {
          rec.status = 'paused';
        } else if (reason === 'user-cancelled') {
          return;
        } else {
          rec.status = 'paused';
        }
      } else {
        rec.status = 'failed';
        rec.errorCode = err?.code || 'TRANSFER_ERROR';
        rec.errorMessage = err?.code === 'ENOSPC'
          ? 'Destination drive ran out of free disk space.'
          : err?.message || 'Download interrupted unexpectedly.';
      }
      rec.speedBps = 0;
      rec.etaSec = 0;
      try {
        if (rec.partPath && fs.existsSync(rec.partPath)) {
          rec.downloadedBytes = fs.statSync(rec.partPath).size;
        }
      } catch {}
      this.store.upsertDownload(accountId, rec);
      this.emitUpdate(accountId);
    }
  }
}
