// src/components/player/SubtitleOverlay.jsx - Custom WebVTT cue renderer
//
// Why this exists: the player renders video frames through a WebGL FSR canvas, and a
// <video> element with opacity 0 cannot show its native `::cue` rendering. This overlay
// reads the *active cue* straight out of the selected TextTrack (mode="hidden") and
// draws it as real DOM on top of the canvas, so subtitle styling (colour / size /
// background) and the sync offset work in every rendering mode.
import React, { useEffect, useRef, useState } from 'react';
import { parseVtt } from './vttParser.js';

const DEFAULT_TEXT_COLOR = '#FFFFFF';
const DEFAULT_FONT_SIZE = 20;
const DEFAULT_BG_OPACITY = 65;
const vttCueCache = new Map();

function clampNumber(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/** Strips WebVTT markup (<c.x>, <v Speaker>, <00:00:01.000> timestamps, &amp;) from a cue. */
export function cleanCueText(raw) {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n?/g, '\n')
    .trim();
}

/**
 * Returns ALL cues covering `time` (`startTime <= time <= endTime`), supporting
 * overlapping simultaneous cues and unsorted cue lists.
 */
export function findActiveCues(cues, time) {
  if (!cues || typeof cues.length !== 'number' || cues.length === 0) return [];
  const active = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue) continue;
    if (
      Number.isFinite(cue.startTime) &&
      Number.isFinite(cue.endTime) &&
      time >= cue.startTime &&
      time <= cue.endTime
    ) {
      active.push(cue);
    }
  }
  return active;
}

/** Backwards-compatible single-cue helper returning the first active cue. */
export function findActiveCue(cues, time) {
  const active = findActiveCues(cues, time);
  return active.length > 0 ? active[0] : null;
}

function findOverlayTrack(video, selectedTrackLabel = '') {
  if (!video || !video.textTracks || video.textTracks.length === 0) return null;
  const tracks = video.textTracks;
  const normalizedLabel = String(selectedTrackLabel || '').trim();

  if (normalizedLabel) {
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (track && track.kind !== 'metadata' && track.mode === 'hidden' && track.label === normalizedLabel) {
        return track;
      }
    }
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (track && track.kind !== 'metadata' && track.mode !== 'disabled' && track.label === normalizedLabel) {
        return track;
      }
    }
  }

  // Fallback: first non-metadata track put in "hidden" mode by the player.
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (track && track.kind !== 'metadata' && track.mode === 'hidden') return track;
  }
  return null;
}

/**
 * @param {object} props
 * @param {React.RefObject<HTMLVideoElement>} props.videoRef
 * @param {boolean} props.active               Render cue text (false => renders nothing)
 * @param {string}  props.textColor            subtitleTextColor
 * @param {number}  props.fontSize             subtitleFontSize (px)
 * @param {number}  props.bgOpacity            subtitleBgOpacity (0-100)
 * @param {number}  props.syncOffsetMs         subtitleSyncOffsetMs (positive = later)
 * @param {string}  props.selectedTrackLabel   Selected track label for deterministic matching
 * @param {string}  props.selectedSubtitleUrl  Direct WebVTT URL fallback when TextTrack.cues is empty
 * @param {boolean} props.selectedIsEmbedded   Whether selected track is embedded in stream
 * @param {string}  props.className            Extra classes on the positioning wrapper
 * @param {string}  props.bottomClassName      Tailwind bottom offset (keeps text above controls)
 */
export default function SubtitleOverlay({
  videoRef,
  active = true,
  textColor = DEFAULT_TEXT_COLOR,
  fontSize = DEFAULT_FONT_SIZE,
  bgOpacity = DEFAULT_BG_OPACITY,
  syncOffsetMs = 0,
  selectedTrackLabel = '',
  selectedSubtitleUrl = '',
  selectedIsEmbedded = false,
  className = '',
  bottomClassName = 'bottom-24',
  ...rest
}) {
  const [lines, setLines] = useState([]);
  const textRef = useRef('');
  const parsedCuesRef = useRef([]);

  const safeColor = /^#[0-9a-f]{3,8}$/i.test(String(textColor || '')) ? textColor : DEFAULT_TEXT_COLOR;
  const safeFontSize = clampNumber(fontSize, DEFAULT_FONT_SIZE, 10, 48);
  const safeBgOpacity = clampNumber(bgOpacity, DEFAULT_BG_OPACITY, 0, 100);
  const safeOffsetMs = clampNumber(syncOffsetMs, 0, -5000, 5000);

  useEffect(() => {
    if (!active) {
      parsedCuesRef.current = [];
      textRef.current = '';
      setLines([]);
      return;
    }

    const video = videoRef?.current;
    if (!video) {
      parsedCuesRef.current = [];
      textRef.current = '';
      setLines([]);
      return;
    }

    let cancelled = false;
    let rafId = null;
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const trackedListeners = new Set();

    const getCueSource = () => {
      const track = findOverlayTrack(video, selectedTrackLabel);
      if (track && track.cues && track.cues.length > 0) {
        return track.cues;
      }
      if (parsedCuesRef.current && parsedCuesRef.current.length > 0) {
        return parsedCuesRef.current;
      }
      return null;
    };

    const read = () => {
      if (cancelled) return;
      const cueSource = getCueSource();
      let nextLines = [];

      if (cueSource && cueSource.length > 0) {
        const at = (video.currentTime || 0) - safeOffsetMs / 1000;
        const activeCues = findActiveCues(cueSource, at);
        if (activeCues.length > 0) {
          const seenCueTexts = new Set();
          for (let i = 0; i < activeCues.length; i++) {
            const cleaned = cleanCueText(activeCues[i]?.text);
            if (!cleaned || seenCueTexts.has(cleaned)) continue;
            seenCueTexts.add(cleaned);
            const split = cleaned.split('\n').filter(line => line.trim().length > 0);
            nextLines.push(...split);
          }
        }
      }

      const nextText = nextLines.join('\n');
      if (nextText !== textRef.current) {
        textRef.current = nextText;
        setLines(nextLines);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        clearInterval(rafId);
        rafId = null;
      }
    };

    // Poll at 10Hz (100ms) while playing instead of 60/120Hz rAF; timeupdate/seeked/cuechange
    // still trigger immediate updates so subtitle timing stays crisp at a fraction of the CPU cost.
    const syncLoop = () => {
      if (cancelled) return;
      const cueSource = getCueSource();
      if (!video.paused && !video.ended && cueSource && cueSource.length > 0) {
        if (rafId === null) {
          rafId = setInterval(() => {
            if (cancelled || video.paused || video.ended) {
              stopLoop();
              return;
            }
            read();
          }, 100);
        }
      } else {
        stopLoop();
      }
    };

    const handleTrackEvent = () => {
      read();
      syncLoop();
    };

    const attachTrack = (track) => {
      if (!track || trackedListeners.has(track)) return;
      trackedListeners.add(track);
      track.addEventListener?.('cuechange', handleTrackEvent);
      track.addEventListener?.('load', handleTrackEvent);
    };

    const detachAllTracks = () => {
      trackedListeners.forEach((track) => {
        track.removeEventListener?.('cuechange', handleTrackEvent);
        track.removeEventListener?.('load', handleTrackEvent);
      });
      trackedListeners.clear();
    };

    const handleAddTrack = (event) => {
      if (event?.track) attachTrack(event.track);
      handleTrackEvent();
    };

    const handleRemoveTrack = () => {
      handleTrackEvent();
    };

    // Direct WebVTT fetch+parse fallback: guarantees deterministic cue rendering even if
    // <track> takes >1.5s, hits iOS TextTrack quirks, or TextTrack.cues stays empty.
    parsedCuesRef.current = [];
    if (selectedSubtitleUrl && !selectedIsEmbedded) {
      const cached = vttCueCache.get(selectedSubtitleUrl);
      if (cached) {
        parsedCuesRef.current = cached;
      } else if (typeof fetch === 'function') {
        fetch(selectedSubtitleUrl, abortController ? { signal: abortController.signal } : undefined)
          .then(res => (res.ok ? res.text() : ''))
          .then(text => {
            if (cancelled || !text) return;
            const parsed = parseVtt(text);
            if (parsed.length > 0) {
              if (vttCueCache.size >= 24) {
                const oldestKey = vttCueCache.keys().next().value;
                if (oldestKey !== undefined) vttCueCache.delete(oldestKey);
              }
              vttCueCache.set(selectedSubtitleUrl, parsed);
              parsedCuesRef.current = parsed;
              read();
              syncLoop();
            }
          })
          .catch(() => {});
      }
    }

    const handlePlaybackEvent = () => {
      read();
      syncLoop();
    };

    read();
    syncLoop();

    const events = ['seeked', 'seeking', 'loadedmetadata', 'play', 'playing', 'pause', 'ended', 'ratechange', 'timeupdate'];
    events.forEach(name => video.addEventListener(name, handlePlaybackEvent));

    if (video.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        attachTrack(video.textTracks[i]);
      }
      video.textTracks.addEventListener?.('addtrack', handleAddTrack);
      video.textTracks.addEventListener?.('removetrack', handleRemoveTrack);
    }

    return () => {
      cancelled = true;
      stopLoop();
      try { abortController?.abort(); } catch {}
      events.forEach(name => video.removeEventListener(name, handlePlaybackEvent));
      if (video.textTracks) {
        video.textTracks.removeEventListener?.('addtrack', handleAddTrack);
        video.textTracks.removeEventListener?.('removetrack', handleRemoveTrack);
      }
      detachAllTracks();
    };
  }, [active, videoRef, safeOffsetMs, selectedTrackLabel, selectedSubtitleUrl, selectedIsEmbedded]);

  if (!active || lines.length === 0) return null;

  return (
    <div
      {...rest}
      className={`pointer-events-none absolute inset-x-0 z-20 flex justify-center px-4 sm:px-8 ${bottomClassName} ${className}`}
      aria-hidden="true"
    >
      <div className="flex max-w-[92%] flex-col items-center gap-1">
        {lines.map((line, index) => (
          <span
            key={`${index}-${line.slice(0, 12)}`}
            className="inline-block max-w-full whitespace-pre-wrap break-words rounded px-2 py-0.5 text-center font-semibold leading-snug"
            style={{
              color: safeColor,
              fontSize: `${safeFontSize}px`,
              backgroundColor: `rgba(0, 0, 0, ${(safeBgOpacity / 100).toFixed(2)})`,
              textShadow: '0 1px 2px rgba(0,0,0,0.95), 0 0 6px rgba(0,0,0,0.75)'
            }}
          >
            {line}
          </span>
        ))}
      </div>
    </div>
  );
}
