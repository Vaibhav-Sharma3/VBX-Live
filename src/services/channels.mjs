import { JIO, JIO_LANGUAGES, FALLBACK_CATEGORIES, V14_ONLY_ALLOWLIST } from '../config/constants.mjs';
import { jioJson } from '../core/http.mjs';
import { buildAuthHeaders } from './auth.mjs';

const V31_URL = `https://${JIO.HOSTS.CDN}/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=422`;
const V14_URL = `https://${JIO.HOSTS.CDN}/apis/v1.4/getMobileChannelList/get/?langId=6&devicetype=phone&os=android&usertype=JIO&version=422`;
const AUTH_V31_URL = `https://${JIO.HOSTS.DATA_CDN}/apis/v3.1/getMobileChannelList/get/?os=android&devicetype=phone&usertype=tvYR7NSNn7rymo3F`;

const CHANNEL_TTL_MS = 12 * 60 * 60 * 1000;
let cache = null;

async function fetchDictionary() {
  try {
    const res = await jioJson({
      method: 'GET',
      url: `https://${JIO.HOSTS.CDN}/apis/v1.3/dictionary/dictionary?langId=6`,
      headers: { 'User-Agent': JIO.USER_AGENT },
      timeoutMs: 10_000
    });
    const map = res.json?.channelCategoryMapping;
    return map && Object.keys(map).length > 0 ? map : FALLBACK_CATEGORIES;
  } catch {
    return FALLBACK_CATEGORIES;
  }
}

function mapChannels(result, categoryMap) {
  const out = new Map();
  for (const c of result || []) {
    const id = Number(c.channel_id);
    if (!id || out.has(id)) continue;
    const stb = Number(c.stbChannelNumber);
    const isDrm = c.isDrm === true || String(c.isDrm) === 'true' || c.streamType === 'mpd';
    const isCatchup = c.isCatchupAvailable === true || String(c.isCatchupAvailable) === 'true';
    const name = String(c.channel_name || 'Unknown');
    const isHd = c.isHD === true || String(c.isHD) === 'true' || /\bHD\b/i.test(name);
    const businessType = String(c.business_type || '').trim().toLowerCase();
    out.set(id, {
      id: String(id),
      name,
      logoUrl: c.logoUrl ? `${JIO.HOSTS.CHANNEL_LOGO_BASE}${c.logoUrl}` : '',
      group: categoryMap[String(c.channelCategoryId)] ?? 'Other',
      language: JIO_LANGUAGES[String(c.channelLanguageId)] ?? 'Other',
      isDrm,
      isCatchup,
      isHd,
      channelNumber: id,
      ...(Number.isInteger(stb) && stb > 0 ? { stbNumber: stb } : {}),
      ...(c.is_premium !== undefined ? { isPremium: c.is_premium === true || String(c.is_premium) === 'true' } : {}),
      ...(businessType ? { businessType, requiresSubscription: businessType === 'premium' } : {}),
      ...(typeof c.plan_type === 'string' && c.plan_type ? { planType: c.plan_type } : {})
    });
  }
  return out;
}

async function fetchChannelEndpoint(url, headers, categoryMap) {
  try {
    const res = await jioJson({ method: 'GET', url, headers, timeoutMs: 12_000 });
    if (res.status < 200 || res.status >= 300 || !res.json) return new Map();
    return mapChannels(res.json.result || [], categoryMap);
  } catch {
    return new Map();
  }
}

export function mergeChannelLists(v31, v14) {
  const out = new Map(v31);
  for (const [id, c] of v14) {
    if (!out.has(id) && V14_ONLY_ALLOWLIST.has(id)) out.set(id, c);
  }
  return out;
}

export async function getChannels(force = false, auth = null) {
  if (!force && cache && Date.now() - cache.at < CHANNEL_TTL_MS) return cache.channels;
  const categoryMap = await fetchDictionary();
  const baseHeaders = { 'User-Agent': JIO.USER_AGENT };
  const tasks = [
    fetchChannelEndpoint(V31_URL, baseHeaders, categoryMap),
    fetchChannelEndpoint(V14_URL, baseHeaders, categoryMap)
  ];
  if (auth?.authToken && auth?.ssoToken) {
    tasks.push(fetchChannelEndpoint(AUTH_V31_URL, buildAuthHeaders(auth), categoryMap));
  }
  const [v31, v14, authList] = await Promise.all(tasks);
  const primary = authList && authList.size > 0 ? authList : v31;
  // Also merge any channels present in v31 that weren't in authList
  if (authList && authList.size > 0) {
    for (const [id, c] of v31) {
      if (!primary.has(id)) primary.set(id, c);
    }
  }
  const merged = mergeChannelLists(primary, v14);
  if (merged.size === 0) {
    return cache ? cache.channels : [];
  }
  const channels = [...merged.values()].sort((a, b) => a.channelNumber - b.channelNumber);
  cache = { at: Date.now(), channels };
  return channels;
}
