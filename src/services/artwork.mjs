import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { JIO } from '../config/constants.mjs';

const ARTWORK_ALLOWED_HOSTS = new Set([
  'img.media.jio.com',
  'jiotvimages.cdn.jio.com',
  'jiotv.catchup.cdn.jio.com',
  'jiotv.data.cdn.jio.com'
]);

const MAX_ARTWORK_FILE_BYTES = 2.5 * 1024 * 1024;
const DEFAULT_CACHE_MAX_BYTES = 120 * 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SIGNED_PARAM_RE = /(?:__hdnea__|hdnts|Signature|Expires|Key-Pair-Id|token|sig)=/i;

/**
 * Validates that an artwork URL uses HTTPS on an approved Jio image CDN origin without userinfo/ports.
 */
export function isPermittedArtworkUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
    return ARTWORK_ALLOWED_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Adjusts Jio's image optimizer query parameters toward a compact WebP variant near rendered size
 * while preserving signed URLs intact.
 */
export function responsiveArtworkUrl(rawUrl, targetWidth = 320) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) return url;
  if (SIGNED_PARAM_RE.test(url)) return url;

  let normalized = url.replace(/^http:\/\//i, 'https://');
  if (normalized.includes('/imagespublic/') && normalized.includes('jiotvimages.cdn.jio.com')) {
    normalized = normalized.replace('https://jiotvimages.cdn.jio.com/', 'https://' + JIO.HOSTS.IMAGE_BASE.replace(/^https:\/\//i, ''));
  }

  try {
    const u = new URL(normalized);
    if (u.hostname.toLowerCase() === 'img.media.jio.com') {
      const bareLogo = /^\/(Z\d+_logo\.(?:png|jpe?g|webp))$/i.exec(u.pathname);
      if (bareLogo) {
        if (/^z0229_/i.test(bareLogo[1])) return '/logo-etvwin.svg';
        u.pathname = `/imagespublic/${bareLogo[1]}`;
      }
      const w = Math.max(96, Math.min(1000, Number(targetWidth) || 320));
      u.searchParams.set('width', String(w));
      u.searchParams.set('optimize', 'medium');
      u.searchParams.set('format', 'webp');
      return u.toString();
    }
    return u.toString();
  } catch {
    return normalized;
  }
}

function detectImageType(buf, headerType = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') return 'image/avif';
  }
  const cleanHeader = String(headerType || '').split(';')[0].trim().toLowerCase();
  if (/^image\/(?:png|jpeg|jpg|webp|avif|gif)$/.test(cleanHeader)) return cleanHeader;
  return '';
}

/**
 * Bounded disk LRU cache for approved Jio artwork (logos, posters, episode thumbs).
 * Deduplicates concurrent requests, enforces MIME/magic validation, and tracks byte telemetry.
 */
export class ArtworkCache {
  constructor(cacheDir, opts = {}) {
    this.dir = cacheDir || '';
    this.maxBytes = opts.maxBytes || DEFAULT_CACHE_MAX_BYTES;
    this.ttlMs = opts.ttlMs || DEFAULT_CACHE_TTL_MS;
    this.fetchFn = typeof opts.fetch === 'function' ? opts.fetch : (...a) => globalThis.fetch(...a);
    this.inFlight = new Map();
    this.entries = new Map();
    this.totalBytes = 0;
    this.stats = {
      cacheHits: 0,
      coldFetches: 0,
      failedLoads: 0,
      networkBytesTransferred: 0
    };
    if (this.dir) {
      fs.mkdirSync(this.dir, { recursive: true });
      this.#loadIndex();
    }
  }

  #indexFile() {
    return path.join(this.dir, 'index.json');
  }

  #loadIndex() {
    try {
      const p = this.#indexFile();
      if (!fs.existsSync(p)) return;
      const list = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!/^[a-f0-9]{40}$/.test(item?.hash || '') ||
            !['png','jpg','webp'].some(ext=>item.file===item.hash+'.'+ext) ||
            !Number.isSafeInteger(item.bytes) || item.bytes<1 || item.bytes>MAX_ARTWORK_FILE_BYTES) continue;
        this.entries.set(item.hash, item);
        this.totalBytes += Number(item.bytes || 0);
      }
      this.#evictIfNeeded();
    } catch {
      this.entries.clear();
      this.totalBytes = 0;
    }
  }

  #saveIndexSoon() {
    if (!this.dir || this._saveQueued) return;
    this._saveQueued = true;
    setTimeout(() => {
      this._saveQueued = false;
      try {
        const list = [...this.entries.values()];
        fs.writeFileSync(this.#indexFile(), JSON.stringify(list));
      } catch {}
    }, 350);
  }

  #evictIfNeeded() {
    if (!this.dir) return;
    while (this.totalBytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - Number(oldest.bytes || 0));
        try {
          fs.unlinkSync(path.join(this.dir, oldest.file));
        } catch {}
      }
    }
  }

  #touchLru(hash, entry) {
    this.entries.delete(hash);
    entry.lastAccess = Date.now();
    this.entries.set(hash, entry);
  }

  getStats() {
    return {
      ...this.stats,
      cachedCount: this.entries.size,
      cacheBytesOnDisk: this.totalBytes
    };
  }

  clear() {
    for(const job of this.inFlight.values())job.controller.abort();
    this.inFlight.clear();
    this.generation=(this.generation||0)+1;
    if (this.dir && fs.existsSync(this.dir)) {
      for (const e of this.entries.values()) {
        try { fs.unlinkSync(path.join(this.dir, e.file)); } catch {}
      }
      try { fs.unlinkSync(this.#indexFile()); } catch {}
    }
    this.entries.clear();
    this.totalBytes = 0;
    this.stats = { cacheHits: 0, coldFetches: 0, failedLoads: 0, networkBytesTransferred: 0 };
  }

  async getImage(rawUrl, fallbackUrl = '', externalSignal = null, targetWidth = 0) {
    const norm = (u) => (targetWidth > 0 && isPermittedArtworkUrl(u) ? responsiveArtworkUrl(u, targetWidth) : u);
    const candidates = [norm(rawUrl), norm(fallbackUrl)].filter((u) => isPermittedArtworkUrl(u));
    if (!candidates.length) {
      throw Object.assign(new Error('Image host not permitted.'), { publicStatus: 403 });
    }

    const now = Date.now();
    for (const candidate of candidates) {
      const hash = createHash('sha1').update(candidate).digest('hex');
      const cached = this.entries.get(hash);
      if (cached && cached.expiresAt > now) {
        const diskPath = this.dir ? path.join(this.dir, cached.file) : '';
        if (diskPath) {
          try {
            const data = await fs.promises.readFile(diskPath);
            if(this.entries.get(hash)===cached) this.#touchLru(hash, cached);
            this.stats.cacheHits++;
            this.#saveIndexSoon();
            return { data, contentType: cached.contentType, fromCache: true };
          } catch {}
        }
      }
    }

    externalSignal?.throwIfAborted();
    const primary = candidates[0];
    let job = this.inFlight.get(primary);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      job = {controller, users:0};
      this.inFlight.set(primary,job);
      job.pending = this.#fetchAndCache(candidates,controller.signal).finally(()=>{
        if(this.inFlight.get(primary)===job) this.inFlight.delete(primary);
      });
    }
    job.users++;
    return new Promise((resolve,reject)=>{
      let done=false;
      const finish=(fn,value)=>{
        if(done) return;
        done=true;
        externalSignal?.removeEventListener('abort',abort);
        if(--job.users===0 && this.inFlight.get(primary)===job) job.controller.abort();
        fn(value);
      };
      const abort=()=>finish(reject,new DOMException('Cancelled','AbortError'));
      externalSignal?.addEventListener('abort',abort,{once:true});
      job.pending.then(v=>finish(resolve,v),e=>finish(reject,e));
    });
  }

  async #fetchAndCache(candidates, signal) {
    let lastStatus = 404;
    for (const url of candidates) {
      try {
        const r = await this.fetchFn(url, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.any([signal,AbortSignal.timeout(10000)])
        });
        if ([301, 302, 303, 307, 308].includes(r.status)) {
          const next = r.headers?.get?.('location') || '';
          await r.body?.cancel?.();
          if (isPermittedArtworkUrl(next)) {
            const r2 = await this.fetchFn(next, { method: 'GET', redirect: 'manual', signal: AbortSignal.any([signal,AbortSignal.timeout(10000)]) });
            if (r2.ok) {
              const out = await this.#storeResponse(url, r2);
              if (out) return out;
            }
            lastStatus = r2.status || lastStatus;
          }
          continue;
        }
        if (!r.ok) {
          lastStatus = r.status;
          await r.body?.cancel?.();
          continue;
        }
        const out = await this.#storeResponse(url, r);
        if (out) return out;
      } catch {
        signal.throwIfAborted();
        lastStatus = 502;
      }
    }
    this.stats.failedLoads++;
    throw Object.assign(new Error('Artwork unavailable'), { publicStatus: lastStatus === 404 ? 404 : 502 });
  }

  async #storeResponse(cacheUrl, res) {
    if(Number(res.headers.get('content-length'))>MAX_ARTWORK_FILE_BYTES){await res.body?.cancel();return null;}
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_ARTWORK_FILE_BYTES) return null;
    const data = Buffer.from(ab);
    const mime = detectImageType(data, res.headers?.get?.('content-type') || '');
    if (!mime) return null;

    this.stats.coldFetches++;
    this.stats.networkBytesTransferred += data.length;

    if (this.dir) {
      const hash = createHash('sha1').update(cacheUrl).digest('hex');
      const ext = mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : mime === 'image/avif' ? 'avif' : 'png';
      const file = `${hash}.${ext}`;
      try {
        const gen=this.generation;
        await fs.promises.writeFile(path.join(this.dir, file), data);
        if(this.generation!==gen) return {data,contentType:mime,fromCache:false};
        const existing = this.entries.get(hash);
        if (existing) this.totalBytes = Math.max(0, this.totalBytes - Number(existing.bytes || 0));
        const entry = {
          hash,
          file,
          contentType: mime,
          bytes: data.length,
          expiresAt: Date.now() + this.ttlMs,
          lastAccess: Date.now()
        };
        this.entries.set(hash, entry);
        this.totalBytes += data.length;
        this.#evictIfNeeded();
        this.#saveIndexSoon();
      } catch {}
    }
    return { data, contentType: mime, fromCache: false };
  }
}
