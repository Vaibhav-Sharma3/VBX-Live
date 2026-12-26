import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MOVIE_TYPE_RE = /\b(movie|film|feature\s*film|short\s*film)\b/i;
const SERIES_TYPE_RE = /\b(series|show|web\s*series|tv\s*show|serial|season|mini\s*series|docuseries)\b/i;
const GENERIC_VIDEO_RE = /\b(video|clip)\b/i;

/**
 * Classifies a normalized catalog record into a strict top-level media kind:
 * 'movie' | 'series' | 'episode' | 'video'.
 */
export function classifyCatalogMedia(item) {
  const ct = String(item?.contentType || item?.content_type || '').trim();
  const lowCt = ct.toLowerCase();
  const showId = String(item?.showId || item?.show_id || '').trim();
  const id = String(item?.id || '').trim();
  const seriesName = String(item?.seriesName || item?.series_name || '').trim();
  const epNum = Number(item?.episodeNumber ?? item?.episode_num ?? 0);
  const isSeriesFlag = Boolean(item?.isSeries ?? item?.is_series);
  const durSec = Number(item?.durationSec || 0);
  const title = String(item?.title || '').toLowerCase();
  const metaBlob = `${item?.genre || ''} ${item?.tags || ''} ${item?.description || ''}`.toLowerCase();

  if (lowCt === 'episode' || (epNum > 0 && ((showId && showId !== id) || seriesName))) {
    return 'episode';
  }
  if ((SERIES_TYPE_RE.test(ct) || isSeriesFlag) && !MOVIE_TYPE_RE.test(ct)) {
    return 'series';
  }
  if (MOVIE_TYPE_RE.test(ct) && !isSeriesFlag && !epNum) {
    return 'movie';
  }
  if (GENERIC_VIDEO_RE.test(ct) || !ct) {
    if (/\b(web\s*series|full\s*episode)\b/i.test(metaBlob)) return 'series';
    if (
      durSec >= 3300 &&
      /\b(full\s*movie|feature\s*film)\b/i.test(title + ' ' + metaBlob) &&
      !/\b(trailer|promo|teaser|highlight|clip|recap)\b/i.test(title)
    ) {
      return 'movie';
    }
    return 'video';
  }
  return 'video';
}

/**
 * Persistent SQLite store (account-scoped) for VBX Live 2.2.0.
 * Manages preferences, favourites, watchlist, continue watching / episode progress,
 * recent channels, search history, normalized OTT catalog + FTS5 index, series cache,
 * and persistent offline downloads queue.
 */
export class VbxStore {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.#facetsCache = new Map();
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA cache_size = -24000;');
    this.db.exec('PRAGMA busy_timeout = 3000;');
    this.#initSchema();
  }
  #facetsCache;

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS preferences (
        account_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, key)
      );

      CREATE TABLE IF NOT EXISTS favorites (
        account_id TEXT NOT NULL,
        item_type TEXT NOT NULL,
        item_id TEXT NOT NULL,
        provider_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, item_type, item_id)
      );

      CREATE TABLE IF NOT EXISTS watchlist (
        account_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        title TEXT NOT NULL,
        image_url TEXT NOT NULL DEFAULT '',
        content_type TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, item_id)
      );

      CREATE TABLE IF NOT EXISTS playback_progress (
        account_id TEXT NOT NULL,
        media_key TEXT NOT NULL,
        item_type TEXT NOT NULL,
        provider_id TEXT NOT NULL DEFAULT '',
        series_id TEXT NOT NULL DEFAULT '',
        season_num INTEGER NOT NULL DEFAULT 0,
        episode_num INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        position_sec REAL NOT NULL DEFAULT 0,
        duration_sec REAL NOT NULL DEFAULT 0,
        completed INTEGER NOT NULL DEFAULT 0,
        meta_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, media_key)
      );

      CREATE TABLE IF NOT EXISTS recent_channels (
        account_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        watched_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, channel_id)
      );

      CREATE TABLE IF NOT EXISTS search_history (
        account_id TEXT NOT NULL,
        query TEXT NOT NULL,
        searched_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, query)
      );

      CREATE TABLE IF NOT EXISTS ott_providers_cache (
        account_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, provider_id)
      );

      CREATE TABLE IF NOT EXISTS ott_catalog (
        account_id TEXT NOT NULL,
        item_key TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        provider_name TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        genre TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT '',
        content_type TEXT NOT NULL DEFAULT '',
        release_year TEXT NOT NULL DEFAULT '',
        series_name TEXT NOT NULL DEFAULT '',
        show_id TEXT NOT NULL DEFAULT '',
        cast_text TEXT NOT NULL DEFAULT '',
        director TEXT NOT NULL DEFAULT '',
        image_url TEXT NOT NULL DEFAULT '',
        is_series INTEGER NOT NULL DEFAULT 0,
        search_blob TEXT NOT NULL,
        item_json TEXT NOT NULL,
        media_kind TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, item_key)
      );

      CREATE TABLE IF NOT EXISTS ott_series_meta (
        account_id TEXT NOT NULL,
        content_id TEXT NOT NULL,
        provider_id TEXT NOT NULL DEFAULT '',
        season_num INTEGER NOT NULL DEFAULT 0,
        meta_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, content_id, season_num)
      );

      CREATE TABLE IF NOT EXISTS channels_cache (
        cache_key TEXT PRIMARY KEY,
        channels_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subscriptions_cache (
        account_id TEXT PRIMARY KEY,
        snapshot_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS downloads (
        account_id TEXT NOT NULL,
        download_id TEXT NOT NULL,
        item_key TEXT NOT NULL DEFAULT '',
        provider_id TEXT NOT NULL DEFAULT '',
        provider_name TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        series_name TEXT NOT NULL DEFAULT '',
        show_id TEXT NOT NULL DEFAULT '',
        season_num INTEGER NOT NULL DEFAULT 0,
        episode_num INTEGER NOT NULL DEFAULT 0,
        media_mode TEXT NOT NULL DEFAULT 'mode_c',
        status TEXT NOT NULL DEFAULT 'queued',
        quality TEXT NOT NULL DEFAULT 'best',
        audio_lang TEXT NOT NULL DEFAULT 'hi',
        subtitle_lang TEXT NOT NULL DEFAULT 'en',
        dest_dir TEXT NOT NULL DEFAULT '',
        file_path TEXT NOT NULL DEFAULT '',
        part_path TEXT NOT NULL DEFAULT '',
        poster_url TEXT NOT NULL DEFAULT '',
        total_bytes INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        speed_bps INTEGER NOT NULL DEFAULT 0,
        eta_sec INTEGER NOT NULL DEFAULT 0,
        accept_ranges INTEGER NOT NULL DEFAULT 0,
        etag TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        source_meta_json TEXT NOT NULL DEFAULT '{}',
        error_code TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT '',
        availability_reason TEXT NOT NULL DEFAULT '',
        expires_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, download_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ott_provider ON ott_catalog (account_id, provider_id);
      CREATE INDEX IF NOT EXISTS idx_ott_title ON ott_catalog (account_id, title);
      CREATE INDEX IF NOT EXISTS idx_ott_type ON ott_catalog (account_id, content_type, is_series);
      CREATE INDEX IF NOT EXISTS idx_ott_show ON ott_catalog (account_id, provider_id, show_id);
      CREATE INDEX IF NOT EXISTS idx_ott_updated ON ott_catalog (account_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_progress_updated ON playback_progress (account_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_progress_series ON playback_progress (account_id, series_id);
      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads (account_id, status, updated_at DESC);
    `);

    this.#migrateSchema();
    this.#initFts();
  }

  #migrateSchema() {
    const cols = this.db.prepare('PRAGMA table_info(ott_catalog)').all().map((c) => c.name);
    if (!cols.includes('media_kind')) {
      this.db.exec("ALTER TABLE ott_catalog ADD COLUMN media_kind TEXT NOT NULL DEFAULT '';");
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_ott_kind ON ott_catalog (account_id, media_kind, updated_at DESC, item_key);
      CREATE INDEX IF NOT EXISTS idx_ott_prov_kind ON ott_catalog (account_id, provider_id, media_kind, title, item_key);
    `);

    const missing = this.db
      .prepare("SELECT account_id, item_key, content_type, is_series, show_id, series_name, title, genre, item_json FROM ott_catalog WHERE media_kind = ''")
      .all();
    if (missing.length > 0) {
      const upd = this.db.prepare('UPDATE ott_catalog SET media_kind = ? WHERE account_id = ? AND item_key = ?');
      this.db.exec('BEGIN');
      try {
        for (const r of missing) {
          const parsed = safeJson(r.item_json);
          const kind = classifyCatalogMedia({
            contentType: r.content_type || parsed.contentType,
            isSeries: r.is_series || parsed.isSeries,
            showId: r.show_id || parsed.showId,
            seriesName: r.series_name || parsed.seriesName,
            id: parsed.id,
            episodeNumber: parsed.episodeNumber,
            durationSec: parsed.durationSec,
            title: r.title,
            genre: r.genre,
            tags: parsed.tags,
            description: parsed.description
          });
          upd.run(kind, r.account_id, r.item_key);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  #initFts() {
    try {
      const hadFts = Boolean(
        this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ott_catalog_fts'").get()
      );
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS ott_catalog_fts USING fts5(
          title,
          series_name,
          provider_name,
          genre,
          language,
          cast_text,
          director,
          description,
          search_blob,
          content='ott_catalog',
          content_rowid='rowid',
          tokenize='unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS ott_catalog_ai AFTER INSERT ON ott_catalog BEGIN
          INSERT INTO ott_catalog_fts(
            rowid, title, series_name, provider_name, genre, language, cast_text, director, description, search_blob
          ) VALUES (
            new.rowid, new.title, new.series_name, new.provider_name, new.genre, new.language, new.cast_text, new.director, new.description, new.search_blob
          );
        END;

        CREATE TRIGGER IF NOT EXISTS ott_catalog_ad AFTER DELETE ON ott_catalog BEGIN
          INSERT INTO ott_catalog_fts(
            ott_catalog_fts, rowid, title, series_name, provider_name, genre, language, cast_text, director, description, search_blob
          ) VALUES (
            'delete', old.rowid, old.title, old.series_name, old.provider_name, old.genre, old.language, old.cast_text, old.director, old.description, old.search_blob
          );
        END;

        CREATE TRIGGER IF NOT EXISTS ott_catalog_au AFTER UPDATE ON ott_catalog BEGIN
          INSERT INTO ott_catalog_fts(
            ott_catalog_fts, rowid, title, series_name, provider_name, genre, language, cast_text, director, description, search_blob
          ) VALUES (
            'delete', old.rowid, old.title, old.series_name, old.provider_name, old.genre, old.language, old.cast_text, old.director, old.description, old.search_blob
          );
          INSERT INTO ott_catalog_fts(
            rowid, title, series_name, provider_name, genre, language, cast_text, director, description, search_blob
          ) VALUES (
            new.rowid, new.title, new.series_name, new.provider_name, new.genre, new.language, new.cast_text, new.director, new.description, new.search_blob
          );
        END;
      `);

      // Migrate pre-existing 2.0.0 rows into FTS5 automatically on first launch
      if (!hadFts) {
        const catCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM ott_catalog').get()?.cnt || 0;
        if (catCount > 0) {
          this.db.exec("INSERT INTO ott_catalog_fts(ott_catalog_fts) VALUES('rebuild');");
        }
      }
    } catch {
      // Fallback SQL LIKE search remains available if FTS5 is ever unavailable
    }
  }

  close() {
    try { this.db.close(); } catch {}
  }

  // --- Preferences ---
  getPreferences(accountId) {
    const rows = this.db
      .prepare('SELECT key, value FROM preferences WHERE account_id = ?')
      .all(accountId);
    const prefs = {
      theme: 'dark',
      quality: 'auto',
      language: '',
      subtitleLanguage: 'en',
      audioLanguage: 'hi',
      subtitleSize: 'medium',
      subtitleBg: 'box',
      lastSection: 'home'
    };
    for (const r of rows) {
      try {
        const val = JSON.parse(r.value);
        if (r.key === 'audioLanguage' && val === '') continue;
        prefs[r.key] = val;
      } catch {
        prefs[r.key] = r.value;
      }
    }
    return prefs;
  }

  setPreferences(accountId, updates) {
    const now = Date.now();
    const stmt = this.db.prepare(
      'INSERT INTO preferences (account_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at'
    );
    for (const [k, v] of Object.entries(updates || {})) {
      if (v === undefined) continue;
      stmt.run(accountId, k, JSON.stringify(v), now);
    }
  }

  // --- Favorites ---
  getFavorites(accountId, itemType = null) {
    const rows = itemType
      ? this.db
          .prepare('SELECT * FROM favorites WHERE account_id = ? AND item_type = ? ORDER BY created_at DESC')
          .all(accountId, itemType)
      : this.db
          .prepare('SELECT * FROM favorites WHERE account_id = ? ORDER BY created_at DESC')
          .all(accountId);
    return rows.map((r) => ({ ...r, meta: safeJson(r.meta_json) }));
  }

  toggleFavorite(accountId, item) {
    const exists = this.db
      .prepare('SELECT 1 FROM favorites WHERE account_id = ? AND item_type = ? AND item_id = ?')
      .get(accountId, item.itemType, item.itemId);
    if (exists) {
      this.db
        .prepare('DELETE FROM favorites WHERE account_id = ? AND item_type = ? AND item_id = ?')
        .run(accountId, item.itemType, item.itemId);
      return false;
    }
    this.db
      .prepare(
        'INSERT INTO favorites (account_id, item_type, item_id, provider_id, title, image_url, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        accountId,
        item.itemType,
        item.itemId,
        item.providerId || '',
        item.title || '',
        item.imageUrl || '',
        JSON.stringify(item.meta || {}),
        Date.now()
      );
    return true;
  }

  // --- Watchlist ---
  getWatchlist(accountId) {
    return this.db
      .prepare('SELECT * FROM watchlist WHERE account_id = ? ORDER BY created_at DESC')
      .all(accountId)
      .map((r) => ({ ...r, meta: safeJson(r.meta_json) }));
  }

  toggleWatchlist(accountId, item) {
    const exists = this.db
      .prepare('SELECT 1 FROM watchlist WHERE account_id = ? AND item_id = ?')
      .get(accountId, item.itemId);
    if (exists) {
      this.db
        .prepare('DELETE FROM watchlist WHERE account_id = ? AND item_id = ?')
        .run(accountId, item.itemId);
      return false;
    }
    this.db
      .prepare(
        'INSERT INTO watchlist (account_id, item_id, provider_id, title, image_url, content_type, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        accountId,
        item.itemId,
        item.providerId || '',
        item.title || '',
        item.imageUrl || '',
        item.contentType || '',
        JSON.stringify(item.meta || {}),
        Date.now()
      );
    return true;
  }

  // --- Continue Watching & Playback Progress ---
  saveProgress(accountId, entry) {
    const pos = Math.max(0, Number(entry.positionSec || 0));
    const dur = Math.max(0, Number(entry.durationSec || 0));
    const completed = entry.completed ? 1 : dur > 30 && pos / dur >= 0.93 ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO playback_progress
          (account_id, media_key, item_type, provider_id, series_id, season_num, episode_num, title, subtitle, image_url, position_sec, duration_sec, completed, meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, media_key) DO UPDATE SET
           position_sec=excluded.position_sec,
           duration_sec=excluded.duration_sec,
           completed=excluded.completed,
           title=excluded.title,
           subtitle=excluded.subtitle,
           image_url=excluded.image_url,
           series_id=excluded.series_id,
           season_num=excluded.season_num,
           episode_num=excluded.episode_num,
           meta_json=excluded.meta_json,
           updated_at=excluded.updated_at`
      )
      .run(
        accountId,
        entry.mediaKey,
        entry.itemType || 'ott',
        entry.providerId || '',
        entry.seriesId || '',
        Number(entry.seasonNum || 0),
        Number(entry.episodeNum || 0),
        entry.title || 'Untitled',
        entry.subtitle || '',
        entry.imageUrl || '',
        pos,
        dur,
        completed,
        JSON.stringify(entry.meta || {}),
        Date.now()
      );
  }

  getContinueWatching(accountId, limit = 30) {
    return this.db
      .prepare(
        'SELECT * FROM playback_progress WHERE account_id = ? AND completed = 0 AND position_sec > 3 ORDER BY updated_at DESC LIMIT ?'
      )
      .all(accountId, limit)
      .map((r) => ({ ...r, meta: safeJson(r.meta_json) }));
  }

  getProgress(accountId, mediaKey) {
    const row = this.db
      .prepare('SELECT * FROM playback_progress WHERE account_id = ? AND media_key = ?')
      .get(accountId, mediaKey);
    return row ? { ...row, meta: safeJson(row.meta_json) } : null;
  }

  getProgressMapByKeys(accountId, keys = []) {
    if (!keys.length) return {};
    const out = {};
    const stmt = this.db.prepare(
      'SELECT media_key, position_sec, duration_sec, completed, updated_at FROM playback_progress WHERE account_id = ? AND media_key = ?'
    );
    for (const k of keys) {
      const row = stmt.get(accountId, k);
      if (row) out[k] = row;
    }
    return out;
  }

  removeProgress(accountId, mediaKey) {
    this.db
      .prepare('DELETE FROM playback_progress WHERE account_id = ? AND media_key = ?')
      .run(accountId, mediaKey);
  }

  clearHistory(accountId) {
    this.db.prepare('DELETE FROM playback_progress WHERE account_id = ?').run(accountId);
    this.db.prepare('DELETE FROM recent_channels WHERE account_id = ?').run(accountId);
  }

  // --- Recent Channels ---
  recordRecentChannel(accountId, channelId) {
    this.db
      .prepare(
        'INSERT INTO recent_channels (account_id, channel_id, watched_at) VALUES (?, ?, ?) ON CONFLICT(account_id, channel_id) DO UPDATE SET watched_at=excluded.watched_at'
      )
      .run(accountId, String(channelId), Date.now());
  }

  getRecentChannels(accountId, limit = 24) {
    return this.db
      .prepare('SELECT channel_id FROM recent_channels WHERE account_id = ? ORDER BY watched_at DESC LIMIT ?')
      .all(accountId, limit)
      .map((r) => r.channel_id);
  }

  // --- Search History ---
  addSearchHistory(accountId, query) {
    const clean = String(query || '').trim();
    if (!clean) return;
    this.db
      .prepare(
        'INSERT INTO search_history (account_id, query, searched_at) VALUES (?, ?, ?) ON CONFLICT(account_id, query) DO UPDATE SET searched_at=excluded.searched_at'
      )
      .run(accountId, clean, Date.now());
  }

  getSearchHistory(accountId, limit = 15) {
    return this.db
      .prepare('SELECT query, searched_at FROM search_history WHERE account_id = ? ORDER BY searched_at DESC LIMIT ?')
      .all(accountId, limit);
  }

  clearSearchHistory(accountId) {
    this.db.prepare('DELETE FROM search_history WHERE account_id = ?').run(accountId);
  }

  // --- Warm-start Persistent Caches ---
  getCachedChannels(cacheKey, maxAgeMs = 12 * 60 * 60 * 1000) {
    const row = this.db.prepare('SELECT channels_json, updated_at FROM channels_cache WHERE cache_key = ?').get(cacheKey);
    if (!row) return null;
    if (maxAgeMs > 0 && Date.now() - row.updated_at > maxAgeMs) return { stale: true, channels: safeJsonArray(row.channels_json), updatedAt: row.updated_at };
    return { stale: false, channels: safeJsonArray(row.channels_json), updatedAt: row.updated_at };
  }

  saveCachedChannels(cacheKey, channels) {
    if (!Array.isArray(channels) || !channels.length) return;
    this.db
      .prepare(
        'INSERT INTO channels_cache (cache_key, channels_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET channels_json=excluded.channels_json, updated_at=excluded.updated_at'
      )
      .run(cacheKey, JSON.stringify(channels), Date.now());
  }

  getCachedSubscriptions(accountId, maxAgeMs = 6 * 60 * 60 * 1000) {
    const row = this.db.prepare('SELECT snapshot_json, updated_at FROM subscriptions_cache WHERE account_id = ?').get(accountId);
    if (!row) return null;
    const snapshot = safeJson(row.snapshot_json);
    if (!snapshot || !snapshot.entitledProviders) return null;
    return {
      stale: maxAgeMs > 0 && Date.now() - row.updated_at > maxAgeMs,
      snapshot,
      updatedAt: row.updated_at
    };
  }

  saveCachedSubscriptions(accountId, snapshot) {
    if (!accountId || !snapshot) return;
    this.db
      .prepare(
        'INSERT INTO subscriptions_cache (account_id, snapshot_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET snapshot_json=excluded.snapshot_json, updated_at=excluded.updated_at'
      )
      .run(accountId, JSON.stringify(snapshot), Date.now());
  }

  // --- Series, Provider Filters & Download Preferences Cache ---
  getProviderCache(accountId, providerId, maxAgeMs = 6 * 60 * 60 * 1000) {
    const row = this.db
      .prepare('SELECT data_json, updated_at FROM ott_providers_cache WHERE account_id = ? AND provider_id = ?')
      .get(accountId, String(providerId));
    if (!row) return null;
    const stale = maxAgeMs > 0 && Date.now() - row.updated_at > maxAgeMs;
    return { stale, data: safeJson(row.data_json), updatedAt: row.updated_at };
  }

  saveProviderCache(accountId, providerId, dataObj) {
    if (!accountId || !providerId || !dataObj) return;
    this.db
      .prepare(
        `INSERT INTO ott_providers_cache (account_id, provider_id, data_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, provider_id) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at`
      )
      .run(accountId, String(providerId), JSON.stringify(dataObj), Date.now());
  }

  getSeriesMeta(accountId, contentId, seasonNum = 0, maxAgeMs = 6 * 60 * 60 * 1000) {
    const res = this.getSeriesMetaWithState(accountId, contentId, seasonNum, maxAgeMs);
    return res && !res.stale ? res.meta : null;
  }

  getSeriesMetaWithState(accountId, contentId, seasonNum = 0, maxAgeMs = 6 * 60 * 60 * 1000) {
    const row = this.db
      .prepare('SELECT meta_json, updated_at FROM ott_series_meta WHERE account_id = ? AND content_id = ? AND season_num = ?')
      .get(accountId, String(contentId), Number(seasonNum || 0));
    if (!row) return null;
    const meta = safeJson(row.meta_json);
    if (!meta) return null;
    const stale = maxAgeMs > 0 && Date.now() - row.updated_at > maxAgeMs;
    return { meta, stale };
  }

  saveSeriesMeta(accountId, contentId, providerId, seasonNum, metaObj) {
    if (!accountId || !contentId || !metaObj) return;
    this.db
      .prepare(
        `INSERT INTO ott_series_meta (account_id, content_id, provider_id, season_num, meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, content_id, season_num) DO UPDATE SET
           meta_json=excluded.meta_json, updated_at=excluded.updated_at`
      )
      .run(accountId, String(contentId), String(providerId || ''), Number(seasonNum || 0), JSON.stringify(metaObj), Date.now());
  }

  // --- OTT Catalog Indexing & Fast Queries ---
  upsertCatalogItems(accountId, providerId, items) {
    if (!items?.length) return;
    const now = Date.now();
    this.#facetsCache.clear();
    const stmt = this.db.prepare(
      `INSERT INTO ott_catalog
        (account_id, item_key, provider_id, provider_name, title, subtitle, description, genre, language, content_type, release_year, series_name, show_id, cast_text, director, image_url, is_series, search_blob, item_json, media_kind, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, item_key) DO UPDATE SET
         provider_name=excluded.provider_name,
         title=excluded.title,
         subtitle=excluded.subtitle,
         description=excluded.description,
         genre=excluded.genre,
         language=excluded.language,
         content_type=excluded.content_type,
         release_year=excluded.release_year,
         series_name=excluded.series_name,
         show_id=excluded.show_id,
         cast_text=excluded.cast_text,
         director=excluded.director,
         image_url=excluded.image_url,
         is_series=excluded.is_series,
         search_blob=excluded.search_blob,
         item_json=excluded.item_json,
         media_kind=excluded.media_kind,
         updated_at=excluded.updated_at`
    );

    this.db.exec('BEGIN');
    try {
      for (const item of items) {
        const mediaKind = classifyCatalogMedia(item);
        const enriched = { ...item, mediaKind };
        const blob = [
          enriched.title,
          enriched.seriesName,
          enriched.providerName,
          enriched.genre,
          enriched.tags,
          enriched.language,
          enriched.contentType,
          enriched.cast,
          enriched.director,
          enriched.description,
          enriched.releaseYear
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        stmt.run(
          accountId,
          enriched.key,
          String(providerId || enriched.providerId || ''),
          enriched.providerName || '',
          enriched.title || '',
          enriched.subtitle || '',
          enriched.description || '',
          enriched.genre || '',
          enriched.language || '',
          enriched.contentType || '',
          enriched.releaseYear || '',
          enriched.seriesName || '',
          enriched.showId || '',
          enriched.cast || '',
          enriched.director || '',
          enriched.imageUrl || '',
          enriched.isSeries ? 1 : 0,
          blob,
          JSON.stringify(enriched),
          mediaKind,
          now
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getCatalogCount(accountId) {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM ott_catalog WHERE account_id = ?').get(accountId);
    return row?.cnt || 0;
  }

  getCatalogItem(accountId, itemKey) {
    const row = this.db
      .prepare('SELECT item_json FROM ott_catalog WHERE account_id = ? AND item_key = ? LIMIT 1')
      .get(accountId, String(itemKey || ''));
    return row ? JSON.parse(row.item_json) : null;
  }

  getLocalSeriesEpisodes(accountId, providerId, showId = '', seriesName = '') {
    const sId = String(showId || '').trim().toLowerCase();
    const sName = String(seriesName || '').trim().toLowerCase();
    if (!sId && !sName) return [];
    const clauses = [];
    const args = [accountId, String(providerId || '')];
    if (sId) {
      clauses.push('LOWER(show_id) = ?');
      args.push(sId);
    }
    if (sName) {
      clauses.push('LOWER(series_name) = ?');
      args.push(sName);
    }
    const rows = this.db
      .prepare(`SELECT item_json FROM ott_catalog WHERE account_id = ? AND provider_id = ? AND (${clauses.join(' OR ')}) LIMIT 200`)
      .all(...args);
    return rows.map((r) => JSON.parse(r.item_json));
  }

  getProviderCatalogCount(accountId, providerId) {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt, MAX(updated_at) AS latest FROM ott_catalog WHERE account_id = ? AND provider_id = ?')
      .get(accountId, String(providerId));
    return { count: row?.cnt || 0, updatedAt: row?.latest || 0 };
  }

  getProviderCatalogItems(accountId, providerId, { genre = '', language = '', contentType = '', offset = 0, limit = 100 } = {}) {
    const where = ['account_id = ?', 'provider_id = ?'];
    const args = [accountId, String(providerId)];
    if (genre) {
      where.push('LOWER(genre) LIKE ?');
      args.push(`%${genre.toLowerCase()}%`);
    }
    if (language) {
      where.push('LOWER(language) LIKE ?');
      args.push(`%${language.toLowerCase()}%`);
    }
    if (contentType) {
      where.push('LOWER(content_type) LIKE ?');
      args.push(`%${contentType.toLowerCase()}%`);
    }
    args.push(limit, offset);
    const rows = this.db
      .prepare(`SELECT item_json FROM ott_catalog WHERE ${where.join(' AND ')} LIMIT ? OFFSET ?`)
      .all(...args);
    return rows.map((r) => JSON.parse(r.item_json));
  }

  /**
   * Fast FTS5 + SQL filtered catalog query avoiding full-table JSON deserialization.
   */
  searchCatalog(accountId, { query = '', filters = {}, limit = 300 } = {}) {
    const { providerId = '', language = '', genre = '', contentType = '', year = '' } = filters || {};
    const where = ['c.account_id = ?'];
    const args = [accountId];
    if (providerId) {
      where.push('c.provider_id = ?');
      args.push(String(providerId));
    }
    if (language) {
      where.push('LOWER(c.language) LIKE ?');
      args.push(`%${language.toLowerCase()}%`);
    }
    if (genre) {
      where.push('(LOWER(c.genre) LIKE ? OR LOWER(c.search_blob) LIKE ?)');
      const g = `%${genre.toLowerCase()}%`;
      args.push(g, g);
    }
    if (year) {
      where.push('c.release_year = ?');
      args.push(String(year));
    }
    if (contentType) {
      const ct = contentType.toLowerCase();
      if (ct === 'doc' || ct === 'documentary') {
        where.push("(LOWER(c.genre) LIKE '%doc%' OR LOWER(c.search_blob) LIKE '%doc%' OR c.provider_id = '200141')");
      } else if (ct === 'series' || ct === 'show') {
        where.push("(c.is_series = 1 OR LOWER(c.content_type) LIKE '%series%' OR LOWER(c.content_type) LIKE '%show%')");
      } else {
        where.push('LOWER(c.content_type) LIKE ?');
        args.push(`%${ct}%`);
      }
    }

    const tokens = String(query || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `"${t.replaceAll('"', '')}"*`).join(' AND ');
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT c.item_json FROM ott_catalog_fts f
             JOIN ott_catalog c ON c.rowid = f.rowid
             WHERE ott_catalog_fts MATCH ? AND ${where.join(' AND ')}
             LIMIT ?`
          )
          .all(ftsQuery, ...args, Math.max(limit * 2, 300));
        if (ftsRows.length >= 8 || tokens.every((t) => t.length < 3)) {
          return ftsRows.map((r) => JSON.parse(r.item_json));
        }
        // If strict AND match yielded very few rows (possible partial/typo like "Rusia Irn"),
        // supplement with OR prefix stems / fuzzy candidate scan (capped cleanly at 1500 rows).
        const orTokens = tokens.map((t) => `"${t.slice(0, Math.min(3, t.length))}*"`).join(' OR ');
        const broadRows = this.db
          .prepare(
            `SELECT c.item_json FROM ott_catalog_fts f
             JOIN ott_catalog c ON c.rowid = f.rowid
             WHERE ott_catalog_fts MATCH ? AND ${where.join(' AND ')}
             LIMIT ?`
          )
          .all(orTokens, ...args, 800);
        if (broadRows.length > ftsRows.length) {
          return broadRows.map((r) => JSON.parse(r.item_json));
        }
        return ftsRows.map((r) => JSON.parse(r.item_json));
      } catch {
        // Fall through to LIKE query
      }
      const likeConds = tokens.map(() => 'c.search_blob LIKE ?');
      const likeArgs = tokens.map((t) => `%${t}%`);
      const rows = this.db
        .prepare(`SELECT c.item_json FROM ott_catalog c WHERE ${where.join(' AND ')} AND ${likeConds.join(' AND ')} LIMIT ?`)
        .all(...args, ...likeArgs, limit);
      return rows.map((r) => JSON.parse(r.item_json));
    }

    const rows = this.db
      .prepare(`SELECT c.item_json FROM ott_catalog c WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC LIMIT ?`)
      .all(...args, limit);
    return rows.map((r) => JSON.parse(r.item_json));
  }

  getHomeShelves(accountId) {
    const pick = (extraSql, params = [], lim = 24) => {
      const rows = this.db
        .prepare(
          `SELECT item_json, media_kind FROM ott_catalog
           WHERE account_id = ? AND media_kind != 'episode' ${extraSql ? 'AND ' + extraSql : ''}
           ORDER BY updated_at DESC, item_key ASC LIMIT ?`
        )
        .all(accountId, ...params, lim);
      return rows.map((r) => ({ ...JSON.parse(r.item_json), mediaKind: r.media_kind || 'video' }));
    };
    return {
      featured: pick("description != ''", [], 14),
      movies: pick("media_kind = 'movie'", [], 24),
      series: pick("media_kind = 'series'", [], 24),
      documentaries: pick("(LOWER(genre) LIKE '%doc%' OR LOWER(genre) LIKE '%history%' OR LOWER(genre) LIKE '%science%' OR LOWER(genre) LIKE '%nature%' OR LOWER(genre) LIKE '%wildlife%' OR LOWER(genre) LIKE '%adventure%' OR LOWER(provider_name) LIKE '%discovery%' OR LOWER(search_blob) LIKE '%documentary%')", [], 24),
      sports: pick("(LOWER(genre) LIKE '%sport%' OR LOWER(genre) LIKE '%cricket%' OR LOWER(genre) LIKE '%football%' OR LOWER(content_type) LIKE '%sport%' OR LOWER(provider_name) LIKE '%fancode%')", [], 24),
      kids: pick("(LOWER(genre) LIKE '%kid%' OR LOWER(genre) LIKE '%anim%' OR LOWER(genre) LIKE '%cartoon%' OR LOWER(content_type) LIKE '%kid%')", [], 24)
    };
  }

  /**
   * Dedicated paginated SQLite category and provider browser.
   * Uses identical WHERE filters for count and slice, deterministic unique tie-breakers,
   * normalized media_kind rules, and cached facet options.
   */
  browseCatalog(accountId, opts = {}) {
    const {
      category = 'all',
      providerId = '',
      language = '',
      genre = '',
      year = '',
      mediaKind = '',
      query = '',
      sort = 'recent',
      entitledProviderIds = null,
      offset = 0,
      limit = 60,
      includeFacets = false
    } = opts || {};

    const cleanOffset = Math.max(0, Number(offset) || 0);
    const cleanLimit = Math.max(1, Math.min(1000, Number(limit) || 60));

    const baseWhere = ['c.account_id = ?'];
    if (category === 'provider') {
      baseWhere.push(
        "NOT (c.media_kind = 'episode' AND EXISTS (SELECT 1 FROM ott_catalog p WHERE p.account_id = c.account_id AND p.provider_id = c.provider_id AND p.media_kind = 'series' AND (p.show_id = c.show_id OR LOWER(p.title) = LOWER(c.series_name))))"
      );
    } else {
      baseWhere.push("c.media_kind != 'episode'");
    }
    const baseArgs = [accountId];

    if (category === 'movies') {
      baseWhere.push("c.media_kind = 'movie'");
    } else if (category === 'series') {
      baseWhere.push("c.media_kind = 'series'");
    } else if (category === 'videos') {
      baseWhere.push("c.media_kind = 'video'");
    } else if (category === 'sports') {
      baseWhere.push("(LOWER(c.genre) LIKE '%sport%' OR LOWER(c.genre) LIKE '%cricket%' OR LOWER(c.genre) LIKE '%football%' OR LOWER(c.content_type) LIKE '%sport%' OR LOWER(c.provider_name) LIKE '%fancode%')");
    } else if (category === 'kids') {
      baseWhere.push("(LOWER(c.genre) LIKE '%kid%' OR LOWER(c.genre) LIKE '%anim%' OR LOWER(c.genre) LIKE '%cartoon%' OR LOWER(c.content_type) LIKE '%kid%')");
    } else if (category === 'documentaries') {
      baseWhere.push("(LOWER(c.genre) LIKE '%doc%' OR LOWER(c.genre) LIKE '%history%' OR LOWER(c.genre) LIKE '%science%' OR LOWER(c.genre) LIKE '%nature%' OR LOWER(c.genre) LIKE '%wildlife%' OR LOWER(c.genre) LIKE '%adventure%' OR LOWER(c.provider_name) LIKE '%discovery%' OR LOWER(c.search_blob) LIKE '%documentary%')");
    }

    if (providerId) {
      baseWhere.push('c.provider_id = ?');
      baseArgs.push(String(providerId));
    }
    if (Array.isArray(entitledProviderIds) && entitledProviderIds.length > 0) {
      const placeholders = entitledProviderIds.map(() => '?').join(',');
      baseWhere.push(`c.provider_id IN (${placeholders})`);
      baseArgs.push(...entitledProviderIds.map((p) => String(p)));
    }

    const filterWhere = [...baseWhere];
    const filterArgs = [...baseArgs];

    if (mediaKind && ['movie', 'series', 'video'].includes(String(mediaKind).toLowerCase())) {
      filterWhere.push('c.media_kind = ?');
      filterArgs.push(String(mediaKind).toLowerCase());
    }
    if (language) {
      filterWhere.push('LOWER(c.language) LIKE ?');
      filterArgs.push(`%${String(language).toLowerCase()}%`);
    }
    if (genre) {
      filterWhere.push('LOWER(c.genre) LIKE ?');
      filterArgs.push(`%${String(genre).toLowerCase()}%`);
    }
    if (year) {
      filterWhere.push('c.release_year = ?');
      filterArgs.push(String(year));
    }

    const tokens = String(query || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    let fromClause = 'ott_catalog c';
    const sqlArgs = [];
    if (tokens.length > 0) {
      const ftsQuery = tokens.map((t) => `"${t.replaceAll('"', '')}"*`).join(' AND ');
      fromClause = 'ott_catalog_fts f JOIN ott_catalog c ON c.rowid = f.rowid';
      filterWhere.push('ott_catalog_fts MATCH ?');
      sqlArgs.push(ftsQuery, ...filterArgs);
    } else {
      sqlArgs.push(...filterArgs);
    }

    // Reorder args carefully: in FTS query MATCH comes after FROM JOIN, or just put MATCH inside WHERE in order
    const finalWhere = [...filterWhere];
    const finalArgs = [];
    if (tokens.length > 0) {
      // Rebuild in exact WHERE placeholder order
      const matchClause = finalWhere.pop();
      const matchVal = sqlArgs[0];
      finalWhere.unshift(matchClause);
      finalArgs.push(matchVal, ...filterArgs);
    } else {
      finalArgs.push(...filterArgs);
    }

    const whereSql = finalWhere.join(' AND ');
    const orderSql =
      sort === 'title'
        ? 'c.title COLLATE NOCASE ASC, c.item_key ASC'
        : sort === 'year'
          ? 'c.release_year DESC, c.title COLLATE NOCASE ASC, c.item_key ASC'
          : 'c.updated_at DESC, c.item_key ASC';

    let total = 0;
    let rows = [];
    try {
      total = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${fromClause} WHERE ${whereSql}`).get(...finalArgs)?.cnt || 0;
      rows = this.db
        .prepare(`SELECT c.item_json, c.media_kind FROM ${fromClause} WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
        .all(...finalArgs, cleanLimit, cleanOffset);
    } catch {
      // Fallback LIKE search if FTS query syntax had unusual chars
      const likeWhere = [...filterWhere.filter((w) => !w.includes('MATCH'))];
      const likeArgs = [...filterArgs];
      for (const t of tokens) {
        likeWhere.push('c.search_blob LIKE ?');
        likeArgs.push(`%${t}%`);
      }
      const wSql = likeWhere.join(' AND ');
      total = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ott_catalog c WHERE ${wSql}`).get(...likeArgs)?.cnt || 0;
      rows = this.db
        .prepare(`SELECT c.item_json, c.media_kind FROM ott_catalog c WHERE ${wSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
        .all(...likeArgs, cleanLimit, cleanOffset);
    }

    const items = rows.map((r) => ({ ...JSON.parse(r.item_json), mediaKind: r.media_kind || 'video' }));
    let facets = null;
    if (includeFacets) {
      const facetCacheKey = `${accountId}:${category}:${providerId}:${Array.isArray(entitledProviderIds) ? entitledProviderIds.join(',') : ''}`;
      if (this.#facetsCache.has(facetCacheKey)) {
        facets = this.#facetsCache.get(facetCacheKey);
      } else {
        const bSql = baseWhere.join(' AND ');
        const provRows = this.db
          .prepare(`SELECT c.provider_id AS id, MAX(c.provider_name) AS name, COUNT(*) AS cnt FROM ott_catalog c WHERE ${bSql} GROUP BY c.provider_id ORDER BY cnt DESC`)
          .all(...baseArgs);
        const langSet = new Set();
        const genreSet = new Set();
        const yearSet = new Set();
        const kindSet = new Set();
        for (const r of this.db.prepare(`SELECT DISTINCT c.language, c.genre, c.release_year, c.media_kind FROM ott_catalog c WHERE ${bSql}`).all(...baseArgs)) {
          if (r.media_kind) kindSet.add(r.media_kind);
          if (r.release_year && /^\d{4}$/.test(r.release_year)) yearSet.add(r.release_year);
          for (const g of String(r.genre || '').split(',')) {
            const clean = g.trim();
            if (clean && clean.length < 36) genreSet.add(clean);
          }
          for (const l of String(r.language || '').split(',')) {
            const clean = l.trim();
            if (clean && clean.length < 30) langSet.add(clean);
          }
        }
        facets = {
          providers: provRows.filter((p) => p.id && p.name),
          languages: [...langSet].sort(),
          genres: [...genreSet].sort(),
          years: [...yearSet].sort((a, b) => b.localeCompare(a)),
          mediaKinds: [...kindSet]
        };
        this.#facetsCache.set(facetCacheKey, facets);
      }
    }

    return {
      items,
      total,
      offset: cleanOffset,
      limit: cleanLimit,
      hasMore: cleanOffset + items.length < total,
      facets
    };
  }

  getCategoryCounts(accountId) {
    const rows = this.db
      .prepare("SELECT media_kind, COUNT(*) AS cnt FROM ott_catalog WHERE account_id = ? GROUP BY media_kind")
      .all(accountId);
    const out = { movie: 0, series: 0, video: 0, episode: 0 };
    for (const r of rows) {
      if (r.media_kind) out[r.media_kind] = r.cnt;
    }
    return out;
  }

  /**
   * Computes relevance-ranked "More Like This" recommendations using cast, genres, tags, language, and type.
   */
  getRelatedItems(accountId, item, limit = 12) {
    if (!item) return [];
    const tokens = (s) =>
      String(s || '')
        .toLowerCase()
        .split(/[,/|•]+/)
        .map((x) => x.trim())
        .filter((x) => x.length >= 2);
    const titleWords = String(item.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !['with', 'from', 'into', 'this', 'that', 'episode', 'season'].includes(w));

    const castTokens = tokens(item.cast);
    const genreTokens = tokens(item.genre);
    const tagTokens = tokens(item.tags);

    const conds = [];
    const args = [];
    for (const c of castTokens.slice(0, 3)) {
      conds.push('LOWER(cast_text) LIKE ? OR LOWER(title) LIKE ?');
      args.push(`%${c}%`, `%${c}%`);
    }
    for (const g of genreTokens.slice(0, 3)) {
      conds.push('LOWER(genre) LIKE ?');
      args.push(`%${g}%`);
    }
    for (const w of titleWords.slice(0, 3)) {
      conds.push('LOWER(search_blob) LIKE ?');
      args.push(`%${w}%`);
    }
    if (!conds.length && item.providerId) {
      conds.push('provider_id = ?');
      args.push(String(item.providerId));
    }

    const sqlWhere = conds.length ? `(${conds.join(' OR ')})` : '1=1';
    // Prioritize exact cast/title/presenter matches first so genre-only matches don't crowd them out
    const priorityRows = [];
    const seenCand = new Set();
    for (const c of castTokens.slice(0, 2)) {
      const hits = this.db
        .prepare(
          `SELECT item_json FROM ott_catalog
           WHERE account_id = ? AND item_key != ? AND LOWER(content_type) != 'episode'
             AND (LOWER(cast_text) LIKE ? OR LOWER(title) LIKE ?)
           LIMIT 40`
        )
        .all(accountId, String(item.key || ''), `%${c}%`, `%${c}%`);
      for (const r of hits) {
        if (!seenCand.has(r.item_json)) {
          seenCand.add(r.item_json);
          priorityRows.push(JSON.parse(r.item_json));
        }
      }
    }
    const genreRows = this.db
      .prepare(
        `SELECT item_json FROM ott_catalog
         WHERE account_id = ? AND item_key != ? AND LOWER(content_type) != 'episode' AND ${sqlWhere}
         ORDER BY CASE WHEN provider_id = ? THEN 0 ELSE 1 END, updated_at DESC
         LIMIT 200`
      )
      .all(accountId, String(item.key || ''), ...args, String(item.providerId || ''))
      .map((r) => JSON.parse(r.item_json));

    const candidates = [...priorityRows];
    for (const gr of genreRows) {
      if (!candidates.some((x) => x.key === gr.key)) candidates.push(gr);
    }

    const itemShow = (item.showId || item.id || '').toLowerCase();
    const scored = [];
    for (const c of candidates) {
      if (itemShow && c.showId && c.showId.toLowerCase() === itemShow) continue;
      if (c.title && item.title && c.title.toLowerCase() === item.title.toLowerCase()) continue;
      let score = 0;
      const cCast = (c.cast || '').toLowerCase();
      const cTitle = (c.title || '').toLowerCase();
      const cGenre = (c.genre || '').toLowerCase();
      const cTags = (c.tags || '').toLowerCase();
      for (const ct of castTokens) {
        if (cCast.includes(ct) || cTitle.includes(ct)) score += 65;
      }
      for (const gt of genreTokens) {
        if (cGenre.includes(gt)) score += 35;
      }
      for (const tt of tagTokens) {
        if (cTags.includes(tt) || cGenre.includes(tt)) score += 20;
      }
      for (const w of titleWords) {
        if (cTitle.includes(w)) score += 25;
        else if ((c.description || '').toLowerCase().includes(w)) score += 8;
      }
      if (item.language && c.language && item.language.toLowerCase() === c.language.toLowerCase()) score += 10;
      if (item.contentType && c.contentType && item.contentType.toLowerCase() === c.contentType.toLowerCase()) score += 10;
      if (item.providerId && c.providerId === item.providerId) score += 6;
      if (score > 0) scored.push({ item: c, score });
    }
    scored.sort((a, b) => b.score - a.score || (b.item.releaseYear || '').localeCompare(a.item.releaseYear || ''));
    return scored.slice(0, limit).map((x) => x.item);
  }

  getAllCatalogForAccount(accountId, limit = 25000) {
    const rows = this.db
      .prepare('SELECT item_json FROM ott_catalog WHERE account_id = ? LIMIT ?')
      .all(accountId, limit);
    return rows.map((r) => JSON.parse(r.item_json));
  }

  clearCatalogCache(accountId) {
    this.#facetsCache.clear();
    this.db.prepare('DELETE FROM ott_catalog WHERE account_id = ?').run(accountId);
    this.db.prepare('DELETE FROM ott_series_meta WHERE account_id = ?').run(accountId);
    this.db.prepare('DELETE FROM ott_providers_cache WHERE account_id = ?').run(accountId);
  }

  // --- Offline Downloads Persistence ---
  upsertDownload(accountId, rec) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO downloads (
          account_id, download_id, item_key, provider_id, provider_name, title, series_name, show_id,
          season_num, episode_num, media_mode, status, quality, audio_lang, subtitle_lang,
          dest_dir, file_path, part_path, poster_url, total_bytes, downloaded_bytes, duration_sec,
          speed_bps, eta_sec, accept_ranges, etag, source_url, source_meta_json,
          error_code, error_message, availability_reason, expires_at, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id, download_id) DO UPDATE SET
          status=excluded.status, quality=excluded.quality, audio_lang=excluded.audio_lang,
          subtitle_lang=excluded.subtitle_lang, dest_dir=excluded.dest_dir, file_path=excluded.file_path,
          part_path=excluded.part_path, total_bytes=excluded.total_bytes, downloaded_bytes=excluded.downloaded_bytes,
          speed_bps=excluded.speed_bps, eta_sec=excluded.eta_sec, accept_ranges=excluded.accept_ranges,
          etag=excluded.etag, source_url=excluded.source_url, source_meta_json=excluded.source_meta_json,
          error_code=excluded.error_code, error_message=excluded.error_message,
          availability_reason=excluded.availability_reason, expires_at=excluded.expires_at,
          updated_at=excluded.updated_at, completed_at=excluded.completed_at`
      )
      .run(
        accountId,
        rec.downloadId,
        rec.itemKey || '',
        String(rec.providerId || ''),
        rec.providerName || '',
        rec.title || 'Untitled',
        rec.seriesName || '',
        rec.showId || '',
        Number(rec.seasonNum || 0),
        Number(rec.episodeNum || 0),
        rec.mediaMode || 'mode_c',
        rec.status || 'queued',
        rec.quality || 'best',
        rec.audioLang || 'hi',
        rec.subtitleLang || 'en',
        rec.destDir || '',
        rec.filePath || '',
        rec.partPath || '',
        rec.posterUrl || '',
        Number(rec.totalBytes || 0),
        Number(rec.downloadedBytes || 0),
        Number(rec.durationSec || 0),
        Number(rec.speedBps || 0),
        Number(rec.etaSec || 0),
        rec.acceptRanges ? 1 : 0,
        rec.etag || '',
        rec.sourceUrl || '',
        JSON.stringify(rec.sourceMeta || {}),
        rec.errorCode || '',
        rec.errorMessage || '',
        rec.availabilityReason || '',
        Number(rec.expiresAt || 0),
        Number(rec.createdAt || now),
        now,
        Number(rec.completedAt || 0)
      );
  }

  getDownloads(accountId, statusFilter = '') {
    const rows = statusFilter && statusFilter !== 'all'
      ? this.db
          .prepare('SELECT * FROM downloads WHERE account_id = ? AND status = ? ORDER BY created_at DESC')
          .all(accountId, statusFilter)
      : this.db
          .prepare('SELECT * FROM downloads WHERE account_id = ? ORDER BY created_at DESC')
          .all(accountId);
    return rows.map((r) => ({
      downloadId: r.download_id,
      itemKey: r.item_key,
      providerId: r.provider_id,
      providerName: r.provider_name,
      title: r.title,
      seriesName: r.series_name,
      showId: r.show_id,
      seasonNum: r.season_num,
      episodeNum: r.episode_num,
      mediaMode: r.media_mode,
      status: r.status,
      quality: r.quality,
      audioLang: r.audio_lang,
      subtitleLang: r.subtitle_lang,
      destDir: r.dest_dir,
      filePath: r.file_path,
      partPath: r.part_path,
      posterUrl: r.poster_url,
      totalBytes: r.total_bytes,
      downloadedBytes: r.downloaded_bytes,
      durationSec: r.duration_sec,
      speedBps: r.speed_bps,
      etaSec: r.eta_sec,
      acceptRanges: Boolean(r.accept_ranges),
      etag: r.etag,
      sourceUrl: r.source_url,
      sourceMeta: safeJson(r.source_meta_json),
      errorCode: r.error_code,
      errorMessage: r.error_message,
      availabilityReason: r.availability_reason,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      completedAt: r.completed_at
    }));
  }

  getDownload(accountId, downloadId) {
    return this.getDownloads(accountId).find((d) => d.downloadId === downloadId) || null;
  }

  deleteDownload(accountId, downloadId) {
    this.db.prepare('DELETE FROM downloads WHERE account_id = ? AND download_id = ?').run(accountId, downloadId);
  }
}

function safeJson(str) {
  try {
    return JSON.parse(str || '{}');
  } catch {
    return {};
  }
}

function safeJsonArray(str) {
  try {
    const arr = JSON.parse(str || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
