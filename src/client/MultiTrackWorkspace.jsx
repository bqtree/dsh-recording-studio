import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StudioEngine, renderProcessedPcm } from './engine.js';
import { decodeAudioBytes, fetchAllAssets, patchAsset, uploadLibraryFile } from './library-client.js';
import { encodeWav } from '../shared/wav.js';
import { alignExportLoudness, DEFAULT_LUFS_TARGET } from '../shared/loudness.js';
import { mixProjectToPcm } from '../shared/mixdown.js';
import {
  addClip,
  addTrack,
  createClip,
  createProject,
  createTrack,
  findClip,
  findTrack,
  projectDurationSec,
  removeClip,
  removeTrack,
  setActiveTrack,
  splitClip,
  updateClip,
  updateTrack,
} from '../shared/project-model.js';
import { chooseTickStep, clamp, formatTickLabel, formatZoomFactor } from '../shared/timeline.js';
import { fmtTime } from './format.js';
import ImportSheet from './ImportSheet.jsx';
import WaveThumb from './WaveThumb.jsx';
import MediaPanel from './MediaPanel.jsx';
import TuningPanel from './TuningPanel.jsx';
import RecorderPanel from './RecorderPanel.jsx';
import { errorMessage } from './error-text.js';

const API_BASE = '/recording-studio/api';
const ROLES = ['voice', 'ambience', 'music', 'sfx', 'reference'];

/**
 * Multi-track assembly workspace. Composed of small pieces (track headers,
 * lanes/clips, inspector, transport, ImportSheet) so it can be embedded in a
 * shell or panel. Clips are non-destructive references into the asset
 * library; preview and export are produced by pure mixdown + the existing
 * master effect/loudness/WAV pipeline.
 */
export default function MultiTrackWorkspace({
  t, params, effectsOn, lufsTarget = DEFAULT_LUFS_TARGET,
  presetId = 'asmr', onParamChange, onPresetChange, onToggleEffects, onResetEffects, onLufsChange,
}) {
  const text = typeof t === 'function' ? t : (key) => key;
  const defaultProjectName = text('multitrack.projectName');
  const [project, setProject] = useState(() => createProject({ name: defaultProjectName, sampleRate: 48000 }));
  const projectRef = useRef(project);
  projectRef.current = project;
  const defaultNameRef = useRef(defaultProjectName);
  const [assetMeta, setAssetMeta] = useState({});
  const assetMetaRef = useRef(assetMeta);
  assetMetaRef.current = assetMeta;
  const [selectedClipId, setSelectedClipId] = useState(null);
  const [playhead, setPlayhead] = useState(0);
  const playheadRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [assetRevision, setAssetRevision] = useState(0);
  const [assets, setAssets] = useState([]);
  const [selectedAssetId, setSelectedAssetId] = useState(null);
  const [rightTab, setRightTab] = useState('inspector');
  const [dropHint, setDropHint] = useState(null);

  const scrollRef = useRef(null);
  const contentRef = useRef(null);
  const engineRef = useRef(null);
  const assetPcmRef = useRef(new Map());
  const assetLoadingRef = useRef(new Map());
  const dragRef = useRef(null);
  const mountedRef = useRef(true);
  const pxPerSecRef = useRef(0);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const effectsRef = useRef(effectsOn);
  effectsRef.current = effectsOn;
  const lufsRef = useRef(lufsTarget);
  lufsRef.current = lufsTarget;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try { engineRef.current?.destroy(); } catch { /* ignore */ }
      engineRef.current = null;
    };
  }, []);

  // Keep an untouched project title in step with the DSH language setting.
  useEffect(() => {
    const previousDefault = defaultNameRef.current;
    if (previousDefault === defaultProjectName) return;
    defaultNameRef.current = defaultProjectName;
    setProject((current) => {
      if (current.name && current.name !== previousDefault) return current;
      const next = { ...current, name: defaultProjectName };
      projectRef.current = next;
      return next;
    });
  }, [defaultProjectName]);

  useEffect(() => {
    let alive = true;
    fetchAllAssets({ deleted: false }).then(({ items }) => {
      if (!alive) return;
      setAssets(items);
      setAssetMeta((prev) => {
        const next = { ...prev };
        for (const asset of items) next[asset.id] = asset;
        return next;
      });
    }).catch(() => { /* metadata is best-effort; import adds fresh metadata */ });
    return () => { alive = false; };
  }, []);

  const duration = projectDurationSec(project);
  const span = Math.max(duration, 1);
  const measuredWidth = containerWidth || 800;
  const fitPx = measuredWidth / span;
  const maxZoomFactor = fitPx > 0 ? Math.max(1, 1000 / fitPx) : 1;
  const zoom = clamp(zoomFactor, 1, maxZoomFactor);
  const pxPerSec = fitPx * zoom;
  pxPerSecRef.current = pxPerSec;
  const contentWidth = Math.max(measuredWidth, span * pxPerSec);

  const selectedClip = useMemo(() => findClip(project, selectedClipId), [project, selectedClipId]);
  const activeTrack = findTrack(project, project.activeTrackId) || project.tracks[0] || null;
  const activeTrackRef = useRef(activeTrack);
  activeTrackRef.current = activeTrack;

  useEffect(() => {
    if (selectedClipId && !selectedClip) setSelectedClipId(null);
  }, [selectedClipId, selectedClip]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => setContainerWidth(Math.round(el.clientWidth || 0));
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Editing the project pauses playback; the next play re-bounces the mix.
  useEffect(() => {
    const engine = engineRef.current;
    if (engine && engine.isPlaying()) {
      const at = engine.pause();
      playheadRef.current = at;
      setPlayhead(at);
    }
    playingRef.current = false;
    setPlaying(false);
  }, [project]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine && engine.pcm) engine.setParams(params, effectsOn);
  }, [params, effectsOn]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const head = playheadRef.current * pxPerSec;
    if (head < el.scrollLeft || head > el.scrollLeft + el.clientWidth - 12) {
      el.scrollLeft = Math.max(0, head - el.clientWidth * 0.2);
    }
  }, [pxPerSec]);

  const getEngine = useCallback(() => {
    if (!engineRef.current) engineRef.current = new StudioEngine();
    return engineRef.current;
  }, []);

  const loadAssetPcm = useCallback(async (assetId) => {
    if (assetPcmRef.current.has(assetId)) return assetPcmRef.current.get(assetId);
    if (!assetLoadingRef.current.has(assetId)) {
      const promise = (async () => {
        const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(assetId)}/audio`, { cache: 'no-store' });
        if (!res.ok) {
          let data = null;
          try { data = await res.json(); } catch { data = null; }
          throw new Error((data && data.error) || `HTTP ${res.status}`);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const pcm = await decodeAudioBytes(bytes);
        assetPcmRef.current.set(assetId, pcm);
        return pcm;
      })();
      assetLoadingRef.current.set(assetId, promise);
      promise.finally(() => { assetLoadingRef.current.delete(assetId); }).catch(() => {});
    }
    return assetLoadingRef.current.get(assetId);
  }, []);

  const ensureProjectPcms = useCallback(async (proj) => {
    const ids = [...new Set(proj.clips.map((clip) => clip.assetId))];
    const entries = await Promise.all(ids.map(async (id) => [id, await loadAssetPcm(id)]));
    return new Map(entries);
  }, [loadAssetPcm]);

  const pausePlayback = useCallback(() => {
    const engine = engineRef.current;
    if (engine && engine.isPlaying()) {
      const at = engine.pause();
      playheadRef.current = at;
      setPlayhead(at);
    }
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const stopPlayback = useCallback(() => {
    try { engineRef.current?.stop(); } catch { /* ignore */ }
    playingRef.current = false;
    setPlaying(false);
    playheadRef.current = 0;
    setPlayhead(0);
  }, []);

  const startPlayback = useCallback(async () => {
    const current = projectRef.current;
    if (!current.clips.length) {
      setNotice({ kind: 'info', text: text('multitrack.emptyPlay') });
      return;
    }
    setBusy('play');
    setNotice(null);
    try {
      const pcms = await ensureProjectPcms(current);
      const first = pcms.values().next().value;
      const sampleRate = first && first.sampleRate ? first.sampleRate : current.sampleRate;
      const total = projectDurationSec(current);
      let from = playheadRef.current;
      if (!(from >= 0) || from >= total - 0.02) from = 0;
      const mix = mixProjectToPcm(current, pcms, { sampleRate, fromSec: 0, toSec: total, forExport: false });
      const engine = getEngine();
      await engine.ensureContext();
      engine.setParams(paramsRef.current, effectsRef.current);
      engine.setPcm(mix);
      const ok = await engine.play(from, total, {
        onStarted: () => { if (!mountedRef.current) return; playingRef.current = true; setPlaying(true); },
        onTime: (seconds) => { if (!mountedRef.current) return; playheadRef.current = seconds; setPlayhead(seconds); },
        onEnded: (seconds) => {
          if (!mountedRef.current) return;
          playingRef.current = false;
          setPlaying(false);
          const at = seconds >= total - 0.02 ? 0 : seconds;
          playheadRef.current = at;
          setPlayhead(at);
        },
      });
      if (!ok) { playingRef.current = false; setPlaying(false); }
    } catch (err) {
      setNotice({ kind: 'error', text: text('multitrack.playFailed', { message: errorMessage(err, text) }) });
      playingRef.current = false;
      setPlaying(false);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [ensureProjectPcms, getEngine, text]);

  const togglePlay = useCallback(async () => {
    if (playingRef.current) { pausePlayback(); return; }
    await startPlayback();
  }, [pausePlayback, startPlayback]);

  const exportMix = useCallback(async (saveToDisk) => {
    const current = projectRef.current;
    if (!current.clips.length) {
      setNotice({ kind: 'info', text: text('multitrack.exportEmpty') });
      return;
    }
    if (playingRef.current) pausePlayback();
    setBusy('export');
    setNotice(null);
    try {
      const pcms = await ensureProjectPcms(current);
      const first = pcms.values().next().value;
      const sampleRate = first && first.sampleRate ? first.sampleRate : current.sampleRate;
      const total = projectDurationSec(current);
      const mix = mixProjectToPcm(current, pcms, { sampleRate, fromSec: 0, toSec: total, forExport: true });
      let processed = await renderProcessedPcm(mix, paramsRef.current, effectsRef.current);
      processed = alignExportLoudness(processed, Number(lufsRef.current) || DEFAULT_LUFS_TARGET);
      const wav = encodeWav(processed, 24);
      const name = (current.name || '').trim() || text('multitrack.mixName');
      if (saveToDisk) {
        setBusy('save');
        const res = await fetch(`${API_BASE}/save?name=${encodeURIComponent(name)}`, {
          method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav,
        });
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
        setNotice({ kind: 'success', text: text('multitrack.exportSaved', { path: data.path }) });
      } else {
        const blob = new Blob([wav], { type: 'audio/wav' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${name}.wav`;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
        setNotice({ kind: 'success', text: text('multitrack.exportDownloaded') });
      }
    } catch (err) {
      setNotice({ kind: 'error', text: text('multitrack.exportFailed', { message: errorMessage(err, text) }) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [ensureProjectPcms, pausePlayback, text]);

  const seekTo = useCallback((seconds) => {
    if (playingRef.current) pausePlayback();
    const value = clamp(Number(seconds) || 0, 0, projectDurationSec(projectRef.current));
    playheadRef.current = value;
    setPlayhead(value);
  }, [pausePlayback]);

  const seekFromPointer = useCallback((event) => {
    if (event.target && event.target.closest && event.target.closest('.mt-clip')) return;
    const content = contentRef.current;
    if (!content) return;
    const rect = content.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    seekTo(pxPerSecRef.current > 0 ? x / pxPerSecRef.current : 0);
  }, [seekTo]);

  const addEmptyTrack = useCallback(() => {
    const current = projectRef.current;
    const track = createTrack({ name: text('multitrack.newTrackName', { index: current.tracks.length + 1 }) });
    let next = addTrack(current, track);
    next = setActiveTrack(next, track.id);
    projectRef.current = next;
    setProject(next);
  }, [text]);

  const removeTrackById = useCallback((trackId) => {
    const next = removeTrack(projectRef.current, trackId);
    projectRef.current = next;
    setProject(next);
  }, []);

  const updateTrackField = useCallback((trackId, patch) => {
    try {
      const next = updateTrack(projectRef.current, trackId, patch);
      projectRef.current = next;
      setProject(next);
    } catch (err) {
      setNotice({ kind: 'error', text: String((err && err.message) || err) });
    }
  }, []);

  const updateClipField = useCallback((clipId, patch) => {
    try {
      const next = updateClip(projectRef.current, clipId, patch);
      projectRef.current = next;
      setProject(next);
    } catch (err) {
      setNotice({ kind: 'error', text: String((err && err.message) || err) });
    }
  }, []);

  const deleteSelectedClip = useCallback(() => {
    if (!selectedClipId) return;
    const next = removeClip(projectRef.current, selectedClipId);
    projectRef.current = next;
    setProject(next);
    setSelectedClipId(null);
  }, [selectedClipId]);

  const splitAtPlayhead = useCallback(() => {
    if (!selectedClipId) return;
    const beforeIds = new Set(projectRef.current.clips.map((clip) => clip.id));
    const next = splitClip(projectRef.current, selectedClipId, playheadRef.current);
    if (next === projectRef.current) {
      setNotice({ kind: 'info', text: text('multitrack.splitOutside') });
      return;
    }
    const right = next.clips.find((clip) => !beforeIds.has(clip.id));
    projectRef.current = next;
    setProject(next);
    if (right) setSelectedClipId(right.id);
  }, [selectedClipId, text]);

  const onClipPointerDown = useCallback((event, clip) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelectedClipId(clip.id);
    if (projectRef.current.activeTrackId !== clip.trackId) {
      const next = setActiveTrack(projectRef.current, clip.trackId);
      projectRef.current = next;
      setProject(next);
    }
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* optional */ }
    dragRef.current = { clipId: clip.id, pointerId: event.pointerId, startX: event.clientX, startSec: clip.startSec, moved: false };
  }, []);

  const onClipPointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 3) drag.moved = true;
    if (!drag.moved) return;
    const px = pxPerSecRef.current || 1;
    const startSec = Math.max(0, Math.round((drag.startSec + dx / px) / 0.05) * 0.05);
    const current = findClip(projectRef.current, drag.clipId);
    if (!current || Math.abs(current.startSec - startSec) < 1e-6) return;
    const next = updateClip(projectRef.current, drag.clipId, { startSec });
    projectRef.current = next;
    setProject(next);
  }, []);

  const onClipPointerUp = useCallback((event) => {
    const drag = dragRef.current;
    if (drag && drag.pointerId === event.pointerId) dragRef.current = null;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* optional */ }
  }, []);

  const mergeAsset = useCallback((asset) => {
    if (!asset || !asset.id) return;
    setAssets((prev) => (prev.some((item) => item.id === asset.id) ? prev.map((item) => (item.id === asset.id ? { ...item, ...asset } : item)) : [asset, ...prev]));
    setAssetMeta((prev) => ({ ...prev, [asset.id]: { ...(prev[asset.id] || {}), ...asset } }));
  }, []);

  const refreshAssets = useCallback(async () => {
    try {
      const { items } = await fetchAllAssets({ deleted: false });
      setAssets(items);
      const map = {};
      for (const item of items) map[item.id] = item;
      setAssetMeta((prev) => ({ ...map, ...prev }));
    } catch { /* best effort */ }
  }, []);

  const placeAsset = useCallback((asset, trackId, startSec) => {
    if (!asset) return;
    let next = projectRef.current;
    let targetId = trackId && findTrack(next, trackId) ? trackId : null;
    if (!targetId) {
      const track = createTrack({ name: asset.name || text('multitrack.newTrackName', { index: next.tracks.length + 1 }), role: asset.role || null });
      next = addTrack(next, track);
      targetId = track.id;
    }
    const clip = createClip({
      assetId: asset.id, startSec: Math.max(0, Number(startSec) || 0), inSec: 0,
      durationSec: asset.durationSec || 0.01, channel: 'source', name: asset.name || text('multitrack.assetFallback'),
    });
    next = addClip(next, clip, { trackId: targetId });
    next = setActiveTrack(next, targetId);
    projectRef.current = next;
    setProject(next);
    setSelectedClipId(clip.id);
    setSelectedAssetId(asset.id);
  }, [text]);

  const dropTimeFromEvent = useCallback((event) => {
    const content = contentRef.current;
    const px = pxPerSecRef.current || 1;
    if (!content) return playheadRef.current;
    const rect = content.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    return Math.max(0, x / px);
  }, []);

  const hasAssetDrag = (event) => {
    try { return Array.from(event.dataTransfer?.types || []).includes('application/x-rs-asset'); } catch { return false; }
  };

  const onLaneDragOver = useCallback((event, trackId) => {
    if (!hasAssetDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropHint({ trackId, time: dropTimeFromEvent(event) });
  }, [dropTimeFromEvent]);

  const onLaneDrop = useCallback((event, trackId) => {
    if (!hasAssetDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const assetId = event.dataTransfer.getData('application/x-rs-asset');
    const asset = assetMetaRef.current[assetId] || assets.find((item) => item.id === assetId);
    setDropHint(null);
    if (asset) placeAsset(asset, trackId, dropTimeFromEvent(event));
  }, [assets, dropTimeFromEvent, placeAsset]);

  const onEditorsDragOver = useCallback((event) => {
    if (!hasAssetDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const onEditorDropNew = useCallback((event) => {
    if (!hasAssetDrag(event)) return;
    event.preventDefault();
    const assetId = event.dataTransfer.getData('application/x-rs-asset');
    const asset = assetMetaRef.current[assetId] || assets.find((item) => item.id === assetId);
    setDropHint(null);
    if (asset) placeAsset(asset, null, dropTimeFromEvent(event));
  }, [assets, dropTimeFromEvent, placeAsset]);

  const handleMediaImported = useCallback((asset) => { mergeAsset(asset); }, [mergeAsset]);

  const addAssetToTimeline = useCallback((asset) => {
    if (!asset) return;
    placeAsset(asset, null, playheadRef.current);
    setNotice({
      kind: 'success',
      text: text('multitrack.addedToTimeline', { name: asset.name || text('multitrack.assetFallback') }),
    });
  }, [placeAsset, text]);

  const handleRecordedFile = useCallback(async (file) => {
    try {
      const result = await uploadLibraryFile(file);
      let asset = result.asset;
      if (asset && !asset.role) {
        try { asset = await patchAsset(asset.id, { role: 'voice' }); } catch { /* optional */ }
      }
      mergeAsset(asset);
      placeAsset(asset, null, playheadRef.current);
      setNotice({ kind: 'success', text: text('multitrack.recorded', { name: asset.name }) });
    } catch (err) {
      setNotice({ kind: 'error', text: text('library.importFailed', { detail: errorMessage(err, text) }) });
    }
  }, [mergeAsset, placeAsset, text]);

  const handleImportPlan = useCallback(async (plan) => {
    let next = projectRef.current;
    let lastClipId = null;
    let lastTrackId = null;
    let addedTracks = 0;
    const assets = plan.assets || [];
    setAssetMeta((prev) => {
      const merged = { ...prev };
      for (const asset of assets) merged[asset.id] = asset;
      return merged;
    });
    setAssets((prev) => {
      const map = new Map(prev.map((item) => [item.id, item]));
      for (const asset of assets) map.set(asset.id, asset);
      return [...map.values()];
    });
    const targetTrack = plan.dest === 'existing' ? findTrack(next, plan.targetTrackId) : null;
    if (targetTrack) {
      for (const asset of assets) {
        const clip = createClip({
          assetId: asset.id, startSec: plan.startSec || 0, inSec: 0,
          durationSec: asset.durationSec || 0.01, channel: 'source', name: asset.name || text('multitrack.assetFallback'),
        });
        next = addClip(next, clip, { trackId: targetTrack.id });
        lastClipId = clip.id;
        lastTrackId = targetTrack.id;
      }
    } else {
      for (const asset of assets) {
        const channelCount = plan.splitChannels && asset.channels > 1 ? asset.channels : 1;
        for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
          const suffix = channelCount > 1
            ? ` · ${channelCount === 2 ? (channelIndex === 0 ? 'L' : 'R') : String(channelIndex + 1)}`
            : '';
          const assetLabel = asset.name || text('multitrack.assetFallback');
          const track = createTrack({ name: `${assetLabel}${suffix}`, role: asset.role || null });
          next = addTrack(next, track);
          addedTracks += 1;
          const clip = createClip({
            assetId: asset.id, startSec: plan.startSec || 0, inSec: 0,
            durationSec: asset.durationSec || 0.01,
            channel: channelCount > 1 ? channelIndex : 'source',
            name: `${assetLabel}${suffix}`,
          });
          next = addClip(next, clip, { trackId: track.id });
          lastClipId = clip.id;
          lastTrackId = track.id;
        }
      }
    }
    if (lastTrackId) next = setActiveTrack(next, lastTrackId);
    if ((!next.name || next.name === defaultProjectName) && assets[0] && assets[0].name) next = { ...next, name: assets[0].name };
    projectRef.current = next;
    setProject(next);
    setSelectedClipId(lastClipId);
    setAssetRevision((value) => value + 1);
    setNotice({ kind: 'success', text: text('multitrack.imported', { count: assets.length, tracks: addedTracks }) });
  }, [defaultProjectName, text]);

  const scrollToTime = useCallback((seconds) => {
    const el = scrollRef.current;
    if (!el || !(pxPerSecRef.current > 0)) return;
    const x = seconds * pxPerSecRef.current;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 16) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.2);
    }
  }, []);

  const handleSelectClip = useCallback((clipId) => {
    setSelectedClipId(clipId);
    if (clipId) {
      const clip = findClip(projectRef.current, clipId);
      if (clip) scrollToTime(clip.startSec);
    }
  }, [scrollToTime]);

  const rulerTicks = useMemo(() => {
    if (!(pxPerSec > 0)) return [];
    const step = chooseTickStep(pxPerSec, { minMajorPx: 80 });
    const visibleStart = Math.max(0, scrollLeft / pxPerSec);
    const visibleEnd = Math.min(span, (scrollLeft + measuredWidth) / pxPerSec);
    const first = Math.ceil((visibleStart - 1e-9) / step) * step;
    const ticks = [];
    for (let time = first, guard = 0; time <= visibleEnd + 1e-9 && guard < 400; time += step, guard++) {
      ticks.push({ time, left: time * pxPerSec, label: formatTickLabel(time, step) });
    }
    return ticks;
  }, [pxPerSec, scrollLeft, measuredWidth, span]);

  const assetPeaks = (assetId) => assetMeta[assetId]?.analysis?.thumbPeaks || null;
  const assetName = (clip) => clip.name || assetMeta[clip.assetId]?.name || text('multitrack.assetFallback');
  const clipsForTrack = (trackId) => project.clips.filter((clip) => clip.trackId === trackId).sort((a, b) => a.startSec - b.startSec);
  const totalDuration = duration;
  const zoomReadout = formatZoomFactor(zoom);
  const selectedTrack = selectedClip ? findTrack(project, selectedClip.trackId) : activeTrack;
  const selectedTrackIsActive = selectedClip ? selectedClip.trackId === activeTrack?.id : false;
  void assetRevision;

  return (
    <div className="mt">
      <div className="mt-toolbar">
        <div className="mt-tools">
          <button type="button" className="rs-btn rs-btn-primary" onClick={() => setImportOpen(true)}>＋ {text('multitrack.importButton')}</button>
          <button type="button" className="rs-btn" onClick={addEmptyTrack}>＋ {text('multitrack.addTrack')}</button>
          <span className="mt-toolbar-hint">{text('multitrack.toolbarHint')}</span>
        </div>
        <div className="mt-tools">
          <button type="button" className="rs-tl-icon-btn" aria-label={text('multitrack.zoomOut')} title={text('multitrack.zoomOut')} disabled={!(duration > 0) || zoom <= 1} onClick={() => setZoomFactor((z) => clamp(z / 1.6, 1, maxZoomFactor))}>−</button>
          <span className="mt-zoom-readout" title={text('multitrack.zoomReadout', { zoom: zoomReadout })}>{zoomReadout}</span>
          <button type="button" className="rs-tl-icon-btn" aria-label={text('multitrack.zoomIn')} title={text('multitrack.zoomIn')} disabled={!(duration > 0) || zoom >= maxZoomFactor - 1e-6} onClick={() => setZoomFactor((z) => clamp(z * 1.6, 1, maxZoomFactor))}>+</button>
          <button type="button" className="rs-tl-btn" disabled={!(duration > 0)} onClick={() => { setZoomFactor(1); const el = scrollRef.current; if (el) el.scrollLeft = 0; }}>{text('multitrack.fitAll')}</button>
          <button type="button" className={`rs-tl-toggle${inspectorOpen ? ' is-on' : ''}`} aria-pressed={inspectorOpen} onClick={() => setInspectorOpen((value) => !value)}>{text('multitrack.inspectorToggle')}</button>
        </div>
      </div>

      {notice ? (
        <div className={`rs-notice rs-notice-${notice.kind || 'info'}`} role="status" onClick={() => setNotice(null)}>{notice.text}</div>
      ) : null}

      <div className={`mt-workbench${inspectorOpen ? '' : ' is-inspector-hidden'}`}>
        <MediaPanel
          t={text}
          assets={assets}
          selectedAssetId={selectedAssetId}
          onSelect={setSelectedAssetId}
          onImported={handleMediaImported}
          onChanged={refreshAssets}
          onAddToTimeline={addAssetToTimeline}
        />
        <div className="mt-editor" onDragOver={onEditorsDragOver} onDrop={onEditorDropNew}>
          {project.tracks.length === 0 ? (
            <div className="mt-empty">
              <div className="mt-empty-wave" aria-hidden="true"><WaveThumb peaks={null} /></div>
              <h3>{text('multitrack.emptyTitle')}</h3>
              <p>{text('multitrack.emptyHint')}</p>
              <button type="button" className="rs-btn rs-btn-primary" onClick={() => setImportOpen(true)}>＋ {text('multitrack.importButton')}</button>
            </div>
          ) : (
            <div className="mt-grid">
              <div className="mt-headers">
                <div className="mt-ruler-spacer" aria-hidden="true">{text('multitrack.trackHeaderLabel')}</div>
                {project.tracks.map((track) => (
                  <div
                    key={track.id}
                    className={`mt-track-head${activeTrack && activeTrack.id === track.id ? ' is-active' : ''}`}
                    data-role={track.role || 'none'}
                    onClick={() => { const next = setActiveTrack(projectRef.current, track.id); projectRef.current = next; setProject(next); }}
                  >
                    <div className="mt-track-head-top">
                      <span className="rs-lib-role-dot" aria-hidden="true" />
                      <input
                        className="mt-track-name"
                        value={track.name}
                        onChange={(event) => updateTrackField(track.id, { name: event.target.value })}
                        aria-label={text('multitrack.trackNameAria')}
                        title={text('multitrack.trackNameAria')}
                      />
                      <button
                        type="button"
                        className="mt-icon-btn rs-lib-danger-btn"
                        aria-label={text('multitrack.removeTrack', { name: track.name })}
                        title={text('multitrack.removeTrack', { name: track.name })}
                        onClick={(event) => { event.stopPropagation(); removeTrackById(track.id); }}
                      >×</button>
                    </div>
                    <div className="mt-track-head-controls">
                      <button type="button" className={`mt-icon-btn${track.mute ? ' is-on' : ''}`} aria-pressed={!!track.mute} title={text('multitrack.mute')} aria-label={`${text('multitrack.mute')} ${track.name}`} onClick={(event) => { event.stopPropagation(); updateTrackField(track.id, { mute: !track.mute }); }}>M</button>
                      <button type="button" className={`mt-icon-btn${track.solo ? ' is-on' : ''}`} aria-pressed={!!track.solo} title={text('multitrack.solo')} aria-label={`${text('multitrack.solo')} ${track.name}`} onClick={(event) => { event.stopPropagation(); updateTrackField(track.id, { solo: !track.solo }); }}>S</button>
                      <input
                        className="mt-track-gain"
                        type="number"
                        step="0.5"
                        min="-60"
                        max="12"
                        value={track.gainDb}
                        aria-label={text('multitrack.gainAria')}
                        title={text('multitrack.gainAria')}
                        onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) updateTrackField(track.id, { gainDb: value }); }}
                        onClick={(event) => event.stopPropagation()}
                      />
                      <span className="mt-track-unit">dB</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-scroll" ref={scrollRef} onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)}>
                <div className="mt-content" ref={contentRef} style={{ width: `${contentWidth}px` }}>
                  <div className="mt-ruler" onPointerDown={seekFromPointer}>
                    {rulerTicks.map((tick) => (
                      <div key={tick.time.toFixed(6)} className="mt-tick" style={{ left: `${tick.left}px` }}>
                        <span>{tick.label}</span>
                      </div>
                    ))}
                  </div>
                  {project.tracks.map((track) => (
                    <div
                      key={track.id}
                      className={`mt-lane${activeTrack && activeTrack.id === track.id ? ' is-active' : ''}${dropHint && dropHint.trackId === track.id ? ' is-drop-target' : ''}`}
                      data-track-id={track.id}
                      data-role={track.role || 'none'}
                      onDragOver={(event) => onLaneDragOver(event, track.id)}
                      onDrop={(event) => onLaneDrop(event, track.id)}
                      onPointerDown={(event) => {
                        seekFromPointer(event);
                        if (!activeTrack || activeTrack.id !== track.id) {
                          const next = setActiveTrack(projectRef.current, track.id);
                          projectRef.current = next;
                          setProject(next);
                        }
                      }}
                    >
                      {dropHint && dropHint.trackId === track.id ? <div className="mt-drop-marker" style={{ left: `${dropHint.time * pxPerSec}px` }} aria-hidden="true"><span>{fmtTime(dropHint.time)}</span></div> : null}
                      {clipsForTrack(track.id).length === 0 ? <div className="mt-lane-empty">{text('multitrack.laneEmpty')}</div> : null}
                      {clipsForTrack(track.id).map((clip) => (
                        <div
                          key={clip.id}
                          className={`mt-clip${selectedClipId === clip.id ? ' is-selected' : ''}${playing ? ' is-playing' : ''}`}
                          style={{ left: `${clip.startSec * pxPerSec}px`, width: `${Math.max(8, clip.durationSec * pxPerSec)}px` }}
                          onPointerDown={(event) => onClipPointerDown(event, clip)}
                          onPointerMove={onClipPointerMove}
                          onPointerUp={onClipPointerUp}
                          onPointerCancel={onClipPointerUp}
                          onDoubleClick={(event) => { event.stopPropagation(); handleSelectClip(clip.id); }}
                          title={`${assetName(clip)} · ${fmtTime(clip.startSec)} – ${fmtTime(clip.startSec + clip.durationSec)}`}
                        >
                          <div className="mt-clip-wave"><WaveThumb peaks={assetPeaks(clip.assetId)} /></div>
                          <span className="mt-clip-name">{assetName(clip)}</span>
                          <span className="mt-clip-duration">{fmtTime(clip.durationSec)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                  {duration > 0 ? <div className="mt-playhead" style={{ left: `${playhead * pxPerSec}px` }} aria-hidden="true" /> : null}
                </div>
              </div>
            </div>
          )}
        </div>

        {inspectorOpen ? (
          <aside className="mt-inspector" aria-label={text('multitrack.inspectorAria')}>
            <div className="st-inspector-tabs" role="tablist" aria-label={text('multitrack.inspectorAria')}>
              <button type="button" role="tab" aria-selected={rightTab === 'inspector'} className={`st-inspector-tab${rightTab === 'inspector' ? ' is-active' : ''}`} onClick={() => setRightTab('inspector')}>{text('multitrack.tabInspector')}</button>
              <button type="button" role="tab" aria-selected={rightTab === 'record'} className={`st-inspector-tab${rightTab === 'record' ? ' is-active' : ''}`} onClick={() => setRightTab('record')}>{text('multitrack.tabRecord')}</button>
            </div>
            {rightTab === 'inspector' ? (
            <>
            {selectedAssetId && assets.find((asset) => asset.id === selectedAssetId) ? (() => {
              const asset = assets.find((item) => item.id === selectedAssetId);
              return (
                <section className="mt-inspector-section">
                  <div className="mt-inspector-title">{text('multitrack.assetTitle')}</div>
                  <div className="mt-inspector-sub" title={asset.name}>{asset.name}</div>
                  <div className="rs-lib-inspector-grid">
                    <span>{text('library.meta.duration')}</span><strong>{asset.durationSec != null ? fmtTime(asset.durationSec) : '—'}</strong>
                    <span>{text('library.field.role')}</span><strong>{text(`library.role.${asset.role || 'none'}`)}</strong>
                    <span>{text('library.meta.channels')}</span><strong>{asset.channels || '—'}</strong>
                  </div>
                  <p className="rs-hint">{text('multitrack.assetDragHint')}</p>
                </section>
              );
            })() : null}
            {selectedClip ? (
              <section className="mt-inspector-section">
                <div className="mt-inspector-title">{text('multitrack.clipTitle')}</div>
                <div className="mt-inspector-sub" title={assetName(selectedClip)}>{assetName(selectedClip)}</div>
                <label className="mt-field"><span>{text('multitrack.clipStart')}</span><input className="rs-input" type="number" min="0" step="0.01" value={selectedClip.startSec} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v) && v >= 0) updateClipField(selectedClip.id, { startSec: v }); }} /></label>
                <label className="mt-field"><span>{text('multitrack.clipDuration')}</span><input className="rs-input" type="number" min="0.01" step="0.01" value={selectedClip.durationSec} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v) && v > 0) updateClipField(selectedClip.id, { durationSec: v }); }} /></label>
                <label className="mt-field"><span>{text('multitrack.clipIn')}</span><input className="rs-input" type="number" min="0" step="0.01" value={selectedClip.inSec} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v) && v >= 0) updateClipField(selectedClip.id, { inSec: v }); }} /></label>
                <label className="mt-field"><span>{text('multitrack.clipGain')}</span><input className="rs-input" type="number" step="0.5" min="-60" max="12" value={selectedClip.gainDb} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) updateClipField(selectedClip.id, { gainDb: v }); }} /></label>
                <label className="mt-field"><span>{text('multitrack.clipTrack')}</span>
                  <select className="rs-select" value={selectedClip.trackId} onChange={(event) => updateClipField(selectedClip.id, { trackId: event.target.value })} aria-label={text('multitrack.clipTrack')}>
                    {project.tracks.map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
                  </select>
                </label>
                <div className="mt-inspector-actions">
                  <button type="button" className="rs-btn rs-btn-small" onClick={splitAtPlayhead}>{text('multitrack.splitAtPlayhead')}</button>
                  <button type="button" className="rs-btn rs-btn-small rs-lib-danger-btn" onClick={deleteSelectedClip}>{text('multitrack.deleteClip')}</button>
                </div>
              </section>
            ) : null}

            {selectedTrack ? (
              <section className="mt-inspector-section">
                <div className="mt-inspector-title">{text('multitrack.trackTitle')}</div>
                <label className="mt-field"><span>{text('multitrack.trackName')}</span><input className="rs-input" type="text" value={selectedTrack.name} onChange={(event) => updateTrackField(selectedTrack.id, { name: event.target.value })} /></label>
                <label className="mt-field"><span>{text('multitrack.role')}</span>
                  <select className="rs-select" value={selectedTrack.role || ''} onChange={(event) => updateTrackField(selectedTrack.id, { role: event.target.value || null })}>
                    <option value="">{text('library.role.none')}</option>
                    {ROLES.map((role) => <option key={role} value={role}>{text(`library.role.${role}`)}</option>)}
                  </select>
                </label>
                <label className="mt-field"><span>{text('multitrack.gain')}</span><input className="rs-input" type="number" step="0.5" min="-60" max="12" value={selectedTrack.gainDb} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) updateTrackField(selectedTrack.id, { gainDb: v }); }} /></label>
                <label className="mt-field"><span>{text('multitrack.pan')}</span><input className="rs-input" type="number" step="0.1" min="-1" max="1" value={selectedTrack.pan} onChange={(event) => { const v = Number(event.target.value); if (Number.isFinite(v)) updateTrackField(selectedTrack.id, { pan: v }); }} /></label>
                <label className="mt-check"><input type="checkbox" checked={selectedTrack.exportEnabled !== false} onChange={(event) => updateTrackField(selectedTrack.id, { exportEnabled: event.target.checked })} /><span>{text('multitrack.exportEnabled')}</span></label>
                <div className="mt-inspector-actions">
                  <button type="button" className={`rs-btn rs-btn-small${selectedTrack.mute ? ' is-on' : ''}`} aria-pressed={!!selectedTrack.mute} onClick={() => updateTrackField(selectedTrack.id, { mute: !selectedTrack.mute })}>M {text('multitrack.mute')}</button>
                  <button type="button" className={`rs-btn rs-btn-small${selectedTrack.solo ? ' is-on' : ''}`} aria-pressed={!!selectedTrack.solo} onClick={() => updateTrackField(selectedTrack.id, { solo: !selectedTrack.solo })}>S {text('multitrack.solo')}</button>
                </div>
                <p className="rs-hint">{text('multitrack.effectsHint')}</p>
              </section>
            ) : null}
            {!selectedClip && !selectedTrack ? <div className="mt-inspector-empty">{text('multitrack.inspectorEmpty')}</div> : null}
            {selectedClip && selectedTrack && selectedClip.trackId !== activeTrack?.id ? <p className="rs-hint">{text('multitrack.clipOnOtherTrack', { track: selectedTrack.name })}</p> : null}
            {selectedTrackIsActive && selectedClip ? <p className="rs-hint">{text('multitrack.clipHint')}</p> : null}
            </>
            ) : (
              <>
                <RecorderPanel t={text} disabled={busy === 'export' || busy === 'save'} onRecordedFile={handleRecordedFile} />
                <section className="st-record-settings" aria-label={text('multitrack.recordSettings')}>
                  <div className="st-record-settings-title">{text('multitrack.recordSettings')}</div>
                  <p className="rs-hint">{text('multitrack.recordSettingsHint')}</p>
                  <TuningPanel
                    t={text}
                    params={params}
                    effectsOn={effectsOn}
                    presetId={presetId}
                    lufsTarget={lufsTarget}
                    disabled={busy === 'export' || busy === 'save'}
                    onParamChange={onParamChange}
                    onPresetChange={onPresetChange}
                    onToggleEffects={onToggleEffects}
                    onLufsChange={onLufsChange}
                    onResetEffects={onResetEffects}
                    playing={playing}
                    playDisabled={busy !== null || project.clips.length === 0}
                    onTogglePlay={togglePlay}
                  />
                </section>
              </>
            )}
          </aside>
        ) : null}
      </div>

      <div className="mt-transport" role="group" aria-label={text('multitrack.transportAria')}>
        <div className="mt-transport-left">
          <button type="button" className="rs-btn rs-btn-primary" disabled={busy === 'export' || busy === 'save' || project.clips.length === 0} onClick={togglePlay}>{playing ? text('pause') : text('play')}</button>
          <button type="button" className="rs-btn" disabled={playing || project.clips.length === 0} onClick={stopPlayback}>{text('stop')}</button>
          <span className="mt-time" aria-live="off"><strong>{fmtTime(playhead)}</strong> / {fmtTime(totalDuration)}</span>
        </div>
        <div className="mt-transport-right">
          <button type="button" className="rs-btn" disabled={project.clips.length === 0 || busy === 'export' || busy === 'save'} onClick={() => exportMix(false)}>{busy === 'export' ? text('multitrack.exporting') : text('multitrack.exportDownload')}</button>
          <button type="button" className="rs-btn rs-btn-primary" disabled={project.clips.length === 0 || busy === 'export' || busy === 'save'} onClick={() => exportMix(true)}>{busy === 'save' ? text('multitrack.saving') : text('multitrack.exportSave')}</button>
        </div>
      </div>

      {importOpen ? (
        <ImportSheet
          t={text}
          existingTracks={project.tracks.map((track) => ({ id: track.id, name: track.name }))}
          playheadSec={playhead}
          onClose={() => setImportOpen(false)}
          onImport={handleImportPlan}
        />
      ) : null}
    </div>
  );
}
