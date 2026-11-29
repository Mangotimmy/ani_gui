// server/services/sources/webEmbed.js - Backup Embeddable Website Player (iframe fallback)
import { normalizeSubtitleTracks } from '../subtitleTracks.js';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function embedHeaders(referer) {
  let origin = '';
  try {
    origin = new URL(referer).origin;
  } catch {}
  return {
    Referer: referer,
    'User-Agent': USER_AGENT,
    ...(origin ? { Origin: origin } : {})
  };
}

/**
 * Resolve an embeddable website player URL for VideoPlayer.jsx's built-in iframe mode (isEmbed: true).
 */
export async function resolveWebEmbedStream({
  title = '',
  episode = 1,
  mode = 'sub',
  anilistId = null,
  customEmbedTemplate = ''
}) {
  const ep = Math.max(1, Number(episode) || 1);
  const audioMode = mode === 'dub' ? 'dub' : 'sub';
  const cleanTemplate = String(customEmbedTemplate || '').trim();

  // 1. User-configured custom embed URL template (Settings -> 備用內嵌播放網址範本)
  if (cleanTemplate && /^https?:\/\//i.test(cleanTemplate)) {
    const resolved = cleanTemplate
      .replace(/\{anilistId\}/gi, encodeURIComponent(String(anilistId || '')))
      .replace(/\{episode\}/gi, encodeURIComponent(String(ep)))
      .replace(/\{ep\}/gi, encodeURIComponent(String(ep)))
      .replace(/\{mode\}/gi, encodeURIComponent(audioMode))
      .replace(/\{title\}/gi, encodeURIComponent(String(title || '')));

    const headers = embedHeaders(resolved);
    return {
      success: true,
      isEmbed: true,
      type: 'embed',
      animeTitle: title,
      episode: ep,
      mode: audioMode,
      serverName: '自訂備用網頁播放器 (Custom Web Embed)',
      streamUrl: resolved,
      proxiedStreamUrl: resolved,
      headers,
      subtitles: normalizeSubtitleTracks({ tracks: [], referer: resolved, headers, source: 'webembed' }),
      proxiedSubtitles: [],
      referer: resolved
    };
  }

  // 2. Built-in VidLink Anime Embed (iframe-friendly, supports AniList ID + sub/dub)
  if (anilistId) {
    const vidlinkUrl = `https://vidlink.pro/anime/${encodeURIComponent(String(anilistId))}/${ep}/${audioMode}?primaryColor=e50914&autoplay=true`;
    const headers = embedHeaders('https://vidlink.pro/');
    return {
      success: true,
      isEmbed: true,
      type: 'embed',
      animeTitle: title,
      episode: ep,
      mode: audioMode,
      serverName: '備用網頁內嵌播放器 (VidLink Web Embed)',
      streamUrl: vidlinkUrl,
      proxiedStreamUrl: vidlinkUrl,
      headers,
      subtitles: normalizeSubtitleTracks({ tracks: [], referer: 'https://vidlink.pro/', headers, source: 'webembed' }),
      proxiedSubtitles: [],
      referer: 'https://vidlink.pro/'
    };
  }

  return {
    success: false,
    reasonCode: 'MISSING_ANILIST_ID',
    error: '此作品缺少 AniList ID，無法啟用預設備用網頁播放器（可在「設定」填入自訂備用內嵌網址範本）。'
  };
}

export default { resolveWebEmbedStream };
