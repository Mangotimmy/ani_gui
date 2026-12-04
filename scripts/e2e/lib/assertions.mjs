// scripts/e2e/lib/assertions.mjs
// Opaque-box requirement assertions & player/UI interaction helpers.

import assert from 'node:assert/strict';

export class RequirementFailure extends Error {
  constructor(reqId, message, details = null) {
    super(`[${reqId}] ${message}${details ? ` | details=${JSON.stringify(details)}` : ''}`);
    this.name = 'RequirementFailure';
    this.reqId = reqId;
    this.details = details;
  }
}

export function failReq(reqId, message, details = null) {
  throw new RequirementFailure(reqId, message, details);
}

export function assertEqual(reqId, actual, expected, message) {
  if (actual !== expected) {
    failReq(reqId, message, { expected, actual });
  }
}

export function assertMatch(reqId, text, regex, message) {
  if (!regex.test(String(text || ''))) {
    failReq(reqId, message, { pattern: regex.source, actual: String(text || '').slice(0, 300) });
  }
}

export function assertIncludes(reqId, haystack, needle, message) {
  if (!String(haystack || '').includes(String(needle))) {
    failReq(reqId, message, { expectedToInclude: needle, actual: String(haystack || '').slice(0, 300) });
  }
}

export function assertCorsHeaders(reqId, headers, contextLabel = 'response') {
  const acao = headers.get('access-control-allow-origin');
  const corp = headers.get('cross-origin-resource-policy');
  if (acao !== '*') {
    failReq(reqId, `${contextLabel} missing Access-Control-Allow-Origin: *`, { acao, corp });
  }
  if (corp !== 'cross-origin') {
    failReq(reqId, `${contextLabel} missing Cross-Origin-Resource-Policy: cross-origin`, { acao, corp });
  }
}

// ─── Main-Page Assertions (R3, R6, R7) ───────────────────────────────────────

export async function assertNoInfiniteLoading(page, reqId = 'R3') {
  const hits = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const matches = [];
    let node;
    while ((node = walker.nextNode())) {
      const txt = (node.nodeValue || '').trim();
      if (!txt) continue;
      if (txt.includes('無限載入')) {
        matches.push(txt.slice(0, 80));
      }
    }
    return matches;
  });
  if (hits.length > 0) {
    failReq(reqId, 'Found forbidden "∞ 無限載入" / "無限載入" carousel text in DOM', { count: hits.length, sample: hits.slice(0, 5) });
  }
}

export async function measureHeaderAndMarquee(page) {
  return page.evaluate(() => {
    const header = document.querySelector('header.app-header');
    const marquee = document.querySelector('[role="region"]');
    const titlebar = document.querySelector('.desktop-titlebar');
    const headerRect = header ? header.getBoundingClientRect() : null;
    const marqueeRect = marquee ? marquee.getBoundingClientRect() : null;
    const titlebarRect = titlebar ? titlebar.getBoundingClientRect() : null;
    const bodyStyle = getComputedStyle(document.body);
    return {
      scrollY: window.scrollY,
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      titlebarHVar: bodyStyle.getPropertyValue('--titlebar-h').trim(),
      navbarHVar: getComputedStyle(document.documentElement).getPropertyValue('--navbar-h').trim(),
      titlebarRect: titlebarRect ? { top: titlebarRect.top, bottom: titlebarRect.bottom, height: titlebarRect.height } : null,
      headerRect: headerRect ? { top: headerRect.top, bottom: headerRect.bottom, height: headerRect.height } : null,
      marqueeRect: marqueeRect ? {
        top: marqueeRect.top,
        bottom: marqueeRect.bottom,
        left: marqueeRect.left,
        right: marqueeRect.right,
        height: marqueeRect.height
      } : null
    };
  });
}

export async function assertMarqueeBelowHeader(page, reqId = 'R7') {
  const m = await measureHeaderAndMarquee(page);
  if (!m.headerRect) failReq(reqId, 'Missing header.app-header');
  if (!m.marqueeRect) failReq(reqId, 'Missing MarqueeTicker [role="region"]');
  if (m.marqueeRect.height < 28) {
    failReq(reqId, 'MarqueeTicker height is clipped/collapsed (< 28px)', m);
  }
  if (m.marqueeRect.top < m.headerRect.bottom - 0.5) {
    failReq(reqId, 'MarqueeTicker overlaps or sits behind header.app-header', m);
  }
  if (m.marqueeRect.left < -0.5 || m.marqueeRect.right > m.innerWidth + 0.5) {
    failReq(reqId, 'MarqueeTicker overflows viewport horizontally', m);
  }
  return m;
}

export async function assertNoBackdropBlurWhenDisabled(page, reqId = 'R6') {
  const blurs = await page.evaluate(() => {
    const targets = [
      document.querySelector('header.app-header'),
      document.querySelector('header.app-header > div[aria-hidden="true"]'),
      document.querySelector('[role="region"]'),
      ...document.querySelectorAll('main span, main button')
    ].filter(Boolean).slice(0, 40);

    const offending = [];
    for (const el of targets) {
      const s = getComputedStyle(el);
      const bf = s.backdropFilter || s.webkitBackdropFilter || 'none';
      if (bf && bf !== 'none') {
        offending.push({
          tag: el.tagName,
          cls: String(el.className || '').slice(0, 80),
          backdropFilter: bf
        });
      }
    }
    return offending;
  });
  if (blurs.length > 0) {
    failReq(reqId, 'Computed backdrop-filter is active when enableBackdropBlur is false', { offending: blurs.slice(0, 5) });
  }
}

export async function assertMarqueePlayState(page, expectedState, reqId = 'R6') {
  const info = await page.evaluate(() => {
    const track = document.querySelector('.ticker-track');
    if (!track) return null;
    const s = getComputedStyle(track);
    return {
      animationName: s.animationName,
      animationPlayState: s.animationPlayState,
      bodyPausedClass: document.body.classList.contains('aniflix-pause-animations')
    };
  });
  if (!info) failReq(reqId, 'Missing .ticker-track element');
  if (info.animationPlayState !== expectedState) {
    failReq(reqId, `Expected .ticker-track animationPlayState="${expectedState}"`, info);
  }
  return info;
}

// ─── Player & Subtitle Helpers / Assertions (R1, R2, R4, R5, R8) ──────────────

export async function waitForAppBoot(page, appUrl) {
  await page.goto(appUrl);
  await page.waitForFunction(
    () => Boolean(document.querySelector('header.app-header') && document.querySelector('h1')),
    { timeoutMs: 12000, label: 'AniFlix home boot (header + hero h1)' }
  );
}

export async function openPlayerFromHero(page) {
  await page.waitForFunction(
    () => Boolean(document.querySelector('h1')),
    { timeoutMs: 10000, label: 'Hero banner ready' }
  );
  await page.clickByText(/立即播放|Play Ep 1|第 1 話を再生/, { timeoutMs: 8000 });
  await page.waitForFunction(
    () => Boolean(document.querySelector('video') || document.querySelector('iframe')),
    { timeoutMs: 10000, label: 'Player mount (<video> or <iframe>)' }
  );
}

export async function waitForVideoReady(page, { minReadyState = 2, timeoutMs = 12000 } = {}) {
  return page.waitForFunction((minRs) => {
    const v = document.querySelector('video');
    if (!v) return false;
    if (v.error) return { error: v.error.message || `MediaError(${v.error.code})` };
    if (v.readyState >= minRs && v.videoWidth > 0 && v.videoHeight > 0) {
      return {
        readyState: v.readyState,
        videoWidth: v.videoWidth,
        videoHeight: v.videoHeight,
        duration: v.duration,
        currentTime: v.currentTime,
        paused: v.paused
      };
    }
    return false;
  }, { timeoutMs, args: [minReadyState], label: `video readyState >= ${minReadyState}` }).then((res) => {
    if (res && res.error) throw new Error(`Video MediaError: ${res.error}`);
    return res;
  });
}

export async function enableFsrPreset(page, presetLabel = '中') {
  // Open FSR menu
  await page.clickByText(/^FSR/, { timeoutMs: 8000 });
  // Click preset button inside FSR menu
  await page.waitForFunction((label) => {
    const btns = [...document.querySelectorAll('button')];
    for (const b of btns) {
      const txt = (b.innerText || b.textContent || '').trim();
      if (txt === label || txt.startsWith(label)) {
        // Ensure it's inside the FSR menu panel (sibling/child of "FSR 升頻")
        const panel = b.closest('div');
        if (panel && (panel.innerText || '').includes('FSR 升頻')) {
          b.click();
          return true;
        }
      }
    }
    return false;
  }, { timeoutMs: 6000, args: [presetLabel], label: `FSR preset "${presetLabel}"` });

  if (presetLabel !== '關閉') {
    await page.waitForFunction(() => {
      const btn = [...document.querySelectorAll('button')].find(b => /FSR ON|FSR Lite/.test(b.textContent || ''));
      const canvas = document.querySelector('canvas');
      if (!btn || !canvas) return false;
      const cs = getComputedStyle(canvas);
      const r = canvas.getBoundingClientRect();
      return parseFloat(cs.opacity) > 0.5 && r.width > 0 && r.height > 0;
    }, { timeoutMs: 8000, label: 'FSR canvas active and visible' });
  }
}

export async function openSubtitleMenu(page) {
  await page.waitForFunction(() => {
    const btns = [...document.querySelectorAll('button')];
    for (const b of btns) {
      const title = b.getAttribute('title') || '';
      const txt = (b.innerText || b.textContent || '').trim();
      if (title.includes('字幕') || title.includes('Subtitle') || /字幕[:：]\s*(開|關)|Subs:\s*(On|Off)|^CC/.test(txt)) {
        b.click();
        return true;
      }
    }
    return false;
  }, { timeoutMs: 8000, label: 'subtitle menu toggle button' });

  await page.waitForFunction(
    () => Boolean([...document.querySelectorAll('div')].find(d => /\d+\s*tracks/i.test(d.innerText || ''))),
    { timeoutMs: 6000, label: 'subtitle menu popup' }
  );
}

export async function selectSubtitleTrackByLabel(page, labelRegex) {
  await openSubtitleMenu(page);
  const pat = labelRegex instanceof RegExp ? labelRegex.source : String(labelRegex);
  const flg = labelRegex instanceof RegExp ? labelRegex.flags : '';
  await page.waitForFunction((p, f) => {
    const re = new RegExp(p, f);
    const panel = [...document.querySelectorAll('div')].find(d => /\d+\s*tracks/i.test(d.innerText || '') && d.querySelector('#player-subtitle-file-input'));
    if (!panel) return false;
    const btns = [...panel.querySelectorAll('button')];
    for (const b of btns) {
      if (b.disabled) continue;
      const txt = (b.innerText || b.textContent || '').trim();
      if (re.test(txt)) {
        b.click();
        return true;
      }
    }
    return false;
  }, { timeoutMs: 6000, args: [pat, flg], label: `subtitle track matching ${pat}` });
}

export async function assertSubtitleCueVisibleAboveCanvas(page, expectedTextOrRegex, reqId = 'R1') {
  const pat = expectedTextOrRegex instanceof RegExp ? expectedTextOrRegex.source : null;
  const flg = expectedTextOrRegex instanceof RegExp ? expectedTextOrRegex.flags : '';
  const lit = expectedTextOrRegex instanceof RegExp ? null : String(expectedTextOrRegex);

  const info = await page.waitForFunction((p, f, l) => {
    const re = p ? new RegExp(p, f) : null;
    const canvas = document.querySelector('canvas');
    const spans = [...document.querySelectorAll('span')];
    for (const sp of spans) {
      const txt = (sp.textContent || '').trim();
      if (!txt) continue;
      const matches = re ? re.test(txt) : txt.includes(l);
      if (!matches) continue;
      const cs = getComputedStyle(sp);
      const wrap = sp.closest('div.pointer-events-none') || sp.parentElement;
      const wcs = wrap ? getComputedStyle(wrap) : cs;
      const r = sp.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) <= 0) continue;
      if (wcs.display === 'none' || wcs.visibility === 'hidden' || parseFloat(wcs.opacity) <= 0) continue;

      const canvasStyle = canvas ? getComputedStyle(canvas) : null;
      const canvasOpacity = canvasStyle ? parseFloat(canvasStyle.opacity) : 0;
      const canvasZ = canvasStyle ? (parseInt(canvasStyle.zIndex, 10) || 0) : 0;
      // Walk up from span to find overlay z-index
      let overlayZ = 0;
      let cur = sp;
      while (cur && cur !== document.body) {
        const z = parseInt(getComputedStyle(cur).zIndex, 10);
        if (Number.isFinite(z) && z > overlayZ) overlayZ = z;
        cur = cur.parentElement;
      }
      const inViewport = r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
      return {
        text: txt,
        fontSize: cs.fontSize,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height },
        inViewport,
        canvasOpacity,
        canvasZ,
        overlayZ
      };
    }
    return false;
  }, { timeoutMs: 8000, args: [pat, flg, lit], label: `visible subtitle cue "${expectedTextOrRegex}"` }).catch(() => null);

  if (!info) {
    const debugDom = await page.evaluate(() => {
      const v = document.querySelector('video');
      const canvas = document.querySelector('canvas');
      return {
        videoTime: v?.currentTime,
        readyState: v?.readyState,
        canvasOpacity: canvas ? getComputedStyle(canvas).opacity : null,
        tracks: v ? [...v.textTracks].map(t => ({ label: t.label, mode: t.mode, cues: t.cues?.length ?? -1 })) : [],
        subBtn: [...document.querySelectorAll('button')].find(b => /字幕|Subs/.test(b.innerText || ''))?.innerText || null
      };
    });
    failReq(reqId, `Expected subtitle cue "${expectedTextOrRegex}" to be visibly rendered`, debugDom);
  }

  if (info.canvasOpacity > 0.5 && info.overlayZ <= info.canvasZ) {
    failReq(reqId, 'Subtitle overlay z-index is NOT strictly above FSR canvas', info);
  }
  if (!info.inViewport) {
    failReq(reqId, 'Subtitle cue bounding box extends outside viewport', info);
  }
  return info;
}

export async function assertNoDuplicateEmbedSourceDropdown(page, reqId = 'R4') {
  const dom = await page.evaluate(() => {
    const allBtns = [...document.querySelectorAll('button')];
    const topRightSwitchBtns = allBtns.filter(b => (b.innerText || '').trim().includes('切換線路'));
    const topRightHeaders = [...document.querySelectorAll('div, span')].filter(el => (el.innerText || '').trim() === '選擇播放線路');
    const bottomSourceBtns = allBtns.filter(b => (b.getAttribute('title') || '').includes('切換串流線路'));
    const iframeCount = document.querySelectorAll('iframe').length;
    return {
      topRightSwitchBtnCount: topRightSwitchBtns.length,
      topRightHeaderCount: topRightHeaders.length,
      bottomSourceBtnCount: bottomSourceBtns.length,
      iframeCount
    };
  });
  if (dom.topRightSwitchBtnCount > 0 || dom.topRightHeaderCount > 0) {
    failReq(reqId, 'Duplicate top-right "切換線路" / "選擇播放線路" dropdown still present in embed mode', dom);
  }
  if (dom.bottomSourceBtnCount !== 1) {
    failReq(reqId, 'Expected exactly 1 bottom-center source switcher button', dom);
  }
  return dom;
}

export async function openDebugPanel(page) {
  const alreadyOpen = await page.evaluate(() => (document.body.innerText || '').includes('AniFlix Debug'));
  if (!alreadyOpen) {
    const hasOptionsBtn = await page.evaluate(() => Boolean(document.querySelector('button[title="播放器選項 / Player Options"]')));
    if (hasOptionsBtn) {
      await page.clickSelector('button[title="播放器選項 / Player Options"]');
    } else {
      await page.dispatchRightClick('video, iframe');
    }
    await page.clickByText(/顯示除錯資訊/, { timeoutMs: 6000 });
  }
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('AniFlix Debug'),
    { timeoutMs: 6000, label: 'AniFlix Debug panel open' }
  );
}

export async function readDebugPanelStats(page) {
  return page.evaluate(() => {
    const panels = [...document.querySelectorAll('div')];
    const panel = panels.find(d => (d.innerText || '').includes('AniFlix Debug (Stats for nerds)') && d.querySelectorAll('span').length >= 10);
    if (!panel) return null;
    const rows = {};
    for (const row of panel.querySelectorAll('div.flex')) {
      const spans = row.querySelectorAll('span');
      if (spans.length >= 2) {
        const k = (spans[0].innerText || '').trim();
        const v = (spans[1].innerText || '').trim();
        rows[k] = v;
      }
    }
    return {
      rawText: panel.innerText,
      hlsLevel: rows['📡 HLS層'] ?? null,
      hlsBandwidth: rows['📶 頻寬'] ?? null,
      hlsLatency: rows['⏳ 延遲'] ?? null,
      subtitles: rows['💬 字幕'] ?? null,
      rows
    };
  });
}

export async function switchSourceFromBottomBar(page, sourceLabelRegex) {
  await page.clickSelector('button[title*="切換串流線路"]', { timeoutMs: 8000 });
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('播放線路來源'),
    { timeoutMs: 5000, label: 'bottom source menu open' }
  );
  await page.clickByText(sourceLabelRegex, { timeoutMs: 6000 });
}

export function assertShaderPrecisionMediumpAndHighpUv(shaderSources, reqId = 'R8') {
  const fragShaders = (shaderSources || []).filter(s => s.includes('fragColor') || s.includes('gl_FragColor'));
  if (fragShaders.length < 2) {
    failReq(reqId, `Expected >= 2 WebGL2 fragment shaders (EASU + RCAS), got ${fragShaders.length}`, { count: fragShaders.length });
  }
  for (let i = 0; i < fragShaders.length; i += 1) {
    const src = fragShaders[i];
    if (!/precision\s+mediump\s+float\s*;/.test(src)) {
      failReq(reqId, `Fragment shader #${i} does not declare "precision mediump float;"`, { snippet: src.slice(0, 220) });
    }
    if (/precision\s+highp\s+float\s*;/.test(src)) {
      failReq(reqId, `Fragment shader #${i} still declares "precision highp float;"`, { snippet: src.slice(0, 220) });
    }
    if (!/highp\s+vec2/.test(src)) {
      failReq(reqId, `Fragment shader #${i} does not keep highp precision for UV coordinates`, { snippet: src.slice(0, 220) });
    }
  }
  return fragShaders.length;
}
