// server/services/sources/bahamut.js - ani.gamer.com.tw (巴哈姆特動畫瘋) Stream Resolver
// Follows miyouzi/aniGamerPlus handshake: animeVideo.php -> getdeviceid -> token -> unlock -> checklock -> videoStart -> video_src.php / mobile_app v3 m3u8.php
import crypto from 'node:crypto';
import * as OpenCC from 'opencc-js';
import { BoundedCache } from '../cache.js';
import { getAliasCandidates } from '../db.js';
import { verifyTitleMatch } from './anime1.js';
import { normalizeSubtitleTracks } from '../subtitleTracks.js';

const s2tw = OpenCC.Converter({ from: 'cn', to: 'tw' });

const BASE_URL = 'https://ani.gamer.com.tw';
const API_URL = 'https://api.gamer.com.tw';
const REFERER = 'https://ani.gamer.com.tw/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const searchCache = new BoundedCache(200, 30 * 60 * 1000);
const searchMissCache = new BoundedCache(200, 3 * 60 * 1000);
const episodeMapCache = new BoundedCache(200, 20 * 60 * 1000);

function cleanQuery(str = '') {
  return s2tw(String(str))
    .replace(/[【】\[\]\(\)（）《》]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTwQueries(title, candidates = []) {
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
      if (cleaned.length >= 2) querySet.add(cleaned);
    }

    const parts = String(raw).split(/[\/、，,\|\+]/).map(s => cleanQuery(s)).filter(Boolean);
    for (const p of parts) {
      if (p.length >= 2) querySet.add(p);
      const noSeason = p.replace(/(season\s*\d+|第\s*[一二三四五六七八九十\d]+\s*[季期]|part\s*\d+)/gi, '').trim();
      if (noSeason.length >= 2) querySet.add(noSeason);
    }
  }

  const all = Array.from(querySet);
  return [...all.filter(hasCjk), ...all.filter(q => !hasCjk(q))].slice(0, 6);
}

function mergeCookies(existing = '', res) {
  const jar = new Map();
  for (const part of String(existing || '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  try {
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    for (const raw of setCookies) {
      const pair = String(raw).split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  } catch {}
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function normalizeUserCookie(rawCookie = '') {
  const trimmed = String(rawCookie || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('=')) return trimmed;
  return `BAHARUNE=${trimmed}; BAHAENUR=${trimmed}`;
}

function hasVipCookie(cookieStr = '') {
  return /(?:BAHARUNE|BAHAENUR|BAHAID)=/i.test(cookieStr);
}

function randomHash(len = 12) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function searchBahamut(queries) {
  const deadline = Date.now() + 7000;

  for (const q of queries) {
    if (Date.now() >= deadline) break;
    const key = q.toLowerCase();
    if (searchCache.has(key)) return searchCache.get(key);
    if (searchMissCache.has(key)) continue;

    try {
      const url = `${BASE_URL}/search.php?keyword=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER },
        signal: AbortSignal.timeout(Math.min(4500, Math.max(1500, deadline - Date.now())))
      });
      if (!res.ok) continue;
      const html = await res.text();

      const cardRegex = /<a[^>]+href=["'](anime(?:Ref|Video)\.php\?sn=(\d+))["'][^>]*>([\s\S]*?)<\/a>/gi;
      const items = [];
      let m;
      while ((m = cardRegex.exec(html)) !== null) {
        const sn = m[2];
        const inner = m[3];
        const nameMatch = inner.match(/class=["'][^"']*theme-name[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
        const altMatch = inner.match(/alt=["']([^"']+)["']/i);
        const titleText = (nameMatch ? nameMatch[1] : (altMatch ? altMatch[1] : inner))
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!titleText) continue;
        items.push({
          sn,
          href: m[1],
          title: titleText,
          score: verifyTitleMatch(queries, titleText)
        });
      }

      const best = items.filter(i => i.score > 0).sort((a, b) => b.score - a.score)[0];
      if (best) {
        searchCache.set(key, best);
        return best;
      }
      searchMissCache.set(key, true);
    } catch {
      // Continue on transient error
    }
  }
  return null;
}

async function getEpisodeSnMap(refSn, cookieStr = '') {
  if (episodeMapCache.has(refSn)) return episodeMapCache.get(refSn);

  const res = await fetch(`${BASE_URL}/animeRef.php?sn=${encodeURIComponent(refSn)}`, {
    headers: {
      'User-Agent': USER_AGENT,
      'Referer': REFERER,
      ...(cookieStr ? { 'Cookie': cookieStr } : {})
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(6000)
  });

  if (!res.ok) {
    throw new Error(`動畫瘋作品頁載入失敗 (HTTP ${res.status})`);
  }

  const finalUrl = res.url || '';
  const currentSnMatch = finalUrl.match(/[?&]sn=(\d+)/);
  const html = await res.text();

  const epMap = new Map();
  const seasonBlockMatch = html.match(/<section[^>]*class=["']season["'][^>]*>([\s\S]*?)<\/section>/i);
  const searchArea = seasonBlockMatch ? seasonBlockMatch[1] : html;

  const epRegex = /<a[^>]+href=["']\?sn=(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = epRegex.exec(searchArea)) !== null) {
    const epSn = m[1];
    const label = m[2].replace(/<[^>]*>/g, '').trim();
    const num = parseFloat(label);
    if (!Number.isNaN(num) && Number.isInteger(num)) {
      if (!epMap.has(String(num))) {
        epMap.set(String(num), epSn);
      }
    }
  }

  if (epMap.size === 0 && currentSnMatch) {
    epMap.set('1', currentSnMatch[1]);
  }

  if (epMap.size > 0) {
    episodeMapCache.set(refSn, epMap);
  }
  return epMap;
}

export async function resolveBahamutStream({
  title,
  candidates = [],
  episode = 1,
  bahamutCookie = ''
}) {
  const queries = buildTwQueries(title, candidates);
  if (queries.length === 0) {
    return { success: false, reasonCode: 'INVALID_QUERY', error: '巴哈姆特動畫瘋缺少搜尋關鍵字' };
  }

  let cookies = normalizeUserCookie(bahamutCookie);
  const externalSearchUrl = `${BASE_URL}/search.php?keyword=${encodeURIComponent(queries[0] || title || '')}`;

  // IP-safety guard: Never send unauthenticated automated requests to ani.gamer.com.tw
  // (rapid guest handshake requests trigger Bahamut's code=1018 IP lock).
  if (!hasVipCookie(cookies)) {
    return {
      success: false,
      requiresVipCookie: true,
      reasonCode: 'VIP_REQUIRED',
      externalSearchUrl,
      error: '為保護您的 IP 免受巴哈姆特防機器人鎖定 (code=1018)，未填入巴哈姆特帳號 Cookie 時不會自動發送請求。請在「設定」填入您的 BAHAID + BAHARUNE Cookie，或直接點擊下方前往動畫瘋原站觀看。'
    };
  }

  try {
    const matched = await searchBahamut(queries);
    if (!matched?.sn) {
      return {
        success: false,
        reasonCode: 'NOT_FOUND',
        externalSearchUrl,
        error: `巴哈姆特動畫瘋查無《${title}》`
      };
    }

    const epMap = await getEpisodeSnMap(matched.sn, cookies);
    const epSn = epMap.get(String(episode));
    if (!epSn) {
      return {
        success: false,
        reasonCode: 'EPISODE_NOT_FOUND',
        externalSearchUrl: `${BASE_URL}/animeRef.php?sn=${matched.sn}`,
        error: `巴哈姆特動畫瘋找不到《${matched.title}》第 ${episode} 集`
      };
    }

    const videoPageUrl = `${BASE_URL}/animeVideo.php?sn=${epSn}`;
    const apiHeaders = () => ({
      'User-Agent': USER_AGENT,
      'Referer': videoPageUrl,
      'Origin': BASE_URL,
      ...(cookies ? { 'Cookie': cookies } : {})
    });

    // Step 0 (aniGamerPlus): Bootstrap session cookies (nologinuser) from animeVideo.php to prevent code 1007
    try {
      const bootRes = await fetch(videoPageUrl, {
        headers: { 'User-Agent': USER_AGENT, 'Referer': REFERER, ...(cookies ? { 'Cookie': cookies } : {}) },
        signal: AbortSignal.timeout(5000)
      });
      cookies = mergeCookies(cookies, bootRes);
    } catch {}

    // Step 1: Obtain deviceId
    const devRes = await fetch(`${BASE_URL}/ajax/getdeviceid.php`, {
      headers: apiHeaders(),
      signal: AbortSignal.timeout(5000)
    });
    if (!devRes.ok) {
      return {
        success: false,
        statusCode: devRes.status,
        reasonCode: `HTTP_${devRes.status}`,
        externalSearchUrl: videoPageUrl,
        error: `動畫瘋無法取得裝置驗證碼 (HTTP ${devRes.status})`
      };
    }
    cookies = mergeCookies(cookies, devRes);
    const devJson = await devRes.json().catch(() => ({}));
    const deviceId = devJson?.deviceid;
    if (!deviceId) {
      return {
        success: false,
        reasonCode: 'NO_DEVICE_ID',
        externalSearchUrl: videoPageUrl,
        error: '動畫瘋未回傳有效裝置 ID'
      };
    }

    // Step 2: Request playback token (with 12-char hash per aniGamerPlus)
    const tokenRes = await fetch(
      `${BASE_URL}/ajax/token.php?adID=0&sn=${encodeURIComponent(epSn)}&device=${encodeURIComponent(deviceId)}&hash=${randomHash(12)}`,
      { headers: apiHeaders(), signal: AbortSignal.timeout(5000) }
    );
    cookies = mergeCookies(cookies, tokenRes);
    const tokenData = await tokenRes.json().catch(() => ({}));

    if (tokenData?.error) {
      const code = Number(tokenData.error.code);
      const msg = tokenData.error.message || '無法播放此影片';
      if (code === 1018 || /異常使用行為|停止提供服務/i.test(msg)) {
        return {
          success: false,
          ipBlocked: true,
          reasonCode: 'IP_BLOCKED_1018',
          externalSearchUrl: videoPageUrl,
          error: `巴哈姆特動畫瘋暫時封鎖此 IP (code=1018: ${msg})。已自動暫停動畫瘋請求 24 小時以保護您的網路；若使用浮動 IP 可重啟數據機換 IP，或直接切換其他來源。`
        };
      }
      if (code === 1016 || /限制級|須登入/i.test(msg)) {
        return {
          success: false,
          requiresLogin: true,
          reasonCode: 'LOGIN_REQUIRED_18',
          externalSearchUrl: videoPageUrl,
          error: `巴哈姆特動畫瘋播放受限 (code=1016: 本作為 18+ 限制級，須在「設定」填入已通過年齡驗證的巴哈姆特帳號 Cookie)。`
        };
      }
      if (code === 1001 || /台灣|地區|region|ip/i.test(msg)) {
        return {
          success: false,
          geoBlocked: true,
          reasonCode: 'GEO_BLOCKED',
          externalSearchUrl: videoPageUrl,
          error: `巴哈姆特動畫瘋僅限台灣地區 IP 播放 (${msg})。`
        };
      }
      return {
        success: false,
        reasonCode: 'TOKEN_RESTRICTED',
        externalSearchUrl: videoPageUrl,
        error: `巴哈姆特動畫瘋播放受限 (code=${code}: ${msg})`
      };
    }

    // Step 3 (aniGamerPlus web handshake): unlock -> checklock -> unlock -> videoStart
    try {
      const u1 = await fetch(`${BASE_URL}/ajax/unlock.php?sn=${encodeURIComponent(epSn)}&ttl=0`, { headers: apiHeaders(), signal: AbortSignal.timeout(4000) });
      cookies = mergeCookies(cookies, u1);
      const cl = await fetch(`${BASE_URL}/ajax/checklock.php?device=${encodeURIComponent(deviceId)}&sn=${encodeURIComponent(epSn)}`, { headers: apiHeaders(), signal: AbortSignal.timeout(4000) });
      cookies = mergeCookies(cookies, cl);
      const u2 = await fetch(`${BASE_URL}/ajax/unlock.php?sn=${encodeURIComponent(epSn)}&ttl=0`, { headers: apiHeaders(), signal: AbortSignal.timeout(4000) });
      cookies = mergeCookies(cookies, u2);
      const vs = await fetch(`${BASE_URL}/ajax/videoStart.php?sn=${encodeURIComponent(epSn)}`, { headers: apiHeaders(), signal: AbortSignal.timeout(4000) });
      cookies = mergeCookies(cookies, vs);
    } catch {}

    // Step 4: Non-VIP accounts require Bahamut's 25-30s ad timer before video_src returns a playlist
    if (!tokenData?.vip && !hasVipCookie(cookies)) {
      return {
        success: false,
        requiresVipCookie: true,
        reasonCode: 'VIP_REQUIRED',
        externalSearchUrl: videoPageUrl,
        error: `巴哈姆特動畫瘋《${matched.title}》第 ${episode} 集為免費模式（需觀看約 25 秒廣告）。請在「設定」填入您的巴哈姆特 Cookie (BAHAID + BAHARUNE) 以免廣告播放 1080p，或點擊下方前往動畫瘋原站觀看。`
      };
    }

    // Step 5 (aniGamerPlus): Fetch master playlist from v1 video_src.php, fallback to mobile_app v3 m3u8.php
    let srcUrl = '';
    try {
      const v1Res = await fetch(
        `${API_URL}/anime/v1/video_src.php?videoSn=${encodeURIComponent(epSn)}&deviceid=${encodeURIComponent(deviceId)}&deviceTypeUseCases=1`,
        { headers: apiHeaders(), signal: AbortSignal.timeout(6000) }
      );
      cookies = mergeCookies(cookies, v1Res);
      const v1Data = await v1Res.json().catch(() => ({}));
      srcUrl = v1Data?.data?.srcUseCases?.[0]?.src?.playlist || v1Data?.data?.src || '';
    } catch {}

    if (!srcUrl || !srcUrl.startsWith('http')) {
      try {
        const v3Res = await fetch(
          `${API_URL}/mobile_app/anime/v3/m3u8.php?videoSn=${encodeURIComponent(epSn)}&device=${encodeURIComponent(deviceId)}`,
          { headers: apiHeaders(), signal: AbortSignal.timeout(6000) }
        );
        cookies = mergeCookies(cookies, v3Res);
        const v3Data = await v3Res.json().catch(() => ({}));
        srcUrl = v3Data?.data?.src || v3Data?.src || '';
      } catch {}
    }

    if (!srcUrl || !srcUrl.startsWith('http')) {
      return {
        success: false,
        reasonCode: 'NO_PLAYLIST',
        externalSearchUrl: videoPageUrl,
        error: `巴哈姆特動畫瘋未回傳《${matched.title}》第 ${episode} 集的 HLS 串流（請確認 Cookie 有效且為台灣 IP）。`
      };
    }

    const proxiedStreamUrl = `/api/proxy?url=${encodeURIComponent(srcUrl)}&referer=${encodeURIComponent(REFERER)}`;
    const headers = {
      Referer: REFERER,
      'User-Agent': USER_AGENT,
      Origin: BASE_URL
    };

    return {
      success: true,
      animeTitle: matched.title || title,
      episode: Number(episode),
      mode: 'sub',
      serverName: tokenData?.vip ? '巴哈姆特動畫瘋 (VIP 1080p HLS / 繁中)' : '巴哈姆特動畫瘋 (HLS / 繁中)',
      streamUrl: srcUrl,
      proxiedStreamUrl,
      // Bahamut always serves an HLS master playlist (video_src.php / m3u8.php), even when the
      // signed URL has no .m3u8 suffix, so it must never be played as a native MP4.
      isMp4: false,
      type: 'hls',
      headers,
      subtitles: normalizeSubtitleTracks({ tracks: [], referer: REFERER, headers, source: 'bahamut' }),
      proxiedSubtitles: [],
      referer: REFERER
    };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      success: false,
      reasonCode: isTimeout ? 'TIMEOUT' : 'EXCEPTION',
      externalSearchUrl,
      error: `巴哈姆特動畫瘋解析失敗: ${err.message}`
    };
  }
}

export default { resolveBahamutStream };
