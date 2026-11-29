// server/services/sources/fivedm.js - 5dm (五弹幕) Stream Resolver
//
// Verified 2026-05: only the six static catalog pages are publicly reachable without a WAF
// challenge: `/`, `/timeline`, `/bgm`, `/video/bangumi`, `/video/end`, `/video/ova` (HTTP 200).
// `/?s=<query>`, `/wp-json/...` and `/bangumi/page/N` all answer HTTP 403 with
// `Cf-Mitigated: challenge` + `Server: cloudflare`, so title search must happen client-side
// against the catalog instead of pretending the title does not exist.
//
// Episode pages expose `<script id="moe-player-config">{url:"/api/ev.php?..."}</script>`; following
// that 302 yields the direct Akamai CDN MP4/HLS. The config carries NO subtitle fields (hard-subbed).
import * as OpenCC from 'opencc-js';
import { BoundedCache } from '../cache.js';
import { getAliasCandidates } from '../db.js';
import { verifyTitleMatch } from './anime1.js';
import { normalizeSubtitleTracks, buildProxiedSubtitleTracks } from '../subtitleTracks.js';

const s2t = OpenCC.Converter({ from: 'cn', to: 'tw' });
const t2s = OpenCC.Converter({ from: 'tw', to: 'cn' });

const DEFAULT_5DM_DOMAIN = 'www.5dm.dev';
const KNOWN_5DM_DOMAINS = ['www.5dm.dev', 'www.5dm.me'];
// The six catalog pages that answer HTTP 200 (no /bangumi/page/N, those are WAF-blocked).
const CATALOG_PATHS = ['/', '/timeline', '/bgm', '/video/bangumi', '/video/end', '/video/ova'];
const HOST_PROBE_TTL_MS = 30 * 60 * 1000;
const CATALOG_TTL_MS = 30 * 60 * 1000;
const BLOCKED_CACHE_TTL_MS = 2 * 60 * 1000; // short TTL for WAF-blocked catalogs/hosts
const SUBTITLE_NOTE = 'hard-subbed / no soft subtitle tracks';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const hostProbeCache = new BoundedCache(6, HOST_PROBE_TTL_MS); // resolved origin per preferred domain
const catalogCache = new BoundedCache(6, CATALOG_TTL_MS); // catalog per origin
const pageCache = new BoundedCache(200, 15 * 60 * 1000); // bangumi/episode page HTML
const inFlightCatalogs = new Map();
let activeFiveDmOrigin = '';

const CF_BODY_MARKERS = /just a moment|checking your browser|cf-browser-verification|cf-challenge|challenge-platform|cf_chl_|attention required|enable javascript and cookies to continue|cloudflare|access denied|存取被拒絕|存取被拒绝|访问被拒绝|請稍候|请稍候/i;

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#0?38;|&amp;/gi, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function cleanQuery(str = '') {
  return String(str)
    .replace(/[【】\[\]\(\)（）《》]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * Accept `www.5dm.dev`, `5dm.dev`, `https://www.5dm.me/` and return a canonical hostname.
 */
export function normalizeFiveDmDomain(value = '') {
  let raw = String(value || '').trim().toLowerCase();
  if (!raw) return DEFAULT_5DM_DOMAIN;
  raw = raw.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '');
  if (/^5dm\.(dev|me)$/.test(raw)) raw = `www.${raw}`;
  if (!/^(www\.)?5dm\.(dev|me)$/.test(raw)) return DEFAULT_5DM_DOMAIN;
  return raw;
}

/** Build `https://<host>` for a configured/known 5dm domain. */
export function fiveDmOrigin(domain = DEFAULT_5DM_DOMAIN) {
  return `https://${normalizeFiveDmDomain(domain)}`;
}

/**
 * Detect a Cloudflare WAF challenge/block:
 * HTTP 403/503 AND (Cf-Mitigated header OR `Server: cloudflare` OR challenge/blocked body markers).
 */
export function detectCloudflare(res, bodyText = '') {
  const status = Number(res?.status) || 0;
  const headers = res?.headers;
  const readHeader = (name) => {
    try {
      if (!headers) return '';
      if (typeof headers.get === 'function') return String(headers.get(name) || '');
      const lowered = String(name).toLowerCase();
      const key = Object.keys(headers).find(k => k.toLowerCase() === lowered);
      return key ? String(headers[key] || '') : '';
    } catch {
      return '';
    }
  };

  const mitigated = readHeader('cf-mitigated').toLowerCase();
  const server = readHeader('server').toLowerCase();
  const challenged = Boolean(mitigated) || server.includes('cloudflare') || CF_BODY_MARKERS.test(String(bodyText || ''));
  const challengeStatus = status === 403 || status === 503;
  return Boolean(challengeStatus && challenged);
}

function buildBrowserHeaders(origin, { userAgent = '', referer = '', cookies = '' } = {}) {
  const headers = {
    'User-Agent': userAgent || USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
    'Referer': referer || `${origin}/`
  };
  if (cookies) headers.Cookie = cookies;
  return headers;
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
 * Parse anime cards (`<article class="anime-card">`, fallback: any `/bangumi/dvNNN` anchor) into
 * `{ url, title }`. Links are always rewritten onto the origin the page was fetched from so a
 * mixed 5dm.dev/5dm.me catalog never points at a host that was not verified as reachable.
 */
export function parseFiveDmCatalogCards(html, origin = fiveDmOrigin()) {
  const map = new Map();
  const text = String(html || '');
  const baseOrigin = String(origin || fiveDmOrigin()).replace(/\/+$/, '');
  const isBangumiUrl = (u) => /\/bangumi\/dv\d+/i.test(u);

  const resolveLink = (href) => {
    const raw = decodeHtmlEntities(String(href || '').trim()).replace(/\\\//g, '/');
    if (!raw) return '';
    try {
      const parsed = new URL(raw, `${baseOrigin}/`);
      if (!isBangumiUrl(parsed.pathname)) return '';
      return `${baseOrigin}${parsed.pathname}${parsed.search}`;
    } catch {
      return '';
    }
  };

  // Pattern 1: anime-card articles with img alt="..."
  const cardRegex = /<article[^>]*class="[^"]*anime-card[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
  let m;
  while ((m = cardRegex.exec(text)) !== null) {
    const card = m[1];
    const hrefMatch = card.match(/href="([^"]+)"/i);
    const url = hrefMatch ? resolveLink(hrefMatch[1]) : '';
    if (!url || map.has(url)) continue;
    const altMatch = card.match(/alt="([^"]+)"/i);
    const titleMatch = card.match(/<h[234][^>]*>([\s\S]*?)<\/h[234]>/i) || card.match(/title="([^"]+)"/i);
    const title = decodeHtmlEntities(
      String(altMatch ? altMatch[1] : (titleMatch ? titleMatch[1] : '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (title) map.set(url, { url, title });
  }

  // Pattern 2: any other direct /bangumi/dvNNN links (title attribute or inner text)
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((m = linkRegex.exec(text)) !== null) {
    const attrs = m[1];
    const hrefMatch = attrs.match(/href="([^"]+)"/i);
    if (!hrefMatch) continue;
    const url = resolveLink(hrefMatch[1]);
    if (!url || map.has(url)) continue;
    const titleAttr = (attrs.match(/title="([^"]+)"/i) || [])[1] || '';
    const title = decodeHtmlEntities(
      String(titleAttr || m[2] || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (title && title.length >= 2 && title.length <= 120) {
      map.set(url, { url, title });
    }
  }

  return Array.from(map.values());
}

/**
 * Parse episode links from 5dm's `<div class="tm-multilink">` table (`?line=N&link=<ep>`).
 */
export function parseFiveDmEpisodes(html, targetEp, origin = fiveDmOrigin()) {
  const matches = [];
  const baseOrigin = String(origin || fiveDmOrigin()).replace(/\/+$/, '');
  const rowRegex = /<tr[^>]*data-source-row="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(String(html || ''))) !== null) {
    const lineNum = parseInt(rowMatch[1], 10);
    const rowHtml = rowMatch[2];
    const lineNameMatch = rowHtml.match(/<td[^>]*class="multilink-title"[^>]*>([\s\S]*?)<\/td>/i);
    const lineName = lineNameMatch ? decodeHtmlEntities(lineNameMatch[1].replace(/<[^>]*>/g, '').trim()) : `線路 ${lineNum}`;

    const linkRegex = /<a[^>]+href="([^"]+)"[^>]*(?:title="([^"]*)")?[^>]*>([\s\S]*?)<\/a>/gi;
    let aMatch;
    while ((aMatch = linkRegex.exec(rowHtml)) !== null) {
      const href = decodeHtmlEntities(aMatch[1]).replace(/\\\//g, '/');
      const label = decodeHtmlEntities((aMatch[2] || aMatch[3] || '').replace(/<[^>]*>/g, '').trim());

      const labelEpMatch = label.match(/第\s*(\d+)\s*[集話话]/) || label.match(/\b(\d{1,4})\b/);
      const queryEpMatch = href.match(/[?&]link=(\d+)/i);
      const epNum = labelEpMatch ? parseInt(labelEpMatch[1], 10) : (queryEpMatch ? parseInt(queryEpMatch[1], 10) : null);

      if (epNum === Number(targetEp)) {
        let fullUrl = href;
        try {
          const parsed = new URL(href, `${baseOrigin}/`);
          fullUrl = `${baseOrigin}${parsed.pathname}${parsed.search}`;
        } catch {
          fullUrl = href.startsWith('http') ? href : `${baseOrigin}${href.startsWith('/') ? '' : '/'}${href}`;
        }
        matches.push({ line: lineNum, lineName, epNum, url: fullUrl });
      }
    }
  }

  return matches.sort((a, b) => a.line - b.line);
}

/**
 * Extract `<script id="moe-player-config">{...}</script>` JSON from a 5dm episode page.
 */
export function extractMoePlayerConfig(html) {
  const m = String(html || '').match(/<script[^>]+id=["']moe-player-config["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1].trim());
  } catch {
    return null;
  }
}

/**
 * Follow `/api/ev.php` 302 redirect to obtain the direct Akamai CDN MP4/HLS URL.
 */
async function resolveEvRedirect(evUrl, refererUrl, cookies = '', { userAgent = '', timeoutMs = 2500 } = {}) {
  if (!evUrl.includes('/api/ev.php')) return evUrl;
  try {
    const res = await fetch(evUrl, {
      headers: buildBrowserHeaders(fiveDmOrigin(), {
        userAgent,
        referer: refererUrl || `${fiveDmOrigin()}/`,
        cookies
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs)
    });
    const loc = res.headers.get('location');
    if ((res.status === 301 || res.status === 302 || res.status === 307 || res.status === 308) && loc && loc.startsWith('http')) {
      return loc;
    }
  } catch {}
  return evUrl;
}

/**
 * Fetch one 5dm page and return rich status metadata instead of collapsing every failure to [].
 */
async function fetchFiveDmPage(url, origin = fiveDmOrigin(), { userAgent = '', referer = '', cookies = '', timeoutMs = 2500, parseCards = false } = {}) {
  try {
    const res = await fetch(url, {
      headers: buildBrowserHeaders(origin, { userAgent, referer, cookies }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const status = res.status;
    let bodyText = '';
    try {
      bodyText = await res.text();
    } catch {}
    const cloudflare = detectCloudflare(res, bodyText);
    const page = {
      url,
      ok: Boolean(res.ok),
      status,
      statusCode: status,
      blocked: cloudflare || status === 403 || status === 503,
      cloudflare,
      items: [],
      cookies: extractCookies(res),
      html: '',
      error: null
    };
    if (res.ok) {
      page.html = bodyText;
      if (parseCards) page.items = parseFiveDmCatalogCards(bodyText, origin);
    } else {
      page.error = cloudflare ? `Cloudflare WAF challenge (HTTP ${status})` : `HTTP ${status}`;
    }
    return page;
  } catch (err) {
    return {
      url,
      ok: false,
      status: 0,
      statusCode: null,
      blocked: false,
      cloudflare: false,
      items: [],
      cookies: '',
      html: '',
      error: err?.message || 'network error',
      timeout: err?.name === 'TimeoutError' || err?.name === 'AbortError'
    };
  }
}

/**
 * Load + cache every public catalog page of one origin (6 parallel HTTP-200 requests).
 */
async function loadFiveDmCatalogForOrigin(origin, { userAgent = '', timeoutMs = 2250 } = {}) {
  const cacheKey = `catalog:${origin}`;
  const cached = catalogCache.get(cacheKey);
  if (cached) return cached;
  if (inFlightCatalogs.has(cacheKey)) return inFlightCatalogs.get(cacheKey);

  const promise = (async () => {
    const pages = CATALOG_PATHS.map(path => `${origin}${path}`);
    const settled = await Promise.allSettled(
      pages.map(url => fetchFiveDmPage(url, origin, { userAgent, timeoutMs, parseCards: true }))
    );

    const merged = new Map();
    const pageResults = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        const page = result.value;
        pageResults.push({
          url: pages[index],
          status: page.status,
          statusCode: page.statusCode,
          blocked: page.blocked,
          cloudflare: page.cloudflare,
          itemCount: page.items.length,
          error: page.error || null
        });
        for (const item of page.items) {
          if (!merged.has(item.url)) merged.set(item.url, item);
        }
      } else {
        pageResults.push({
          url: pages[index],
          status: 0,
          statusCode: null,
          blocked: false,
          itemCount: 0,
          error: result.reason?.message || 'fetch failed'
        });
      }
    });

    const items = Array.from(merged.values());
    const responded = pageResults.filter(p => Number(p.statusCode) > 0);
    const everyBlocked = pageResults.length > 0 && pageResults.every(p => p.blocked || p.statusCode === 403 || p.statusCode === 503);
    const anyChallenge = pageResults.some(p => p.statusCode === 403 || p.statusCode === 503 || p.blocked);
    const catalog = {
      origin,
      items,
      itemCount: items.length,
      blocked: items.length === 0 && everyBlocked,
      statusCode: anyChallenge ? 403 : (responded[0]?.statusCode || null),
      pageResults
    };
    // A WAF block is transient: cache it briefly (not for the full catalog window) so a recovered
    // host is retried soon instead of being reported blocked for 30 minutes.
    catalogCache.set(cacheKey, catalog, catalog.blocked ? BLOCKED_CACHE_TTL_MS : undefined);
    return catalog;
  })().finally(() => {
    inFlightCatalogs.delete(cacheKey);
  });

  inFlightCatalogs.set(cacheKey, promise);
  return promise;
}

/**
 * Remember which 5dm host actually serves a catalog.
 *
 * `5dm.me` is a landing page (`/timeline` 404s), so the configured `primary5dmDomain` is probed
 * first and the alternate host is probed only when the primary yields no cards. The decision is
 * cached for the whole catalog window (HOST_PROBE_TTL_MS), so a working host is reused without
 * re-probing on every episode.
 */
async function resolveFiveDmCatalog(primaryDomain, { userAgent = '', timeoutMs = 2250 } = {}) {
  const preferred = normalizeFiveDmDomain(primaryDomain);
  const cacheKey = `probe:${preferred}`;
  const cached = hostProbeCache.get(cacheKey);
  if (cached) {
    activeFiveDmOrigin = cached.origin;
    return cached;
  }

  const candidates = [preferred, ...KNOWN_5DM_DOMAINS.filter(domain => domain !== preferred)];
  const probeResults = [];
  let working = null;

  for (const domain of candidates) {
    const origin = `https://${domain}`;
    const catalog = await loadFiveDmCatalogForOrigin(origin, { userAgent, timeoutMs });
    probeResults.push({
      domain,
      origin,
      itemCount: catalog.itemCount,
      blocked: catalog.blocked,
      statusCode: catalog.statusCode
    });
    if (catalog.itemCount > 0) {
      working = { ...catalog, domain };
      break;
    }
  }

  let resolved;
  if (working) {
    resolved = {
      ...working,
      domain: working.domain,
      blocked: false,
      probeResults
    };
  } else {
    const primaryCatalog = await loadFiveDmCatalogForOrigin(`https://${preferred}`, { userAgent, timeoutMs });
    const everyBlocked = probeResults.length > 0 && probeResults.every(r => r.blocked || r.statusCode === 403 || r.statusCode === 503);
    resolved = {
      ...primaryCatalog,
      domain: preferred,
      blocked: primaryCatalog.blocked || everyBlocked,
      probeResults
    };
  }

  activeFiveDmOrigin = resolved.origin;
  hostProbeCache.set(cacheKey, resolved, resolved.blocked ? BLOCKED_CACHE_TTL_MS : undefined);
  return resolved;
}

/**
 * Public catalog loader (used by resolveFiveDmStream and safe to call from diagnostics/tests).
 * Returns `{ origin, domain, items, itemCount, blocked, statusCode, pageResults, probeResults }`.
 */
export async function getFiveDmCatalog(primaryDomain = DEFAULT_5DM_DOMAIN, options = {}) {
  return resolveFiveDmCatalog(primaryDomain, options);
}

function buildExternalSearchUrl(origin, title, candidates = [], convertTradToSimp = true) {
  const base = cleanQuery(title) || cleanQuery((Array.isArray(candidates) ? candidates.find(Boolean) : '') || '');
  const searchTitle = convertTradToSimp && base ? t2s(base) : base;
  const suffix = searchTitle ? `/?s=${encodeURIComponent(searchTitle)}` : '/';
  return `${origin}${suffix}`;
}

function failureResult({ error, reasonCode = 'EXCEPTION', statusCode = null, externalSearchUrl = '', blocked = false, extra = {} }) {
  return {
    success: false,
    source: '5dm',
    error,
    reasonCode,
    statusCode,
    externalSearchUrl,
    ...(blocked ? { blocked: true } : {}),
    ...extra
  };
}

/**
 * @param {object} params
 * @param {string} params.title - Anime title.
 * @param {string[]} params.candidates - Alternative titles/synonyms.
 * @param {number} params.episode - Episode number.
 * @param {object} [params.options] - Runtime options:
 *   { primary5dmDomain, autoConvertSearchTradToSimp, shareSessionCookiesWithResolver,
 *     customUserAgent, resolverTimeoutMs }
 */
export async function resolveFiveDmStream({
  title = '',
  candidates = [],
  episode = 1,
  options = null,
  primary5dmDomain,
  autoConvertSearchTradToSimp,
  shareSessionCookiesWithResolver,
  customUserAgent,
  resolverTimeoutMs
} = {}) {
  const optionBag = options && typeof options === 'object' ? options : {};
  const pick = (direct, key, fallback) => {
    if (direct !== undefined && direct !== null) return direct;
    if (optionBag[key] !== undefined && optionBag[key] !== null) return optionBag[key];
    return fallback;
  };

  const preferredDomain = pick(primary5dmDomain, 'primary5dmDomain', DEFAULT_5DM_DOMAIN);
  const convertTradToSimp = pick(autoConvertSearchTradToSimp, 'autoConvertSearchTradToSimp', true) !== false;
  const shareCookies = pick(shareSessionCookiesWithResolver, 'shareSessionCookiesWithResolver', true) !== false;
  const userAgent = String(pick(customUserAgent, 'customUserAgent', '') || '').trim();

  const budgetMs = clampNumber(pick(resolverTimeoutMs, 'resolverTimeoutMs', 4500), 1500, 20000, 4500);
  const catalogPageTimeoutMs = Math.min(2600, Math.max(1200, Math.round(budgetMs * 0.5)));
  const pageTimeoutMs = Math.min(4000, Math.max(1200, Math.round(budgetMs * 0.45)));
  const redirectTimeoutMs = Math.min(2600, Math.max(1000, Math.round(budgetMs * 0.35)));

  const queries = buildChineseQueries(title, candidates);
  if (queries.length === 0) {
    return failureResult({ reasonCode: 'INVALID_QUERY', error: '5dm 缺少搜尋關鍵字' });
  }

  try {
    const catalog = await resolveFiveDmCatalog(preferredDomain, {
      userAgent,
      timeoutMs: catalogPageTimeoutMs
    });
    const origin = catalog.origin || activeFiveDmOrigin || fiveDmOrigin(preferredDomain);
    const referer = `${origin}/`;
    const domainLabel = String(origin).replace(/^https?:\/\//, '');
    const externalSearchUrl = buildExternalSearchUrl(origin, title, candidates, convertTradToSimp);

    if (!catalog.itemCount) {
      if (catalog.blocked) {
        const blockedPages = (catalog.pageResults || []).filter(p => p.blocked || p.statusCode === 403 || p.statusCode === 503).length;
        return failureResult({
          blocked: true,
          statusCode: catalog.statusCode || 403,
          reasonCode: catalog.statusCode === 403 || blockedPages > 0 ? 'CLOUDFLARE_403' : 'CATALOG_BLOCKED',
          externalSearchUrl: `${origin}/timeline`,
          error: `5dm（${domainLabel}）的公開片庫頁面被 Cloudflare WAF 阻擋（HTTP 403 Cf-Mitigated: challenge，${blockedPages}/${(catalog.pageResults || []).length} 頁遭阻擋），無法比對片庫。請改用其他線路，或點擊下方連結直接前往 5dm 網站。`,
          extra: { catalogSize: 0, host: domainLabel, blockedPages }
        });
      }
      return failureResult({
        reasonCode: 'CATALOG_EMPTY',
        statusCode: catalog.statusCode || null,
        externalSearchUrl,
        error: `5dm（${domainLabel}）的公開片庫頁面沒有回傳任何動畫卡片（已檢查 ${(catalog.pageResults || []).length} 頁）。可能是網站改版或線路異常，請點擊下方連結前往 5dm 網站確認。`,
        extra: { catalogSize: 0, host: domainLabel }
      });
    }

    // Cross-script matching: verifyTitleMatch normalizes both sides to Traditional Chinese cores.
    const scored = catalog.items
      .map(item => ({ ...item, score: verifyTitleMatch(queries, item.title) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score);

    const bangumi = scored[0];
    if (!bangumi?.url) {
      const blockedPageCount = (catalog.pageResults || []).filter(p => p.blocked || p.statusCode === 403 || p.statusCode === 503).length;
      const partialNote = blockedPageCount > 0
        ? `（其中 ${blockedPageCount}/${(catalog.pageResults || []).length} 個片庫頁面同時被 Cloudflare WAF 阻擋，比對結果可能不完整）`
        : '';
      return failureResult({
        reasonCode: 'NOT_FOUND_IN_CATALOG',
        statusCode: 200,
        externalSearchUrl,
        error: `5dm（${domainLabel}）公開片庫（已索引 ${catalog.itemCount} 部作品）未收錄《${title}》${partialNote}。5dm 的站內搜尋 (/?s=) 目前被 Cloudflare WAF 阻擋（HTTP 403），無法即時查詢全站片庫，請點擊下方連結手動搜尋或改用其他線路。`,
        extra: { catalogSize: catalog.itemCount, host: domainLabel, blockedPages: blockedPageCount }
      });
    }

    // Fetch the matched bangumi page (cached for 15 minutes).
    let mainHtml = pageCache.get(bangumi.url);
    let sessionCookies = '';
    if (!mainHtml) {
      const mainPage = await fetchFiveDmPage(bangumi.url, origin, { userAgent, referer, timeoutMs: pageTimeoutMs });
      if (!mainPage.ok) {
        if (mainPage.blocked) {
          return failureResult({
            blocked: true,
            statusCode: mainPage.statusCode || 403,
            reasonCode: mainPage.cloudflare || mainPage.statusCode === 403 ? 'CLOUDFLARE_403' : `HTTP_${mainPage.statusCode}`,
            externalSearchUrl: bangumi.url,
            error: `5dm（${domainLabel}）作品頁《${bangumi.title}》被 Cloudflare WAF 阻擋（HTTP ${mainPage.statusCode || 'unknown'} cf-mitigated challenge），無法開啟播放清單。`,
            extra: { catalogSize: catalog.itemCount, host: domainLabel }
          });
        }
        return failureResult({
          statusCode: mainPage.statusCode || null,
          reasonCode: mainPage.statusCode ? `HTTP_${mainPage.statusCode}` : 'NETWORK_ERROR',
          externalSearchUrl: bangumi.url,
          error: `5dm（${domainLabel}）無法開啟作品頁《${bangumi.title}》${mainPage.error ? `（${mainPage.error}）` : ''}。`
        });
      }
      mainHtml = mainPage.html;
      if (shareCookies) sessionCookies = mainPage.cookies || '';
      pageCache.set(bangumi.url, mainHtml);
    }

    const epLinks = parseFiveDmEpisodes(mainHtml, episode, origin);
    const targets = epLinks.length > 0
      ? epLinks
      : (Number(episode) === 1 ? [{ line: 1, lineName: '預設線路', epNum: 1, url: bangumi.url, html: mainHtml }] : []);

    if (targets.length === 0) {
      return failureResult({
        reasonCode: 'EPISODE_NOT_FOUND',
        externalSearchUrl: bangumi.url,
        error: `5dm（${domainLabel}）找不到《${bangumi.title}》第 ${episode} 集（作品頁只有其他集數）。`
      });
    }

    const pageFailures = [];
    for (const target of targets.slice(0, 3)) {
      try {
        let epHtml = target.html || null;
        let cookies = shareCookies ? sessionCookies : '';

        if (!epHtml) {
          const epPage = await fetchFiveDmPage(target.url, origin, {
            userAgent,
            referer: bangumi.url,
            cookies,
            timeoutMs: pageTimeoutMs
          });
          if (!epPage.ok) {
            const isWaf = epPage.blocked || epPage.statusCode === 403 || epPage.cloudflare;
            pageFailures.push({
              url: target.url,
              line: target.line,
              statusCode: epPage.statusCode || null,
              blocked: isWaf,
              reasonCode: isWaf ? 'CLOUDFLARE_403' : (epPage.statusCode ? `HTTP_${epPage.statusCode}` : 'NETWORK_ERROR'),
              reason: epPage.error || 'fetch failed'
            });
            // A WAF challenge on the episode page is a hard, actionable block: report it
            // instead of silently continuing to the next (equally blocked) line.
            if (isWaf) {
              return failureResult({
                blocked: true,
                statusCode: epPage.statusCode || 403,
                reasonCode: 'CLOUDFLARE_403',
                externalSearchUrl: target.url,
                error: `5dm（${domainLabel}）第 ${episode} 集播放頁被 Cloudflare WAF 阻擋（HTTP ${epPage.statusCode || 403} cf-mitigated challenge），無法取得 moe-player-config。請改用其他線路，或點擊下方連結直接前往 5dm 網站。`,
                extra: { host: domainLabel, line: target.lineName, lineName: target.lineName, episode: Number(episode) }
              });
            }
            continue;
          }
          if (shareCookies && epPage.cookies) {
            cookies = cookies ? `${cookies}; ${epPage.cookies}` : epPage.cookies;
          }
          epHtml = epPage.html;
        }

        const config = extractMoePlayerConfig(epHtml);
        if (!config?.url) {
          pageFailures.push({
            url: target.url,
            line: target.line,
            statusCode: 200,
            blocked: false,
            reasonCode: 'NO_PLAYER_CONFIG',
            reason: 'moe-player-config missing or without url'
          });
          continue;
        }

        const rawUrl = decodeHtmlEntities(String(config.url).replace(/\\\//g, '/'));
        if (!rawUrl.startsWith('http')) {
          pageFailures.push({
            url: target.url,
            line: target.line,
            statusCode: 200,
            blocked: false,
            reasonCode: 'INVALID_STREAM_URL',
            reason: 'player config url is not absolute'
          });
          continue;
        }

        // Resolve api/ev.php 302 redirect to the direct Akamai CDN MP4/HLS
        const resolvedUrl = await resolveEvRedirect(rawUrl, target.url, cookies, {
          userAgent,
          timeoutMs: redirectTimeoutMs
        });
        const isHls = config.type === 'hls' || resolvedUrl.includes('.m3u8') || rawUrl.includes('.m3u8');
        const isMp4 = !isHls && (
          config.type === 'mp4' ||
          rawUrl.includes('.mp4') ||
          resolvedUrl.includes('video_mp4') ||
          resolvedUrl.includes('.mp4')
        );
        const streamType = isHls ? 'hls' : 'mp4';

        const cookieParam = cookies && resolvedUrl === rawUrl && shareCookies ? `&cookies=${encodeURIComponent(cookies)}` : '';
        const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(resolvedUrl)}&referer=${encodeURIComponent(referer)}${cookieParam}`;

        const headers = {
          Referer: referer,
          'User-Agent': userAgent || USER_AGENT,
          Origin: origin
        };
        const subtitles = normalizeSubtitleTracks({ tracks: [], referer, headers, source: '5dm' });

        return {
          success: true,
          source: '5dm',
          animeTitle: bangumi.title || title,
          episode: Number(episode),
          mode: 'sub',
          serverName: `5dm (${target.lineName || config.lineTitle || '線路'} · ${isHls ? 'HLS' : 'MP4'})`,
          streamUrl: resolvedUrl,
          proxiedStreamUrl,
          isMp4,
          isHls,
          type: streamType,
          headers,
          subtitles,
          proxiedSubtitles: buildProxiedSubtitleTracks(subtitles),
          subtitleNote: SUBTITLE_NOTE,
          referer: headers.Referer,
          cookies,
          externalSearchUrl: bangumi.url
        };
      } catch (err) {
        pageFailures.push({
          url: target.url,
          line: target.line,
          statusCode: null,
          blocked: false,
          reasonCode: err?.reasonCode || (err?.name === 'TimeoutError' ? 'TIMEOUT' : 'EXCEPTION'),
          reason: err?.message || 'line failed'
        });
        // Try the next 5dm backup line
      }
    }

    const allBlocked = pageFailures.length > 0 && pageFailures.every(f => f.blocked);
    if (allBlocked) {
      return failureResult({
        blocked: true,
        statusCode: 403,
        reasonCode: 'CLOUDFLARE_403',
        externalSearchUrl: pageFailures[0]?.url || bangumi.url,
        error: `5dm（${domainLabel}）第 ${episode} 集的所有線路皆被 Cloudflare WAF 阻擋，無法解析播放位址。請改用其他線路。`
      });
    }

    const lastFailure = pageFailures[pageFailures.length - 1] || null;
    return failureResult({
      reasonCode: lastFailure?.statusCode === 403 ? 'CLOUDFLARE_403' : 'STREAM_EXTRACT_FAILED',
      statusCode: lastFailure?.statusCode || null,
      blocked: lastFailure?.statusCode === 403,
      externalSearchUrl: bangumi.url,
      error: `5dm（${domainLabel}）無法解析《${bangumi.title}》第 ${episode} 集的播放位址（已嘗試 ${pageFailures.length || targets.length} 條線路）。請改用其他線路或前往 5dm 網站。`,
      extra: { pageFailures }
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const origin = activeFiveDmOrigin || fiveDmOrigin(preferredDomain);
    return failureResult({
      reasonCode: isTimeout ? 'TIMEOUT' : (err?.reasonCode || 'EXCEPTION'),
      statusCode: err?.statusCode || null,
      externalSearchUrl: buildExternalSearchUrl(origin, title, candidates, convertTradToSimp),
      error: `5dm 解析失敗: ${err?.message || err}`
    });
  }
}

export default {
  resolveFiveDmStream,
  getFiveDmCatalog,
  parseFiveDmEpisodes,
  extractMoePlayerConfig,
  parseFiveDmCatalogCards,
  detectCloudflare,
  normalizeFiveDmDomain,
  fiveDmOrigin
};
