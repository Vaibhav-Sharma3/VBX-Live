import { JIO, PROVIDER_HINTS } from '../config/constants.mjs';
import { jioJson } from '../core/http.mjs';
import { responsiveArtworkUrl } from './artwork.mjs';
import { buildAuthHeaders } from './auth.mjs';

const DIRECTORY_TTL_MS = 10 * 60 * 1000;
let directoryCache = null;

const KNOWN_PROVIDER_LOGO_FILE = {
  sonyliv: 'Z0142_logo.png',
  zee5: 'Z0143_logo.png',
  lionsgate: 'Z0158_logo.png',
  lionsgateplay: 'Z0158_logo.png',
  discoveryplus: 'Z0141_logo.png',
  sunnxt: 'Z0165_logo.png',
  hoichoi: 'Z0144_logo.png',
  chaupal: 'Z0191_logo.png',
  kanchhalannka: 'Z0179_logo.png',
  kancchalannka: 'Z0179_logo.png',
  fancode: 'Z0177_logo.png',
  timesplay: 'Z0230_logo.png',
  tarangplus: 'Z0231_logo.png',
  sonylivechannels: 'Z0232_logo.png',
  sonyentertainment: 'Z0232_logo.png',
  sunlivechannels: 'Z0234_logo.png',
  suntvnetwork: 'Z0234_logo.png',
  discoverylivechannels: 'Z0235_logo.png',
  warnerbrosdiscovery: 'Z0235_logo.png',
  jiostarlivechannels: 'Z0236_logo.png',
  jiostar: 'Z0236_logo.png',
  etvlivechannels: 'Z0237_logo.png',
  etv: 'Z0237_logo.png'
};

const BUNDLED_LOGO_FALLBACK = {
  etvwin: '/logo-etvwin.svg',
  z0229: '/logo-etvwin.svg'
};

export function cleanProviderDisplayName(raw) {
  return String(raw || '')
    .replace(/Â\u00a0|\u00a0/g, ' ')
    .replace(/\(for\s+VoLTE\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeProviderName(name) {
  return cleanProviderDisplayName(name)
    .toLowerCase()
    .replaceAll('+', 'plus')
    .replace(/[^a-z0-9]/g, '');
}

function providerNameCandidates(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return [];
  const variants = [trimmed];
  const paren = trimmed.indexOf('(');
  if (paren > 0) variants.push(trimmed.slice(0, paren).trim());
  const out = [];
  const seen = new Set();
  for (const v of variants) {
    const n = normalizeProviderName(v);
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function resolveImageUrl(rawPath, targetWidth = 320) {
  const p = String(rawPath || '').trim();
  if (!p) return '';
  if (p.startsWith('/')) return p;
  if (p.startsWith('https://') || p.startsWith('http://')) {
    return responsiveArtworkUrl(p.replace(/^http:\/\//i, 'https://'), targetWidth);
  }
  const clean = p.replace(/^\/+/, '');
  // Provider logo filenames (e.g. "Z0142_logo.png") live under imagespublic/, NOT root img.media.jio.com/
  if (!clean.includes('/') && /_logo\.(?:png|jpe?g|webp)$/i.test(clean)) {
    const idPrefix = clean.split('_')[0].toLowerCase();
    if (BUNDLED_LOGO_FALLBACK[idPrefix]) {
      return BUNDLED_LOGO_FALLBACK[idPrefix];
    }
    return responsiveArtworkUrl(`${JIO.HOSTS.IMAGE_BASE}imagespublic/${clean}`, targetWidth);
  }
  return responsiveArtworkUrl(JIO.HOSTS.IMAGE_BASE + clean, targetWidth);
}

export function resolveProviderLogo(names = [], rawImage = '', entId = '') {
  const cleanRaw = String(rawImage || '').trim();
  const candidates = [...names, entId].map((n) => normalizeProviderName(n)).filter(Boolean);
  for (const c of candidates) {
    if (BUNDLED_LOGO_FALLBACK[c]) {
      return { image: BUNDLED_LOGO_FALLBACK[c], imageFallback: '' };
    }
  }
  if (cleanRaw) {
    const cleanFile = cleanRaw.replace(/^\/+/, '');
    const primary = resolveImageUrl(cleanRaw, 128);
    const fallback =
      !cleanFile.includes('/') && /_logo\.(?:png|jpe?g|webp)$/i.test(cleanFile)
        ? `https://jiotvimages.cdn.jio.com/imagespublic/${cleanFile}`
        : '';
    return { image: primary, imageFallback: fallback };
  }
  for (const c of candidates) {
    if (KNOWN_PROVIDER_LOGO_FILE[c]) {
      const file = KNOWN_PROVIDER_LOGO_FILE[c];
      return {
        image: responsiveArtworkUrl(`${JIO.HOSTS.IMAGE_BASE}imagespublic/${file}`, 128),
        imageFallback: `https://jiotvimages.cdn.jio.com/imagespublic/${file}`
      };
    }
  }
  return { image: '', imageFallback: '' };
}

/**
 * Fetches the full /cnf/provider directory (maps normalized provider names to providerIds and filters).
 */
export async function fetchProviderDirectory(auth, force = false) {
  if (!force && directoryCache && Date.now() - directoryCache.at < DIRECTORY_TTL_MS) {
    return directoryCache;
  }
  const headers = buildAuthHeaders(auth, {
    'X-AccessToken': auth.authToken,
    'X-VersionCode': JIO.X_VERSION_CODE,
    'X-Platform': JIO.X_PLATFORM_ANDROID
  });
  const res = await jioJson({
    method: 'GET',
    url: `https://${JIO.HOSTS.PROVIDER_CONFIG}/cnf/provider`,
    headers,
    timeoutMs: 30_000
  });
  if (res.status < 200 || res.status >= 300) {
    throw Object.assign(new Error(`Provider directory failed (HTTP ${res.status})`), { status: res.status });
  }
  const entries = res.json?.data?.provider || [];
  const byName = new Map();
  const byId = new Map();
  const all = [];
  for (const entry of entries) {
    const providerId = String(entry.providerId || '').trim();
    const providerName = String(entry.provider || '').trim();
    const norm = normalizeProviderName(providerName);
    if (!providerId) continue;
    const logoInfo = resolveProviderLogo([providerName, providerId], entry.image || entry.logo || entry.icon || '', providerId);
    const item = {
      providerId,
      provider: providerName || providerId,
      image: logoInfo.image,
      imageFallback: logoInfo.imageFallback,
      filters: Array.isArray(entry.filters) ? entry.filters : []
    };
    all.push(item);
    if (norm && !byName.has(norm)) byName.set(norm, item);
    if (!byId.has(providerId)) byId.set(providerId, item);
  }
  directoryCache = { at: Date.now(), byName, byId, all };
  return directoryCache;
}

function lookupDirectoryEntry(names, directory) {
  if (!directory) return null;
  if (names.some((n) => /live\s*channels|\bnetwork\b/i.test(String(n || '')))) return null;
  const candidates = [];
  for (const n of names) candidates.push(...providerNameCandidates(n));
  for (const c of candidates) {
    if (directory.byName.has(c)) return directory.byName.get(c);
  }
  for (const c of candidates) {
    if (c.length < 4) continue;
    let bestKey = '';
    let bestVal = null;
    for (const [k, v] of directory.byName) {
      if (k.length < 4) continue;
      if (!c.includes(k) && !k.includes(c)) continue;
      if (k.length > bestKey.length || (k.length === bestKey.length && k < bestKey)) {
        bestKey = k;
        bestVal = v;
      }
    }
    if (bestVal) return bestVal;
  }
  return null;
}

function extractPlansList(json) {
  const packages = [];
  const pkgInfo = Array.isArray(json?.PackageInfo) ? json.PackageInfo : [];
  for (const pkg of pkgInfo) {
    const detail = pkg.packageDetail || {};
    packages.push({
      planId: String(pkg.planid ?? pkg.planId ?? detail.package_id ?? ''),
      packageId: String(detail.package_id || ''),
      name: String(detail.package_name || pkg.planName || 'JioTV Subscription'),
      isActive: pkg.isactive === true || pkg.isActive === true || pkg.isactive === undefined,
      validFrom: pkg.validfrom || pkg.startDate || detail.valid_from || '',
      validTill: pkg.validtill || pkg.expiryDate || pkg.endDate || detail.valid_till || '',
      status: pkg.status || (pkg.isactive === false ? 'Inactive' : 'Active'),
      providers: Array.isArray(detail.providers) ? detail.providers : []
    });
  }
  if (!packages.length && Array.isArray(json?.result?.plans)) {
    for (const p of json.result.plans) {
      packages.push({
        planId: String(p.planId || p.id || ''),
        packageId: String(p.packageId || ''),
        name: String(p.planName || p.name || 'JioTV Plan'),
        isActive: true,
        validFrom: p.validFrom || '',
        validTill: p.validTill || p.expiryDate || '',
        status: 'Active',
        providers: Array.isArray(p.providers) ? p.providers : []
      });
    }
  }
  return packages;
}

/**
 * Fetches user's active plans, subscription metadata, and all entitled OTT providers.
 * Distinguishes active entitlements from the full provider directory.
 */
export function normalizeSubscriptionsSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return snap;
  const fixList = (list) =>
    Array.isArray(list)
      ? list.map((p) => {
          const name = cleanProviderDisplayName(p.name || p.provider || '');
          const tax = cleanProviderDisplayName(p.taxonomyName || p.provider || name);
          const entId = p.entitlementId || p.id || p.providerId || '';
          const logo = resolveProviderLogo([name, tax, entId], p.image || '', entId);
          return {
            ...p,
            name: name || p.name || p.provider || '',
            image: logo.image || p.image || '',
            imageFallback: logo.imageFallback || p.imageFallback || ''
          };
        })
      : [];
  return {
    ...snap,
    entitledProviders: fixList(snap.entitledProviders),
    directoryProviders: fixList(snap.directoryProviders)
  };
}

export async function detectSubscriptionsAndProviders(auth, force = false) {
  const attempts = [
    {
      source: 'active-plans',
      url: `https://${JIO.HOSTS.API}/userservice/apis/v1/plans`,
      headers: {
        'user-agent': JIO.USER_AGENT,
        accept: 'application/json',
        devicetype: JIO.DEVICE_TYPE,
        os: JIO.OS,
        versioncode: JIO.VERSION_CODE,
        accesstoken: auth.authToken,
        uniqueid: auth.uniqueId || ''
      }
    },
    {
      source: 'plans-v2.1',
      url: `https://${JIO.HOSTS.TV_MEDIA}/apis/v2.1/plans/get?langId=6`,
      headers: buildAuthHeaders(auth, { 'X-Platform': JIO.X_PLATFORM_MOBILE })
    }
  ];

  let plans = [];
  let sourceUsed = '';
  let lastError = null;
  let allPacks = [];

  for (const attempt of attempts) {
    try {
      const res = await jioJson({ method: 'GET', url: attempt.url, headers: attempt.headers });
      if (res.status === 401 || res.status === 419) {
        throw Object.assign(new Error('Session expired'), { status: res.status, authError: true });
      }
      if (res.status < 200 || res.status >= 300 || !res.json) continue;
      const extracted = extractPlansList(res.json);
      if (attempt.source === 'active-plans') {
        if (extracted.length > 0) {
          plans = extracted;
          sourceUsed = attempt.source;
          break;
        }
      } else {
        allPacks = extracted;
        if (!plans.length && extracted.length > 0) {
          plans = extracted;
          sourceUsed = attempt.source;
        }
      }
    } catch (err) {
      if (err.authError) throw err;
      lastError = err;
    }
  }

  let directory = null;
  try {
    directory = await fetchProviderDirectory(auth, force);
  } catch (err) {
    if (!lastError) lastError = err;
  }

  const activePlans = plans.filter((p) => p.isActive);
  const chosenPlans = activePlans.length ? activePlans : plans;
  const seenProviders = new Map();

  for (const plan of chosenPlans) {
    for (const rawProv of plan.providers) {
      const entId = String(rawProv.id || rawProv.providerId || '').trim().toUpperCase();
      const rawName = cleanProviderDisplayName(rawProv.name || rawProv.providerName || '');
      const taxonomy = cleanProviderDisplayName(rawProv.provider || '');
      if (!entId && !rawName && !taxonomy) continue;

      const dirMatch = lookupDirectoryEntry([taxonomy, rawName, entId], directory);
      const hint = PROVIDER_HINTS[entId] || PROVIDER_HINTS[normalizeProviderName(rawName || taxonomy)];
      const contentProviderId = dirMatch?.providerId || (/^\d+$/.test(entId) ? entId : '');
      const isLiveBundle = !contentProviderId && /live channels|network|jiostar|\betv\b|warner bros/i.test(taxonomy + ' ' + rawName);
      const resolvedId = contentProviderId || entId;
      const dedupeKey = contentProviderId ? `pid:${contentProviderId}` : `eid:${entId || normalizeProviderName(rawName)}`;
      const displayName =
        hint?.name ||
        (rawName && rawName.length > 2 ? rawName : '') ||
        dirMatch?.provider ||
        entId;
      const resolvedLogo = resolveProviderLogo([displayName, taxonomy, rawName], rawProv.image || '', entId);
      const image = resolvedLogo.image || dirMatch?.image || '';
      const imageFallback = resolvedLogo.imageFallback || dirMatch?.imageFallback || '';

      if (!seenProviders.has(dedupeKey)) {
        seenProviders.set(dedupeKey, {
          id: resolvedId,
          entitlementId: entId,
          providerId: resolvedId,
          hasCatalogId: Boolean(contentProviderId),
          isLiveBundle,
          name: displayName,
          taxonomyName: taxonomy || displayName,
          image,
          imageFallback,
          externalUrl: hint?.url || '',
          entitled: true,
          planNames: [plan.name],
          filtersCount: dirMatch?.filters?.length || 0
        });
      } else {
        const existing = seenProviders.get(dedupeKey);
        if (!existing.planNames.includes(plan.name)) existing.planNames.push(plan.name);
      }
    }
  }

  // Fallback: extract planIds from JWT extra claims if API returned none
  if (seenProviders.size === 0 && auth?.authToken) {
    try {
      const parts = auth.authToken.split('.');
      if (parts.length >= 2) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        const extra = claims?.data?.extra ? JSON.parse(claims.data.extra) : null;
        const pkgInfo = extra?.plandetails?.PackageInfo || [];
        for (const p of pkgInfo) {
          const pid = String(p.planid || '').trim();
          if (pid && PROVIDER_HINTS[pid]) {
            seenProviders.set(pid, {
              id: pid,
              entitlementId: pid,
              providerId: pid,
              hasCatalogId: false,
              name: PROVIDER_HINTS[pid].name,
              taxonomyName: PROVIDER_HINTS[pid].name,
              image: '',
              externalUrl: PROVIDER_HINTS[pid].url,
              entitled: true,
              planNames: ['Active Plan'],
              filtersCount: 0
            });
          }
        }
      }
    } catch {
      // Ignore malformed JWT extra
    }
  }

  return {
    source: sourceUsed || (directory ? 'directory-only' : 'none'),
    plans: chosenPlans.map(({ providers, ...rest }) => ({
      ...rest,
      providerCount: providers.length
    })),
    entitledProviders: [...seenProviders.values()],
    directoryProviders: directory ? directory.all : [],
    availablePacksCount: allPacks.length,
    warning: lastError ? lastError.message : ''
  };
}
