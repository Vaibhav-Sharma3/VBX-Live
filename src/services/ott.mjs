import { attachOffer } from './offers.mjs';
import { JIO } from '../config/constants.mjs';
import { jioJson } from '../core/http.mjs';
import { responsiveArtworkUrl } from './artwork.mjs';
import { buildAuthHeaders } from './auth.mjs';
import { resolveImageUrl } from './plans.mjs';

function firstVal(obj, paths) {
  for (const path of paths) {
    const parts = path.split('.');
    let cur = obj;
    for (const part of parts) {
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else {
        cur = undefined;
        break;
      }
    }
    if (Array.isArray(cur)) {
      const joined = cur.map((x) => (typeof x === 'object' ? '' : String(x).trim())).filter(Boolean).join(', ');
      if (joined) return joined;
    } else if (cur !== undefined && cur !== null && typeof cur !== 'object') {
      const s = String(cur).trim();
      if (s) return s;
    }
  }
  return '';
}

function upscaleArtwork(url, width = 320) {
  return responsiveArtworkUrl(url, width);
}

/**
 * Fetches filter definitions for a specific provider from /cnf/provider?providerId=
 */
export async function fetchProviderFilters(auth, providerId) {
  const headers = buildAuthHeaders(auth, {
    'X-AccessToken': auth.authToken,
    'X-VersionCode': JIO.X_VERSION_CODE,
    'X-Platform': JIO.X_PLATFORM_ANDROID
  });
  const res = await jioJson({
    method: 'GET',
    url: `https://${JIO.HOSTS.PROVIDER_CONFIG}/cnf/provider?providerId=${encodeURIComponent(providerId)}`,
    headers,
    timeoutMs: 30_000
  });
  if (res.status === 401 || res.status === 419) {
    throw Object.assign(new Error('Session expired'), { status: res.status, authError: true });
  }
  if (res.status < 200 || res.status >= 300 || !res.json) {
    return { providerId, filters: [] };
  }
  const providers = res.json?.data?.provider || [];
  const match =
    providers.find((p) => String(p.providerId) === String(providerId)) || providers[0];
  return {
    providerId: String(match?.providerId || providerId),
    provider: String(match?.provider || ''),
    filters: Array.isArray(match?.filters) ? match.filters : []
  };
}

/**
 * Maps a raw JioTV OTT catalog item while preserving rich metadata (series, season, episode, genres, cast, etc.).
 */
export function mapCatalogItem(raw, providerId, providerName = '') {
  let channelId = firstVal(raw, [
    'channel_id',
    'channelId',
    'metadata.channel.channel_id',
    'metadata.channel.channelId'
  ]);
  const contentId = firstVal(raw, [
    'content_id',
    'contentId',
    'metadata.content.content_id',
    'metadata.content.contentId'
  ]);
  const subCategoryId = firstVal(raw, [
    'sub_category_id',
    'subCategoryId',
    'metadata.content.sub_category_id',
    'metadata.content.subCategoryId'
  ]);
  let streamType = firstVal(raw, ['stream_type', 'streamType']).toLowerCase();
  const businessType = firstVal(raw, ['business_type', 'businessType']).toLowerCase();

  const isProviderScopedChannel =
    channelId && providerId && channelId.toLowerCase() === String(providerId).toLowerCase();
  if (
    contentId &&
    !subCategoryId &&
    (businessType === 'svod' || businessType === 'avod' || isProviderScopedChannel)
  ) {
    channelId = contentId;
    streamType = 'provider';
  }
  if (!streamType) {
    streamType = channelId ? 'provider' : contentId ? 'vod' : '';
  }
  if (!channelId && !contentId) return null;

  const id =
    firstVal(raw, [
      'id',
      'ID',
      'content_id',
      'contentId',
      'channel_id',
      'channelId',
      'metadata.content.content_id',
      'metadata.channel.channel_id'
    ]) || (streamType === 'provider' ? channelId : contentId);

  const title =
    firstVal(raw, [
      'content_title',
      'name',
      'title',
      'display_name',
      'show_name',
      'metadata.parent.show_name',
      'metadata.content.name',
      'metadata.content.title',
      'channel_name',
      'metadata.channel.channel_name'
    ]) || 'Untitled';

  const seriesName = firstVal(raw, [
    'show_name',
    'series_name',
    'parent_name',
    'metadata.parent.show_name',
    'metadata.parent.name'
  ]);
  const showId = firstVal(raw, [
    'show_id',
    'series_id',
    'parent_id',
    'metadata.parent.show_id',
    'metadata.parent.id'
  ]);
  const seasonNumber = firstVal(raw, [
    'season',
    'season_no',
    'season_number',
    'metadata.content.season'
  ]);
  const episodeNumber = firstVal(raw, [
    'episode_no',
    'episode_number',
    'episodeNo',
    'metadata.content.episode_no'
  ]);
  const contentType = firstVal(raw, [
    'content_type',
    'contentType',
    'type',
    'category',
    'metadata.content.content_type',
    'metadata.content.type'
  ]);
  const genre = firstVal(raw, [
    'genre',
    'genres',
    'sub_genre',
    'metadata.content.genre',
    'metadata.channel.genre',
    'metadata.content.tag'
  ]);
  const language = firstVal(raw, [
    'language',
    'lang',
    'audio_language',
    'metadata.content.language',
    'metadata.content.audio_language',
    'metadata.channel.language'
  ]);
  const description = firstVal(raw, [
    'content_description',
    'description',
    'short_description',
    'synopsis',
    'metadata.content.description'
  ]);
  const releaseYear = firstVal(raw, [
    'release_year',
    'year',
    'releaseYear',
    'metadata.content.release_year'
  ]);
  const durationRaw = Number(
    firstVal(raw, [
      'duration',
      'runtime',
      'duration_min',
      'metadata.content.content_duration',
      'metadata.content.duration'
    ]) || 0
  );
  const durationSec = durationRaw > 240 ? durationRaw : durationRaw > 0 ? durationRaw * 60 : 0;
  const duration = durationRaw > 240 ? Math.max(1, Math.round(durationRaw / 60)) : durationRaw > 0 ? String(durationRaw) : '';
  const tags = firstVal(raw, ['metadata.content.tag', 'tags']);
  const maturity = firstVal(raw, [
    'maturity_rating',
    'age_rating',
    'rating',
    'pcr',
    'metadata.content.maturity_rating'
  ]);
  const director = firstVal(raw, ['director', 'directors', 'metadata.content.director']);
  const cast = firstVal(raw, ['cast', 'actors', 'star_cast', 'metadata.content.cast']);

  const posterRaw = firstVal(raw, [
    'logoUrl',
    'image.portrait',
    'image.list',
    'image.square',
    'image.cover',
    'logo',
    'thumbnail',
    'poster',
    'poster_url',
    'metadata.channel.logo.portrait',
    'metadata.channel.logoUrl',
    'metadata.content.thumbnail',
    'metadata.content.poster'
  ]);
  const backdropRaw = firstVal(raw, [
    'image.landscape',
    'image.banner',
    'image.cover',
    'banner',
    'backdrop',
    'metadata.content.banner'
  ]);

  const isSeries = Boolean(
    showId ||
      seasonNumber ||
      episodeNumber ||
      /series|show|episode|season/i.test(contentType) ||
      raw.is_series === true ||
      raw.isSeries === true
  );

  return {
    key: `${providerId}:${streamType}:${id}`,
    id,
    providerId: String(providerId),
    providerName,
    title,
    subtitle: [genre, language, releaseYear].filter(Boolean).join(' • '),
    description,
    imageUrl: upscaleArtwork(resolveImageUrl(posterRaw), 320),
    backdropUrl: upscaleArtwork(resolveImageUrl(backdropRaw || posterRaw), 800),
    streamType,
    channelId,
    contentId,
    subCategoryId,
    contentType,
    genre,
    tags,
    language,
    releaseYear,
    duration,
    durationSec,
    maturity,
    director,
    cast,
    seriesName,
    showId,
    seasonNumber: seasonNumber ? Number(seasonNumber) || seasonNumber : '',
    episodeNumber: episodeNumber ? Number(episodeNumber) || episodeNumber : '',
    isSeries,
    rawKeys: Object.keys(raw)
  };
}

/**
 * Fetches one page of a provider's catalog with optional query filter params.
 */
export async function fetchProviderCatalogPage(auth, providerId, page = 0, limit = 30, queryParams = {}, providerName = '') {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  for (const [k, v] of Object.entries(queryParams || {})) {
    if (v !== undefined && v !== null && String(v).trim() !== '' && !/^all$/i.test(String(v).trim())) {
      params.set(k, String(v).trim());
    }
  }
  const url = `https://${JIO.HOSTS.PROVIDER_CONTENT}/apis/browse/provider/${encodeURIComponent(providerId)}?${params.toString()}`;
  const res = await jioJson({
    method: 'GET',
    url,
    headers: buildAuthHeaders(auth),
    timeoutMs: 25_000
  });
  if (res.status === 401 || res.status === 419) {
    throw Object.assign(new Error('Session expired'), { status: res.status, authError: true });
  }
  if (res.status < 200 || res.status >= 300) {
    const msg = res.json?.message || res.json?.Message || `HTTP ${res.status}`;
    const outOfBounds = /page out of bounds/i.test(msg);
    if (outOfBounds) {
      return { items: [], rawCount: 0, endOfCatalog: true, code: 204, message: msg, rawSample: null };
    }
    throw Object.assign(new Error(`Catalog fetch failed (${msg})`), { status: res.status });
  }
  const json = res.json || {};
  const rawList = Array.isArray(json.Data) ? json.Data : Array.isArray(json.data) ? json.data : [];
  const items = rawList.map((r) => mapCatalogItem(r, providerId, providerName)).filter(Boolean);
  return {
    items,
    rawCount: rawList.length,
    endOfCatalog: rawList.length === 0,
    code: json.Code ?? json.code ?? 200,
    message: json.Message ?? json.message ?? '',
    rawSample: rawList[0] || null
  };
}

/**
 * Crawls ALL available pages for a provider, plus iterates across its configured filter facets
 * (genres, content types, languages, categories) to eliminate partial-listing blind spots.
 */
export async function crawlCompleteProviderCatalog(auth, providerId, opts = {}) {
  const providerName = opts.providerName || '';
  const limit = opts.limit || 30;
  const maxPagesPerQuery = opts.maxPagesPerQuery || 200;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};

  const deduped = new Map();
  let filterInfo = { providerId, filters: [] };
  try {
    filterInfo = await fetchProviderFilters(auth, providerId);
  } catch (err) {
    if (err.authError) throw err;
  }

  // Build query slices: first unfiltered {}, then each individual filter value
  const querySlices = [{ label: 'All (Unfiltered)', params: {} }];
  for (const f of filterInfo.filters) {
    const fname = String(f.filterName || '').trim();
    if (!fname || !Array.isArray(f.values)) continue;
    for (const val of f.values) {
      const key = String(val.key ?? '').trim();
      const label = String(val.value ?? key).trim();
      if (!key || /^all$/i.test(key)) continue;
      querySlices.push({ label: `${fname}=${label}`, params: { [fname]: key } });
    }
  }

  let totalRequests = 0;
  let errors = [];
  let sampleRawItem = null;
  const sliceStats = [];

  for (const slice of querySlices) {
    let page = 0;
    let sliceAdded = 0;
    let sliceTotal = 0;
    let prevPageKeys = '';

    while (page < maxPagesPerQuery) {
      if (opts.signal?.aborted) break;
      if (typeof opts.waitIfPaused === 'function') {
        await opts.waitIfPaused(opts.signal);
        if (opts.signal?.aborted) break;
      }
      totalRequests++;
      let pageRes;
      try {
        pageRes = await fetchProviderCatalogPage(auth, providerId, page, limit, slice.params, providerName);
      } catch (err) {
        if (err.authError) throw err;
        errors.push({ slice: slice.label, page, error: err.message });
        break;
      }

      if (!sampleRawItem && pageRes.rawSample) sampleRawItem = pageRes.rawSample;
      if (pageRes.endOfCatalog || pageRes.items.length === 0) break;

      const pageKeys = pageRes.items.map((x) => x.key).join('|');
      // Duplicate-page detection: stop if API ignores page param and returns identical page
      if (page > 0 && pageKeys === prevPageKeys) {
        break;
      }
      prevPageKeys = pageKeys;

      sliceTotal += pageRes.items.length;
      let newOnPage = 0;
      for (const item of pageRes.items) {
        if (!deduped.has(item.key)) {
          deduped.set(item.key, item);
          newOnPage++;
          sliceAdded++;
        } else {
          // Merge facet metadata if another filter slice surfaced extra info
          const existing = deduped.get(item.key);
          if (!existing.genre && item.genre) existing.genre = item.genre;
          if (!existing.language && item.language) existing.language = item.language;
          if (!existing.contentType && item.contentType) existing.contentType = item.contentType;
        }
      }

      onProgress({
        providerId,
        slice: slice.label,
        page,
        totalUnique: deduped.size,
        newOnPage
      });

      // If page returned fewer than requested items, wait: check if API caps page size at e.g. 30
      // Only stop when rawCount === 0 or duplicate page detected!
      page++;
      // Gentle rate-limit pacing (40ms)
      await new Promise((r) => setTimeout(r, 40));
    }

    sliceStats.push({ slice: slice.label, pages: page, rawFetched: sliceTotal, newlyDiscovered: sliceAdded });
  }

  return {
    providerId,
    providerName: providerName || filterInfo.provider,
    totalUnique: deduped.size,
    items: [...deduped.values()],
    filters: filterInfo.filters,
    sliceStats,
    totalRequests,
    errors,
    sampleRawItem
  };
}

/**
 * Fetches rich series/show/season/episode metadata from Jio's official /metadata/apis/v1/{contentId} endpoint.
 * Returns normalized show info, sorted seasonList, and mapped distinct episode objects.
 */
export async function fetchContentMetadata(auth, contentId, season = null, providerName = '') {
  if (!contentId) return null;
  const qs = season !== null && season !== undefined && season !== '' ? `?season=${encodeURIComponent(season)}` : '';
  const hosts = [JIO.HOSTS.PROVIDER_CONTENT, JIO.HOSTS.PROVIDER_CONFIG];
  let data = null;
  let lastStatus = 0;

  for (const host of hosts) {
    try {
      const url = `https://${host}/metadata/apis/v1/${encodeURIComponent(contentId)}${qs}`;
      const res = await jioJson({
        method: 'GET',
        url,
        headers: buildAuthHeaders(auth, {
          'X-AccessToken': auth.authToken,
          'X-VersionCode': JIO.X_VERSION_CODE,
          'X-Platform': JIO.X_PLATFORM_ANDROID,
          versionCode: '424'
        }),
        timeoutMs: 12_000
      });
      lastStatus = res.status;
      if (res.status === 401 || res.status === 419) {
        throw Object.assign(new Error('Session expired'), { status: res.status, authError: true });
      }
      if (res.status === 404) {
        return { notFound: true, status: 404, episodes: [], seasonList: [] };
      }
      if (res.status >= 200 && res.status < 300 && res.json && (res.json.contentId || res.json.name)) {
        data = res.json;
        break;
      }
    } catch (err) {
      if (err.authError) throw err;
    }
  }

  if (!data) {
    return { notFound: lastStatus === 404, status: lastStatus || 502, episodes: [], seasonList: [] };
  }

  const providerId = String(data.providerId || '');
  const resolvedProviderName = providerName || String(data.provider || data.vendor || '');
  const showId = String(data.contentId || contentId);
  const showName = String(data.name || 'Untitled');
  const genres = Array.isArray(data.genres) ? data.genres.join(', ') : String(data.genres || '');
  const cast = Array.isArray(data.starcast) ? data.starcast.join(', ') : String(data.starcast || '');
  const director = Array.isArray(data.directors) ? data.directors.join(', ') : String(data.directors || '');
  const seasonList = Array.isArray(data.seasonList)
    ? [...new Set(data.seasonList.map((s) => Number(s)).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
    : [];

  const rawEpisodes = Array.isArray(data.episodes) ? data.episodes : [];
  const episodes = rawEpisodes.map((ep, idx) => {
    const epId = String(ep.contentId || ep.id || '');
    const epSeason = Number(ep.season || season || 1);
    const epNum = Number(ep.episodeNo || idx + 1);
    const durSec = Number(ep.totalDuration || 0);
    const durMin = durSec > 0 ? Math.max(1, Math.round(durSec / 60)) : '';
    const epGenres = Array.isArray(ep.genres) ? ep.genres.join(', ') : genres;
    const epCast = Array.isArray(ep.starcast) ? ep.starcast.join(', ') : cast;
    const epLang = String(ep.language || data.language || '');
    const epYear = String(ep.year || data.year || (ep.showdate ? String(ep.showdate).slice(0, 4) : ''));
    const bType = String(ep.bussinessType || data.bussinessType || 'svod').toLowerCase();
    const epRawImg = ep.banner || ep.image || '';
    const epHasModernImg = /^(?:https?:\/\/|metadata\/)/i.test(epRawImg);
    const showBannerUrl = upscaleArtwork(resolveImageUrl(data.banner || data.image), 640);
    const bannerUrl = epHasModernImg ? upscaleArtwork(resolveImageUrl(epRawImg), 360) : showBannerUrl;
    const posterUrl = /^(?:https?:\/\/|metadata\/)/i.test(ep.image || '')
      ? upscaleArtwork(resolveImageUrl(ep.image), 320)
      : showBannerUrl;

    return attachOffer({
      key: `${providerId}:episode:${epId}`,
      id: epId,
      providerId,
      providerName: resolvedProviderName,
      title: String(ep.name || `Episode ${epNum}`),
      subtitle: [epSeason ? `S${epSeason}` : '', epNum ? `E${epNum}` : '', durMin ? `${durMin} min` : '', epLang].filter(Boolean).join(' · '),
      description: String(ep.description || data.description || ''),
      imageUrl: bannerUrl,
      posterUrl,
      backdropUrl: bannerUrl,
      streamType: bType === 'vod' ? 'vod' : 'provider',
      channelId: epId,
      contentId: epId,
      subCategoryId: '',
      contentType: 'Episode',
      genre: epGenres,
      tags: epGenres,
      language: epLang,
      releaseYear: epYear,
      duration: durMin ? String(durMin) : '',
      durationSec: durSec,
      maturity: String(ep.maturityRating || data.maturityRating || ''),
      director,
      cast: epCast,
      seriesName: showName,
      showId,
      seasonNumber: epSeason,
      episodeNumber: epNum,
      isSeries: true,
      showdate: ep.showdate || ''
    },ep);
  });

  episodes.sort((a, b) => (a.seasonNumber - b.seasonNumber) || (a.episodeNumber - b.episodeNumber));

  const showDurSec = Number(data.totalDuration || 0);
  const showDurMin = showDurSec > 0 ? Math.max(1, Math.round(showDurSec / 60)) : '';
  const show = {
    key: `${providerId}:${String(data.bussinessType || 'svod').toLowerCase() === 'vod' ? 'vod' : 'provider'}:${showId}`,
    id: showId,
    providerId,
    providerName: resolvedProviderName,
    title: showName,
    description: String(data.description || ''),
    imageUrl: upscaleArtwork(resolveImageUrl(data.image || data.banner), 360),
    backdropUrl: upscaleArtwork(resolveImageUrl(data.banner || data.image), 880),
    genre: genres,
    language: String(data.language || ''),
    cast,
    director,
    maturity: String(data.maturityRating || ''),
    releaseYear: String(data.year || (data.showdate ? String(data.showdate).slice(0, 4) : '')),
    duration: showDurMin ? String(showDurMin) : '',
    durationSec: showDurSec,
    contentType: String(data.contentType || (episodes.length ? 'Show' : '')),
    showId,
    seriesName: episodes.length ? showName : '',
    isSeries: episodes.length > 0 || seasonList.length > 0 || /show|series/i.test(data.contentType || ''),
    seasonList,
    totalSeasons: seasonList.length || (episodes.length ? 1 : 0),
    totalEpisodesReported: episodes.length
  };

  attachOffer(show,data);
  return { notFound: false, status: 200, show, episodes, seasonList };
}
