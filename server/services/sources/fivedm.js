// server/services/sources/fivedm.js - 5dm.dev (五弹幕) Stream Resolver
// Uses 5dm.dev's public HTTP 200 catalog pages (/timeline, /, /bangumi/page/1..4) + moe-player-config api/ev.php 302 Akamai CDN MP4
import * as OpenCC from 'opencc-js';
import { BoundedCache } from '../cache.js';
import { getAliasCandidates } from '../db.js';
import { verifyTitleMatch } from './anime1.js';

const s2t = OpenCC.Converter({ from: 'cn', to: 'tw' });
const t2s = OpenCC.Converter({ from: 'tw', to: 'cn' });

const BASE_URL = 'https://www.5dm.dev';
const REFERER = 'https://www.5dm.dev/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BROWSER_HEADERS = {
  'User-Agent': USER_AGENT,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
  'Referer': REFERER
};

const catalogCache = new BoundedCache(4, 30 * 60 * 1000); // 30m catalog TTL
const pageCache = new BoundedCache(200, 15 * 60 * 1000);
let inFlightCatalogPromise = null;

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#038;|&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function cleanQuery(str = '') {
  return String(str)
    .replace(/[【】\[\]\(\)（）《》]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildChineseQueries(title, candidates = []) {
  const rawList = [
    ...(Array.isArray(candidates) ? candidates : [candidates]),
    title
  ].filter(Boolean);

  const querySet = new Set();
  const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s);

  for (const raw of rawList) {
    const dbAliases = getAliasCandidates(raw);
    for (const a of dbAliases) {
      const cleaned = cleanQuery(a);
      if (cleaned.length >= 2) {
        querySet.add(t2s(cleaned));
        querySet.add(s2t(cleaned));
      }
    }

    const parts = String(raw).split(/[\/、，,\|\+]/).map(s => cleanQuery(s)).filter(Boolean);
    for (const p of parts) {
      if (p.length < 2) continue;
      if (hasCjk(p)) {
        querySet.add(t2s(p));
        querySet.add(s2t(p));
      } else {
        querySet.add(p);
      }
      const noSeason = p.replace(/(season\s*\d+|第\s*[一二三四五六七八九十\d]+\s*[季期]|part\s*\d+)/gi, '').trim();
      if (noSeason.length >= 2) {
        querySet.add(hasCjk(noSeason) ? t2s(noSeason) : noSeason);
      }
    }
  }

  const all = Array.from(querySet);
  return [...all.filter(hasCjk), ...all.filter(q => !hasCjk(q))].slice(0, 10);
}

function extractCookies(res) {
  try {
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    return setCookies
      .map(c => String(c).split(';')[0].trim())
      .filter(Boolean)
      .join('; ');
  } catch {
    return '';
  }
}

/**
 * Parse `<article class="anime-card"><a href=".../bangumi/dv12345">...alt="Title"` cards from 5dm.dev pages.
 */
export function parseFiveDmCatalogCards(html) {
  const map = new Map();

  // Pattern 1: anime-card articles with img alt="..."
  const cardRegex = /<article[^>]*class="[^"]*anime-card[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = cardRegex.exec(html)) !== null) {
    const card = m[1];
    const hrefMatch = card.match(/href="(https?:\/\/www\.5dm\.dev\/bangumi\/dv\d+|\/bangumi\/dv\d+)"/i);
    if (!hrefMatch) continue;
    const url = hrefMatch[1].startsWith('http') ? hrefMatch[1] : `${BASE_URL}${hrefMatch[1]}`;
    const altMatch = card.match(/alt="([^"]+)"/i);
    const titleMatch = card.match(/<h[234][^>]*>([\s\S]*?)<\/h[234]>/i) || card.match(/title="([^"]+)"/i);
    const title = decodeHtmlEntities(
      String((altMatch ? altMatch[1] : (titleMatch ? titleMatch[1] : ''))).replace(/<[^>]*>/g, '').trim()
    );
    if (title && !map.has(url)) {
      map.set(url, { url, title });
    }
  }

  // Pattern 2: any other direct bangumi links with title attribute or inner text
  const linkRegex = /<a[^>]+href="(https?:\/\/www\.5dm\.dev\/bangumi\/dv\d+|\/bangumi\/dv\d+)"[^>]*(?:title="([^"]+)")?[^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = linkRegex.exec(html)) !== null) {
    const url = m[1].startsWith('http') ? m[1] : `${BASE_URL}${m[1]}`;
    if (map.has(url)) continue;
    const title = decodeHtmlEntities(String(m[2] || m[3] || '').replace(/<[^>]*>/g, '').trim());
    if (title && title.length >= 2 && title.length <= 120) {
      map.set(url, { url, title });
    }
  }

  return Array.from(map.values());
}

/**
 * Load & cache 5dm.dev's public HTTP 200 catalog pages (/timeline, /, /bangumi/page/1..4).
 */
async function getFiveDmCatalog() {
  const cached = catalogCache.get('catalog');
  if (cached) return cached;

  if (inFlightCatalogPromise) return inFlightCatalogPromise;

  inFlightCatalogPromise = (async () => {
    // Fast primary fetch (/timeline + /) so cold requests return in ~1-2s instead of waiting on 6 pages
    const primaryUrls = [
      `${BASE_URL}/timeline`,
      `${BASE_URL}/`
    ];
    const secondaryUrls = [
      `${BASE_URL}/bangumi`,
      `${BASE_URL}/bangumi/page/2`,
      `${BASE_URL}/bangumi/page/3`,
      `${BASE_URL}/bangumi/page/4`
    ];

    const fetchPage = async (u) => {
      const res = await fetch(u, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(4500)
      });
      if (!res.ok) return [];
      return parseFiveDmCatalogCards(await res.text());
    };

    const primaryResults = await Promise.allSettled(primaryUrls.map(fetchPage));
    const merged = new Map();
    for (const r of primaryResults) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        for (const item of r.value) {
          if (!merged.has(item.url)) merged.set(item.url, item);
        }
      }
    }

    const primaryList = Array.from(merged.values());
    if (primaryList.length > 0) {
      catalogCache.set('catalog', primaryList);
      // Warm deeper archive pages in the background without blocking this request
      Promise.allSettled(secondaryUrls.map(fetchPage)).then((secResults) => {
        for (const r of secResults) {
          if (r.status === 'fulfilled' && Array.isArray(r.value)) {
            for (const item of r.value) {
              if (!merged.has(item.url)) merged.set(item.url, item);
            }
          }
        }
        const fullList = Array.from(merged.values());
        if (fullList.length > primaryList.length) {
          catalogCache.set('catalog', fullList);
        }
      }).catch(() => {});
    }
    return primaryList;
  })().finally(() => {
    inFlightCatalogPromise = null;
  });

  return inFlightCatalogPromise;
}

/**
 * Parse episode links from 5dm.dev's <div class="tm-multilink"> table.
 */
export function parseFiveDmEpisodes(html, targetEp) {
  const matches = [];
  const rowRegex = /<tr[^>]*data-source-row="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const lineNum = parseInt(rowMatch[1], 10);
    const rowHtml = rowMatch[2];
    const lineNameMatch = rowHtml.match(/<td[^>]*class="multilink-title"[^>]*>([\s\S]*?)<\/td>/i);
    const lineName = lineNameMatch ? decodeHtmlEntities(lineNameMatch[1].replace(/<[^>]*>/g, '').trim()) : `線路 ${lineNum}`;

    const linkRegex = /<a[^>]+href="([^"]+)"[^>]*(?:title="([^"]*)")?[^>]*>([\s\S]*?)<\/a>/gi;
    let aMatch;
    while ((aMatch = linkRegex.exec(rowHtml)) !== null) {
      const href = decodeHtmlEntities(aMatch[1]);
      const label = decodeHtmlEntities((aMatch[2] || aMatch[3] || '').replace(/<[^>]*>/g, '').trim());

      const labelEpMatch = label.match(/第\s*(\d+)\s*[集話话]/) || label.match(/\b(\d{1,4})\b/);
      const queryEpMatch = href.match(/[?&]link=(\d+)/i);
      const epNum = labelEpMatch ? parseInt(labelEpMatch[1], 10) : (queryEpMatch ? parseInt(queryEpMatch[1], 10) : null);

      if (epNum === Number(targetEp)) {
        const fullUrl = href.startsWith('http') ? href : `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
        matches.push({ line: lineNum, lineName, epNum, url: fullUrl });
      }
    }
  }

  return matches.sort((a, b) => a.line - b.line);
}

/**
 * Extract <script id="moe-player-config">{...}</script> JSON from a 5dm.dev episode page.
 */
export function extractMoePlayerConfig(html) {
  const m = html.match(/<script[^>]+id=["']moe-player-config["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1].trim());
  } catch {
    return null;
  }
}

/**
 * Follow 5dm.dev/api/ev.php 302 redirect to obtain the direct Akamai CDN MP4/HLS URL.
 */
async function resolveEvRedirect(evUrl, refererUrl, cookies = '') {
  if (!evUrl.includes('/api/ev.php')) return evUrl;
  try {
    const res = await fetch(evUrl, {
      headers: {
        ...BROWSER_HEADERS,
        'Referer': refererUrl || REFERER,
        ...(cookies ? { 'Cookie': cookies } : {})
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(6000)
    });
    const loc = res.headers.get('location');
    if ((res.status === 301 || res.status === 302 || res.status === 307 || res.status === 308) && loc && loc.startsWith('http')) {
      return loc;
    }
  } catch {}
  return evUrl;
}

export async function resolveFiveDmStream({
  title,
  candidates = [],
  episode = 1
}) {
  const queries = buildChineseQueries(title, candidates);
  if (queries.length === 0) {
    return { success: false, reasonCode: 'INVALID_QUERY', error: '5dm.dev 缺少搜尋關鍵字' };
  }

  const externalSearchUrl = `${BASE_URL}/timeline`;

  try {
    const catalog = await getFiveDmCatalog();
    if (!catalog.length) {
      return {
        success: false,
        reasonCode: 'NETWORK_ERROR',
        externalSearchUrl,
        error: '無法載入 5dm.dev 公開番劇索引'
      };
    }

    const scored = catalog
      .map(item => ({ ...item, score: verifyTitleMatch(queries, item.title) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score);

    const bangumi = scored[0];
    if (!bangumi?.url) {
      return {
        success: false,
        reasonCode: 'NOT_FOUND',
        externalSearchUrl,
        error: `5dm.dev 當季/近期片庫查無《${title}》（已索引 ${catalog.length} 部作品）`
      };
    }

    // Fetch main bangumi page (cached)
    let mainHtml = pageCache.get(bangumi.url);
    let sessionCookies = '';
    if (!mainHtml) {
      const mainRes = await fetch(bangumi.url, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(6500)
      });
      if (!mainRes.ok) {
        return {
          success: false,
          statusCode: mainRes.status,
          reasonCode: mainRes.status === 403 ? 'CLOUDFLARE_403' : `HTTP_${mainRes.status}`,
          externalSearchUrl: bangumi.url,
          error: `5dm.dev 無法開啟作品頁 (HTTP ${mainRes.status})`
        };
      }
      sessionCookies = extractCookies(mainRes);
      mainHtml = await mainRes.text();
      pageCache.set(bangumi.url, mainHtml);
    }

    const epLinks = parseFiveDmEpisodes(mainHtml, episode);
    const targets = epLinks.length > 0
      ? epLinks
      : (Number(episode) === 1 ? [{ line: 1, lineName: '預設線路', epNum: 1, url: bangumi.url, html: mainHtml }] : []);

    if (targets.length === 0) {
      return {
        success: false,
        reasonCode: 'EPISODE_NOT_FOUND',
        externalSearchUrl: bangumi.url,
        error: `5dm.dev 找不到《${bangumi.title}》第 ${episode} 集`
      };
    }

    for (const target of targets.slice(0, 3)) {
      try {
        let epHtml = target.html || null;
        let cookies = sessionCookies;

        if (!epHtml) {
          const epRes = await fetch(target.url, {
            headers: {
              ...BROWSER_HEADERS,
              'Referer': bangumi.url,
              ...(cookies ? { 'Cookie': cookies } : {})
            },
            signal: AbortSignal.timeout(6500)
          });
          if (!epRes.ok) continue;
          const newCookies = extractCookies(epRes);
          if (newCookies) cookies = cookies ? `${cookies}; ${newCookies}` : newCookies;
          epHtml = await epRes.text();
        }

        const config = extractMoePlayerConfig(epHtml);
        if (!config?.url) continue;

        const rawUrl = decodeHtmlEntities(String(config.url).replace(/\\\//g, '/'));
        if (!rawUrl.startsWith('http')) continue;

        // Resolve api/ev.php 302 redirect to direct Akamai CDN MP4/HLS
        const resolvedUrl = await resolveEvRedirect(rawUrl, target.url, cookies);
        const isHls = config.type === 'hls' || resolvedUrl.includes('.m3u8');
        const isMp4 = !isHls && (rawUrl.includes('.mp4') || resolvedUrl.includes('video_mp4') || resolvedUrl.includes('.mp4'));

        const cookieParam = cookies && resolvedUrl === rawUrl ? `&cookies=${encodeURIComponent(cookies)}` : '';
        const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(resolvedUrl)}&referer=${encodeURIComponent(REFERER)}${cookieParam}`;

        return {
          success: true,
          animeTitle: bangumi.title || title,
          episode: Number(episode),
          mode: 'sub',
          serverName: `5dm.dev (${target.lineName} · ${isHls ? 'HLS' : 'MP4'})`,
          streamUrl: resolvedUrl,
          proxiedStreamUrl,
          isMp4,
          subtitles: [],
          proxiedSubtitles: [],
          referer: REFERER,
          cookies
        };
      } catch {
        // Try next 5dm backup line
      }
    }

    return {
      success: false,
      reasonCode: 'STREAM_EXTRACT_FAILED',
      externalSearchUrl: bangumi.url,
      error: `5dm.dev 無法解析《${bangumi.title}》第 ${episode} 集的播放位址`
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      success: false,
      reasonCode: isTimeout ? 'TIMEOUT' : 'EXCEPTION',
      externalSearchUrl,
      error: `5dm.dev 解析失敗: ${err.message}`
    };
  }
}

export default { resolveFiveDmStream, parseFiveDmEpisodes, extractMoePlayerConfig, parseFiveDmCatalogCards };
