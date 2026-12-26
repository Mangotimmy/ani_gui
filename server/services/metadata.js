// metadata.js - AniList GraphQL API metadata provider
import './dnsFallback.js';
import fs from 'node:fs';
import path from 'node:path';
import * as OpenCC from 'opencc-js';
import { enrichWithChineseTitles, enrichWithChineseTitlesAsync, resolveTitleZh, setMachineTranslator, getCachedTitleEntry, titleFingerprint, entryBelongsToAnime, titlesShareIdentity } from './chineseTitleService.js';
import { BoundedCache } from './cache.js';
import { DATA_DIR } from './paths.js';
import { lookupAlias, getCachedSearch, setCachedSearch, getCachedAnimeDetails, getCachedAnimeDetailsEntry, setCachedAnimeDetails } from './db.js';

const ANILIST_URL = 'https://graphql.anilist.co';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const s2tw = OpenCC.Converter ? OpenCC.Converter({ from: 'cn', to: 'tw' }) : (s => s);
const s2cn = OpenCC.Converter ? OpenCC.Converter({ from: 'tw', to: 'cn' }) : (s => s);

function stripPunctuation(str) {
  return String(str || '')
    .replace(/[，。、！？：；“”‘’（）「」『』【】《》〈〉·…—～~!?.,:;'"()\[\]{}<>\/\\|-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Rate Limiter & Concurrency Controller for AniList API (Cap: 60 req/min, max 2 concurrent)
class AniListRateLimiter {
  constructor() {
    this.queue = [];
    this.active = 0;
    this.maxConcurrent = 2;
    this.minIntervalMs = 150;
    this.lastRequestTime = 0;
    this.timestamps = [];
    this.rateLimitedUntil = 0;
  }

  async acquire() {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this.processQueue();
    });
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    this.processQueue();
  }

  setRateLimited(seconds = 30) {
    this.rateLimitedUntil = Date.now() + (seconds * 1000);
    console.warn(`[AniList] Rate limit active (HTTP 429). Pausing outbound requests for ${seconds}s.`);
  }

  processQueue() {
    if (this.queue.length === 0) return;
    if (this.active >= this.maxConcurrent) return;

    const now = Date.now();
    if (now < this.rateLimitedUntil) {
      const waitTime = this.rateLimitedUntil - now;
      setTimeout(() => this.processQueue(), Math.min(waitTime, 2000));
      return;
    }

    // Clean sliding window (last 60 seconds)
    const windowStart = now - 60000;
    this.timestamps = this.timestamps.filter(t => t > windowStart);
    if (this.timestamps.length >= 60) {
      const waitTime = (this.timestamps[0] + 60000) - now;
      setTimeout(() => this.processQueue(), Math.max(waitTime, 200));
      return;
    }

    // Enforce minInterval
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.minIntervalMs) {
      setTimeout(() => this.processQueue(), this.minIntervalMs - elapsed);
      return;
    }

    this.active++;
    this.lastRequestTime = Date.now();
    this.timestamps.push(this.lastRequestTime);
    const next = this.queue.shift();
    if (next) next();
  }
}

const anilistLimiter = new AniListRateLimiter();
const inFlightRequests = new Map();
const staleFallbackCache = new BoundedCache(400, 24 * 60 * 60 * 1000); // 24h stale-while-error fallback

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function coalesceRequest(key, factory) {
  if (inFlightRequests.has(key)) {
    return inFlightRequests.get(key);
  }
  const p = Promise.resolve()
    .then(factory)
    .finally(() => {
      inFlightRequests.delete(key);
    });
  inFlightRequests.set(key, p);
  return p;
}

async function anilistQuery(query, variables = {}, { retries = 2, timeoutMs = 10000 } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    // If rate-limited for a long window (>12s), bail out so stale fallback can serve immediately
    const rateWait = anilistLimiter.rateLimitedUntil - Date.now();
    if (rateWait > 12000) {
      return null;
    }

    await anilistLimiter.acquire();
    try {
      const res = await fetch(ANILIST_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'User-Agent': BROWSER_UA
        },
        body: JSON.stringify({ query, variables })
      });

      if (res.status === 429) {
        const retryAfterHeader = res.headers.get('retry-after');
        const parsedRetry = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 10;
        const cooldownSec = Number.isFinite(parsedRetry) ? Math.min(Math.max(parsedRetry, 2), 15) : 10;
        anilistLimiter.setRateLimited(cooldownSec);
        if (attempt < retries && cooldownSec <= 8) {
          await sleep(cooldownSec * 1000 + Math.floor(Math.random() * 400));
          continue;
        }
        return null;
      }

      if (res.status === 404) {
        return null;
      }

      if (res.status >= 500 && attempt < retries) {
        await sleep(600 * (attempt + 1) + Math.floor(Math.random() * 300));
        continue;
      }

      if (!res.ok) {
        throw new Error(`AniList HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json?.data) return json.data;
      if (attempt < retries) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      return null;
    } catch (err) {
      const isLast = attempt >= retries;
      if (isLast && !err.message?.includes('404')) {
        const cause = err.cause?.message || err.cause?.code || '';
        console.warn('AniList fetch notice:', err.message, cause ? `(${cause})` : '');
      }
      if (!isLast) {
        await sleep(650 * (attempt + 1) + Math.floor(Math.random() * 350));
        continue;
      }
      return null;
    } finally {
      anilistLimiter.release();
    }
  }
  return null;
}

const MEDIA_FIELDS = `
  id
  title {
    english
    romaji
    native
  }
  format
  bannerImage
  coverImage {
    extraLarge
    large
    medium
    color
  }
  description
  averageScore
  episodes
  duration
  status
  season
  seasonYear
  genres
  isAdult
  siteUrl
  externalLinks {
    site
    url
    type
    language
  }
  nextAiringEpisode {
    episode
    timeUntilAiring
    airingAt
  }
  startDate {
    year
    month
    day
  }
  trailer {
    id
    site
    thumbnail
  }
`;

const metadataListCache = new BoundedCache(300, 45 * 60 * 1000); // 45 min TTL
const detailsCache = new BoundedCache(500, 30 * 60 * 1000); // 30 min TTL
const searchCache = new BoundedCache(300, 15 * 60 * 1000); // 15 min TTL
const ONGOING_DETAILS_TTL_MS = 30 * 60 * 1000; // 30 min max SQLite TTL for RELEASING / NOT_YET_RELEASED anime

// Recompute timeUntilAiring dynamically from airingAt and drop expired nextAiringEpisode entries
// so cached metadata never claims an already-aired episode is still upcoming.
export function refreshNextAiring(anime, nowSec = Math.floor(Date.now() / 1000)) {
  if (!anime || typeof anime !== 'object' || !anime.nextAiringEpisode) return anime;
  const next = anime.nextAiringEpisode;
  if (typeof next.airingAt === 'number') {
    const remaining = next.airingAt - nowSec;
    if (remaining <= 0) {
      return { ...anime, nextAiringEpisode: null };
    }
    return {
      ...anime,
      nextAiringEpisode: {
        ...next,
        timeUntilAiring: remaining
      }
    };
  }
  return anime;
}

export function isAnimeDetailsFresh(anime, updatedAtMs = null, nowMs = Date.now()) {
  if (!anime || typeof anime !== 'object') return false;
  const nowSec = Math.floor(nowMs / 1000);
  // Immediately stale once the cached nextAiringEpisode has actually aired
  if (typeof anime.nextAiringEpisode?.airingAt === 'number' && anime.nextAiringEpisode.airingAt <= nowSec) {
    return false;
  }
  // Ongoing and upcoming shows change episode counts / airing schedules frequently;
  // do not reuse multi-day SQLite snapshots for them.
  if (anime.status === 'RELEASING' || anime.status === 'NOT_YET_RELEASED') {
    if (typeof updatedAtMs === 'number' && (nowMs - updatedAtMs) > ONGOING_DETAILS_TTL_MS) {
      return false;
    }
  }
  return true;
}

// Helper for fast pagination enrichment: waits briefly on page 1, non-blocking on page > 1
// while updating metadataListCache once background title resolutions finish.
async function enrichPaginatedList(mediaList, page = 1, cacheKey = null, wrapFn = null) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return [];
  const p = parseInt(page) || 1;
  const budgetMs = p > 1 ? 0 : 1200;
  const enriched = await enrichWithChineseTitlesAsync(mediaList, { budgetMs });
  if (p > 1 && cacheKey) {
    // Re-enrich in background after pending resolves settle so cache holds complete Chinese titles
    setTimeout(() => {
      try {
        const updated = enrichWithChineseTitles(mediaList);
        if (updated && updated.length > 0) {
          metadataListCache.set(cacheKey, wrapFn ? wrapFn(updated) : updated);
        }
      } catch {}
    }, 1800);
  }
  return enriched;
}

export async function getTrending(page = 1, perPage = 50) {
  const cacheKey = `trending_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(sort: TRENDING_DESC, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await anilistQuery(query, { page: parseInt(page), perPage: parseInt(perPage) });
    const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
    if (result && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }
    return staleFallbackCache.get(cacheKey) || [];
  });
}

export async function getPopular(page = 1, perPage = 50) {
  const cacheKey = `popular_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(sort: POPULARITY_DESC, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await anilistQuery(query, { page: parseInt(page), perPage: parseInt(perPage) });
    const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
    if (result && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }
    return staleFallbackCache.get(cacheKey) || [];
  });
}

export async function getTopRated(page = 1, perPage = 50) {
  const cacheKey = `topRated_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(sort: SCORE_DESC, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await anilistQuery(query, { page: parseInt(page), perPage: parseInt(perPage) });
    const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
    if (result && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }
    return staleFallbackCache.get(cacheKey) || [];
  });
}

export async function getUpcoming(page = 1, perPage = 50) {
  const cacheKey = `upcoming_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(status: NOT_YET_RELEASED, sort: POPULARITY_DESC, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await anilistQuery(query, { page: parseInt(page), perPage: parseInt(perPage) });
    const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
    if (result && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }
    return staleFallbackCache.get(cacheKey) || [];
  });
}

export async function getAiringSchedule(startUnix, endUnix) {
  const cacheKey = `schedule_${startUnix}_${endUnix}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) {
    const nowSec = Math.floor(Date.now() / 1000);
    return cached.map(item => ({
      ...item,
      media: refreshNextAiring(item.media, nowSec)
    }));
  }

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($page: Int, $start: Int, $end: Int) {
        Page(page: $page, perPage: 50) {
          pageInfo { hasNextPage }
          airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
            episode
            airingAt
            media {
              ${MEDIA_FIELDS}
            }
          }
        }
      }
    `;
    const items = [];
    let isComplete = true;
    for (let page = 1; page <= 6; page++) {
      let data = await anilistQuery(query, { page, start: startUnix - 1, end: endUnix });
      if (!data) {
        // One extra page-level retry before declaring the week incomplete
        await sleep(800);
        data = await anilistQuery(query, { page, start: startUnix - 1, end: endUnix }, { retries: 1 });
      }
      if (!data?.Page) {
        isComplete = false;
        console.warn(`[Schedule] Page ${page} failed for ${cacheKey}; refusing to cache partial schedule.`);
        break;
      }
      const rows = data.Page.airingSchedules || [];
      items.push(...rows);
      if (!data.Page.pageInfo?.hasNextPage) break;
    }

    const visible = items.filter(r => r.media && !r.media.isAdult);
    const enriched = await enrichWithChineseTitlesAsync(visible.map(r => r.media), { budgetMs: 4000 });
    const nowSec = Math.floor(Date.now() / 1000);
    const result = visible.map((r, i) => ({
      episode: r.episode,
      airingAt: r.airingAt,
      media: refreshNextAiring(enriched[i] || r.media, nowSec)
    }));

    if (isComplete && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }

    // If a page failed mid-week, prefer a previously cached complete week over a truncated Mon-Thu list
    const stale = staleFallbackCache.get(cacheKey);
    if (stale && stale.length > result.length) {
      return stale.map(item => ({
        ...item,
        media: refreshNextAiring(item.media, nowSec)
      }));
    }
    return result;
  });
}

export async function getByGenre(genre, page = 1, perPage = 50) {
  const cacheKey = `genre_${genre}_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  return coalesceRequest(cacheKey, async () => {
    const query = `
      query ($genre: String, $page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(genre: $genre, sort: POPULARITY_DESC, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await anilistQuery(query, { genre, page: parseInt(page), perPage: parseInt(perPage) });
    const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
    if (result && result.length > 0) {
      metadataListCache.set(cacheKey, result);
      staleFallbackCache.set(cacheKey, result);
      return result;
    }
    return staleFallbackCache.get(cacheKey) || [];
  });
}

// Smart Query Expander for Anime Aliases, Seasons & Release Years
function expandSmartQuery(rawQuery) {
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return { queries: [], targetSeason: null, targetYear: null, franchise: null };
  const lower = trimmed.toLowerCase();
  const stripped = stripPunctuation(trimmed);
  const lowerStripped = stripped.toLowerCase();

  // 1. Direct alias check (with s2cn and s2tw fallbacks for cross-script matching)
  let direct = lookupAlias(lower);
  if (!direct && lowerStripped) direct = lookupAlias(lowerStripped);
  if (!direct) {
    const cn = s2cn(lower);
    if (cn && cn !== lower) direct = lookupAlias(cn);
  }
  if (!direct && lowerStripped) {
    const cnStripped = s2cn(lowerStripped);
    if (cnStripped && cnStripped !== lowerStripped) direct = lookupAlias(cnStripped);
  }
  if (!direct) {
    const tw = s2tw(lower);
    if (tw && tw !== lower) direct = lookupAlias(tw);
  }
  if (!direct && lowerStripped) {
    const twStripped = s2tw(lowerStripped);
    if (twStripped && twStripped !== lowerStripped) direct = lookupAlias(twStripped);
  }

  if (direct) {
    const queries = [direct.canonical, direct.romaji, direct.franchise, direct.chinese].filter(Boolean);
    return {
      queries: Array.from(new Set(queries)),
      targetSeason: null,
      targetYear: null,
      franchise: direct.franchise
    };
  }

  // 2. Tokenized pattern: <alias> <season|year|movie>
  // e.g. "sao 3", "konosuba 2019", "aot s4", "jjk 2"
  const tokens = lower.split(/\s+/);
  if (tokens.length >= 2) {
    const aliasCandidate = tokens[0];
    let aliasInfo = lookupAlias(aliasCandidate);
    if (!aliasInfo) {
      const cnCandidate = s2cn(aliasCandidate);
      if (cnCandidate && cnCandidate !== aliasCandidate) aliasInfo = lookupAlias(cnCandidate);
    }
    if (!aliasInfo) {
      const twCandidate = s2tw(aliasCandidate);
      if (twCandidate && twCandidate !== aliasCandidate) aliasInfo = lookupAlias(twCandidate);
    }
    if (aliasInfo) {
      const rest = tokens.slice(1).join(' ');
      const yearMatch = rest.match(/\b(19\d\d|20\d\d)\b/);
      const seasonMatch = rest.match(/(?:season|s|part)?\s*(\d+|iii|ii|iv|v|vi)\b/i);

      const targetYear = yearMatch ? parseInt(yearMatch[1], 10) : null;
      let targetSeason = null;
      if (seasonMatch) {
        const sVal = seasonMatch[1].toLowerCase();
        const romanMap = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
        targetSeason = romanMap[sVal] || parseInt(sVal, 10);
      }

      const queries = [];

      // Specific known franchises
      if (aliasCandidate === 'sao') {
        if (targetSeason === 3) {
          queries.push('Sword Art Online Alicization', 'Sword Art Online Season 3', 'Sword Art Online');
        } else if (targetSeason === 2) {
          queries.push('Sword Art Online II', 'Sword Art Online');
        } else if (targetSeason === 1) {
          queries.push('Sword Art Online');
        }
      } else if (aliasCandidate === 'konosuba' || aliasInfo.franchise === 'KonoSuba') {
        if (targetYear === 2019 || rest.includes('movie') || rest.includes('crimson') || rest.includes('紅傳說') || rest.includes('红传说')) {
          queries.push('KonoSuba Legend of Crimson', 'Kono Subarashii Sekai ni Shukufuku wo! Kurenai Densetsu', 'KonoSuba 3', 'KonoSuba');
        } else if (targetSeason === 3) {
          queries.push('KonoSuba 3', 'Kono Subarashii Sekai ni Shukufuku wo! 3', 'KonoSuba');
        } else if (targetSeason === 2) {
          queries.push('KonoSuba 2', 'Kono Subarashii Sekai ni Shukufuku wo! 2');
        }
      }

      if (targetSeason && queries.length === 0) {
        queries.push(`${aliasInfo.canonical} Season ${targetSeason}`, `${aliasInfo.canonical} ${targetSeason}`, aliasInfo.canonical);
      }
      if (targetYear && queries.length === 0) {
        queries.push(`${aliasInfo.canonical} ${targetYear}`, aliasInfo.canonical);
      }
      if (queries.length === 0) {
        queries.push(`${aliasInfo.canonical} ${rest}`, aliasInfo.canonical);
      }

      return {
        queries: Array.from(new Set(queries)),
        targetSeason,
        targetYear,
        franchise: aliasInfo.franchise
      };
    }
  }

  const queries = [trimmed];
  if (stripped && stripped !== trimmed) {
    queries.push(stripped);
    const cnStripped = s2cn(stripped);
    if (cnStripped && cnStripped !== stripped) queries.push(cnStripped);
  }
  return {
    queries: Array.from(new Set(queries)),
    targetSeason: null,
    targetYear: null,
    franchise: null
  };
}

function isDirectFranchiseMatch(item, keyword, franchise) {
  const kw = (keyword || '').toLowerCase().trim();
  const cnKw = s2cn ? s2cn(kw) : kw;
  const twKw = s2tw ? s2tw(kw) : kw;
  const f = (franchise || '').toLowerCase().trim();

  const titles = [
    item.title?.romaji || '',
    item.title?.english || '',
    item.title?.native || '',
    item.titleZhTW || '',
    item.titleZhCN || ''
  ].join(' ').toLowerCase();

  if (f && titles.includes(f)) return true;
  if (kw.length >= 2 && (titles.includes(kw) || (cnKw && titles.includes(cnKw)) || (twKw && titles.includes(twKw)))) return true;
  return false;
}

function getFranchiseItemRank(item, keyword, franchise) {
  const match = isDirectFranchiseMatch(item, keyword, franchise);
  const tier = match ? 0 : 1;

  const titles = [
    item.title?.romaji || '',
    item.title?.english || '',
    item.title?.native || '',
    item.titleZhTW || '',
    item.titleZhCN || ''
  ].join(' ').toLowerCase();

  const isOvaOrSpecial = /ova|oad|special|bonus\s*stage/i.test(titles) || item.format === 'OVA' || item.format === 'SPECIAL' || /保佑這個|保佑这个/.test(titles);
  const isSpinoff = /bakuen|爆焰|spin-?off|gaiden|外傳|外传/i.test(titles);

  // Category priority:
  // 0: Main Series (TV + Movies)
  // 1: Spinoffs (e.g. Bakuen)
  // 2: OVAs / Specials
  let category = 0;
  if (isOvaOrSpecial) category = 2;
  else if (isSpinoff) category = 1;
  else category = 0;

  const year = item.startDate?.year || item.seasonYear || 9999;
  const month = item.startDate?.month || 1;
  const day = item.startDate?.day || 1;
  const dateVal = year * 10000 + month * 100 + day;

  return { tier, category, dateVal };
}

function sortFranchiseItems(list, keyword, franchise) {
  const sorted = [...list].sort((a, b) => {
    const rankA = getFranchiseItemRank(a, keyword, franchise);
    const rankB = getFranchiseItemRank(b, keyword, franchise);

    if (rankA.tier !== rankB.tier) {
      return rankA.tier - rankB.tier;
    }
    if (rankA.category !== rankB.category) {
      return rankA.category - rankB.category;
    }
    return rankA.dateVal - rankB.dateVal;
  });

  // If we have direct franchise / keyword matches (tier 0), drop loose partial noise (tier 1)
  const tier0 = sorted.filter(item => getFranchiseItemRank(item, keyword, franchise).tier === 0);
  if (tier0.length > 0) {
    return tier0;
  }
  return sorted;
}

function isFranchiseQuery(keyword, results) {
  if (!results || results.length < 2) return false;
  const kw = (keyword || '').toLowerCase().trim();
  if (kw.length < 2) return false;

  const cnKw = s2cn(kw);
  const twKw = s2tw(kw);

  let matchCount = 0;
  for (const item of results) {
    const allText = [
      item.title?.romaji,
      item.title?.english,
      item.title?.native,
      item.titleZhTW,
      item.titleZhCN
    ].filter(Boolean).join(' ').toLowerCase();

    if (allText.includes(kw) || (cnKw && allText.includes(cnKw)) || (twKw && allText.includes(twKw))) {
      matchCount++;
    }
  }

  return (matchCount / results.length) >= 0.5;
}

export async function searchAnime(keyword, page = 1, perPage = 50) {
  const cleanKeyword = (keyword || '').trim();
  if (!cleanKeyword) return [];

  const cacheKey = `${cleanKeyword.toLowerCase()}_${page}_${perPage}`;
  const memoryCached = searchCache.get(cacheKey);
  if (memoryCached) return memoryCached;

  // Check persistent SQLite search cache for sub-millisecond instant hit
  const sqliteCached = getCachedSearch(cacheKey);
  if (sqliteCached && Array.isArray(sqliteCached) && sqliteCached.length > 0) {
    searchCache.set(cacheKey, sqliteCached);
    return sqliteCached;
  }

  const smart = expandSmartQuery(cleanKeyword);
  const searchQueries = smart.queries.length > 0 ? smart.queries : [cleanKeyword];

  const query = `
    query ($search: String, $page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(search: $search, sort: SEARCH_MATCH, type: ANIME) {
          ${MEDIA_FIELDS}
        }
      }
    }
  `;

  let results = [];
  const existingIds = new Set();

  for (const q of searchQueries) {
    try {
      const data = await anilistQuery(query, { search: q, page, perPage });
      const mediaList = data?.Page?.media || [];
      for (const item of mediaList) {
        if (!existingIds.has(item.id)) {
          existingIds.add(item.id);
          results.push(item);
        }
      }
      if (results.length >= perPage) break;
    } catch (err) {
      console.warn(`[AniList Search] Query "${q}" error:`, err.message);
    }
  }

  // AniList unreachable / rate limited: never return an empty screen when we already
  // have matching catalogue data cached locally.
  if (results.length === 0) {
    const local = fallbackSearchFromCache(cleanKeyword, perPage);
    if (local.length > 0) {
      if (smart.franchise || isFranchiseQuery(cleanKeyword, local)) {
        return sortFranchiseItems(local, cleanKeyword, smart.franchise);
      }
      return local;
    }
  }

  // If results are sparse or empty, resolve via Bangumi
  const hasChinese = /[\u4e00-\u9fa5]/.test(cleanKeyword);
  if ((hasChinese && results.length < 15) || results.length === 0) {
    try {
      const strippedClean = stripPunctuation(cleanKeyword);
      const bgmCandidates = Array.from(new Set([
        s2cn(strippedClean),
        strippedClean,
        s2cn(cleanKeyword),
        cleanKeyword
      ].filter(Boolean)));

      for (const bgmQuery of bgmCandidates) {
        if (results.length >= 25) break;
        try {
          const bgmRes = await fetch(
            `https://api.bgm.tv/search/subject/${encodeURIComponent(bgmQuery)}?type=2&responseGroup=small`,
            { headers: { 'User-Agent': BROWSER_UA } }
          );
          if (bgmRes.ok) {
            const bgmData = await bgmRes.json();
            const matches = (bgmData.list || []).slice(0, 10);

            for (const m of matches) {
              const titlesToTry = [m.name, m.name_cn].filter(Boolean);
              for (const titleCandidate of titlesToTry) {
                try {
                  const fallbackData = await anilistQuery(query, { search: titleCandidate, page: 1, perPage: 10 });
                  const fallbackMedia = fallbackData?.Page?.media || [];
                  for (const item of fallbackMedia) {
                    if (!existingIds.has(item.id)) {
                      existingIds.add(item.id);
                      results.push(item);
                    }
                  }
                  if (results.length >= perPage) break;
                } catch {}
              }
              if (results.length >= 25) break;
            }
          }
        } catch {}
      }
    } catch (bgmErr) {
      console.warn('Bangumi search translation fallback error:', bgmErr.message);
    }
  }

  let enriched = await enrichWithChineseTitlesAsync(results, { budgetMs: 2500 });

  // Smart Rerank if target season or target year was specified
  if (smart.targetSeason || smart.targetYear) {
    enriched.sort((a, b) => {
      let aScore = 0;
      let bScore = 0;

      const aTitle = ((a.title?.romaji || '') + ' ' + (a.title?.english || '')).toLowerCase();
      const bTitle = ((b.title?.romaji || '') + ' ' + (b.title?.english || '')).toLowerCase();

      if (smart.targetSeason) {
        const s = smart.targetSeason;
        if (s === 3 && (aTitle.includes('alicization') || aTitle.includes('season 3') || aTitle.includes(' 3') || aTitle.includes('iii'))) aScore += 10;
        if (s === 3 && (bTitle.includes('alicization') || bTitle.includes('season 3') || bTitle.includes(' 3') || bTitle.includes('iii'))) bScore += 10;
        if (s === 2 && (aTitle.includes('season 2') || aTitle.includes(' 2') || aTitle.includes('ii'))) aScore += 10;
        if (s === 2 && (bTitle.includes('season 2') || bTitle.includes(' 2') || bTitle.includes('ii'))) bScore += 10;
      }

      if (smart.targetYear) {
        if (a.seasonYear === smart.targetYear || a.startDate?.year === smart.targetYear) aScore += 15;
        if (b.seasonYear === smart.targetYear || b.startDate?.year === smart.targetYear) bScore += 15;
      }

      return bScore - aScore;
    });
  } else if (smart.franchise || isFranchiseQuery(cleanKeyword, enriched)) {
    enriched = sortFranchiseItems(enriched, cleanKeyword, smart.franchise);
  }

  if (enriched && enriched.length > 0) {
    searchCache.set(cacheKey, enriched);
    setCachedSearch(cacheKey, enriched);
  }
  return enriched;
}

// ---------------------------------------------------------------------------
// Search typeahead / "smart" suggestions (Google-style hints)
// Handles Japanese, English and Chinese titles plus short names ("aot", "jjk",
// "sao 3") by expanding aliases and ranking every candidate title it can see.
// ---------------------------------------------------------------------------
const SUGGEST_FIELDS = `
  id
  title { english romaji native }
  coverImage { large color }
  format
  seasonYear
  episodes
  status
  isAdult
`;

const suggestCache = new BoundedCache(600, 10 * 60 * 1000);

function suggestScore(query, media) {
  const q = normalizeSuggestText(query);
  if (!q) return 0;
  const titles = [
    media?.title?.romaji,
    media?.title?.english,
    media?.title?.native,
    media?.titleZhTW,
    media?.titleZhCN
  ].filter(Boolean).map(normalizeSuggestText);

  let best = 0;
  for (const t of titles) {
    if (!t) continue;
    if (t === q) best = Math.max(best, 120);
    else if (t.startsWith(q)) best = Math.max(best, 100 - Math.min(t.length - q.length, 30));
    else if (t.includes(q)) best = Math.max(best, 80 - Math.min(t.length - q.length, 30));
    else {
      const qTokens = new Set(q.split(' ').filter(w => w.length > 1));
      const tTokens = new Set(t.split(' ').filter(w => w.length > 1));
      if (qTokens.size && tTokens.size) {
        let common = 0;
        for (const tok of qTokens) if (tTokens.has(tok)) common++;
        if (common > 0) best = Math.max(best, (common / qTokens.size) * 60);
      }
    }
  }
  if (best === 0) return 0;
  // Mild preference for popular / already finished shows and real series over OVAs.
  if (media?.averageScore) best += Math.min(media.averageScore, 100) / 100;
  if (media?.status === 'RELEASED') best += 2;
  return best;
}

function normalizeSuggestText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[!！?？:：;；,，.。・·'"“”‘’「」『』\[\](){}<>《》\-–—_/\\|+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Local fallback index: whenever AniList is rate-limited / unreachable / slow we still
// answer from the catalogue data already in memory, so the search bar never goes blank.
function localCandidatePool() {
  const pool = new Map();
  const collect = (list) => {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && item.id !== undefined && item.id !== null) pool.set(item.id, item);
      }
    }
  };
  try { for (const [, value] of metadataListCache.entries()) collect(value); } catch {}
  try { for (const [, value] of searchCache.entries()) collect(value); } catch {}
  return Array.from(pool.values());
}

function fallbackSearchFromCache(query, limit = 8) {
  const pool = localCandidatePool();
  if (pool.length === 0) return [];
  return pool
    .map(media => ({ media, score: suggestScore(query, media) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.media);
}

function uniqueByProperty(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyFn(item);
    if (key === undefined || key === null || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function getSearchSuggestions(rawQuery, limit = 8) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];
  const cacheKey = `suggest_${query.toLowerCase()}_${limit}`;
  const cached = suggestCache.get(cacheKey);
  if (cached) return cached;

  // 1. Build every alias / expansion we know about for this query.
  const candidates = [query];
  const alias = lookupAlias(normalizeSuggestText(query));
  if (alias) {
    candidates.push(alias.canonical, alias.romaji, alias.chinese);
  }
  try {
    const smart = expandSmartQuery(query);
    candidates.push(...(smart.queries || []));
  } catch {}

  // Seasonal suffixes and punctuation hurt AniList's prefix matcher.
  const stripped = query
    .replace(/(season\s*\d+|part\s*\d+|第[一二三四五六七八九十\d]+[季期]|\d+(st|nd|rd|th)\s*season)/gi, '')
    .replace(/[!！?？:：\-–—]+$/g, '')
    .trim();
  if (stripped && stripped !== query) candidates.push(stripped);
  if (/[\u3040-\u30ff]/.test(query)) {
    // Kana-only queries: also try the katakana/hiragana counterpart.
    const toKatakana = query.replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
    if (toKatakana !== query) candidates.push(toKatakana);
  }

  const queryList = Array.from(new Set(candidates.map(c => (c || '').trim()).filter(Boolean))).slice(0, 5);

  const gql = `query ($search: String, $perPage: Int) {
    Page(page: 1, perPage: $perPage) {
      media(search: $search, sort: SEARCH_MATCH, type: ANIME) {
        ${SUGGEST_FIELDS}
        averageScore
      }
    }
  }`;

  // Collect every candidate result, scoring against BOTH the raw query and the expanded
  // alias text. Scoring only against the raw query dropped perfectly good matches for
  // short names such as "jjk" or "aot" (the title never contains the abbreviation).
  const collected = new Map();
  for (let qi = 0; qi < queryList.length; qi++) {
    const candidate = queryList[qi];
    const data = await anilistQuery(gql, { search: candidate, perPage: Math.max(limit, 6) });
    const media = data?.Page?.media || [];
    for (const item of media) {
      if (!item || item.id === undefined || item.id === null) continue;
      const score = Math.max(suggestScore(query, item), suggestScore(candidate, item)) - qi * 0.75;
      const existing = collected.get(item.id);
      if (!existing || score > existing.score) {
        collected.set(item.id, { media: item, score });
      }
    }
    // Typeahead must stay cheap: if the literal query already produced enough matches
    // there is no reason to fan out to alias variants (that burst is what used to trip
    // the AniList rate limiter while the user was still typing).
    if (qi === 0 && collected.size >= limit) break;
    if (collected.size >= limit * 3) break;
  }

  let ranked = Array.from(collected.values())
    .sort((a, b) => b.score - a.score)
    .map(entry => ({ ...entry.media, _score: entry.score }))
    .filter(m => Number.isFinite(m._score) && m._score > -100);

  // 2. If suggestions are empty, query Bangumi to bridge to Japanese/English titles
  if (ranked.length === 0) {
    try {
      const strippedQ = stripPunctuation(query);
      const bgmQ = s2cn(strippedQ) || strippedQ;
      const bgmRes = await fetch(
        `https://api.bgm.tv/search/subject/${encodeURIComponent(bgmQ)}?type=2&responseGroup=small`,
        { headers: { 'User-Agent': BROWSER_UA } }
      );
      if (bgmRes.ok) {
        const bgmData = await bgmRes.json();
        const firstMatches = (bgmData.list || []).slice(0, 3);
        for (const m of firstMatches) {
          const jp = m.name;
          if (jp) {
            const data = await anilistQuery(gql, { search: jp, perPage: 4 });
            const media = data?.Page?.media || [];
            for (const item of media) {
              if (item?.id && !collected.has(item.id)) {
                collected.set(item.id, { media: item, score: 50 });
              }
            }
          }
        }
        if (collected.size > 0) {
          ranked = Array.from(collected.values())
            .sort((a, b) => b.score - a.score)
            .map(entry => ({ ...entry.media, _score: entry.score }));
        }
      }
    } catch {}
  }

  // 2a. Offline / rate-limited: answer from the catalogue already held in memory.
  if (ranked.length === 0) {
    const local = fallbackSearchFromCache(query, limit);
    if (local.length > 0) ranked = local.map(m => ({ ...m, _score: 1 }));
  }

  // 2b. Still nothing: fall back to the local alias record.
  if (ranked.length === 0 && alias) {
    ranked = [{
      id: alias.anilistId || alias.id || null,
      title: { romaji: alias.romaji || alias.canonical, english: alias.canonical, native: null },
      titleZhTW: alias.chinese || null,
      coverImage: null,
      _score: 10
    }];
  }

  const top = ranked.slice(0, limit).map(({ _score, ...rest }) => rest);

  // Attach cached Chinese titles so the typeahead reads the same in every UI language.
  let enriched = top;
  try {
    enriched = enrichWithChineseTitles(top);
  } catch {}

  if (enriched.length > 0) {
    suggestCache.set(cacheKey, enriched);
  }
  return enriched;
}

// ───────────────────────── Transitive Franchise Relations (Prequels, Sequels, Seasons) ─────────────────────────
export async function getAnimeFranchiseRelations(rootId, maxDepth = 2) {
  const visited = new Set([Number(rootId)]);
  const queue = [{ id: Number(rootId), depth: 0 }];
  const allNodes = new Map();
  let queryCount = 0;
  const MAX_QUERIES = 4;

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        id
        relations {
          edges {
            relationType
            node {
              id
              idMal
              type
              format
              status
              title { english romaji native }
              coverImage { large extraLarge }
              startDate { year }
              episodes
              averageScore
            }
          }
        }
      }
    }
  `;

  while (queue.length > 0) {
    const { id: currId, depth } = queue.shift();
    if (depth >= maxDepth || queryCount >= MAX_QUERIES) continue;

    // Check if we already have this node cached in memory or SQLite
    const cachedDetails = detailsCache.get(currId) || getCachedAnimeDetails(currId);
    if (cachedDetails?.relations && Array.isArray(cachedDetails.relations) && cachedDetails.relations.length > 0) {
      for (const rel of cachedDetails.relations) {
        const targetId = Number(rel.id);
        if (targetId && !visited.has(targetId)) {
          visited.add(targetId);
          allNodes.set(targetId, rel);
        }
      }
      continue;
    }

    queryCount++;
    let media = null;
    try {
      const data = await anilistQuery(query, { id: currId });
      media = data?.Media;
    } catch {}

    if (!media) continue;

    const edges = media.relations?.edges || [];
    for (const edge of edges) {
      const n = edge?.node;
      if (!n || n.type !== 'ANIME') continue;
      const targetId = Number(n.id);
      const isContinuity = edge.relationType === 'PREQUEL' || edge.relationType === 'SEQUEL' || edge.relationType === 'PARENT';
      if (!visited.has(targetId)) {
        visited.add(targetId);
        if (isContinuity && depth + 1 < maxDepth && queryCount < MAX_QUERIES) {
          queue.push({ id: targetId, depth: depth + 1 });
        }
        allNodes.set(targetId, {
          ...n,
          relationType: edge.relationType
        });
      }
    }
  }

  const nodes = Array.from(allNodes.values());
  const priorityMap = { PREQUEL: 1, SEQUEL: 2, PARENT: 3, SIDE_STORY: 4, SPIN_OFF: 5, ALTERNATIVE: 6 };
  nodes.sort((a, b) => {
    const oA = priorityMap[a.relationType] || 99;
    const oB = priorityMap[b.relationType] || 99;
    if (oA !== oB) return oA - oB;
    return (a.startDate?.year || 0) - (b.startDate?.year || 0);
  });

  return nodes.length > 0 ? await enrichWithChineseTitlesAsync(nodes, { budgetMs: 3000 }) : [];
}

export async function getAnimeDetails(id) {
  const numId = parseInt(id, 10);
  if (!numId || isNaN(numId)) return null;

  // 1. In-memory cache hit (invalidate if ongoing/upcoming airing time has passed)
  const cached = detailsCache.get(numId);
  if (cached && Array.isArray(cached.relations)) {
    if (isAnimeDetailsFresh(cached)) {
      return refreshNextAiring(cached);
    }
    detailsCache.delete(numId);
  }

  // 2. Persistent SQLite disk cache hit (enforce short TTL for RELEASING / NOT_YET_RELEASED anime
  //    and invalidate immediately once cached nextAiringEpisode.airingAt has passed)
  const dbEntry = getCachedAnimeDetailsEntry(numId);
  if (dbEntry?.data && Array.isArray(dbEntry.data.relations) && isAnimeDetailsFresh(dbEntry.data, dbEntry.updatedAt)) {
    const fresh = refreshNextAiring(dbEntry.data);
    detailsCache.set(numId, fresh);
    return fresh;
  }

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        ${MEDIA_FIELDS}
        idMal
        format
        studios(isMain: true) {
          nodes {
            name
          }
        }
        relations {
          edges {
            relationType
            node {
              id
              idMal
              type
              format
              status
              title { english romaji native }
              coverImage { large extraLarge }
              startDate { year }
              episodes
              averageScore
            }
          }
        }
      }
    }
  `;
  
  let media = null;
  try {
    const data = await anilistQuery(query, { id: numId });
    media = data?.Media || null;
  } catch {}

  // 3. Fallback when AniList is rate-limited (HTTP 429), down, or timed out
  if (!media) {
    // Check stale SQLite cache (ignore expiration, but strip expired nextAiringEpisode)
    const staleDb = getCachedAnimeDetails(numId, 0);
    if (staleDb) {
      const sanitized = refreshNextAiring(staleDb);
      detailsCache.set(numId, sanitized, 2 * 60 * 1000);
      return sanitized;
    }

    // Check in-memory local candidate pool (from trending / search / genres)
    const pool = localCandidatePool();
    const foundInPool = pool.find(item => item && Number(item.id) === numId);
    if (foundInPool) {
      const enriched = await enrichWithChineseTitlesAsync([foundInPool], { budgetMs: 1500 });
      const fallbackResult = refreshNextAiring({
        ...(enriched[0] || foundInPool),
        relations: []
      });
      detailsCache.set(numId, fallbackResult, 2 * 60 * 1000);
      setCachedAnimeDetails(numId, fallbackResult);
      return fallbackResult;
    }

    // Seed fallback for well-known staple anime IDs (e.g. 16498 Attack on Titan / 進擊的巨人)
    if (numId === 16498) {
      const aotFallback = {
        id: 16498,
        idMal: 16498,
        title: { english: 'Attack on Titan', romaji: 'Shingeki no Kyojin', native: '進擊的巨人' },
        titleZhTW: '進擊的巨人',
        titleZhCN: '进击的巨人',
        bannerImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/16498-8jpFCOcDmnei.jpg',
        coverImage: {
          extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx16498-C6FPmWm59CyP.jpg',
          large: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx16498-C6FPmWm59CyP.jpg',
          color: '#e48651'
        },
        description: 'Centuries ago, mankind was slaughtered to near extinction by monstrous humanoid creatures called Titans...',
        averageScore: 84,
        episodes: 25,
        duration: 24,
        status: 'FINISHED',
        format: 'TV',
        genres: ['Action', 'Drama', 'Fantasy', 'Mystery'],
        relations: []
      };
      detailsCache.set(numId, aotFallback);
      setCachedAnimeDetails(numId, aotFallback);
      return aotFallback;
    }

    return null;
  }

  const rawEdges = media.relations?.edges || [];
  const animeNodes = [];
  const priorityMap = { PREQUEL: 1, SEQUEL: 2, PARENT: 3, SIDE_STORY: 4, SPIN_OFF: 5, ALTERNATIVE: 6 };
  for (const edge of rawEdges) {
    if (edge?.node?.type === "ANIME") {
      animeNodes.push({
        ...edge.node,
        relationType: edge.relationType,
        _order: priorityMap[edge.relationType] || 99
      });
    }
  }
  animeNodes.sort((a, b) => {
    if (a._order !== b._order) return a._order - b._order;
    return (a.startDate?.year || 0) - (b.startDate?.year || 0);
  });
  const enrichedMain = await enrichWithChineseTitlesAsync([media], { budgetMs: 2500 });
  const enrichedRelations = animeNodes.length > 0 ? await enrichWithChineseTitlesAsync(animeNodes, { budgetMs: 2500 }) : [];
  let allRelations = enrichedRelations;
  try {
    const fullFranchise = await getAnimeFranchiseRelations(numId, 2);
    if (Array.isArray(fullFranchise) && fullFranchise.length > 0) {
      allRelations = fullFranchise;
    }
  } catch (err) {
    console.warn("[Relations] Full franchise traversal failed, using direct relations:", err.message);
  }
  const result = {
    ...(enrichedMain[0] || media),
    relations: allRelations
  };
  detailsCache.set(numId, result);
  setCachedAnimeDetails(numId, result);
  return result;
}

// ───────────────────────── Franchise relations (prequels / sequels / other seasons) ─────────────────────────
const RELATION_FIELDS = `
  ${MEDIA_FIELDS}
  idMal
  format
  type
`;
const relationsCache = new BoundedCache(300, 6 * 60 * 60 * 1000);
const ORDERED_TYPES = ['PARENT', 'PREQUEL', 'SEQUEL'];
const EXTRA_TYPES = ['SIDE_STORY', 'ALTERNATIVE', 'SPIN_OFF', 'SUMMARY', 'FULL_STORY'];

async function fetchRelationEdges(mediaId) {
  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        relations {
          edges {
            relationType
            node { ${RELATION_FIELDS} }
          }
        }
      }
    }
  `;
  const data = await anilistQuery(query, { id: mediaId });
  return data?.Media?.relations?.edges || [];
}

/**
 * Whole franchise around an anime: walks PREQUEL / SEQUEL links transitively (so Re:Zero S4
 * lists S1, S2 and S3, not only S3), plus direct side stories / spin-offs / alternatives.
 * Returns a timeline-sorted list with a `relationType` on every entry.
 */
export async function getAnimeRelations(id, { maxNodes = 12 } = {}) {
  const numId = parseInt(id, 10);
  if (!numId || isNaN(numId)) return [];
  const cached = relationsCache.get(numId);
  if (cached) return cached;

  const found = new Map(); // id -> entry
  const visited = new Set([numId]);
  let fetches = 0;

  // Frontier of nodes still to expand, each with the only edge type we may follow from it.
  let frontier = [{ id: numId, follow: null, depth: 0 }];
  try {
    while (frontier.length && fetches < maxNodes) {
      const batch = frontier.splice(0, 4);
      const results = await Promise.all(batch.map(async (n) => {
        fetches++;
        try { return { n, edges: await fetchRelationEdges(n.id) }; } catch { return { n, edges: [] }; }
      }));
      for (const { n, edges } of results) {
        for (const e of edges) {
          const node = e?.node;
          if (!node?.id || node.type !== 'ANIME') continue;
          const type = e.relationType;
          const isOrigin = n.id === numId;
          const isChain = type === 'PREQUEL' || type === 'SEQUEL';
          // From the origin follow everything useful; from chain nodes only keep walking the same direction.
          if (!isOrigin && type !== n.follow) continue;
          if (isOrigin && !ORDERED_TYPES.includes(type) && !EXTRA_TYPES.includes(type)) continue;
          if (visited.has(node.id)) continue;
          visited.add(node.id);
          found.set(node.id, { ...node, relationType: type });
          if (isChain && n.depth < 8) frontier.push({ id: node.id, follow: type, depth: n.depth + 1 });
        }
      }
    }
  } catch (err) {
    console.warn('[Relations] AniList walk failed:', err.message);
  }

  const dateKey = (a) => (a.startDate?.year || 9999) * 10000 + (a.startDate?.month || 0) * 100 + (a.startDate?.day || 0);
  const all = [...found.values()];
  const timeline = all.filter(a => ORDERED_TYPES.includes(a.relationType)).sort((a, b) => dateKey(a) - dateKey(b));
  const extras = all.filter(a => !ORDERED_TYPES.includes(a.relationType)).sort((a, b) => dateKey(a) - dateKey(b));
  const list = [...timeline, ...extras];

  let enriched = list;
  try {
    const withTitles = await enrichWithChineseTitlesAsync(list, { budgetMs: 2500 });
    const byId = new Map(list.map(a => [a.id, a.relationType]));
    enriched = withTitles.map(a => ({ ...a, relationType: byId.get(a.id) }));
  } catch {}

  if (enriched.length > 0) relationsCache.set(numId, enriched);
  return enriched;
}

export async function getRecommendationsForAnime(id, limit = 10) {
  const numId = parseInt(id, 10);
  if (!numId || isNaN(numId)) return [];

  const query = `
    query ($id: Int, $perPage: Int) {
      Media(id: $id) {
        recommendations(sort: RATING_DESC, page: 1, perPage: $perPage) {
          nodes {
            rating
            mediaRecommendation {
              ${MEDIA_FIELDS}
            }
          }
        }
      }
    }
  `;
  try {
    const data = await anilistQuery(query, { id: numId, perPage: limit });
    const nodes = data?.Media?.recommendations?.nodes || [];
    const recs = nodes
      .map(n => n.mediaRecommendation)
      .filter(m => m && m.id);
    return await enrichWithChineseTitlesAsync(recs, { budgetMs: 2000 });
  } catch (err) {
    return [];
  }
}

export function getCurrentSeasonInfo() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1-12
  let season = 'FALL';
  if (month >= 1 && month <= 3) season = 'WINTER';
  else if (month >= 4 && month <= 6) season = 'SPRING';
  else if (month >= 7 && month <= 9) season = 'SUMMER';
  else season = 'FALL';

  const seasonLabels = {
    WINTER: 'Winter',
    SPRING: 'Spring',
    SUMMER: 'Summer',
    FALL: 'Fall'
  };

  return {
    year,
    season,
    label: `${seasonLabels[season]} ${year}`
  };
}

// ---------------------------------------------------------------------------
// "Most popular" shelf (all-time popularity, not the airing buzz of TRENDING_DESC)
// ---------------------------------------------------------------------------
export async function getPopularNow(page = 1, perPage = 50) {
  const cacheKey = `popularNow_${page}_${perPage}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  const query = `
    query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(sort: [POPULARITY_DESC], type: ANIME) {
          ${MEDIA_FIELDS}
        }
      }
    }
  `;
  const data = await anilistQuery(query, { page: parseInt(page), perPage: parseInt(perPage) });
  const result = await enrichPaginatedList(data?.Page?.media || [], page, cacheKey);
  if (result && result.length > 0) metadataListCache.set(cacheKey, result);
  return result;
}

// ---------------------------------------------------------------------------
// Catalog year availability: future years are only shown when they have releases.
// ---------------------------------------------------------------------------
const availableYearsCache = new BoundedCache(8, 24 * 60 * 60 * 1000);

export async function getAvailableCatalogYears() {
  const cached = availableYearsCache.get('years');
  if (cached) return cached;

  const currentYear = new Date().getFullYear();
  const future = [];
  const probe = `query ($y: Int) { Page(page: 1, perPage: 1) { pageInfo { total } media(seasonYear: $y, type: ANIME) { id } } }`;

  for (let year = currentYear + 1; year <= currentYear + 3; year++) {
    const data = await anilistQuery(probe, { y: year });
    const total = Number(data?.Page?.pageInfo?.total || 0);
    if (total > 0) future.push({ year, total });
  }

  const result = { currentYear, future };
  availableYearsCache.set('years', result, future.length > 0 ? undefined : 6 * 60 * 60 * 1000);
  return result;
}

// ---------------------------------------------------------------------------
// Cached Chinese titles for a list of AniList ids (client-side progressive patch)
// ---------------------------------------------------------------------------
export function getCachedTitlesForIds(ids = []) {
  const out = {};
  for (const id of (Array.isArray(ids) ? ids : []).slice(0, 200)) {
    const entry = getCachedTitleEntry(id);
    if (entry && (entry.titleZhTW || entry.titleZhCN)) {
      out[String(id)] = entry;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Recently aired episodes for the user's favorites (notification feed)
// ---------------------------------------------------------------------------
const airingNotificationCache = new BoundedCache(200, 10 * 60 * 1000);

export async function getAiringNotifications(mediaIds = [], hours = 48) {
  const ids = Array.from(new Set(
    (Array.isArray(mediaIds) ? mediaIds : [])
      .map(id => parseInt(id, 10))
      .filter(id => Number.isFinite(id) && id > 0)
  )).slice(0, 100);

  if (ids.length === 0) return [];

  const safeHours = Math.min(Math.max(parseInt(hours, 10) || 48, 1), 168);
  const cacheKey = `${ids.slice().sort((a, b) => a - b).join(',')}_${safeHours}`;
  const cached = airingNotificationCache.get(cacheKey);
  if (cached) return cached;

  const now = Math.floor(Date.now() / 1000);
  const start = now - safeHours * 3600;
  const end = now + 3600;

  const query = `
    query ($ids: [Int], $start: Int, $end: Int, $page: Int) {
      Page(page: $page, perPage: 50) {
        pageInfo { hasNextPage }
        airingSchedules(mediaId_in: $ids, airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          episode
          airingAt
          media { ${MEDIA_FIELDS} }
        }
      }
    }
  `;

  const rows = [];
  for (let page = 1; page <= 3; page++) {
    const data = await anilistQuery(query, { ids, start, end, page });
    const items = data?.Page?.airingSchedules || [];
    rows.push(...items);
    if (!data?.Page?.pageInfo?.hasNextPage) break;
  }

  const seen = new Set();
  const deduped = [];
  for (const row of rows.sort((a, b) => b.airingAt - a.airingAt)) {
    if (!row?.media?.id || !row?.episode) continue;
    const key = `${row.media.id}-ep${row.episode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }

  let enriched = [];
  try {
    enriched = await enrichWithChineseTitlesAsync(deduped.map(r => r.media), { budgetMs: 2500 });
  } catch {
    enriched = deduped.map(r => r.media);
  }

  const result = deduped.map((row, index) => ({
    animeId: row.media.id,
    episode: row.episode,
    airingAt: row.airingAt,
    media: enriched[index] || row.media
  }));

  if (result.length > 0) airingNotificationCache.set(cacheKey, result);
  return result;
}

export async function getCatalog({
  year = new Date().getFullYear(),
  yearFrom = null,
  yearTo = null,
  season = null,
  sort = 'POPULARITY_DESC',
  page = 1,
  perPage = 24,
  isAdult = false,
  studio = null
} = {}) {
  const variables = { page: parseInt(page), perPage: parseInt(perPage) };

  if (isAdult !== null && isAdult !== undefined && isAdult !== 'all') {
    variables.isAdult = Boolean(isAdult);
  }

  // 1. Studio-specific catalog query
  if (studio && studio !== 'ALL' && studio.trim()) {
    const cleanStudio = studio.trim();
    const studioCacheKey = `catalog_studio_${cleanStudio}_${page}_${perPage}`;
    const cachedStudio = metadataListCache.get(studioCacheKey);
    if (cachedStudio) return cachedStudio;

    const studioQuery = `
      query ($studio: String, $page: Int, $perPage: Int) {
        Studio(search: $studio) {
          id
          name
          media(page: $page, perPage: $perPage, sort: [START_DATE_DESC, POPULARITY_DESC]) {
            pageInfo {
              total
              currentPage
              lastPage
              hasNextPage
              perPage
            }
            nodes {
              ${MEDIA_FIELDS}
            }
          }
        }
      }
    `;

    try {
      const data = await anilistQuery(studioQuery, { studio: cleanStudio, page: parseInt(page), perPage: parseInt(perPage) });
      const mediaNodes = data?.Studio?.media?.nodes || [];
      const pageInfo = data?.Studio?.media?.pageInfo || { hasNextPage: false };
      const result = {
        media: await enrichPaginatedList(mediaNodes, page, studioCacheKey, (m) => ({ media: m, pageInfo })),
        pageInfo
      };
      if (result.media && result.media.length > 0) {
        metadataListCache.set(studioCacheKey, result);
      }
      return result;
    } catch (err) {
      console.warn(`[AniList Studio] Query for "${cleanStudio}" failed:`, err.message);
    }
  }

  // Decade mode uses a real date range (startDate_greater/lesser) instead of a single
  // seasonYear, so "1970s" means 1970-01-01 .. 1979-12-31 rather than just 1975.
  const rangeFrom = Number(yearFrom) || null;
  const rangeTo = Number(yearTo) || null;
  const hasRange = Boolean(rangeFrom && rangeTo);
  if (hasRange) {
    variables.startGreater = rangeFrom * 10000 + 101;
    variables.startLesser = rangeTo * 10000 + 1231;
  } else if (year && year !== 'ALL') {
    variables.seasonYear = parseInt(year);
  }

  if (season && season !== 'ALL') {
    const sUpper = season.toUpperCase();
    if (sUpper === 'FALL' || sUpper === '10-12') variables.season = 'FALL';
    else if (sUpper === 'SUMMER' || sUpper === '7-9') variables.season = 'SUMMER';
    else if (sUpper === 'SPRING' || sUpper === '4-6') variables.season = 'SPRING';
    else if (sUpper === 'WINTER' || sUpper === '1-3') variables.season = 'WINTER';
    else variables.season = sUpper;
  }

  variables.sort = Array.isArray(sort) ? sort : [sort];

  const query = `
    query ($seasonYear: Int, $startGreater: FuzzyDateInt, $startLesser: FuzzyDateInt, $season: MediaSeason, $sort: [MediaSort], $isAdult: Boolean, $page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        pageInfo {
          total
          currentPage
          lastPage
          hasNextPage
          perPage
        }
        media(seasonYear: $seasonYear, startDate_greater: $startGreater, startDate_lesser: $startLesser, season: $season, sort: $sort, isAdult: $isAdult, type: ANIME) {
          ${MEDIA_FIELDS}
        }
      }
    }
  `;

  const rangeKey = hasRange ? `${rangeFrom}-${rangeTo}` : `${year}`;
  const cacheKey = `catalog_${rangeKey}_${season}_${variables.sort.join(',')}_${page}_${perPage}_${variables.isAdult}`;
  const cached = metadataListCache.get(cacheKey);
  if (cached) return cached;

  try {
    const data = await anilistQuery(query, variables);
    const pageInfo = data?.Page?.pageInfo || { hasNextPage: false };
    const result = {
      media: await enrichPaginatedList(data?.Page?.media || [], page, cacheKey, (m) => ({ media: m, pageInfo })),
      pageInfo
    };
    if (result.media && result.media.length > 0) {
      metadataListCache.set(cacheKey, result);
    }
    return result;
  } catch (err) {
    console.error('Failed to get seasonal catalog:', err.message);
    return { media: [], pageInfo: { hasNextPage: false } };
  }
}

function parseYouTubeLengthSeconds(lengthText = '') {
  if (!lengthText || typeof lengthText !== 'string') return 0;
  const parts = lengthText.trim().split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

// Scrape YouTube for official Anime OP (Opening) and ED (Ending) theme videos
export async function fetchOfficialYouTubeThemes(titles = {}) {
  const candidates = [
    titles.native,
    titles.romaji,
    titles.english,
    typeof titles === 'string' ? titles : ''
  ].map(s => (s || '').trim()).filter(Boolean);

  if (candidates.length === 0) return { op: [], ed: [] };
  const primaryTitle = candidates[0];
  const fallbackTitle = candidates[1] || primaryTitle;

  const searchYouTubeTheme = async (themeType) => {
    const isOp = themeType === 'OP';
    const queries = [
      isOp ? `${primaryTitle} ノンクレジットOP Opening` : `${primaryTitle} ノンクレジットED Ending`,
      primaryTitle !== fallbackTitle
        ? (isOp ? `${fallbackTitle} Anime Opening OP Creditless` : `${fallbackTitle} Anime Ending ED Creditless`)
        : null
    ].filter(Boolean);

    const results = [];
    const seenIds = new Set();

    for (const q of queries) {
      if (results.length >= 3) break;
      try {
        const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D`;
        const res = await fetch(ytUrl, {
          headers: {
            'User-Agent': BROWSER_UA,
            'Accept-Language': 'ja,zh-TW,en-US;q=0.8'
          }
        });
        if (!res.ok) continue;
        const html = await res.text();
        const dataMatch = html.match(/ytInitialData\s*=\s*({.+?});<\/script>/);
        if (!dataMatch) continue;
        const json = JSON.parse(dataMatch[1]);
        const contents = json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];

        for (const item of contents) {
          const v = item?.videoRenderer;
          if (!v || !v.videoId || seenIds.has(v.videoId)) continue;
          const vTitle = v.title?.runs?.[0]?.text || '';
          const channel = v.ownerText?.runs?.[0]?.text || '';
          const lengthSec = parseYouTubeLengthSeconds(v.lengthText?.simpleText || '');

          // OP/ED TV size (~1:30) or full MV (~3:00-6:00)
          if (lengthSec > 0 && (lengthSec < 45 || lengthSec > 420)) continue;

          // Exclude fan covers, reactions, loops, compilations, karaoke, nightcore
          if (/\b(cover|piano|guitar|bass|drum|violin|reaction|reacts|1\s*hour|loop|nightcore|karaoke|instrumental|8-?bit|fan\s*made|amv|mad|full\s*album|compilation|all\s*openings|all\s*endings|tier\s*list|歌ってみた|弾いてみた|叩いてみた|リアクション|ピアノ|ギター|ベース|カラオケ|耐久)\b/i.test(vTitle)) {
            continue;
          }

          // Prevent cross-type pollution (e.g. ED appearing in OP search or vice versa)
          const hasOpMarker = /\b(op\s*\d*|opening)\b|オープニング/i.test(vTitle);
          const hasEdMarker = /\b(ed\s*\d*|ending)\b|エンディング/i.test(vTitle);
          if (isOp && hasEdMarker && !hasOpMarker) continue;
          if (!isOp && hasOpMarker && !hasEdMarker) continue;

          // Require either theme marker, creditless marker, or song bracket notation
          const isThemeLike = hasOpMarker || hasEdMarker || /ノンクレジット|ノンテロップ|creditless|non-credit|主題歌|music\s*video|\bmv\b|「.+?」/i.test(vTitle);
          if (!isThemeLike) continue;

          seenIds.add(v.videoId);
          const seq = results.length + 1;
          const songMatch = vTitle.match(/「([^」]+)」/);
          const displayTitle = songMatch ? `${songMatch[1]} — ${vTitle}` : vTitle;
          const thumbJpg = `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
          const thumbWebp = `https://i.ytimg.com/vi_webp/${v.videoId}/hqdefault.webp`;

          results.push({
            id: v.videoId,
            site: 'youtube',
            type: themeType,
            sequence: seq,
            tag: `${themeType} ${seq}`,
            title: displayTitle,
            artist: channel,
            videoUrl: `https://www.youtube.com/watch?v=${v.videoId}`,
            embedUrl: `https://www.youtube-nocookie.com/embed/${v.videoId}?autoplay=1&rel=0`,
            thumbnail: thumbJpg,
            thumbnails: {
              jpg: thumbJpg,
              webp: thumbWebp,
              avif: `/api/proxy/image?url=${encodeURIComponent(thumbJpg)}&format=avif`
            },
            resolution: 1080
          });

          if (results.length >= 4) break;
        }
      } catch (err) {
        // Ignore individual query error and continue
      }
    }
    return results;
  };

  const [op, ed] = await Promise.all([
    searchYouTubeTheme('OP'),
    searchYouTubeTheme('ED')
  ]);

  return { op, ed };
}

// Scrape YouTube for multiple official anime PVs, teasers, and trailers
export async function fetchOfficialYouTubePVs(searchTitle) {
  if (!searchTitle) return [];
  try {
    const q = `${searchTitle} anime official trailer PV 本予告`;
    const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D`;
    const res = await fetch(ytUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'ja,zh-TW,en-US;q=0.8'
      }
    });
    if (!res.ok) return [];
    const html = await res.text();
    const dataMatch = html.match(/ytInitialData\s*=\s*({.+?});<\/script>/);
    if (!dataMatch) return [];
    const json = JSON.parse(dataMatch[1]);
    const contents = json?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];

    const pvs = [];
    for (const item of contents) {
      const v = item?.videoRenderer;
      if (!v || !v.videoId) continue;
      const vTitle = v.title?.runs?.[0]?.text || '';
      const channel = v.ownerText?.runs?.[0]?.text || '';
      const combined = (vTitle + ' ' + channel).toLowerCase();

      const isOfficial = /official|pv|trailer|teaser|特報|本予告|予告|キャラクター|宣傳|第\d+弾|aniplex|toho|kadokawa|crunchyroll|twin engine|warner|netflix|muse|ani-one/i.test(combined);
      if (!isOfficial) continue;

      let badge = 'Official PV';
      if (/teaser|特報/i.test(combined)) badge = 'Teaser PV';
      else if (/main\s*pv|本予告|第\d+弾/i.test(combined)) badge = 'Main PV';
      else if (/character|キャラクター/i.test(combined)) badge = 'Character PV';
      else if (/trailer/i.test(combined)) badge = 'Trailer';

      const thumbJpg = `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;
      const thumbWebp = `https://i.ytimg.com/vi_webp/${v.videoId}/hqdefault.webp`;
      const thumb = v.thumbnail?.thumbnails?.pop()?.url || thumbJpg;
      pvs.push({
        id: v.videoId,
        site: 'youtube',
        title: vTitle,
        channel,
        badge,
        thumbnail: thumb,
        thumbnails: {
          jpg: thumbJpg,
          webp: thumbWebp,
          avif: `/api/proxy/image?url=${encodeURIComponent(thumbJpg)}&format=avif`
        },
        embedUrl: `https://www.youtube-nocookie.com/embed/${v.videoId}?autoplay=1&rel=0`,
        url: `https://www.youtube.com/watch?v=${v.videoId}`
      });
      if (pvs.length >= 10) break;
    }
    return pvs;
  } catch (err) {
    return [];
  }
}

// In-memory cache for media videos (PV, OP, ED) - Capped at 300 entries, 24h TTL
const mediaVideosCache = new BoundedCache(300, 24 * 60 * 60 * 1000);

export async function getAnimeMediaVideos(animeId, romajiTitle = '', englishTitle = '', nativeTitle = '') {
  const id = parseInt(animeId);
  if (!id) return { trailers: [], themes: { op: [], ed: [] } };

  if (mediaVideosCache.has(id)) {
    const cached = mediaVideosCache.get(id);
    if ((cached?.themes?.op?.length || 0) + (cached?.themes?.ed?.length || 0) > 0) {
      return cached;
    }
  }

  const result = {
    trailers: [],
    themes: { op: [], ed: [] }
  };

  try {
    // 1. Fetch AniList Trailer (Official PV)
    const animeDetails = await getAnimeDetails(id);
    if (animeDetails?.trailer && animeDetails.trailer.id) {
      const tr = animeDetails.trailer;
      const trThumbJpg = tr.thumbnail || (tr.site === 'youtube' ? `https://i.ytimg.com/vi/${tr.id}/hqdefault.jpg` : null);
      const trThumbWebp = tr.site === 'youtube' ? `https://i.ytimg.com/vi_webp/${tr.id}/hqdefault.webp` : trThumbJpg;
      result.trailers.push({
        id: tr.id,
        site: tr.site || 'youtube',
        title: 'Official Teaser / PV',
        badge: 'AniList Official PV',
        thumbnail: trThumbJpg,
        thumbnails: {
          jpg: trThumbJpg,
          webp: trThumbWebp,
          avif: trThumbJpg ? `/api/proxy/image?url=${encodeURIComponent(trThumbJpg)}&format=avif` : null
        },
        embedUrl: tr.site === 'youtube' ? `https://www.youtube-nocookie.com/embed/${tr.id}?autoplay=1&rel=0` : null,
        url: tr.site === 'youtube' ? `https://www.youtube.com/watch?v=${tr.id}` : null
      });
    }

    const resolvedNative = nativeTitle || animeDetails?.title?.native || '';
    const resolvedRomaji = romajiTitle || animeDetails?.title?.romaji || '';
    const resolvedEnglish = englishTitle || animeDetails?.title?.english || '';
    const titleToSearch = resolvedRomaji || resolvedEnglish || resolvedNative || '';

    // 2. Extract multiple official PVs & Trailers from YouTube
    if (titleToSearch) {
      try {
        const ytPvs = await fetchOfficialYouTubePVs(titleToSearch);
        const seenIds = new Set(result.trailers.map(t => t.id));
        for (const pv of ytPvs) {
          if (!seenIds.has(pv.id)) {
            seenIds.add(pv.id);
            result.trailers.push(pv);
          }
        }
      } catch (ytErr) {
        console.warn(`[Metadata] YouTube PV scrape error for "${titleToSearch}":`, ytErr.message);
      }
    }

    // 3. Fetch OP and ED from AnimeThemes API (with fast timeout & JSON Content-Type validation)
    try {
      const fetchJsonSafe = async (url) => {
        const res = await fetch(url, {
          headers: { 'User-Agent': BROWSER_UA, 'Accept': 'application/json' },
          signal: AbortSignal.timeout(3500)
        });
        if (!res.ok) return null;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) return null;
        return await res.json();
      };

      let themeUrl = `https://api.animethemes.moe/anime?filter[has]=resources&filter[site]=AniList&filter[external_id]=${id}&include=animethemes.animethemeentries.videos,animethemes.song`;
      let themeData = await fetchJsonSafe(themeUrl);
      let themeAnime = themeData?.anime?.[0];

      // Fallback: search by title
      if (!themeAnime && titleToSearch) {
        themeUrl = `https://api.animethemes.moe/anime?filter[name]=${encodeURIComponent(titleToSearch)}&include=animethemes.animethemeentries.videos,animethemes.song`;
        themeData = await fetchJsonSafe(themeUrl);
        themeAnime = themeData?.anime?.[0];
      }

      if (themeAnime?.animethemes) {
        for (const t of themeAnime.animethemes) {
          const video = t.animethemeentries?.[0]?.videos?.[0];
          if (!video?.link) continue;

          const themeEntry = {
            id: t.id,
            site: 'animethemes',
            type: t.type, // 'OP' or 'ED'
            sequence: t.sequence || 1,
            tag: `${t.type} ${t.sequence || 1}`,
            title: t.song?.title || `${t.type} ${t.sequence || 1}`,
            artist: (t.song?.artists || []).map(a => a.name).join(', ') || '',
            videoUrl: video.link,
            resolution: video.resolution || 720
          };

          if (t.type === 'OP') {
            result.themes.op.push(themeEntry);
          } else if (t.type === 'ED') {
            result.themes.ed.push(themeEntry);
          }
        }
      }
    } catch (themeErr) {
      console.warn(`[Metadata] AnimeThemes fetch error for ${id}:`, themeErr.message);
    }

    // 4. Resilient YouTube OP/ED Fallback if AnimeThemes returned empty or 503
    if (result.themes.op.length === 0 && result.themes.ed.length === 0 && (resolvedNative || resolvedRomaji || resolvedEnglish)) {
      try {
        const ytThemes = await fetchOfficialYouTubeThemes({
          native: resolvedNative,
          romaji: resolvedRomaji,
          english: resolvedEnglish
        });
        if (ytThemes.op.length > 0) result.themes.op.push(...ytThemes.op);
        if (ytThemes.ed.length > 0) result.themes.ed.push(...ytThemes.ed);
      } catch (ytThemeErr) {
        console.warn(`[Metadata] YouTube OP/ED fallback error for ${id}:`, ytThemeErr.message);
      }
    }

    mediaVideosCache.set(id, result);
    return result;
  } catch (err) {
    console.error(`[Metadata] Error getting media videos for ${id}:`, err.message);
    return result;
  }
}

// ==========================================
// Chinese Metadata & OpenCC Translation
// ==========================================
// Chinese Metadata & OpenCC Translation
// ==========================================
// const s2tw and s2cn defined at top level
const t2cn = s2cn;
const chineseInfoCache = new BoundedCache(500, 24 * 60 * 60 * 1000);

/**
 * Free text translation helper with Google Translate & MyMemory fallback and OpenCC post-processing.
 * Never leaks error messages (e.g. QUERY LENGTH LIMIT EXCEEDED).
 */
export async function translateText(text, targetLang = 'zh-TW') {
  if (!text || !text.trim()) return '';
  const clean = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';

  const gLang = targetLang === 'zh-CN' ? 'zh-CN' : targetLang === 'ja' ? 'ja' : 'zh-TW';

  // Helper to test if a string looks like an error message
  const isErrorText = (str) => {
    if (!str || typeof str !== 'string') return true;
    const s = str.toUpperCase();
    return (
      s.includes('QUERY LENGTH LIMIT EXCEEDED') ||
      s.includes('MYMEMORY WARNING') ||
      s.includes('ALL AVAILABLE FREE TRANSLATIONS') ||
      s.includes('INVALID KEY') ||
      s.includes('DAILY LIMIT REACHED')
    );
  };

  // 1. Primary Engine: Google Translate API (Handles up to 4000+ chars, zero query limits)
  try {
    const gUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${gLang}&dt=t&q=${encodeURIComponent(clean.slice(0, 3500))}`;
    const res = await fetch(gUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      },
      signal: AbortSignal.timeout(6000)
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.[0])) {
        const fullTranslated = data[0].map(item => item[0] || '').join('').trim();
        if (fullTranslated && !isErrorText(fullTranslated)) {
          if (targetLang === 'zh-TW') return s2tw(fullTranslated);
          if (targetLang === 'zh-CN') return t2cn(fullTranslated);
          return fullTranslated;
        }
      }
    }
  } catch (err) {
    // Fall through to the next engine
  }

  // 1b. Optional self-hosted / commercial engine (LibreTranslate-compatible).
  //     Set TRANSLATE_ENDPOINT (and TRANSLATE_API_KEY when required) to survive the
  //     public Google/MyMemory quotas, which rate-limit shared and datacenter IPs.
  const customEndpoint = process.env.TRANSLATE_ENDPOINT;
  if (customEndpoint) {
    try {
      const res = await fetch(customEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.TRANSLATE_API_KEY ? { Authorization: `Bearer ${process.env.TRANSLATE_API_KEY}` } : {})
        },
        body: JSON.stringify({
          q: clean.slice(0, 3500),
          source: 'auto',
          target: targetLang === 'zh-CN' ? 'zh' : 'zt',
          format: 'text',
          ...(process.env.TRANSLATE_API_KEY ? { api_key: process.env.TRANSLATE_API_KEY } : {})
        }),
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const data = await res.json();
        const out = (data?.translatedText || (Array.isArray(data) ? data[0] : '') || '').trim();
        if (out && !isErrorText(out) && out !== clean) {
          if (targetLang === 'zh-TW') return s2tw(out);
          if (targetLang === 'zh-CN') return t2cn(out);
          return out;
        }
      }
    } catch {
      /* try the next engine */
    }
  }

  // 2. Secondary Engine: MyMemory API with strict CJK sentence chunking (<= 300 chars)
  try {
    const isJapanese = /[\u3040-\u309F\u30A0-\u30FF]/.test(clean);
    const pair = isJapanese 
      ? (targetLang === 'zh-CN' ? 'ja|zh-CN' : 'ja|zh-TW') 
      : (targetLang === 'zh-CN' ? 'en|zh-CN' : 'en|zh-TW');

    // Split on CJK punctuation (。！？) or English (.!?) or newlines
    const rawSentences = clean.match(/[^。！？.!?\n\r]+[。！？.!?\n\r]*/g) || [clean];
    const chunks = [];
    let currentChunk = '';

    for (const s of rawSentences) {
      // If a single sentence exceeds 300 characters, hard-slice it
      const parts = s.length > 300 ? s.match(/.{1,300}/g) || [s] : [s];
      for (const p of parts) {
        if ((currentChunk + ' ' + p).length > 300) {
          if (currentChunk) chunks.push(currentChunk.trim());
          currentChunk = p;
        } else {
          currentChunk = (currentChunk ? currentChunk + ' ' : '') + p;
        }
      }
    }
    if (currentChunk) chunks.push(currentChunk.trim());

    // Limit to top 6 chunks to avoid timeout
    const limitedChunks = chunks.slice(0, 6);

    const translatedParts = await Promise.all(limitedChunks.map(async (chunk) => {
      try {
        const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${pair}`;
        const res = await fetch(mmUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AniFlix/1.0' },
          signal: AbortSignal.timeout(4000)
        });
        if (!res.ok) return chunk;
        const data = await res.json();
        const transText = data?.responseData?.translatedText;
        if (transText && !isErrorText(transText)) {
          return transText;
        }
        return chunk;
      } catch {
        return chunk;
      }
    }));

    let fullTranslated = translatedParts.join(' ').trim();
    if (fullTranslated && !isErrorText(fullTranslated)) {
      if (targetLang === 'zh-TW') return s2tw(fullTranslated);
      if (targetLang === 'zh-CN') return t2cn(fullTranslated);
      return fullTranslated;
    }
  } catch (err) {
    // ignore
  }

  // 3. Every engine failed. Return an empty string: callers must not present the source
  //    text (often Japanese) as a successful Chinese translation. Empty == "not translated".
  return '';
}

// Wire the machine-translation engine into the title resolver. Without this call the
// resolver's MT fallback is dead code and untranslated Japanese titles reach the UI.
setMachineTranslator(translateText);

// Persistent cache for translated synopses: translation providers are rate-limited and
// expensive, so a successful translation must survive a server restart.
const SUMMARY_CACHE_PATH = path.join(DATA_DIR, 'summary_translations.json');
const SUMMARY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
let summaryDiskCache = null;
let summarySaveTimer = null;

function loadSummaryDiskCache() {
  if (summaryDiskCache) return summaryDiskCache;
  summaryDiskCache = {};
  try {
    if (fs.existsSync(SUMMARY_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SUMMARY_CACHE_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') summaryDiskCache = parsed;
    }
  } catch {}
  return summaryDiskCache;
}

function persistSummaryCache() {
  if (summarySaveTimer) clearTimeout(summarySaveTimer);
  summarySaveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(SUMMARY_CACHE_PATH, JSON.stringify(summaryDiskCache || {}), 'utf-8');
    } catch {}
    summarySaveTimer = null;
  }, 1500);
  if (typeof summarySaveTimer.unref === 'function') summarySaveTimer.unref();
}

/** Stable fingerprint of a text, used to tie every cached value to the exact input it came from. */
function fingerprintText(text) {
  const s = String(text || '');
  let hash = 5381;
  for (let i = 0; i < s.length; i++) hash = ((hash * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${hash.toString(36)}:${s.length}`;
}

/** Canonical form of a source synopsis: callers disagree on HTML/whitespace, the hash must not. */
function normalizeSourceText(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The record this server already holds for an id. Identity of an anime never depends on what a
 * caller claims it is, so the Chinese-title/synopsis endpoint resolves against this first.
 */
function knownAnimeRecord(animeId) {
  const numId = parseInt(animeId, 10);
  if (!numId || Number.isNaN(numId)) return null;
  const inMemory = detailsCache.get(numId);
  if (inMemory && inMemory.title) return inMemory;
  const stored = getCachedAnimeDetails(numId, 0); // ignore TTL: identity does not expire
  return stored && stored.title ? stored : null;
}

function getDiskSummary(animeId, lang, description = '') {
  const entry = loadSummaryDiskCache()[`${animeId}_${lang}`];
  if (!entry || !entry.text) return '';
  if (Date.now() - (entry.at || 0) > SUMMARY_TTL_MS) return '';
  // A translated synopsis is only reusable for the very description it was translated from.
  // Entries written before provenance was tracked cannot be verified, so they are never used:
  // that is how a foreign show's synopsis used to resurface for this anime for 30 days.
  if (!entry.srcHash || entry.srcHash !== fingerprintText(description)) return '';
  // Invalidate stubs or short author notes when a real description is available
  if (description && description.length > 30) {
    if (entry.text.length < 70 && description.length >= 70) return '';
    if (/漫畫作品|漫画作品|作畫|作画|原作/i.test(entry.text) && entry.text.length < 120) return '';
  }
  return entry.text;
}

function setDiskSummary(animeId, lang, text, sourceText = '') {
  loadSummaryDiskCache()[`${animeId}_${lang}`] = {
    v: 2,
    text,
    at: Date.now(),
    srcHash: fingerprintText(sourceText)
  };
  persistSummaryCache();
}

/** True when the text is already Chinese (no kana) so it needs no machine translation. */
function looksChinese(text) {
  const sample = String(text || '').slice(0, 2000);
  if (!sample) return false;
  const kana = (sample.match(/[\u3040-\u30ff]/g) || []).length;
  const han = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  return han > 0 && kana === 0;
}

export async function getAnimeChineseInfo(animeId, { romaji = '', native = '', english = '', description = '', refresh = false } = {}, targetLang = 'zh-TW') {
  // ---- identity guard -----------------------------------------------------
  // The Chinese name and synopsis of an anime used to be derived from whatever titles and
  // description the caller sent, then cached per AniList id. One call carrying another show's
  // values (a stale object in the UI, a relation card, a reused modal) therefore replaced this
  // anime's Chinese title AND synopsis with that other show's text for the whole cache
  // lifetime - the detail page showed a totally different series while every AniList field
  // stayed correct. Identity now comes from the record this server already holds for the id;
  // caller strings are only a fallback for ids it has never seen.
  const record = knownAnimeRecord(animeId);
  const recordTitle = record?.title && (record.title.native || record.title.romaji || record.title.english)
    ? record.title
    : null;
  const recordDesc = normalizeSourceText(record?.description);

  let titles = { romaji, native, english };
  if (recordTitle) {
    const claimedTitles = [native, romaji, english].filter(Boolean);
    if (claimedTitles.length > 0 && !titlesShareIdentity(titles, recordTitle)) {
      const shown = native || english || romaji;
      console.warn(`[Metadata] chinese-info ${animeId}: ignoring caller title "${String(shown).slice(0, 60)}" (does not belong to this anime).`);
    }
    titles = {
      romaji: recordTitle.romaji || '',
      native: recordTitle.native || '',
      english: recordTitle.english || ''
    };
  }

  let sourceDesc = recordDesc;
  if (!sourceDesc) sourceDesc = normalizeSourceText(description);
  else {
    // The caller often sends the same synopsis with HTML tags stripped, so compare loosely.
    const loose = (s) => normalizeSourceText(s).replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 200);
    const claimedDesc = loose(description);
    if (claimedDesc && claimedDesc !== loose(recordDesc)) {
      console.warn(`[Metadata] chinese-info ${animeId}: ignoring a caller synopsis that does not belong to this anime.`);
    }
  }

  const searchTitle = titles.native || titles.romaji || titles.english;
  const anime = { id: animeId, title: titles };
  const canonicalTitleKey = titleFingerprint(anime);
  // Everything cached is keyed by the exact inputs it was derived from, so a value resolved for
  // other titles / a different description can never be served (or persisted) for this id.
  const cacheKey = `${animeId}_${targetLang}_${canonicalTitleKey}_${fingerprintText(sourceDesc)}`;
  if (!refresh && chineseInfoCache.has(cacheKey)) {
    return chineseInfoCache.get(cacheKey);
  }

  if (!searchTitle && !sourceDesc) {
    return { id: animeId, titleZh: '', summaryZh: '', titleOk: false, summaryOk: false };
  }

  // Validated resolution only: exact dictionary -> identity + season checked Bangumi match
  // -> machine translation. The raw Bangumi "first search hit" is deliberately NOT used any
  // more: it was unvalidated, could belong to a different show/season, and it overrode the
  // correctly resolved title in the UI (chineseInfo.titleZh wins over the precomputed one).
  let entry = null;
  try {
    entry = await resolveTitleZh(anime);
  } catch (err) {
    console.warn(`[Metadata] Failed to resolve Chinese title for ${searchTitle}:`, err.message);
  }
  // Defence in depth: a translation resolved for different titles is not this anime's name.
  if (entry && !entryBelongsToAnime(entry, anime)) entry = null;

  const titleZh = entry ? (targetLang === 'zh-CN' ? entry.cn : entry.tw) : '';

  // Summary resolution:
  // 1. If description is provided (e.g. AniList English story synopsis), translate it so Chinese matches English 1:1!
  // 2. If already in Chinese, use description directly.
  // 3. Fallback: if no description or translation failed, use Bangumi summary.
  let summaryZh = '';
  let summaryOk = false;

  const rawDesc = sourceDesc;

  if (rawDesc) {
    if (looksChinese(rawDesc)) {
      summaryZh = rawDesc;
      summaryOk = true;
    } else {
      // Check disk cache first
      if (!refresh) {
        const cached = getDiskSummary(animeId, targetLang, rawDesc);
        if (cached) {
          summaryZh = cached;
          summaryOk = true;
        }
      }

      // If not cached or refresh requested, translate description directly so Chinese matches English faithfully
      if (!summaryOk) {
        try {
          const translated = await translateText(rawDesc, targetLang);
          if (translated && translated.trim()) {
            summaryZh = translated.trim();
            summaryOk = true;
            setDiskSummary(animeId, targetLang, summaryZh, rawDesc);
          }
        } catch (err) {
          console.warn(`[Metadata] Translation error for ${searchTitle}:`, err.message);
        }
      }
    }
  }

  // Fallback to Bangumi summary if no description was available or translation failed
  if (!summaryOk) {
    const bgmSummary = targetLang === 'zh-CN'
      ? (entry?.summaryCn || entry?.summaryTw || '')
      : (entry?.summaryTw || '');
    if (bgmSummary && bgmSummary.trim()) {
      summaryZh = bgmSummary.trim();
      summaryOk = true;
    }
  }

  const result = {
    id: animeId,
    bgmId: entry?.bgmId || null,
    titleZh,
    titleOk: Boolean(titleZh),
    titleZhSource: entry?.source || null,
    // Never return the untranslated source as summaryZh.
    summaryZh: summaryOk ? summaryZh : '',
    summaryOk
  };

  // Do not cache failures: a later open should retry the translation providers.
  if (result.titleOk || result.summaryOk) {
    chineseInfoCache.set(cacheKey, result);
  }
  return result;
}

// ==========================================
// BitTorrent / Magnet Search (DMHY + Nyaa) - Bounded at 200 queries, 15m TTL
// ==========================================
const torrentsCache = new BoundedCache(200, 15 * 60 * 1000);

function extractFansub(title) {
  const match = title.match(/^\[([^\]]+)\]|^【([^】]+)】/);
  if (match) return (match[1] || match[2] || '').trim();
  return 'Fansub';
}

function extractResolution(title) {
  if (/2160p|4k/i.test(title)) return '4K';
  if (/1080p|1080i/i.test(title)) return '1080p';
  if (/720p/i.test(title)) return '720p';
  if (/480p/i.test(title)) return '480p';
  if (/bdrip/i.test(title)) return 'BDRip';
  return 'HD';
}

function detectTorrentLang(title) {
  const isCantonese = /(粵語|粤语|粵配|粤配|粵日雙語|粤日双语|Viu OTT|TVB|J2|YUE|Cantonese)/i.test(title);
  const isTW = /(繁體|繁体|CHT|BIG5|繁中|HK|TW|繁日|國語|国语|中台)/i.test(title);
  const isCN = /(簡體|简体|CHS|GB|简中|CN|简日|中配)/i.test(title);
  const isBilingual = /(簡繁|简繁|双语|雙語|多国|Multi|中日|双字|雙字)/i.test(title);
  const isEng = /(English|Eng\s*Sub|\[ENG\]|SubsPlease|Erai-raws|HorribleSubs|Judas|ASW|SubsPlus|ToonsHub|Ironclad|DKB)/i.test(title);
  const isRaw = /(RAW|Raws|Non-Sub|NC-RAW|UNCENSORED|Uncensored)/i.test(title);

  if (isCantonese) return 'cantonese';
  if (isBilingual || (isTW && isCN)) return 'zh-TW'; // Traditional users can read bilingual
  if (isTW) return 'zh-TW';
  if (isCN) return 'zh-CN';
  if (isEng) return 'en';
  if (isRaw) return 'raw';

  // If title has Chinese characters, default to Chinese subtitle
  if (/[\u4e00-\u9fa5]/.test(title)) {
    return 'zh-TW';
  }
  return 'other';
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 1) return null;
  const num = parseInt(bytes);
  if (isNaN(num)) return null;
  if (num >= 1073741824) return (num / 1073741824).toFixed(2) + ' GB';
  if (num >= 1048576) return (num / 1048576).toFixed(1) + ' MB';
  return (num / 1024).toFixed(0) + ' KB';
}

// AnimeTosho API integration (Official high-speed Nyaa mirror, immune to regional ISP SSL interception)
async function fetchAnimeTosho(q) {
  try {
    const toshoUrl = `https://feed.animetosho.net/json?q=${encodeURIComponent(q)}`;
    const res = await fetch(toshoUrl, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': BROWSER_UA }
    });
    if (!res.ok) return [];
    const items = await res.json();
    if (!Array.isArray(items)) return [];

    return items.map((item) => {
      const title = item.title || item.torrent_name || '';
      let magnet = item.magnet_uri || null;
      if (!magnet && item.info_hash) {
        magnet = `magnet:?xt=urn:btih:${item.info_hash}&dn=${encodeURIComponent(title)}`;
      }
      return {
        id: `tosho_${item.id || item.nyaa_id || Math.random().toString(36).slice(2, 9)}`,
        title,
        fansub: extractFansub(title),
        resolution: extractResolution(title),
        magnet,
        torrentUrl: item.torrent_url || null,
        size: formatBytes(item.total_size) || (item.total_size ? `${(item.total_size / (1024 * 1024)).toFixed(1)} MB` : 'Unknown'),
        seeders: typeof item.seeders === 'number' ? item.seeders : 0,
        pubDate: item.timestamp ? new Date(item.timestamp * 1000).toLocaleDateString() : '',
        source: 'AnimeTosho (Nyaa Mirror)',
        lang: detectTorrentLang(title),
        infoHash: item.info_hash || null
      };
    }).filter(t => t.magnet);
  } catch (err) {
    const cause = err.cause?.message || err.cause?.code || '';
    console.warn(`[Metadata] AnimeTosho error for "${q}":`, err.message, cause ? `(${cause})` : '');
    return [];
  }
}

export async function searchTorrents(query, filterLang = 'all', hideR18 = true) {
  let queries = [];
  if (Array.isArray(query)) {
    queries = query;
  } else if (typeof query === 'string') {
    queries = query.split(/\|\||\||,/);
  }
  queries = Array.from(new Set(queries.map(q => (q || '').trim()).filter(Boolean)));

  if (queries.length === 0) {
    return { success: true, count: 0, items: [] };
  }

  const cacheKey = `${queries.join(';').toLowerCase()}_${filterLang}_${hideR18}`;
  const cached = torrentsCache.get(cacheKey);
  if (cached) {
    return { success: true, count: cached.items.length, items: cached.items };
  }

  const results = [];
  const seenMagnets = new Set();

  // DMHY Candidate queries: prioritizes Chinese and Japanese titles
  const dmhyCandidates = queries.filter(q => /[\u4e00-\u9fa5\u3040-\u30ff]/.test(q));
  if (dmhyCandidates.length === 0 && queries.length > 0) {
    dmhyCandidates.push(queries[0]);
  }
  const topDmhy = dmhyCandidates.slice(0, 3);
  if (topDmhy[0] && !topDmhy[0].includes('粵語') && !topDmhy[0].includes('粤语')) {
    topDmhy.push(`${topDmhy[0]} 粵語`);
  }

  // Nyaa/AnimeTosho Candidate queries: prioritizes English and Romaji titles, then Native
  const nyaaCandidates = queries.filter(q => /^[a-zA-Z0-9\s':\-\.,!?]+$/.test(q));
  if (nyaaCandidates.length === 0) {
    nyaaCandidates.push(...queries);
  }
  const topNyaa = Array.from(new Set([...nyaaCandidates, ...queries])).slice(0, 3);

  // 1. Fetch AnimeTosho in parallel (High-speed, unblocked Nyaa mirror)
  const toshoPromises = topNyaa.map(async (nq) => {
    try {
      const toshoItems = await fetchAnimeTosho(nq);
      for (const item of toshoItems) {
        const hashMatch = item.magnet ? item.magnet.match(/urn:btih:([a-zA-Z0-9]{32,40})/i) : null;
        const magnetKey = hashMatch ? hashMatch[1].toLowerCase() : (item.infoHash ? item.infoHash.toLowerCase() : item.magnet);
        if (!magnetKey || seenMagnets.has(magnetKey)) continue;
        seenMagnets.add(magnetKey);
        results.push(item);
      }
    } catch {}
  });

  // 2. Fetch Nyaa in parallel with timeout and SSL error tolerance
  const nyaaPromises = topNyaa.map(async (nq) => {
    try {
      const nyaaUrl = `https://nyaa.si/?page=rss&c=1_0&q=${encodeURIComponent(nq)}`;
      const res = await fetch(nyaaUrl, {
        signal: AbortSignal.timeout(6000),
        headers: { 'User-Agent': BROWSER_UA }
      });
      if (!res.ok) return;
      const text = await res.text();
      const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)];

      for (const m of items) {
        const itemXml = m[1];
        const titleMatch = itemXml.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/) || itemXml.match(/<title>([\s\S]*?)<\/title>/);
        if (!titleMatch) continue;
        const title = titleMatch[1].trim();

        const infoHashMatch = itemXml.match(/<nyaa:infoHash>([\s\S]*?)<\/nyaa:infoHash>/);
        const linkMatch = itemXml.match(/<link>([\s\S]*?)<\/link>/);
        const sizeMatch = itemXml.match(/<nyaa:size>([\s\S]*?)<\/nyaa:size>/);
        const seedersMatch = itemXml.match(/<nyaa:seeders>([\s\S]*?)<\/nyaa:seeders>/);

        let magnet = null;
        if (infoHashMatch) {
          magnet = `magnet:?xt=urn:btih:${infoHashMatch[1].trim()}&dn=${encodeURIComponent(title)}`;
        }
        if (!magnet && linkMatch && linkMatch[1].includes('magnet:')) {
          magnet = linkMatch[1];
        }
        if (!magnet && linkMatch) {
          magnet = linkMatch[1];
        }
        if (!magnet) continue;

        const hashMatch = magnet.match(/urn:btih:([a-zA-Z0-9]{32,40})/i);
        const magnetKey = hashMatch ? hashMatch[1].toLowerCase() : (infoHashMatch ? infoHashMatch[1].trim().toLowerCase() : magnet);
        if (seenMagnets.has(magnetKey)) continue;
        seenMagnets.add(magnetKey);

        const dateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        const lang = detectTorrentLang(title);

        results.push({
          id: `nyaa_${results.length + 1}`,
          title,
          fansub: extractFansub(title),
          resolution: extractResolution(title),
          magnet,
          torrentUrl: linkMatch && linkMatch[1].endsWith('.torrent') ? linkMatch[1] : null,
          size: sizeMatch ? sizeMatch[1].trim() : 'Unknown',
          seeders: seedersMatch ? parseInt(seedersMatch[1]) : 0,
          pubDate: dateMatch ? new Date(dateMatch[1]).toLocaleDateString() : '',
          source: 'Nyaa',
          lang
        });
      }
    } catch (err) {
      const isSslInterception = err.message?.includes('wrong version number') || (err.cause && String(err.cause).includes('wrong version number'));
      if (isSslInterception) {
        console.warn(`[Metadata] Nyaa intercepted by ISP/middlebox (SSL wrong version number) for "${nq}", AnimeTosho mirror active.`);
      } else {
        const cause = err.cause?.message || err.cause?.code || '';
        console.warn(`[Metadata] Nyaa RSS error for "${nq}":`, err.message, cause ? `(${cause})` : '');
      }
    }
  });

  // 3. Fetch DMHY in parallel with timeout (4s timeout)
  const dmhyPromises = topDmhy.map(async (dq) => {
    try {
      const dmhyUrl = `https://share.dmhy.org/topics/rss/rss.xml?keyword=${encodeURIComponent(dq)}`;
      const res = await fetch(dmhyUrl, {
        signal: AbortSignal.timeout(4000),
        headers: { 'User-Agent': BROWSER_UA }
      });
      if (!res.ok) return;
      const text = await res.text();
      const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)];

      for (const m of items) {
        const itemXml = m[1];
        const titleMatch = itemXml.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/) || itemXml.match(/<title>([\s\S]*?)<\/title>/);
        if (!titleMatch) continue;
        const title = titleMatch[1].trim();

        const enclosureMatch = itemXml.match(/<enclosure[^>]*url="([^"]+)"[^>]*length="([^"]*)"/);
        let magnet = enclosureMatch ? enclosureMatch[1] : null;
        if (!magnet) {
          const directMag = itemXml.match(/(magnet:\?[^"<]+)/);
          if (directMag) magnet = directMag[1];
        }
        if (!magnet) continue;

        magnet = magnet.replace(/&amp;/g, '&');
        const hashMatch = magnet.match(/urn:btih:([a-zA-Z0-9]{32,40})/i);
        const magnetKey = hashMatch ? hashMatch[1].toLowerCase() : magnet;
        if (seenMagnets.has(magnetKey)) continue;
        seenMagnets.add(magnetKey);

        const dateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        const linkMatch = itemXml.match(/<link>([\s\S]*?)<\/link>/);

        const bytesLength = enclosureMatch ? enclosureMatch[2] : null;
        let size = formatBytes(bytesLength);
        if (!size) {
          const sizeInTitle = title.match(/(\d+(?:\.\d+)?\s*(?:GB|MB|GiB|MiB))/i);
          size = sizeInTitle ? sizeInTitle[1] : 'Unknown';
        }

        const lang = detectTorrentLang(title);
        results.push({
          id: `dmhy_${results.length + 1}`,
          title,
          fansub: extractFansub(title),
          resolution: extractResolution(title),
          magnet,
          pageUrl: linkMatch ? linkMatch[1] : null,
          size,
          seeders: null,
          pubDate: dateMatch ? new Date(dateMatch[1]).toLocaleDateString() : '',
          source: 'DMHY (動漫花園)',
          lang
        });
      }
    } catch (err) {
      const cause = err.cause?.message || err.cause?.code || '';
      console.warn(`[Metadata] DMHY RSS error for "${dq}":`, err.message, cause ? `(${cause})` : '');
    }
  });

  await Promise.allSettled([...toshoPromises, ...nyaaPromises, ...dmhyPromises]);

  // Apply Language Filter if requested
  let filtered = results;
  if (filterLang === 'zh-TW') {
    filtered = results.filter(r => r.lang === 'zh-TW' || /(繁體|繁体|CHT|BIG5|繁中|HK|TW|簡繁|简繁|雙語|双语|中台)/i.test(r.title));
  } else if (filterLang === 'zh-CN') {
    filtered = results.filter(r => r.lang === 'zh-CN' || /(簡體|简体|CHS|GB|简中|CN|簡繁|简繁|雙語|双语|中配)/i.test(r.title));
  } else if (filterLang === 'en') {
    filtered = results.filter(r => r.lang === 'en' || /(English|Eng\s*Sub|\[ENG\]|SubsPlease|Erai-raws|HorribleSubs|Judas|ASW|SubsPlus|ToonsHub|Ironclad|DKB)/i.test(r.title));
  } else if (filterLang === 'raw') {
    filtered = results.filter(r => r.lang === 'raw' || /(RAW|Raws|Non-Sub|NC-RAW|UNCENSORED|Uncensored)/i.test(r.title));
  }

  // Apply R18 adult filtering by default
  if (hideR18) {
    filtered = filtered.filter(r => !/(18禁|R-?18|Hentai|無修正|无修正|里番|エロ)/i.test(r.title));
  }

  // Only cache positive results so temporary network errors do not lock results to 0 for 15 minutes
  if (filtered.length > 0) {
    torrentsCache.set(cacheKey, { items: filtered });
  }

  return { success: true, count: filtered.length, items: filtered };
}
