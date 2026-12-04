// server/services/subtitleTracks.js - Unified subtitle track normalization shared by every source.
//
// Every stream source (Anime1, 5dm, Bahamut, HiAnime, Miruro, Gogoanime, FramexTV, YouTube, WebEmbed)
// now answers with the same subtitle shape so the player can treat tracks uniformly:
//   { id, url, lang, label, langCode, format, headers, default, source, proxyUrl }
// `lang` stays the human readable display string used by VideoPlayer's menu (繁體中文 / English / ...)
// while `label` keeps the original upstream label and `langCode` the normalized BCP-47-ish code.
//
// Proxied tracks are served through GET /api/subtitles/proxy?url=…&referer=…&format=…&convert=…

const DEFAULT_SUBTITLE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_PROXY_BASE = '/api/subtitles/proxy';
const SUBTITLE_EXTENSIONS = ['vtt', 'srt', 'ass', 'ssa', 'ttml', 'dfxp', 'json'];

const BARE_LABELS = {
  'zh-tw': '繁體中文',
  'zh-hk': '繁體中文 (HK)',
  'zh-cn': '简体中文',
  zh: '中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어'
};

const AI_TRANSLATED_LANGS = [
  { to: 'zh-TW', label: '繁體中文 (TW/HK - AI繁中)', default: true },
  { to: 'zh-CN', label: '简体中文 (CN - AI简中)', default: false }
];

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#0?38;|&amp;/gi, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x2f;/gi, '/');
}

/**
 * Normalize a subtitle container/format token: `.ssa`/`text/x-ssa` -> `ass`, `.dfxp` -> `ttml`.
 */
export function normalizeSubtitleFormat(value, fallback = 'vtt') {
  const raw = String(value || '')
    .toLowerCase()
    .trim()
    .replace(/^\./, '');
  if (!raw) return fallback;

  const base = raw.split(/[;,\s]/)[0].trim();
  if (base === 'ssa' || base === 'text/x-ssa' || base === 'application/x-ssa') return 'ass';
  if (base === 'dfxp' || base === 'application/ttml+xml') return 'ttml';
  if (base === 'text/vtt' || base === 'webvtt' || base === 'vtt') return 'vtt';
  if (base === 'application/x-subrip' || base === 'srt' || base === 'text/srt') return 'srt';
  if (base === 'application/json' || base === 'json') return 'json';
  if (SUBTITLE_EXTENSIONS.includes(base)) return base;
  return fallback;
}

function cleanSubtitleUrl(value = '') {
  let url = String(value || '').trim();
  if (!url) return '';
  // JSON-escaped slashes/ampersands/query chars from inline SvelteKit/WordPress configs.
  url = url
    .replace(/\\\//g, '/')
    .replace(/\\u002f/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003a/gi, ':')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u003f/gi, '?');
  url = decodeHtmlEntities(url);
  if (url.startsWith('//')) url = `https:${url}`;
  return url;
}

/**
 * Detect the subtitle container from an explicit token or from the URL extension.
 * Falls back to `vtt` because every proxy/translate route always answers with WebVTT.
 */
export function detectSubtitleFormat(url, explicit = '') {
  if (explicit) {
    const fromToken = normalizeSubtitleFormat(explicit, '');
    if (fromToken) return fromToken;
  }
  const cleaned = cleanSubtitleUrl(url);
  const match = cleaned.match(/\.([a-z0-9]{2,5})(?=[?#]|$)/i);
  if (match && SUBTITLE_EXTENSIONS.includes(match[1].toLowerCase())) {
    return normalizeSubtitleFormat(match[1]);
  }
  return 'vtt';
}

/**
 * Normalize an upstream language token/label into a short code (`zh-TW`, `zh-CN`, `ja`, `en`, ...).
 */
export function normalizeSubtitleLangCode(input = '') {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();

  if (/\bdutch\b/.test(lower)) return 'nl';
  if (/繁體|繁体|正體|traditional|\bcht\b|\btc\b|\btw\b|\bhk\b|zh[-_]?(tw|hk)/.test(lower)) return 'zh-TW';
  if (/简体|簡體|\bchs\b|\bsc\b|\bcn\b|zh[-_]?(cn|sg)/.test(lower)) return 'zh-CN';
  if (/chinese|中文|\bzh\b/.test(lower)) return 'zh';
  if (/japanese|日本語|\bja\b|\bjp\b|\bjpn\b/.test(lower)) return 'ja';
  if (/english|\beng\b|\ben\b/.test(lower)) return 'en';
  if (/korean|한국어|\bko\b|\bkor\b/.test(lower)) return 'ko';
  if (/spanish|español|\bes\b|\bspa\b/.test(lower)) return 'es';
  if (/french|français|\bfr\b|\bfre\b/.test(lower)) return 'fr';
  if (/german|deutsch|\bde\b|\bger\b/.test(lower)) return 'de';
  if (/portuguese|português|\bpt\b|\bpor\b/.test(lower)) return 'pt';
  if (/arabic|العربية|\bar\b|\bara\b/.test(lower)) return 'ar';
  if (/russian|русский|\bru\b|\brus\b/.test(lower)) return 'ru';
  if (/indonesian|bahasa|\bid\b|\bind\b/.test(lower)) return 'id';
  if (/thai|ไทย|\bth\b|\btha\b/.test(lower)) return 'th';

  // A short BCP-47-looking token is already a code (e.g. "chi", "zho").
  return /^[a-z]{2,3}([-_][a-z0-9]{2,4})?$/i.test(raw) ? raw.toLowerCase().replace(/_/g, '-') : '';
}

function buildDisplayLabel(rawLabel = '', langCode = '') {
  const label = String(rawLabel || '').trim();
  // Descriptive labels ("繁體中文 (官方 / CHT)", "English") pass through untouched.
  if (label && !/^[a-z]{2,3}([-_][a-z0-9]{2,4})?$/i.test(label)) return label;
  const code = String(langCode || (label ? label.toLowerCase().replace(/_/g, '-') : '')).toLowerCase();
  return BARE_LABELS[code] || label || 'Subtitles';
}

function canonicalHeaderName(name = '') {
  const key = String(name || '').trim();
  if (/^user-agent$/i.test(key)) return 'User-Agent';
  if (/^referer$/i.test(key) || /^referrer$/i.test(key)) return 'Referer';
  if (/^origin$/i.test(key)) return 'Origin';
  return key;
}

function buildSubtitleHeaders(referer = '', headers = {}) {
  const merged = { 'User-Agent': DEFAULT_SUBTITLE_UA };
  if (referer) {
    merged.Referer = String(referer);
    try {
      merged.Origin = new URL(String(referer)).origin;
    } catch {
      // Non-absolute referer: leave Origin unset.
    }
  }
  for (const [rawKey, rawValue] of Object.entries(headers && typeof headers === 'object' ? headers : {})) {
    if (rawValue === undefined || rawValue === null || rawValue === '') continue;
    merged[canonicalHeaderName(rawKey)] = String(rawValue);
  }
  if (!merged.Referer && referer) merged.Referer = String(referer);
  return merged;
}

function isAppSubtitleRoute(url = '') {
  return /^\/(?:api|subtitles)\//i.test(String(url || '').trim());
}

function hashString(str = '') {
  let hash = 5381;
  const text = String(str);
  for (let i = 0; i < text.length; i++) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Build the in-app subtitle proxy URL.
 * @param {string} url - Upstream subtitle URL.
 * @param {string} referer - Referer required by the CDN.
 * @param {string} format - `vtt` | `srt` | `ass` | `ttml` (defaults to the URL extension).
 * @param {boolean|string} convert - true / '1' / 'vtt' lets the proxy transcode to WebVTT.
 * @param {string} proxyBase - Override the route (defaults to /api/subtitles/proxy).
 */
export function buildSubtitleProxyUrl(url, referer = '', format = '', convert = false, proxyBase = DEFAULT_PROXY_BASE) {
  const target = String(url || '').trim();
  if (!target) return '';
  const base = String(proxyBase || DEFAULT_PROXY_BASE);
  if (target.startsWith(base)) return target;

  const params = [`url=${encodeURIComponent(target)}`];
  if (referer) params.push(`referer=${encodeURIComponent(String(referer))}`);
  const fmt = format ? normalizeSubtitleFormat(format, '') : detectSubtitleFormat(target);
  if (fmt) params.push(`format=${encodeURIComponent(fmt)}`);
  if (convert) params.push(`convert=${encodeURIComponent(convert === true ? '1' : String(convert))}`);
  return `${base}?${params.join('&')}`;
}

/**
 * Normalize any upstream subtitle list into the unified track shape.
 *
 * @param {object} input
 * @param {Array|object} input.tracks - Raw tracks: { url|src|file|href, lang|label|language, format, default, headers, isEmbedded, isAutoTranslated }.
 * @param {string} input.referer - Referer for the upstream CDN.
 * @param {object} input.headers - Extra request headers ({Referer, User-Agent, Origin, ...}).
 * @param {string} input.source - Source id (`anime1`, `5dm`, `hianime`, ...).
 * @param {string} input.proxyBase - Base route used for the generated `proxyUrl`.
 * @returns {Array} Unified, de-duplicated subtitle tracks.
 */
export function normalizeSubtitleTracks({ tracks = [], referer = '', headers = {}, source = '', proxyBase = '' } = {}) {
  const list = Array.isArray(tracks) ? tracks : (tracks ? [tracks] : []);
  const baseHeaders = buildSubtitleHeaders(referer, headers);
  const out = [];
  const seenKeys = new Set();
  const seenIds = new Set();

  for (const entry of list) {
    if (!entry) continue;
    const raw = typeof entry === 'string' ? { url: entry } : entry;

    const cleanedUrl = cleanSubtitleUrl(raw.url ?? raw.src ?? raw.file ?? raw.href ?? '');
    const appRouteUrl = isAppSubtitleRoute(cleanedUrl);
    const inlineDataUrl = /^(?:data|blob):/i.test(cleanedUrl);
    // Resolve relative tracks ("/subs/ep01.vtt") against the source page so proxies can fetch them.
    const rawUrl = cleanedUrl
      ? (appRouteUrl || inlineDataUrl ? cleanedUrl : (resolveSubtitleUrl(cleanedUrl, referer) || cleanedUrl))
      : '';
    const labelSource = String(raw.label || raw.name || raw.lang || raw.language || '').trim();
    const embedded = Boolean(raw.isEmbedded) || (!rawUrl && Boolean(labelSource));
    if (!rawUrl && !embedded) continue;

    const dedupeKey = rawUrl ? rawUrl.toLowerCase() : `embedded:${labelSource.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const langCode = normalizeSubtitleLangCode(
      raw.langCode || raw.languageCode || raw.srclang || raw.language || raw.lang || ''
    );
    const displayLang = buildDisplayLabel(labelSource, langCode);
    const format = detectSubtitleFormat(rawUrl, raw.format || raw.type || '');
    const trackHeaders = { ...baseHeaders };
    for (const [rawKey, rawValue] of Object.entries(raw.headers && typeof raw.headers === 'object' ? raw.headers : {})) {
      if (rawValue === undefined || rawValue === null || rawValue === '') continue;
      trackHeaders[canonicalHeaderName(rawKey)] = String(rawValue);
    }

    let id = `sub-${hashString(dedupeKey)}`;
    while (seenIds.has(id)) id = `${id}x`;
    seenIds.add(id);

    const track = {
      id,
      url: rawUrl,
      lang: displayLang,
      label: labelSource || displayLang,
      langCode,
      format,
      headers: trackHeaders,
      default: raw.default === true || raw.default === 'true' || raw.default === 1,
      source: raw.source || source || ''
    };

    if (embedded) track.isEmbedded = true;
    if (raw.isAutoTranslated || raw.isAi) track.isAutoTranslated = true;
    if (rawUrl && !appRouteUrl && !inlineDataUrl) {
      track.proxyUrl = buildSubtitleProxyUrl(rawUrl, trackHeaders.Referer || referer, format, false, proxyBase);
    }

    out.push(track);
  }

  // At most one default track: first flagged track wins.
  let defaultSeen = false;
  for (const track of out) {
    if (!track.default) continue;
    if (defaultSeen) track.default = false;
    else defaultSeen = true;
  }

  return out;
}

/**
 * Map normalized tracks to their `/api/subtitles/proxy` counterparts.
 * In-app routes (translate/local/proxy) are left untouched so they are never double-wrapped.
 */
export function buildProxiedSubtitleTracks(tracks = [], { convert = false, proxyBase = '' } = {}) {
  const list = Array.isArray(tracks) ? tracks : [];
  return list.map((track) => {
    if (!track || !track.url) return { ...track, url: '' };
    if (isAppSubtitleRoute(track.url) || /^(?:data|blob):/i.test(track.url)) return { ...track };
    const referer = track.headers?.Referer || '';
    return {
      ...track,
      url: buildSubtitleProxyUrl(track.url, referer, track.format, convert, proxyBase)
    };
  });
}

/**
 * Build the AI-translated (on-the-fly) Traditional/Simplified Chinese companion tracks.
 * Used when a source only exposes non-Chinese subtitles.
 */
export function buildAiTranslatedSubtitleTracks({ url, referer = '', headers = {}, source = '', markDefault = true } = {}) {
  if (!url) return [];
  const tracks = AI_TRANSLATED_LANGS.map((target) => ({
    lang: target.label,
    url: `/api/subtitles/translate?url=${encodeURIComponent(url)}&referer=${encodeURIComponent(referer)}&to=${target.to}`,
    default: markDefault ? target.default : false,
    isAutoTranslated: true,
    format: 'vtt'
  }));
  return normalizeSubtitleTracks({ tracks, referer, headers, source });
}

function parseHtmlAttributes(attrText = '') {
  const attrs = {};
  const regex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))|([a-zA-Z_:][-a-zA-Z0-9_:.]*)/g;
  let match;
  while ((match = regex.exec(attrText)) !== null) {
    const name = String(match[1] || match[6] || '').toLowerCase();
    if (!name) continue;
    const value = match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : (match[5] !== undefined ? match[5] : ''));
    attrs[name] = decodeHtmlEntities(value);
  }
  return attrs;
}

function labelFromSubtitleFileName(url = '') {
  try {
    const pathname = new URL(url).pathname;
    const file = decodeURIComponent(pathname.split('/').filter(Boolean).pop() || '');
    return file.replace(/\.(vtt|srt|ass|ssa|ttml|dfxp|json)$/i, '').replace(/[._-]+/g, ' ').trim();
  } catch {
    const file = String(url || '').split(/[?#]/)[0].split('/').pop() || '';
    return file.replace(/\.(vtt|srt|ass|ssa|ttml|dfxp|json)$/i, '').replace(/[._-]+/g, ' ').trim();
  }
}

function resolveSubtitleUrl(rawUrl, referer = '') {
  const cleaned = cleanSubtitleUrl(rawUrl);
  if (!cleaned) return '';
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  if (/^(?:data|blob|javascript):/i.test(cleaned)) return '';
  if (!/^https?:\/\//i.test(String(referer || ''))) return '';
  try {
    return new URL(cleaned, String(referer)).toString();
  } catch {
    return '';
  }
}

/**
 * Discover soft subtitle tracks inside an HTML page:
 *  - `<track src="..." label="..." srclang="...">` elements
 *  - JSON/config fields such as `"file":"...ep01.vtt"`, `subtitle:"..."`, `src="...srt"`
 *  - any bare .vtt/.srt/.ass/.ssa/.ttml URL in the markup
 * Results are resolved against `referer` and de-duplicated by `normalizeSubtitleTracks`.
 */
export function extractSubtitleTracksFromHtml(html, { referer = '', headers = {}, source = '' } = {}) {
  const text = String(html || '');
  if (!text) return [];

  const found = [];

  // 1. <track> elements (label / srclang / default).
  const trackRegex = /<track\b([^>]*)>/gi;
  let match;
  while ((match = trackRegex.exec(text)) !== null) {
    const attrs = parseHtmlAttributes(match[1]);
    const src = attrs.src || attrs['data-src'];
    if (!src) continue;
    const resolved = resolveSubtitleUrl(src, referer);
    if (!resolved) continue;
    found.push({
      url: resolved,
      label: attrs.label || '',
      language: attrs.srclang || attrs.lang || '',
      default: 'default' in attrs && attrs.default !== 'false',
      format: attrs.type || ''
    });
  }

  // 2. Config-style fields pointing at subtitle files.
  const fieldRegex = /["']?(?:file|src|url|subtitle|subtitleUrl|subtitle_url|sub_url|vtt|srt|track)["']?\s*[:=]\s*["']([^"']+?\.(?:vtt|srt|ass|ssa|ttml|dfxp)(?:\?[^"']*)?)["']/gi;
  while ((match = fieldRegex.exec(text)) !== null) {
    const resolved = resolveSubtitleUrl(match[1], referer);
    if (resolved) found.push({ url: resolved, label: labelFromSubtitleFileName(resolved), language: '' });
  }

  // 3. Bare subtitle URLs anywhere in the markup.
  const bareRegex = /(?:https?:)?\/\/[^"'\s<>]+?\.(?:vtt|srt|ass|ssa|ttml|dfxp)(?:\?[^"'\s<>]*)?|\/[^"'\s<>]+?\.(?:vtt|srt|ass|ssa|ttml|dfxp)(?:\?[^"'\s<>]*)?/gi;
  while ((match = bareRegex.exec(text)) !== null) {
    const resolved = resolveSubtitleUrl(match[0], referer);
    if (resolved) found.push({ url: resolved, label: labelFromSubtitleFileName(resolved), language: '' });
  }

  return normalizeSubtitleTracks({ tracks: found, referer, headers, source });
}

export default {
  normalizeSubtitleTracks,
  buildProxiedSubtitleTracks,
  buildSubtitleProxyUrl,
  buildAiTranslatedSubtitleTracks,
  extractSubtitleTracksFromHtml,
  detectSubtitleFormat,
  normalizeSubtitleFormat,
  normalizeSubtitleLangCode
};
