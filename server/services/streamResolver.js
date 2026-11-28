// server/services/streamResolver.js - Native high-speed anime stream resolver
// Scrapes HiAnime/ZokoAnime streaming endpoints directly without CLI/Bash overhead
import './dnsFallback.js';
import { BoundedCache } from './cache.js';
import { resolveAnime1Stream } from './sources/anime1.js';
import { resolveFiveDmStream } from './sources/fivedm.js';
import { resolveBahamutStream } from './sources/bahamut.js';
import { resolveAllAnimeStream } from './sources/allanime.js';
import { resolveFramexStream } from './sources/framextv.js';
import { resolveGogoanimeStream } from './sources/gogoanime.js';
import { resolveYouTubeStream, checkYouTubeSeriesAvailability } from './sources/youtube.js';
import { resolveWebEmbedStream } from './sources/webEmbed.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEOBFUSCATE_KEY = Buffer.from('otaku-embed-v1', 'utf-8');

// In-memory bounded cache for fast episode switching without heap leaks
const searchCache = new BoundedCache(200, 30 * 60 * 1000); // 30m TTL
const searchMissCache = new BoundedCache(200, 2 * 60 * 1000); // 2m negative TTL
const episodesCache = new BoundedCache(200, 60 * 60 * 1000); // 1h TTL
// 10-minute circuit breaker for sources blocked by Cloudflare/WAF 403 so Auto Failover never wastes time
const blockedSourceBreaker = new BoundedCache(20, 10 * 60 * 1000);
// 24-hour hard circuit breaker for IP-level bans (e.g., Bahamut code=1018)
const ipBlockedBreaker = new BoundedCache(20, 24 * 60 * 60 * 1000);

const SOURCE_LABELS = {
  anime1: 'Anime1',
  '5dm': '5dm.dev',
  bahamut: '巴哈姆特動畫瘋',
  hianime: 'HiAnime',
  allanime: 'Miruro (ani-cli)',
  gogoanime: 'Gogoanime',
  framextv: 'FramexTV',
  webembed: '備用網頁播放器',
  youtube: 'YouTube'
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  return fetch(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(timeoutMs)
  });
}

const DEFAULT_REFERER = 'https://zokoanime.video/';

// 1. Search Anime with multi-candidate queries and strict similarity cutoff
function normalizeForMatching(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[\(\)\[\]\{\}\:;,\.!\?'"–—\-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function calculateMatchScore(query, item) {
  const qNorm = normalizeForMatching(query);
  const titleNorm = normalizeForMatching(item.title);
  const jnameNorm = normalizeForMatching(item.jname);

  if (!qNorm) return 0;
  if (qNorm === jnameNorm || qNorm === titleNorm) return 1.0;

  if (jnameNorm && (jnameNorm.includes(qNorm) || qNorm.includes(jnameNorm))) {
    return Math.min(qNorm.length, jnameNorm.length) / Math.max(qNorm.length, jnameNorm.length);
  }
  if (titleNorm && (titleNorm.includes(qNorm) || qNorm.includes(titleNorm))) {
    return Math.min(qNorm.length, titleNorm.length) / Math.max(qNorm.length, titleNorm.length);
  }

  // Token overlap (ignore 1-2 char words)
  const qTokens = new Set(qNorm.split(' ').filter(w => w.length > 2));
  const tTokens = new Set((titleNorm + ' ' + jnameNorm).split(' ').filter(w => w.length > 2));
  if (qTokens.size === 0 || tTokens.size === 0) return 0;

  let common = 0;
  for (const t of qTokens) {
    if (tTokens.has(t)) common++;
  }
  return (2 * common) / (qTokens.size + tTokens.size);
}

async function searchSingleQuery(query, timeoutMs = 5000) {
  const cleanQuery = query.toLowerCase().trim();
  if (!cleanQuery) return null;
  if (searchCache.has(cleanQuery)) {
    return searchCache.get(cleanQuery);
  }
  if (searchMissCache.has(cleanQuery)) {
    return null;
  }

  const url = `https://hianime.at/search?keyword=${encodeURIComponent(query)}`;
  let res;
  try {
    res = await fetchWithTimeout(url, {
      headers: { 'User-Agent': USER_AGENT }
    }, timeoutMs);
  } catch (err) {
    // Do not poison negative cache on transient timeout, but allow caller to bail on deadline
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw err;
    }
    return null;
  }

  if (!res.ok) {
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      searchMissCache.set(cleanQuery, true);
    }
    return null;
  }

  const html = await res.text();
  const items = [...html.matchAll(/<h3 class="film-name">\s*<a\s+([^>]+)>/g)].map(m => {
    const attrs = m[1];
    const href = (attrs.match(/href="([^"]+)"/) || [])[1] || '';
    const title = (attrs.match(/title="([^"]+)"/) || [])[1] || '';
    const jname = (attrs.match(/data-jname="([^"]+)"/) || [])[1] || '';
    const slug = href.split('/').pop();
    return {
      slug,
      id: slug.split('-').pop(),
      title,
      jname
    };
  });

  if (items.length === 0) {
    searchMissCache.set(cleanQuery, true);
    return null;
  }

  // Score all items against query
  const scored = items
    .map(item => ({ ...item, score: calculateMatchScore(query, item) }))
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  // Strict cutoff: only accept if score >= 0.40
  if (best && best.score >= 0.40) {
    searchCache.set(cleanQuery, best);
    return best;
  }

  searchMissCache.set(cleanQuery, true);
  return null;
}

async function searchAnime(queryOrCandidates, { totalTimeoutMs = 9000 } = {}) {
  let queries = [];
  if (Array.isArray(queryOrCandidates)) {
    queries = queryOrCandidates;
  } else if (typeof queryOrCandidates === 'string') {
    queries = queryOrCandidates.split(/\|\||\||,/);
  }

  queries = Array.from(new Set(queries.map(q => (q || '').trim()).filter(Boolean)));
  if (queries.length === 0) {
    throw new Error('No valid anime title query provided');
  }

  const deadline = Date.now() + totalTimeoutMs;
  for (const q of queries) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let result = null;
    try {
      result = await searchSingleQuery(q, Math.min(4500, remaining));
    } catch {
      // Upstream timed out: stop burning sequential candidate loops
      break;
    }
    if (result) {
      return result;
    }
    // Also try stripped version if title contains subtitles/colons
    const stripped = q.replace(/[:\-–—].*$/, '').trim();
    if (stripped && stripped.toLowerCase() !== q.toLowerCase() && Date.now() < deadline) {
      try {
        const strippedRes = await searchSingleQuery(stripped, Math.min(4000, deadline - Date.now()));
        if (strippedRes) return strippedRes;
      } catch {
        break;
      }
    }
    // Try stripping season suffix e.g. "Season 3", "3rd Season", "Part 2", "第三季", "第3期"
    const noSeason = q.replace(/(season\s*\d+|part\s*\d+|\d+(st|nd|rd|th)\s*season|第[一二三四五六七八九十\d]+[季期])/gi, '').trim();
    if (noSeason && noSeason.length > 2 && noSeason.toLowerCase() !== q.toLowerCase() && Date.now() < deadline) {
      try {
        const noSeasonRes = await searchSingleQuery(noSeason, Math.min(4000, deadline - Date.now()));
        if (noSeasonRes) return noSeasonRes;
      } catch {
        break;
      }
    }
  }

  throw new Error(`No anime results matching: "${queries.join('", "')}"`);
}

// 2. Fetch Episodes List
async function getEpisodeMap(animeId) {
  if (episodesCache.has(animeId)) {
    return episodesCache.get(animeId);
  }

  const url = `https://hianime.at/api/theme/episode/list/${animeId}`;
  const res = await fetchWithTimeout(url, {
    headers: { 'User-Agent': USER_AGENT }
  }, 5000);

  if (!res.ok) {
    throw new Error(`Episode list fetch failed with status ${res.status}`);
  }

  const data = await res.json();
  if (!data || !data.html) {
    throw new Error('Invalid episode list response');
  }

  const matches = [...data.html.matchAll(/data-number="([^"]*)"[^>]*data-id="([0-9]+)"/g)];
  if (matches.length === 0) {
    throw new Error('No episodes extracted from list');
  }

  const epMap = new Map();
  for (const m of matches) {
    epMap.set(String(m[1]), m[2]);
  }

  episodesCache.set(animeId, epMap);
  return epMap;
}

// 3. Fetch Server Embed URL
async function getServerEmbed(episodeId, mode = 'sub') {
  const url = `https://hianime.at/api/theme/episode/servers?episodeId=${episodeId}`;
  const res = await fetchWithTimeout(url, {
    headers: { 'User-Agent': USER_AGENT }
  }, 5000);

  if (!res.ok) {
    throw new Error(`Servers fetch failed with status ${res.status}`);
  }

  const data = await res.json();
  if (!data || !data.html) {
    throw new Error('Invalid servers response');
  }

  const matches = [...data.html.matchAll(/data-type="([^"]*)"\s*data-server-name="([^"]*)"\s*data-hash="([^"]*)"/g)];
  if (matches.length === 0) {
    throw new Error('No streaming servers available for this episode');
  }

  // Preference order: Target mode with ZokoAnime -> Target mode with any server -> First available
  const target = matches.find(m => m[1] === mode && m[2] === 'ZokoAnime') ||
                 matches.find(m => m[1] === mode) ||
                 matches[0];

  const embedUrl = Buffer.from(target[3], 'base64').toString('utf-8');
  return {
    embedUrl,
    serverName: target[2],
    mode: target[1]
  };
}

// 4. Deobfuscate Stream URL and Subtitles
async function extractStream(embedUrl) {
  const res = await fetchWithTimeout(embedUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': 'https://hianime.at/'
    }
  }, 8000);

  if (!res.ok) {
    throw new Error(`Failed to fetch embed page (${res.status})`);
  }

  const html = await res.text();
  const match = html.match(/window\.__P\s*=\s*"([^"]*)"/);
  if (!match) {
    throw new Error('Streaming signature window.__P not found on embed page');
  }

  const blob = match[1];
  const buf = Buffer.from(blob, 'base64');
  const out = Buffer.alloc(buf.length);

  for (let i = 0; i < buf.length; i++) {
    out[i] = buf[i] ^ DEOBFUSCATE_KEY[i % DEOBFUSCATE_KEY.length];
  }

  const streamConfig = JSON.parse(out.toString('utf-8'));
  return streamConfig;
}

export function getAutoFailoverOrder(lang = 'zh-TW') {
  const isZh = String(lang || '').toLowerCase().startsWith('zh');
  if (isZh) {
    return ['anime1', '5dm', 'bahamut', 'allanime', 'hianime', 'gogoanime', 'framextv', 'youtube'];
  }
  return ['allanime', 'hianime', 'gogoanime', 'framextv', 'anime1', '5dm', 'bahamut', 'youtube'];
}

export function buildSourceList(activeId = 'auto', { hasYouTube = false } = {}) {
  const sources = [
    { id: 'auto', name: '自動線路 (Auto Failover)', badge: '推薦', active: activeId === 'auto' },
    { id: 'anime1', name: 'Anime1.me (1080p MP4 / 原生繁中硬字)', badge: '繁中', active: activeId === 'anime1' },
    { id: '5dm', name: '5dm.dev (五彈幕 / 繁簡中多線路)', badge: '繁中', active: activeId === '5dm' },
    { id: 'bahamut', name: '巴哈姆特動畫瘋 (台灣正版 HLS / 繁中)', badge: '動畫瘋', active: activeId === 'bahamut' },
    { id: 'hianime', name: 'HiAnime / Zoko (多畫質 HLS / 多國字幕)', badge: '國際', active: activeId === 'hianime' },
    { id: 'allanime', name: 'Miruro (ani-cli 原生引擎 / SUB & DUB)', badge: 'ani-cli', active: activeId === 'allanime' },
    { id: 'gogoanime', name: 'Gogoanime (HD 雙語 / Vidmoly & MegaPlay)', badge: '極速', active: activeId === 'gogoanime' },
    { id: 'framextv', name: 'FramexTV (HD 多伺服器 / VidLink)', badge: '備用', active: activeId === 'framextv' },
    { id: 'webembed', name: '備用網頁內嵌播放器 (Web Embed)', badge: '網頁', active: activeId === 'webembed' }
  ];

  if (hasYouTube) {
    sources.push({
      id: 'youtube',
      name: 'YouTube (正版系列影集 / 雙語)',
      badge: 'YouTube',
      active: activeId === 'youtube'
    });
  }

  return sources;
}

async function resolveHiAnimeDirect({ animeTitle, queryCandidates, episode, mode, hasYouTube }) {
  const anime = await searchAnime(queryCandidates);
  console.log(`[StreamResolver] Matched Anime: "${anime.title}" (ID: ${anime.id})`);

  const epMap = await getEpisodeMap(anime.id);
  const epId = epMap.get(String(episode)) || epMap.values().next().value;
  if (!epId) {
    throw new Error(`Episode ${episode} not found in episode list`);
  }

  const serverInfo = await getServerEmbed(epId, mode);
  const streamConfig = await extractStream(serverInfo.embedUrl);
  if (!streamConfig || !streamConfig.src) {
    throw new Error('Stream playlist URL missing in decrypted payload');
  }

  console.log(`[StreamResolver] Successfully extracted master M3U8: ${streamConfig.src}`);
  const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(streamConfig.src)}&referer=${encodeURIComponent(DEFAULT_REFERER)}`;

  const isTradZh = (label) => /(繁|繁體|繁体|traditional|\b(cht|tc|tw|hk|zh-tw|zh-hk)\b)/i.test(label) && !/\bdutch\b/i.test(label);
  const isSimpZh = (label) => /(简|簡|简体|簡體|simplified|\b(chs|sc|cn|zh-cn|zh-sg)\b)/i.test(label) && !/traditional/i.test(label);
  const isAnyZh = (label) => isTradZh(label) || isSimpZh(label) || /chinese|中文|\bzh\b/i.test(label);

  const rawSubtitles = (streamConfig.subtitles || []).map(s => {
    const origLang = s.label || s.lang || 'Subtitles';
    let cleanLang = origLang;
    if (isTradZh(origLang)) {
      cleanLang = `繁體中文 (官方 / CHT) - ${origLang.replace(/chinese/i, '').replace(/[\(\)\[\]\-]/g, ' ').trim() || 'Full'}`.trim();
    } else if (isSimpZh(origLang)) {
      cleanLang = `简体中文 (官方 / CHS) - ${origLang.replace(/chinese/i, '').replace(/[\(\)\[\]\-]/g, ' ').trim() || 'Full'}`.trim();
    }

    return {
      lang: cleanLang,
      rawLang: origLang,
      url: s.src,
      default: !!s.default
    };
  });

  const hasChineseSub = rawSubtitles.some(s => isAnyZh(s.rawLang || s.lang));

  const sortedSubtitles = [...rawSubtitles].sort((a, b) => {
    const aTrad = isTradZh(a.rawLang || a.lang) ? 2 : (isSimpZh(a.rawLang || a.lang) ? 1 : 0);
    const bTrad = isTradZh(b.rawLang || b.lang) ? 2 : (isSimpZh(b.rawLang || b.lang) ? 1 : 0);
    return bTrad - aTrad;
  });

  if (hasChineseSub) {
    const topZh = sortedSubtitles.find(s => isAnyZh(s.rawLang || s.lang));
    if (topZh) {
      sortedSubtitles.forEach(s => { s.default = false; });
      topZh.default = true;
    }
  } else {
    const baseSub = rawSubtitles.find(s => s.default) || rawSubtitles[0];
    if (baseSub && baseSub.url) {
      const zhTwSub = {
        lang: '繁體中文 (TW/HK - AI繁中)',
        url: `/api/subtitles/translate?url=${encodeURIComponent(baseSub.url)}&referer=${encodeURIComponent(DEFAULT_REFERER)}&to=zh-TW`,
        default: true,
        isAutoTranslated: true
      };
      const zhCnSub = {
        lang: '简体中文 (CN - AI简中)',
        url: `/api/subtitles/translate?url=${encodeURIComponent(baseSub.url)}&referer=${encodeURIComponent(DEFAULT_REFERER)}&to=zh-CN`,
        default: false,
        isAutoTranslated: true
      };
      sortedSubtitles.unshift(zhTwSub, zhCnSub);
    }
  }

  const subtitles = sortedSubtitles;
  const proxiedSubtitles = sortedSubtitles.map(s => ({
    ...s,
    url: s.isAutoTranslated ? s.url : `/api/proxy?url=${encodeURIComponent(s.url)}&referer=${encodeURIComponent(DEFAULT_REFERER)}`
  }));

  const requestedModeMismatch = (mode === 'cantonese' || mode === 'dub') && serverInfo.mode !== mode;
  const audioNotice = requestedModeMismatch
    ? (mode === 'cantonese'
        ? '此線上串流伺服器目前僅提供日語原聲 (SUB)。如需完整香港粵語配音，推薦使用「BT / 磁力下載」取得香港 Viu OTT / TVB 雙語 1080p 粵配版本！'
        : '此動漫之線上串流目前未提供英語配音，已自動為您切換至日語原聲 (SUB)。')
    : null;

  return {
    success: true,
    animeTitle: anime.title,
    episode: Number(episode),
    mode: serverInfo.mode,
    activeSource: 'hianime',
    serverName: `${serverInfo.serverName} (Multi-Quality HLS)`,
    availableSources: buildSourceList('hianime', { hasYouTube }),
    streamUrl: streamConfig.src,
    proxiedStreamUrl,
    subtitles,
    proxiedSubtitles,
    referer: DEFAULT_REFERER,
    audioNotice
  };
}

// Main Export: Resolve stream for any anime with multi-source support
export async function resolveStream({ 
  animeTitle, 
  candidates = [], 
  episode = 1, 
  mode = 'sub', 
  quality = 'best', 
  maxAiredCap = null, 
  source = 'auto',
  tmdbId = null,
  anilistId = null,
  season = 1,
  synonyms = [],
  trailer = null,
  lang = 'zh-TW',
  bahamutCookie = '',
  enabledSources = null,
  enableWebEmbedFallback = true,
  customEmbedTemplate = ''
}) {
  const queryCandidates = [
    ...(Array.isArray(candidates) ? candidates : (typeof candidates === 'string' ? candidates.split(/\|\||\||,/) : [])),
    ...(Array.isArray(synonyms) ? synonyms : []),
    animeTitle
  ].filter(Boolean);

  console.log(`[StreamResolver] Resolving stream for [${queryCandidates.join(', ')}] Ep ${episode} (${mode}, Source: ${source}, Lang: ${lang}, AniList: ${anilistId || 'n/a'})...`);

  if (maxAiredCap !== null && maxAiredCap !== undefined && Number(maxAiredCap) > 0 && Number(episode) > Number(maxAiredCap)) {
    return {
      success: false,
      error: `Episode ${episode} has not officially aired yet (Latest aired episode: ${maxAiredCap})`,
      animeTitle,
      episode,
      mode
    };
  }

  // Never block stream resolution on uncached YouTube probing (which can take 7-30s).
  // Cap the probe to 350ms so cached hits still show the YouTube badge instantly while cold probes run in background.
  let hasYouTube = false;
  if (source === 'youtube') {
    hasYouTube = true;
  } else {
    try {
      const ytProbe = checkYouTubeSeriesAvailability(queryCandidates, episode).catch(() => false);
      hasYouTube = await Promise.race([
        ytProbe,
        new Promise((resolve) => setTimeout(() => resolve(false), 350))
      ]);
    } catch {}
  }

  const trySource = async (srcId) => {
    switch (srcId) {
      case 'anime1': {
        const res = await resolveAnime1Stream({ title: animeTitle, candidates: queryCandidates, episode });
        return res?.success ? { ...res, activeSource: 'anime1', availableSources: buildSourceList('anime1', { hasYouTube }) } : res;
      }
      case '5dm': {
        const res = await resolveFiveDmStream({ title: animeTitle, candidates: queryCandidates, episode });
        return res?.success ? { ...res, activeSource: '5dm', availableSources: buildSourceList('5dm', { hasYouTube }) } : res;
      }
      case 'bahamut': {
        const res = await resolveBahamutStream({ title: animeTitle, candidates: queryCandidates, episode, bahamutCookie });
        return res?.success ? { ...res, activeSource: 'bahamut', availableSources: buildSourceList('bahamut', { hasYouTube }) } : res;
      }
      case 'allanime': {
        const res = await resolveAllAnimeStream({ title: animeTitle, candidates: queryCandidates, episode, mode, anilistId });
        return res?.success ? { ...res, activeSource: 'allanime', availableSources: buildSourceList('allanime', { hasYouTube }) } : res;
      }
      case 'gogoanime': {
        const res = await resolveGogoanimeStream({ title: animeTitle, candidates: queryCandidates, episode, mode, season });
        return res?.success ? { ...res, activeSource: 'gogoanime', availableSources: buildSourceList('gogoanime', { hasYouTube }) } : res;
      }
      case 'framextv': {
        const res = await resolveFramexStream({ title: animeTitle, candidates: queryCandidates, episode, season, anilistId, tmdbId, mode });
        return res?.success ? { ...res, activeSource: 'framextv', availableSources: buildSourceList('framextv', { hasYouTube }) } : res;
      }
      case 'hianime': {
        return await resolveHiAnimeDirect({ animeTitle, queryCandidates, episode, mode, hasYouTube });
      }
      case 'webembed': {
        const res = await resolveWebEmbedStream({ title: animeTitle, episode, mode, anilistId, customEmbedTemplate });
        return res?.success ? { ...res, activeSource: 'webembed', availableSources: buildSourceList('webembed', { hasYouTube }) } : res;
      }
      case 'youtube': {
        if (!hasYouTube) return { success: false, error: 'YouTube 無此系列影集' };
        const res = await resolveYouTubeStream({ title: animeTitle, candidates: queryCandidates, episode, anilistId });
        return res?.success ? { ...res, activeSource: 'youtube', availableSources: buildSourceList('youtube', { hasYouTube: true }) } : res;
      }
      default:
        return { success: false, error: `Unknown source: ${srcId}` };
    }
  };

  // Explicit single-source selection
  if (source && source !== 'auto') {
    const ipTripped = ipBlockedBreaker.get(source);
    if (ipTripped) {
      return {
        success: false,
        activeSource: source,
        availableSources: buildSourceList(source, { hasYouTube }),
        error: ipTripped.reason,
        reasonCode: ipTripped.reasonCode || 'IP_BLOCKED_1018',
        attemptErrors: [{ source, name: SOURCE_LABELS[source] || source, reasonCode: ipTripped.reasonCode || 'IP_BLOCKED_1018', reason: ipTripped.reason, skipped: true }],
        suggestedFallback: 'auto'
      };
    }
    try {
      const res = await trySource(source);
      if (res?.success) return res;
      if (res?.ipBlocked || res?.reasonCode === 'IP_BLOCKED_1018') {
        ipBlockedBreaker.set(source, {
          reasonCode: 'IP_BLOCKED_1018',
          reason: res.error || `${SOURCE_LABELS[source] || source} IP 冷卻中（已暫停請求 24 小時）`
        });
      }
      if (res?.blocked || res?.reasonCode === 'CLOUDFLARE_403' || res?.statusCode === 403) {
        blockedSourceBreaker.set(source, {
          statusCode: res.statusCode || 403,
          reasonCode: res.reasonCode || 'CLOUDFLARE_403',
          reason: res.error || `${SOURCE_LABELS[source] || source} 回傳 HTTP 403`
        });
      }
      const errMsg = res?.error || `${SOURCE_LABELS[source] || source} 找不到《${animeTitle}》第 ${episode} 集。`;
      return {
        success: false,
        activeSource: source,
        availableSources: buildSourceList(source, { hasYouTube: source === 'youtube' ? false : hasYouTube }),
        error: errMsg,
        statusCode: res?.statusCode || null,
        reasonCode: res?.reasonCode || null,
        externalSearchUrl: res?.externalSearchUrl || null,
        attemptErrors: [{
          source,
          name: SOURCE_LABELS[source] || source,
          statusCode: res?.statusCode || null,
          reasonCode: res?.reasonCode || 'FAILED',
          reason: errMsg,
          externalSearchUrl: res?.externalSearchUrl || null
        }],
        geoBlocked: Boolean(res?.geoBlocked),
        requiresVipCookie: Boolean(res?.requiresVipCookie),
        suggestedFallback: 'auto'
      };
    } catch (err) {
      const errMsg = err.message || `${SOURCE_LABELS[source] || source} 解析失敗。`;
      return {
        success: false,
        activeSource: source,
        availableSources: buildSourceList(source, { hasYouTube }),
        error: errMsg,
        statusCode: err.statusCode || null,
        reasonCode: err.name === 'TimeoutError' ? 'TIMEOUT' : (err.reasonCode || 'EXCEPTION'),
        attemptErrors: [{
          source,
          name: SOURCE_LABELS[source] || source,
          statusCode: err.statusCode || null,
          reasonCode: err.name === 'TimeoutError' ? 'TIMEOUT' : (err.reasonCode || 'EXCEPTION'),
          reason: errMsg
        }],
        suggestedFallback: 'auto'
      };
    }
  }

  // Language-aware Auto Failover chain
  const defaultEnabled = {
    anime1: true,
    '5dm': true,
    bahamut: false, // OFF by default to protect user IP from code=1018
    hianime: true,
    allanime: true,
    gogoanime: true,
    framextv: true,
    webembed: true
  };
  const activeFlags = enabledSources && typeof enabledSources === 'object'
    ? { ...defaultEnabled, ...enabledSources }
    : defaultEnabled;

  const order = getAutoFailoverOrder(lang);
  if (enableWebEmbedFallback && activeFlags.webembed !== false) {
    order.push('webembed');
  }
  const attemptErrors = [];
  let lastError = null;
  for (const srcId of order) {
    if (srcId === 'youtube' && !hasYouTube) continue;
    if (activeFlags[srcId] === false) continue;

    // 24h hard circuit breaker for IP-blocked sources (e.g. Bahamut code=1018)
    const ipTripped = ipBlockedBreaker.get(srcId);
    if (ipTripped) {
      attemptErrors.push({
        source: srcId,
        name: SOURCE_LABELS[srcId] || srcId,
        reasonCode: ipTripped.reasonCode || 'IP_BLOCKED_1018',
        reason: `${ipTripped.reason}（已暫停 24 小時）`,
        skipped: true
      });
      continue;
    }

    // Fast-skip sources recently tripped by Cloudflare 403 in Auto mode
    const tripped = blockedSourceBreaker.get(srcId);
    if (tripped) {
      attemptErrors.push({
        source: srcId,
        name: SOURCE_LABELS[srcId] || srcId,
        statusCode: tripped.statusCode || 403,
        reasonCode: tripped.reasonCode || 'CLOUDFLARE_403',
        reason: `${tripped.reason}（自動線路已暫時略過）`,
        skipped: true
      });
      continue;
    }

    try {
      const res = await trySource(srcId);
      if (res?.success) {
        console.log(`[StreamResolver] Auto-failover resolved via "${srcId}" for "${animeTitle}" Ep ${episode}`);
        return res;
      }
      if (res?.ipBlocked || res?.reasonCode === 'IP_BLOCKED_1018') {
        ipBlockedBreaker.set(srcId, {
          reasonCode: 'IP_BLOCKED_1018',
          reason: res.error || `${SOURCE_LABELS[srcId] || srcId} IP 冷卻中`
        });
      }
      if (res?.blocked || res?.reasonCode === 'CLOUDFLARE_403' || res?.statusCode === 403) {
        blockedSourceBreaker.set(srcId, {
          statusCode: res.statusCode || 403,
          reasonCode: res.reasonCode || 'CLOUDFLARE_403',
          reason: res.error || `${SOURCE_LABELS[srcId] || srcId} 回傳 HTTP 403`
        });
      }
      const errMsg = res?.error || `${SOURCE_LABELS[srcId] || srcId} 查無此集數`;
      lastError = errMsg;
      attemptErrors.push({
        source: srcId,
        name: SOURCE_LABELS[srcId] || srcId,
        statusCode: res?.statusCode || null,
        reasonCode: res?.reasonCode || 'FAILED',
        reason: errMsg,
        externalSearchUrl: res?.externalSearchUrl || null
      });
    } catch (err) {
      const errMsg = err.message || '連線異常';
      lastError = errMsg;
      attemptErrors.push({
        source: srcId,
        name: SOURCE_LABELS[srcId] || srcId,
        statusCode: err.statusCode || null,
        reasonCode: err.name === 'TimeoutError' ? 'TIMEOUT' : (err.reasonCode || 'EXCEPTION'),
        reason: errMsg
      });
      console.warn(`[StreamResolver] Source "${srcId}" failed: ${err.message}. Trying next...`);
    }
  }

  return {
    success: false,
    error: `所有自動線路皆無法取得《${animeTitle}》第 ${episode} 集（已嘗試 ${attemptErrors.length} 個來源）。`,
    lastError,
    attemptErrors,
    animeTitle,
    episode,
    mode,
    availableSources: buildSourceList('auto', { hasYouTube })
  };
}

// Fetch all currently uploaded / released episodes for an anime
export async function getAvailableEpisodes(queryOrCandidates, forceRefresh = false, maxAiredCap = null) {
  let queries = [];
  if (Array.isArray(queryOrCandidates)) {
    queries = queryOrCandidates;
  } else if (typeof queryOrCandidates === 'string') {
    queries = queryOrCandidates.split(/\|\||\||,/);
  }
  queries = Array.from(new Set(queries.map(q => (q || '').trim()).filter(Boolean)));
  if (queries.length === 0) {
    return { success: false, error: 'Anime title is required', uploadedEpisodes: [] };
  }

  if (forceRefresh) {
    for (const q of queries) {
      const key = q.toLowerCase();
      searchCache.delete(key);
      searchMissCache.delete(key);
    }
  }

  try {
    const anime = await searchAnime(queries, { totalTimeoutMs: 6500 });
    if (forceRefresh) {
      episodesCache.delete(anime.id);
    }
    const epMap = await getEpisodeMap(anime.id);
    let uploaded = Array.from(epMap.keys()).map(Number).filter(n => !isNaN(n)).sort((a, b) => a - b);
    
    // Apply sanity cap if maxAiredCap is provided (e.g. from AniList nextAiringEpisode)
    if (maxAiredCap !== null && maxAiredCap !== undefined && Number(maxAiredCap) > 0) {
      uploaded = uploaded.filter(ep => ep <= Number(maxAiredCap));
    }

    return {
      success: true,
      animeTitle: anime.title,
      animeId: anime.id,
      uploadedEpisodes: uploaded,
      uploadedCount: uploaded.length,
      latestEpisode: uploaded[uploaded.length - 1] || 1
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
      uploadedEpisodes: [],
      uploadedCount: 0
    };
  }
}

export const resolveStreamWithFailover = resolveStream;
export default { resolveStream, resolveStreamWithFailover, buildSourceList, getAutoFailoverOrder, getAvailableEpisodes };


