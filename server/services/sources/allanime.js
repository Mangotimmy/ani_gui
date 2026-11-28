// server/services/sources/allanime.js - Native Node.js AllAnime provider (ani-cli stream logic)
import { BoundedCache } from '../cache.js';

const ALLANIME_API = 'https://api.allanime.day/api';
const ALLANIME_REFERER = 'https://allmanga.to';
const ALLANIME_BASE = 'https://allanime.day';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:124.0) Gecko/20100101 Firefox/124.0';

const searchCache = new BoundedCache(200, 30 * 60 * 1000);
const searchMissCache = new BoundedCache(200, 3 * 60 * 1000);
const episodeCache = new BoundedCache(300, 15 * 60 * 1000);

const SEARCH_GQL = `query($search: SearchInput, $limit: Int, $page: Int, $translationType: VaildTranslationTypeEnumType, $countryOrigin: VaildCountryOriginEnumType) {
  shows(search: $search, limit: $limit, page: $page, translationType: $translationType, countryOrigin: $countryOrigin) {
    edges {
      _id
      name
      englishName
      nativeName
      availableEpisodes
    }
  }
}`;

const EPISODE_GQL = `query($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) {
  episode(showId: $showId, translationType: $translationType, episodeString: $episodeString) {
    episodeString
    sourceUrls
  }
}`;

/**
 * Decode ani-cli's hex-encoded AllAnime sourceUrl (prefixed with "--").
 * Each 2-char hex byte is XOR'd with 0x38 (56) — identical to ani-cli's provider_init decoder.
 */
export function decodeAllAnimeSourceUrl(encoded) {
  if (!encoded || typeof encoded !== 'string') return '';
  if (!encoded.startsWith('--')) return encoded;
  const hex = encoded.slice(2);
  let out = '';
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const byte = parseInt(hex.slice(i, i + 2), 16);
    if (!Number.isNaN(byte)) {
      out += String.fromCharCode(byte ^ 0x38);
    }
  }
  return out.replace(/\/clock(?=\?|$)/, '/clock.json');
}

function normalizeTitle(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[\(\)\[\]\{\}:;,\.!\?'"–—\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreShowMatch(query, show) {
  const qNorm = normalizeTitle(query);
  if (!qNorm) return 0;

  const titles = [show.name, show.englishName, show.nativeName]
    .map(normalizeTitle)
    .filter(Boolean);

  let best = 0;
  for (const t of titles) {
    if (t === qNorm) return 1.0;
    if (t.includes(qNorm) || qNorm.includes(t)) {
      const ratio = Math.min(qNorm.length, t.length) / Math.max(qNorm.length, t.length);
      if (ratio > best) best = ratio;
    }
    const qTokens = new Set(qNorm.split(' ').filter(w => w.length > 2));
    const tTokens = new Set(t.split(' ').filter(w => w.length > 2));
    if (qTokens.size > 0 && tTokens.size > 0) {
      let common = 0;
      for (const tok of qTokens) {
        if (tTokens.has(tok)) common++;
      }
      const dice = (2 * common) / (qTokens.size + tTokens.size);
      if (dice > best) best = dice;
    }
  }
  return best;
}

async function allAnimeGraphQL(query, variables, timeoutMs = 6000) {
  const params = new URLSearchParams({
    variables: JSON.stringify(variables),
    query
  });
  const res = await fetch(`${ALLANIME_API}?${params.toString()}`, {
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': ALLANIME_REFERER,
      'Accept': 'application/json'
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`AllAnime API HTTP ${res.status}`);
  }
  return res.json();
}

async function searchAllAnimeShow(candidates, translationType = 'sub') {
  const queries = Array.from(
    new Set(
      candidates
        .filter(Boolean)
        .map(s => String(s).trim())
        .filter(s => s.length >= 2 && /[a-zA-Z0-9\u3040-\u30ff\u4e00-\u9fff]/.test(s))
    )
  ).slice(0, 6);

  const deadline = Date.now() + 8000;

  for (const q of queries) {
    if (Date.now() >= deadline) break;
    const cacheKey = `${translationType}:${q.toLowerCase()}`;
    if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);
    if (searchMissCache.has(cacheKey)) continue;

    try {
      const json = await allAnimeGraphQL(
        SEARCH_GQL,
        {
          search: { allowAdult: false, allowUnknown: false, query: q },
          limit: 20,
          page: 1,
          translationType,
          countryOrigin: 'ALL'
        },
        Math.min(4500, Math.max(1500, deadline - Date.now()))
      );

      const edges = json?.data?.shows?.edges || [];
      if (!edges.length) {
        searchMissCache.set(cacheKey, true);
        continue;
      }

      const scored = edges
        .map(show => ({ ...show, score: scoreShowMatch(q, show) }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (best && best.score >= 0.42) {
        searchCache.set(cacheKey, best);
        return best;
      }
      searchMissCache.set(cacheKey, true);
    } catch {
      // Transient error: continue to next candidate without poisoning cache
    }
  }

  return null;
}

/**
 * Resolve a decoded clock.json endpoint into direct stream link(s).
 */
async function resolveClockEndpoint(clockPath, timeoutMs = 5000) {
  const url = clockPath.startsWith('http') ? clockPath : `${ALLANIME_BASE}${clockPath}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': ALLANIME_REFERER,
      'Accept': 'application/json'
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) return [];
  const data = await res.json();
  const links = Array.isArray(data?.links) ? data.links : [];
  return links
    .filter(l => l && typeof l.link === 'string' && l.link.startsWith('http'))
    .map(l => ({
      url: l.link,
      hls: Boolean(l.hls || l.link.includes('.m3u8')),
      resolutionStr: l.resolutionStr || '',
      referer: l.headers?.Referer || l.headers?.referer || ALLANIME_REFERER
    }));
}

// Preferred provider order mirroring ani-cli's priority (S-mp4, Luf-mp4, Wixmp/Default, Yt-mp4)
const PROVIDER_PRIORITY = ['S-mp4', 'Luf-mp4', 'Default', 'Yt-mp4', 'Mp4', 'Ok', 'Kir'];

function providerRank(name = '') {
  const idx = PROVIDER_PRIORITY.findIndex(p => p.toLowerCase() === String(name).toLowerCase());
  return idx === -1 ? 99 : idx;
}

export async function resolveAllAnimeStream({
  title,
  candidates = [],
  episode = 1,
  mode = 'sub'
}) {
  const translationType = mode === 'dub' ? 'dub' : 'sub';
  const queryList = [
    ...(Array.isArray(candidates) ? candidates : [candidates]),
    title
  ].filter(Boolean);

  try {
    const show = await searchAllAnimeShow(queryList, translationType);
    if (!show?._id) {
      return { success: false, error: `AllAnime (ani-cli) 查無《${title}》` };
    }

    const epStr = String(episode);
    const epCacheKey = `${show._id}:${translationType}:${epStr}`;
    let sourceUrls = episodeCache.get(epCacheKey);

    if (!sourceUrls) {
      const epJson = await allAnimeGraphQL(
        EPISODE_GQL,
        {
          showId: show._id,
          translationType,
          episodeString: epStr
        },
        6000
      );
      sourceUrls = epJson?.data?.episode?.sourceUrls || [];
      if (sourceUrls.length > 0) {
        episodeCache.set(epCacheKey, sourceUrls);
      }
    }

    if (!Array.isArray(sourceUrls) || sourceUrls.length === 0) {
      return { success: false, error: `AllAnime (ani-cli) 找不到《${show.name}》第 ${episode} 集` };
    }

    const sortedSources = [...sourceUrls]
      .filter(s => s && s.sourceUrl)
      .sort((a, b) => {
        const rankDiff = providerRank(a.sourceName) - providerRank(b.sourceName);
        if (rankDiff !== 0) return rankDiff;
        return (b.priority || 0) - (a.priority || 0);
      });

    for (const src of sortedSources) {
      const decoded = decodeAllAnimeSourceUrl(src.sourceUrl);
      if (!decoded) continue;

      try {
        // Direct HLS / MP4 URL
        if (/^https?:\/\/.+\.(m3u8|mp4)(\?|$)/i.test(decoded)) {
          const referer = ALLANIME_REFERER;
          return {
            success: true,
            animeTitle: show.name || title,
            episode: Number(episode),
            mode: translationType,
            serverName: `AllAnime (${src.sourceName || 'ani-cli'})`,
            streamUrl: decoded,
            proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(decoded)}&referer=${encodeURIComponent(referer)}`,
            subtitles: [],
            proxiedSubtitles: [],
            referer
          };
        }

        // AllAnime /apivtwo/clock.json resolver
        if (decoded.includes('/clock.json') || decoded.startsWith('/apivtwo/')) {
          const resolvedLinks = await resolveClockEndpoint(decoded, 5000);
          // Prefer HLS or highest resolution MP4
          const picked =
            resolvedLinks.find(l => l.hls) ||
            resolvedLinks.find(l => /1080|720|mp4/i.test(l.resolutionStr || l.url)) ||
            resolvedLinks[0];

          if (picked?.url) {
            const referer = picked.referer || ALLANIME_REFERER;
            return {
              success: true,
              animeTitle: show.name || title,
              episode: Number(episode),
              mode: translationType,
              serverName: `AllAnime / ${src.sourceName || 'ani-cli'}${picked.resolutionStr ? ` (${picked.resolutionStr})` : ''}`,
              streamUrl: picked.url,
              proxiedStreamUrl: `/api/proxy?url=${encodeURIComponent(picked.url)}&referer=${encodeURIComponent(referer)}`,
              subtitles: [],
              proxiedSubtitles: [],
              referer
            };
          }
        }
      } catch {
        // Try next AllAnime source entry
      }
    }

    return { success: false, error: `AllAnime (ani-cli) 無法解析《${show.name}》第 ${episode} 集的串流位址` };
  } catch (err) {
    return { success: false, error: `AllAnime (ani-cli) 解析失敗: ${err.message}` };
  }
}

export default { resolveAllAnimeStream, decodeAllAnimeSourceUrl };
