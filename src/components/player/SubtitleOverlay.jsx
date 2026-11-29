// src/components/player/SubtitleOverlay.jsx - Custom WebVTT cue renderer
//
// Why this exists: the player renders video frames through a WebGL FSR canvas, and a
// <video> element with opacity 0 cannot show its native `::cue` rendering. This overlay
// reads the *active cue* straight out of the selected TextTrack (mode="hidden") and
// draws it as real DOM on top of the canvas, so subtitle styling (colour / size /
// background) and the sync offset work in every rendering mode.
import React, { useEffect, useRef, useState } from 'react';

const DEFAULT_TEXT_COLOR = '#FFFFFF';
const DEFAULT_FONT_SIZE = 20;
const DEFAULT_BG_OPACITY = 65;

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

/** Binary-searches the (time-sorted) cue list for the cue covering `time`. */
export function findActiveCue(cues, time) {
  if (!cues || typeof cues.length !== 'number' || cues.length === 0) return null;
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const cue = cues[mid];
    if (!cue) return null;
    if (time < cue.startTime) {
      high = mid - 1;
    } else if (time > cue.endTime) {
      low = mid + 1;
    } else {
      return cue;
    }
  }
  return null;
}

function findOverlayTrack(video) {
  if (!video || !video.textTracks || video.textTracks.length === 0) return null;
  // The player puts the selected external track into "hidden" mode: cues exist but
  // the browser does not paint them. That is the track this overlay mirrors.
  for (let i = 0; i < video.textTracks.length; i++) {
    const track = video.textTracks[i];
    if (track && track.mode === 'hidden') return track;
  }
  return null;
}

/**
 * @param {object} props
 * @param {React.RefObject<HTMLVideoElement>} props.videoRef
 * @param {boolean} props.active            Render cue text (false => renders nothing)
 * @param {string}  props.textColor         subtitleTextColor
 * @param {number}  props.fontSize          subtitleFontSize (px)
 * @param {number}  props.bgOpacity         subtitleBgOpacity (0-100)
 * @param {number}  props.syncOffsetMs      subtitleSyncOffsetMs (positive = later)
 * @param {string}  props.className         Extra classes on the positioning wrapper
 * @param {string}  props.bottomClassName   Tailwind bottom offset (keeps text above controls)
 */
export default function SubtitleOverlay({
  videoRef,
  active = true,
  textColor = DEFAULT_TEXT_COLOR,
  fontSize = DEFAULT_FONT_SIZE,
  bgOpacity = DEFAULT_BG_OPACITY,
  syncOffsetMs = 0,
  className = '',
  bottomClassName = 'bottom-24',
  ...rest
}) {
  const [lines, setLines] = useState([]);
  const textRef = useRef('');

  const safeColor = /^#[0-9a-f]{3,8}$/i.test(String(textColor || '')) ? textColor : DEFAULT_TEXT_COLOR;
  const safeFontSize = clampNumber(fontSize, DEFAULT_FONT_SIZE, 10, 48);
  const safeBgOpacity = clampNumber(bgOpacity, DEFAULT_BG_OPACITY, 0, 100);
  const safeOffsetMs = clampNumber(syncOffsetMs, 0, -5000, 5000);

  useEffect(() => {
    if (!active) {
      textRef.current = '';
      setLines([]);
      return;
    }

    const video = videoRef?.current;
    if (!video) {
      textRef.current = '';
      setLines([]);
      return;
    }

    let cancelled = false;
    let rafId = null;

    const read = () => {
      if (cancelled) return;
      const track = findOverlayTrack(video);

      let nextText = '';
      if (track && track.cues && track.cues.length > 0) {
        const at = (video.currentTime || 0) - safeOffsetMs / 1000;
        const cue = findActiveCue(track.cues, at);
        if (cue) nextText = cleanCueText(cue.text);
      }

      if (nextText !== textRef.current) {
        textRef.current = nextText;
        setLines(nextText ? nextText.split('\n').filter(line => line.trim().length > 0) : []);
      }
    };

    // A frame-synced read keeps the cue glued to the playhead (timeupdate only fires
    // ~4x/second, which visibly lags behind the video).
    const loop = () => {
      read();
      if (!cancelled) rafId = requestAnimationFrame(loop);
    };

    read();
    rafId = requestAnimationFrame(loop);

    const events = ['seeked', 'seeking', 'loadedmetadata', 'play', 'playing', 'pause', 'ratechange'];
    events.forEach(name => video.addEventListener(name, read));
    // Cue lists arrive asynchronously; re-read as soon as the track is parsed.
    const handleTrackLoad = () => read();
    if (video.textTracks) {
      for (let i = 0; i < video.textTracks.length; i++) {
        video.textTracks[i]?.addEventListener?.('cuechange', read);
        video.textTracks[i]?.addEventListener?.('load', handleTrackLoad);
      }
    }

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      events.forEach(name => video.removeEventListener(name, read));
      if (video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
          video.textTracks[i]?.removeEventListener?.('cuechange', read);
          video.textTracks[i]?.removeEventListener?.('load', handleTrackLoad);
        }
      }
    };
  }, [active, videoRef, safeOffsetMs]);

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
