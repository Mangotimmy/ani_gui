// server/services/sources/fivedm.js - 5dm.dev (五弹幕) Stream Resolver
import * as OpenCC from 'opencc-js';
import { BoundedCache } from '../cache.js';
import { getAliasCandidates } from '../db.js';
import { verifyTitleMatch } from './anime1.js';

const s2t = OpenCC.Converter({ from: 'cn', to: 'tw' });
const t2s = OpenCC.Converter({ from: 'tw', to: 'cn' });

const BASE_URL = 'https://www.5dm.dev';
const REFERER = 'https://www.5dm.dev/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const searchCache = new BoundedCache(200, 30 * 60 * 1000);
const searchMissCache = new BoundedCache(200, 3 * 60 * 1000);
const pageCache = new BoundedCache(200, 15 * 60 * 1000);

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

  // Prioritize Chinese queries first since 5dm.dev is a Chinese bangumi site
  const all = Array.from(querySet);
  const cjk = all.filter(hasCjk);
  const nonCjk = all.filter(q => !hasCjk(q));
  return [...cjk, ...nonCjk].slice(0, 8);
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
 * Search 5dm.dev for a bangumi page (/bangumi/dv<id>).
 */
async function searchFiveDm(queries) {
  const deadline = Date.now() + 8000;

  for (const q of queries) {
    if (Date.now() >= deadline) break;
    const key = q.toLowerCase();
    if (searchCache.has(key)) return searchCache.get(key);
    if (searchMissCache.has(key)) continue;

    // 1. Try WordPress REST API first (fast, lightweight JSON)
    try {
      const wpUrl = `${BASE_URL}/wp-json/wp/v2/posts?search=${encodeURIComponent(q)}&per_page=10&_fields=id,link,title`;
      const wpRes = await fetch(wpUrl, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(Math.min(4000, Math.max(1500, deadline - Date.now())))
      });
      if (wpRes.ok) {
        const posts = await wpRes.json();
        if (Array.isArray(posts) && posts.length > 0) {
          const candidates = posts
            .filter(p => p?.link && /\/bangumi\/dv\d+/i.test(p.link))
            .map(p => {
              const titleText = decodeHtmlEntities(String(p.title?.rendered || '').replace(/<[^>]*>/g, '').trim());
              return { url: p.link, title: titleText, score: verifyTitleMatch(queries, titleText) };
            })
            .filter(p => p.score > 0)
            .sort((a, b) => b.score - a.score);

          if (candidates[0]) {
            searchCache.set(key, candidates[0]);
            return candidates[0];
          }
        }
      }
    } catch {
      // Fall through to HTML search
    }

    if (Date.now() >= deadline) break;

    // 2. Fallback: HTML search page (/?s=...)
    try {
      const htmlUrl = `${BASE_URL}/?s=${encodeURIComponent(q)}`;
      const res = await fetch(htmlUrl, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER },
        signal: AbortSignal.timeout(Math.min(4500, Math.max(1500, deadline - Date.now())))
      });
      if (!res.ok) continue;
      const html = await res.text();

      const matches = [...html.matchAll(/<a[^>]+href="(https?:\/\/www\.5dm\.dev\/bangumi\/dv\d+[^"]*)"[^>]*title="([^"]+)"/gi)];
      const fallbackMatches = matches.length > 0
        ? matches
        : [...html.matchAll(/<a[^>]+href="(\/bangumi\/dv\d+[^"]*)"[^>]*>([^<]{2,120})<\/a>/gi)];

      const scored = fallbackMatches
        .map(m => {
          const href = m[1].startsWith('http') ? m[1] : `${BASE_URL}${m[1]}`;
          const titleText = decodeHtmlEntities(m[2].replace(/<[^>]*>/g, '').trim());
          return { url: href.split('?')[0], title: titleText, score: verifyTitleMatch(queries, titleText) };
        })
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);

      if (scored[0]) {
        searchCache.set(key, scored[0]);
        return scored[0];
      }
      searchMissCache.set(key, true);
    } catch {
      // Transient timeout; try next query
    }
  }

  return null;
}

/**
 * Parse episode links from 5dm.dev's <div class="tm-multilink"> table.
 * Returns prioritized list of { line, lineName, epNum, url } matching epNum.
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

      // Match episode number from label ("第8集", "08", "8") or query string (link=8)
      const labelEpMatch = label.match(/第\s*(\d+)\s*[集話话]/) || label.match(/\b(\d{1,4})\b/);
      const queryEpMatch = href.match(/[?&]link=(\d+)/i);
      const epNum = labelEpMatch ? parseInt(labelEpMatch[1], 10) : (queryEpMatch ? parseInt(queryEpMatch[1], 10) : null);

      if (epNum === Number(targetEp)) {
        const fullUrl = href.startsWith('http') ? href : `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
        matches.push({ line: lineNum, lineName, epNum, url: fullUrl });
      }
    }
  }

  // Prefer 繁体/line 1 first, then backup lines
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

export async function resolveFiveDmStream({
  title,
  candidates = [],
  episode = 1
}) {
  const queries = buildChineseQueries(title, candidates);
  if (queries.length === 0) {
    return { success: false, error: '5dm.dev 缺少搜尋關鍵字' };
  }

  try {
    const bangumi = await searchFiveDm(queries);
    if (!bangumi?.url) {
      return { success: false, error: `5dm.dev 查無《${title}》` };
    }

    // Fetch main bangumi page (cached) to discover episode line links
    let mainHtml = pageCache.get(bangumi.url);
    let sessionCookies = '';
    if (!mainHtml) {
      const mainRes = await fetch(bangumi.url, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER },
        signal: AbortSignal.timeout(6000)
      });
      if (!mainRes.ok) {
        return { success: false, error: `5dm.dev 無法開啟作品頁 (HTTP ${mainRes.status})` };
      }
      sessionCookies = extractCookies(mainRes);
      mainHtml = await mainRes.text();
      pageCache.set(bangumi.url, mainHtml);
    }

    const epLinks = parseFiveDmEpisodes(mainHtml, episode);
    // If episode 1 is embedded directly on the main page and no explicit link matched, try main page config
    const targets = epLinks.length > 0
      ? epLinks
      : (Number(episode) === 1 ? [{ line: 1, lineName: '預設線路', epNum: 1, url: bangumi.url, html: mainHtml }] : []);

    if (targets.length === 0) {
      return { success: false, error: `5dm.dev 找不到《${bangumi.title}》第 ${episode} 集` };
    }

    for (const target of targets.slice(0, 3)) {
      try {
        let epHtml = target.html || null;
        let cookies = sessionCookies;

        if (!epHtml) {
          const epRes = await fetch(target.url, {
            headers: {
              'User-Agent': USER_AGENT,
              'Referer': bangumi.url,
              ...(cookies ? { 'Cookie': cookies } : {})
            },
            signal: AbortSignal.timeout(6000)
          });
          if (!epRes.ok) continue;
          const newCookies = extractCookies(epRes);
          if (newCookies) cookies = cookies ? `${cookies}; ${newCookies}` : newCookies;
          epHtml = await epRes.text();
        }

        const config = extractMoePlayerConfig(epHtml);
        if (!config?.url) continue;

        const streamUrl = decodeHtmlEntities(String(config.url).replace(/\\\//g, '/'));
        if (!streamUrl.startsWith('http')) continue;

        const cookieParam = cookies ? `&cookies=${encodeURIComponent(cookies)}` : '';
        const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(streamUrl)}&referer=${encodeURIComponent(REFERER)}${cookieParam}`;

        return {
          success: true,
          animeTitle: bangumi.title || title,
          episode: Number(episode),
          mode: 'sub',
          serverName: `5dm.dev (${target.lineName})`,
          streamUrl,
          proxiedStreamUrl,
          subtitles: [],
          proxiedSubtitles: [],
          referer: REFERER,
          cookies
        };
      } catch {
        // Try next 5dm backup line
      }
    }

    return { success: false, error: `5dm.dev 無法解析《${bangumi.title}》第 ${episode} 集的播放位址` };
  } catch (err) {
    return { success: false, error: `5dm.dev 解析失敗: ${err.message}` };
  }
}

export default { resolveFiveDmStream, parseFiveDmEpisodes, extractMoePlayerConfig };
