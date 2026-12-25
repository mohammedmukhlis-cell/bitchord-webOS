import shaka from 'shaka-player/dist/shaka-player.compiled';
import { collectGarbage } from '@/lib/gc';
import { config } from '@/config';
import { proxied } from '@/addons/media';
import { authorizeProxyRequest } from '@/utils/webosProxy';
import {
  getVideoElement,
  qualityLabel,
  setCombinedVideoPlayback,
  setVideoQuality,
  takePendingCombinedPlay,
  useVideo,
  type VideoQuality,
} from '@/state/video';
import { trackLog } from '../trackLog';
import type { YouTubeEngine } from './engine';
import { shouldSeekCombinedAudio } from './webosSabrProxy';

function encodeManifest(manifest: string): string {
  const bytes = new TextEncoder().encode(manifest);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * A music video's picture, as Apple Music plays one: a second Shaka player,
 * video only and muted, on the shared <video> element (state/video.ts),
 * held to the audio element of the deck in front. The audio stays the clock;
 * the picture follows it, nudging its rate for small drift and seeking for
 * large. It streams only while a surface shows it, and drops to 144p in miniplayer.
 */

/** Past this the picture jumps to the audio; under it, its rate is nudged. */
const SEEK_DRIFT_SEC = 0.35;
const IGNORE_DRIFT_SEC = 0.02;
const SYNC_EVERY_MS = 250;

/** Miniplayer cap: lowest-memory 144p stream with minimal MSE buffer when only the 60×34 pill is visible. */
export const MINI_VIDEO_MAX_HEIGHT = 144;
const MINI_START_BPS = 150_000;
const MINI_BUFFER_GOAL_SEC = 8;
const MINI_BUFFER_BEHIND_SEC = 4;

/** Fullscreen Auto parameters: capped to 1080p H.264 with trimmed MSE buffers to contain memory. */
const AUTO_START_BPS = 6_000_000;
const AUTO_MAX_HEIGHT = 1080;
const FULL_BUFFER_GOAL_SEC = 20;
const FULL_BUFFER_BEHIND_SEC = 10;

let player: shaka.Player | null = null;
let source: { engine: YouTubeEngine; audio: HTMLAudioElement } | null = null;
/** The video whose manifest is loaded (or loading) in the picture player, and at which quality/tier. */
let loaded: string | null = null;
let loadedQuality: VideoQuality | null = null;
let loadedMini: boolean | null = null;
let generation = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let listening: HTMLAudioElement | null = null;
let combinedAudio: HTMLAudioElement | null = null;
let hiddenPausedCombined = false;
let reloadingCombined = false;
async function ensurePlayer(): Promise<shaka.Player> {
  if (player) return player;
  const created = new shaka.Player();
  created.configure({
    manifest: { disableAudio: !config.webOS, disableText: true, disableThumbnails: true },
    // H.264 first: every browser decodes it in hardware. A picked height above
    // the H.264 ladder arrives as a manifest with only that height in it
    // (engine.videoStream), so this falls through to VP9. AV1 is skipped on
    // webOS, where hardware decode is H.264/VP9.
    preferredVideoCodecs: config.webOS ? ['avc1', 'vp9'] : ['avc1', 'vp9', 'av01'],
    ...(config.webOS ? { preferredAudioCodecs: ['mp4a', 'opus'] } : {}),
    preferredDecodingAttributes: ['smooth', 'powerEfficient'],
    streaming: {
      bufferingGoal: FULL_BUFFER_GOAL_SEC,
      rebufferingGoal: 0.5,
      bufferBehind: FULL_BUFFER_BEHIND_SEC,
      retryParameters: { maxAttempts: 2, baseDelay: 1000, backoffFactor: 2, fuzzFactor: 0.5, timeout: 30_000 },
    },
  });
  await created.attach(getVideoElement());
  if (config.webOS) {
    created.getNetworkingEngine()?.registerRequestFilter((_type, request) => {
      request.uris = request.uris.map(proxied);
      authorizeProxyRequest(request);
    });
  }
  created.addEventListener('error', (event) => {
    const error = (event as unknown as { detail: shaka.util.Error }).detail;
    trackLog.d(`video: Shaka error ${error.code} (severity ${error.severity})`, loaded);
    if (config.webOS && error.severity === 2 && combinedAudio) {
      leaveCombinedPlayback(true);
    }
  });
  // Auto moves between renditions as it measures the connection; the switcher shows where it landed.
  for (const event of ['adaptation', 'variantchanged'] as const) {
    created.addEventListener(event, () => reportActive(created));
  }
  player = created;
  return created;
}

/** Holds the picture at [quality] or caps cleanly to 144p when only the miniplayer surface is showing. */
function configureQuality(target: shaka.Player, quality: VideoQuality, miniOnly: boolean) {
  target.configure({
    streaming: {
      bufferingGoal: miniOnly ? MINI_BUFFER_GOAL_SEC : FULL_BUFFER_GOAL_SEC,
      bufferBehind: miniOnly ? MINI_BUFFER_BEHIND_SEC : FULL_BUFFER_BEHIND_SEC,
    },
    abr: {
      enabled: !miniOnly && quality === 'auto',
      defaultBandwidthEstimate: miniOnly ? MINI_START_BPS : AUTO_START_BPS,
      restrictions: {
        maxHeight: miniOnly ? MINI_VIDEO_MAX_HEIGHT : quality === 'auto' ? AUTO_MAX_HEIGHT : Infinity,
      },
    },
  });
}

function reportActive(target: shaka.Player) {
  const active = target.getVariantTracks().find((t) => t.active);
  useVideo.setState({ activeHeight: active?.height ?? null });
}

/** The deck in front changed track, or recovered it: show its picture, if it has one. */
export function followVideo(engine: YouTubeEngine, audio: HTMLAudioElement): void {
  source = { engine, audio };
  if (!config.webOS) listen(audio);
  void refresh();
}

/** Nothing is playing: drop the picture. */
export function stopVideo(): void {
  source = null;
  void refresh();
}

useVideo.subscribe((state, previous) => {
  const hadSurface = previous.surfaces > 0;
  const hasSurface = state.surfaces > 0;
  const wasMiniOnly = hadSurface && previous.fullSurfaces === 0;
  const isMiniOnly = hasSurface && state.fullSurfaces === 0;
  if (hasSurface !== hadSurface || isMiniOnly !== wasMiniOnly || (!isMiniOnly && state.quality !== previous.quality)) {
    void refresh();
  }
});

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    const video = getVideoElement();
    if (document.hidden) {
      if (!video.paused) {
        hiddenPausedCombined = Boolean(config.webOS && combinedAudio);
        video.pause();
      }
    } else if (hiddenPausedCombined) {
      hiddenPausedCombined = false;
      void video.play().catch(() => {});
    } else if (!config.webOS) {
      sync();
    }
  });
}

async function refresh(): Promise<void> {
  const run = ++generation;
  const { surfaces, fullSurfaces, quality } = useVideo.getState();
  const miniOnly = surfaces > 0 && fullSurfaces === 0;
  const wanted = source && surfaces > 0 ? source : null;
  const stream = wanted
    ? await wanted.engine
        .videoStream(miniOnly ? null : quality === 'auto' ? null : quality, miniOnly ? MINI_VIDEO_MAX_HEIGHT : null, config.webOS)
        .catch(() => null)
    : null;
  if (run !== generation) return;
  if (!stream) {
    const resumeAudio = takePendingCombinedPlay();
    await unload();
    if (resumeAudio && source?.audio) void source.audio.play().catch(() => {});
    return;
  }
  if (stream.videoId === loaded && quality === loadedQuality && miniOnly === loadedMini) return;
  // A quality or mini/full tier change reloads the same picture, picking up where it was.
  // Its surface stays on screen through the swap so we avoid flashing back to static art.
  const sameVideo = stream.videoId === loaded && Boolean(config.webOS && combinedAudio);
  const resumeAt = sameVideo ? getVideoElement().currentTime : wanted!.audio.currentTime;
  const wasCombinedPlaying = Boolean(sameVideo && !getVideoElement().paused);
  reloadingCombined = sameVideo;
  await unload(stream.videoId === loaded);
  loaded = stream.videoId;
  loadedQuality = quality;
  loadedMini = miniOnly;
  const video = getVideoElement();
  try {
    const shakaPlayer = await ensurePlayer();
    configureQuality(shakaPlayer, quality, miniOnly);
    await shakaPlayer.load(`data:application/dash+xml;base64,${encodeManifest(stream.manifest)}`, resumeAt, 'application/dash+xml');
    if (run !== generation) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          video.removeEventListener('loadeddata', done);
          video.removeEventListener('error', fail);
        };
        const done = () => {
          cleanup();
          resolve();
        };
        const fail = () => {
          cleanup();
          reject(new Error('video load failed'));
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('video load timed out'));
        }, 12_000);
        video.addEventListener('loadeddata', done, { once: true });
        video.addEventListener('error', fail, { once: true });
      });
    }
    if (run !== generation) return;
    const active = shakaPlayer.getVariantTracks().find((t) => t.active);
    const label = miniOnly ? `mini ${active?.height ?? '?'}p` : quality === 'auto' ? 'auto' : qualityLabel(quality);
    trackLog.i(`video: ${active?.height ?? '?'}p ${active?.videoCodec ?? ''} (${label})`, stream.videoId);
    useVideo.setState({ videoId: stream.videoId, aspect: stream.aspect, heights: stream.heights, activeHeight: active?.height ?? null });
    if (config.webOS) enterCombinedPlayback(stream.videoId, wasCombinedPlaying);
    else {
      sync();
      timer ??= setInterval(sync, SYNC_EVERY_MS);
    }
  } catch (error) {
    if (run !== generation) return;
    trackLog.w(`video: couldn't load the picture: ${error instanceof Error ? error.message : String(error)}`, stream.videoId);
    loaded = null;
    loadedQuality = null;
    loadedMini = null;
    reloadingCombined = false;
    useVideo.setState({ videoId: null });
    if (config.webOS && source?.audio && takePendingCombinedPlay()) void source.audio.play().catch(() => {});
    // A height this machine can't decode shouldn't cost the picture: back to Auto, which is H.264.
    if (!miniOnly && quality !== 'auto') {
      trackLog.w(`video: ${qualityLabel(quality)} wouldn't play; back to Auto`, stream.videoId);
      setVideoQuality('auto');
    }
  }
}

let combinedVideoId: string | null = null;

function enterCombinedPlayback(videoId: string, forcePlay = false) {
  const audio = source?.audio;
  const video = getVideoElement();
  if (!audio) return;
  const alreadyCombined = combinedAudio === audio && !video.muted;
  combinedAudio = audio;
  combinedVideoId = videoId;
  const resumeAt = alreadyCombined ? video.currentTime : audio.currentTime;
  const wasPlaying = forcePlay || (alreadyCombined ? !video.paused : (!audio.paused || takePendingCombinedPlay()));
  reloadingCombined = false;
  audio.pause();
  video.muted = false;
  video.volume = audio.volume;
  if (Number.isFinite(resumeAt)) video.currentTime = resumeAt;
  setCombinedVideoPlayback(true);
  const relay = (type: string) => audio.dispatchEvent(new Event(type));
  video.onplay = () => relay('play');
  video.onplaying = () => relay('playing');
  video.onpause = () => {
    if (!reloadingCombined && !video.ended) relay('pause');
  };
  video.onwaiting = () => relay('waiting');
  video.onended = () => relay('ended');
  video.ontimeupdate = () => relay('timeupdate');
  video.onseeked = () => relay('seeked');
  if (wasPlaying) void video.play().catch(() => {});
}

function leaveCombinedPlayback(resumeAudio = false) {
  if (!config.webOS || !combinedAudio) return;
  const audio = combinedAudio;
  const sameDeck = source?.audio === audio;
  const sameVideo = Boolean(combinedVideoId && source?.engine && loaded === combinedVideoId);
  const video = getVideoElement();
  const resumeAt = video.currentTime;
  const wasPlaying = !video.paused;
  combinedAudio = null;
  combinedVideoId = null;
  reloadingCombined = false;
  video.pause();
  video.muted = true;
  video.onplay = null;
  video.onplaying = null;
  video.onpause = null;
  video.onwaiting = null;
  video.onended = null;
  video.ontimeupdate = null;
  video.onseeked = null;
  setCombinedVideoPlayback(false);
  if (shouldSeekCombinedAudio(resumeAudio, sameDeck, sameVideo) && Number.isFinite(resumeAt)) audio.currentTime = resumeAt;
  if (shouldSeekCombinedAudio(resumeAudio, sameDeck, sameVideo) && wasPlaying) void audio.play().catch(() => {});
}

/** Stops the picture player; [keepPicture] keeps Shaka attached for a seamless same-video reload. */
async function unload(keepPicture = false): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  const resumeCombined = Boolean(combinedVideoId && loaded === combinedVideoId);
  loaded = null;
  loadedQuality = null;
  loadedMini = null;
  if (!keepPicture) leaveCombinedPlayback(resumeCombined);
  if (!keepPicture) {
    useVideo.setState({ videoId: null, heights: [], activeHeight: null });
    if (player) {
      await player.destroy().catch(() => {});
      player = null;
    }
    const video = getVideoElement();
    if (video.getAttribute('src') || video.src) {
      video.removeAttribute('src');
      video.load();
    }
    collectGarbage();
    return;
  }
  await player?.unload().catch(() => {});
}

function listen(audio: HTMLAudioElement) {
  if (listening === audio) return;
  for (const type of ['play', 'pause', 'seeked', 'ratechange'] as const) {
    listening?.removeEventListener(type, sync);
    audio.addEventListener(type, sync);
  }
  listening = audio;
}

/** Holds the picture to the audio: same play state, same rate, the same moment. */
function sync() {
  if (config.webOS) return;
  const audio = source?.audio;
  const video = getVideoElement();
  if (!audio || !loaded || useVideo.getState().videoId !== loaded || video.readyState < HTMLMediaElement.HAVE_METADATA) return;
  if (typeof document !== 'undefined' && document.hidden) {
    if (!video.paused) video.pause();
    return;
  }
  const drift = video.currentTime - audio.currentTime;
  if (Math.abs(drift) > SEEK_DRIFT_SEC || audio.paused) {
    if (Math.abs(drift) > IGNORE_DRIFT_SEC) video.currentTime = audio.currentTime;
    video.playbackRate = audio.playbackRate;
  } else {
    // Catch up (or wait) over about a second, rather than jumping.
    const nudge = Math.abs(drift) > IGNORE_DRIFT_SEC ? Math.max(-0.1, Math.min(0.1, -drift)) : 0;
    video.playbackRate = audio.playbackRate * (1 + nudge);
  }
  if (audio.paused && !video.paused) video.pause();
  else if (!audio.paused && video.paused) void video.play().catch(() => {});
}
