// src/utils/mediaType.js - Decide how a resolved source must be played.
//
// Resolvers now return `type: 'hls' | 'mp4' | 'embed'`, but several older paths only set
// `isMp4` (or nothing at all). FramexTV is the important case: it returns `type: 'mp4'`
// while the CDN URL has no `.mp4` suffix, so the old player saw `/api/proxy` and fed the
// MP4 to hls.js. This helper makes the source type authoritative and keeps URL sniffing as
// a fallback for direct/custom links.

export const MEDIA_KINDS = {
  HLS: 'hls',
  MP4: 'mp4',
  EMBED: 'embed',
  UNKNOWN: 'unknown'
};

/**
 * @param {object} input
 * @param {string} [input.type]        source resolver type
 * @param {boolean} [input.isMp4]      legacy flag
 * @param {boolean} [input.isEmbed]    legacy flag
 * @param {string} [input.rawUrl]      upstream URL (best signal for extension)
 * @param {string} [input.proxiedUrl]  /api/proxy URL (only used as a weak fallback)
 * @returns {'hls'|'mp4'|'embed'|'unknown'}
 */
export function resolveMediaKind({ type = '', isMp4 = false, isEmbed = false, rawUrl = '', proxiedUrl = '' } = {}) {
  const normalizedType = String(type || '').toLowerCase().trim();

  if (isEmbed || normalizedType === 'embed' || normalizedType === 'iframe') return MEDIA_KINDS.EMBED;
  if (normalizedType.includes('mpegurl') || normalizedType.includes('m3u8') || normalizedType.includes('hls')) {
    return MEDIA_KINDS.HLS;
  }
  if (normalizedType === 'mp4' || normalizedType.includes('video/mp4') || normalizedType.includes('mp4')) {
    return MEDIA_KINDS.MP4;
  }
  if (isMp4) return MEDIA_KINDS.MP4;

  const raw = String(rawUrl || '').toLowerCase();
  if (/\.m3u8(?:[?#]|$)/.test(raw) || raw.includes('format=m3u8')) return MEDIA_KINDS.HLS;
  if (/\.mp4(?:[?#]|$)/.test(raw) || raw.includes('api?c=')) return MEDIA_KINDS.MP4;

  const proxied = String(proxiedUrl || '').toLowerCase();
  if (/\.m3u8(?:[?#]|$)/.test(proxied)) return MEDIA_KINDS.HLS;

  return MEDIA_KINDS.UNKNOWN;
}

/**
 * The player's final engine plan. `unknown` URLs with a proxy are kept on hls.js for
 * backwards compatibility; direct unknown URLs use the native video element first.
 */
export function resolvePlaybackEngine({ kind, proxied = false, hlsSupported = true, nativeHls = false } = {}) {
  if (kind === MEDIA_KINDS.EMBED) return 'embed';
  if (kind === MEDIA_KINDS.MP4) return 'native';
  if (kind === MEDIA_KINDS.HLS) {
    if (hlsSupported) return 'hls';
    return nativeHls ? 'native-hls' : 'native';
  }
  // Unknown: a proxy URL is most likely an HLS playlist (legacy resolvers), while a raw
  // direct URL is tried natively first.
  if (proxied && hlsSupported) return 'hls';
  return 'native';
}

/** Absolute URL for copy/external players; relative proxy paths resolve against the app origin. */
export function toAbsoluteStreamUrl(url) {
  const value = String(url || '').trim();
  if (!value) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  if (typeof window === 'undefined') return value;
  try {
    return new URL(value, window.location.origin).href;
  } catch {
    return value;
  }
}
