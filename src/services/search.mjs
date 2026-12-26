/**
 * Bounded Damerau-Levenshtein / edit-distance helper for typo tolerance.
 */
function editDistance(a, b, maxDist = 2) {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
      if (dp[i][j] < rowMin) rowMin = dp[i][j];
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[a.length][b.length];
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreField(fieldText, queryNorm, tokens) {
  if (!fieldText) return 0;
  const lower = fieldText.toLowerCase();
  if (lower === queryNorm) return 120;
  if (lower.startsWith(queryNorm)) return 90;
  if (lower.includes(queryNorm)) return 65;

  const fieldWords = tokenize(lower);
  let matched = 0;
  let fuzzyBonus = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) {
      matched++;
      continue;
    }
    if (tok.length >= 3) {
      const maxD = tok.length >= 7 ? 2 : 1;
      let best = maxD + 1;
      for (const fw of fieldWords) {
        if (Math.abs(fw.length - tok.length) > maxD) continue;
        const d = editDistance(tok, fw, maxD);
        if (d < best) best = d;
        if (best === 1) break;
      }
      if (best <= maxD) {
        matched += 0.75;
        fuzzyBonus += 10 - best * 3;
      }
    }
  }
  if (matched === 0) return 0;
  if (matched >= tokens.length * 0.99) return 45 + fuzzyBonus;
  if (tokens.length > 1 && matched >= tokens.length * 0.6) return 24 + fuzzyBonus;
  return 0;
}

/**
 * Searches across Live TV channels, OTT providers, and indexed OTT catalog items
 * with partial, multi-keyword, metadata, and typo-tolerant fuzzy matching.
 */
export function universalSearch({
  query,
  channels = [],
  providers = [],
  ottItems = [],
  filters = {},
  limit = 120
}) {
  const qNorm = String(query || '').trim().toLowerCase();
  const tokens = tokenize(qNorm);
  if (!qNorm && !Object.values(filters).some(Boolean)) {
    return { channels: [], providers: [], items: [], totalMatches: 0 };
  }

  const { providerId = '', language = '', genre = '', contentType = '', year = '', entitledOnly = false } = filters;
  const entitledSet = new Set(providers.filter((p) => p.entitled).map((p) => p.providerId));

  const matchedProviders = [];
  if (!providerId && qNorm) {
    for (const p of providers) {
      const s = scoreField(p.name, qNorm, tokens) + scoreField(p.taxonomyName, qNorm, tokens) * 0.5;
      if (s > 0) matchedProviders.push({ ...p, _score: s });
    }
    matchedProviders.sort((a, b) => b._score - a._score);
  }

  const matchedChannels = [];
  if (!providerId && (!contentType || contentType === 'live')) {
    for (const ch of channels) {
      if (language && ch.language?.toLowerCase() !== language.toLowerCase()) continue;
      if (genre && !ch.group?.toLowerCase().includes(genre.toLowerCase())) continue;
      let score = 1;
      if (qNorm) {
        score =
          scoreField(ch.name, qNorm, tokens) * 1.4 +
          scoreField(String(ch.stbNumber || ch.channelNumber || ch.id), qNorm, tokens) * 1.2 +
          scoreField(ch.group, qNorm, tokens) * 0.6 +
          scoreField(ch.language, qNorm, tokens) * 0.5;
      }
      if (score > 0) matchedChannels.push({ ...ch, _score: score });
    }
    matchedChannels.sort((a, b) => b._score - a._score || a.channelNumber - b.channelNumber);
  }

  const matchedItems = [];
  const seenKeys = new Set();
  if (contentType !== 'live') {
    for (const item of ottItems) {
      if (providerId && String(item.providerId) !== String(providerId)) continue;
      if (entitledOnly && entitledSet.size > 0 && !entitledSet.has(item.providerId)) continue;
      if (language && !item.language?.toLowerCase().includes(language.toLowerCase())) continue;
      if (genre && !item.genre?.toLowerCase().includes(genre.toLowerCase())) continue;
      if (year && String(item.releaseYear || '') !== String(year)) continue;
      if (contentType && !item.contentType?.toLowerCase().includes(contentType.toLowerCase())) continue;

      let score = 1;
      if (qNorm) {
        score =
          scoreField(item.title, qNorm, tokens) * 1.6 +
          scoreField(item.seriesName, qNorm, tokens) * 1.3 +
          scoreField(item.cast, qNorm, tokens) * 1.0 +
          scoreField(item.director, qNorm, tokens) * 1.0 +
          scoreField(item.providerName, qNorm, tokens) * 0.7 +
          scoreField(item.genre, qNorm, tokens) * 0.65 +
          scoreField(item.tags, qNorm, tokens) * 0.55 +
          scoreField(item.language, qNorm, tokens) * 0.5 +
          scoreField(item.description, qNorm, tokens) * 0.35;
      }
      if (score > 0 && !seenKeys.has(item.key)) {
        seenKeys.add(item.key);
        matchedItems.push({ ...item, _score: score });
      }
    }
    matchedItems.sort((a, b) => b._score - a._score || a.title.localeCompare(b.title));
  }

  return {
    providers: matchedProviders.slice(0, 20),
    channels: matchedChannels.slice(0, limit),
    items: matchedItems.slice(0, limit),
    totalMatches: matchedProviders.length + matchedChannels.length + matchedItems.length
  };
}
