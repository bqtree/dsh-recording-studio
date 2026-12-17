import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import CSS from './style.css';
import { DICTS } from './i18n.js';
import {
  applyFadePcm,
  deleteRangePcm,
  normalizePcm,
  pcmBytes,
  pcmDuration,
  pcmPeakDb,
  silenceRangePcm,
  slicePcm,
} from '../shared/pcm.js';
import { encodeWav, encodeWav16 } from '../shared/wav.js';
import {
  PRESET_ORDER,
  paramsForPreset,
} from '../shared/effects.js';
import {
  alignExportLoudness,
  DEFAULT_LUFS_TARGET,
  LUFS_TARGETS,
  normalizeLoudnessPcm,
} from '../shared/loudness.js';
import { MAX_IMPORT_BYTES, MAX_RECORD_SECONDS } from '../shared/limits.js';
import { StudioEngine, createPcmCapture, renderProcessedPcm } from './engine.js';
import { defaultProjectName, fmtBytes, fmtClock, fmtDate, fmtTime } from './format.js';
import { stackBytes, trimStack } from './history.js';

const API_BASE = '/recording-studio/api';

/* ------------------------------------------------------------------ *
 * Locale plumbing (the Client locale service can arrive after apply)
 * ------------------------------------------------------------------ */
let ctxRef = null;
let localeRef = null;
let localeUnsubscribe = null;
const localeDisposers = [];
const runtimeListeners = new Set();

function notifyRuntime() {
  for (const listener of Array.from(runtimeListeners)) {
    try { listener(); } catch { /* one listener must not stop the rest */ }
  }
}

function ensureLocaleBound(ctx) {
  if (ctx) ctxRef = ctx;
  if (localeRef || !ctxRef) return;
  let service = null;
  try {
    service = typeof ctxRef.get === 'function' ? ctxRef.get('locale') : null;
  } catch { service = null; }
  if (!service) {
    try { service = ctxRef.locale; } catch { service = null; }
  }
  if (!service || typeof service.getLocale !== 'function') return;
  localeRef = service;
  if (typeof service.register === 'function') {
    try { localeDisposers.push(service.register('recording-studio', 'zh', DICTS.zh)); } catch { /* optional locale */ }
    try { localeDisposers.push(service.register('recording-studio', 'en', DICTS.en)); } catch { /* optional locale */ }
  }
  try {
    if (typeof service.subscribe === 'function') {
      localeUnsubscribe = service.subscribe(() => notifyRuntime());
    }
  } catch { localeUnsubscribe = null; }
}

function activeLocale() {
  try {
    ensureLocaleBound();
    if (localeRef) {
      const snap = localeRef.getLocale();
      const id = snap && (snap.active || snap.id || snap.locale);
      if (id) return String(id).toLowerCase();
    }
  } catch { /* fall through to the document language */ }
  const lang = (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang)
    || (typeof navigator !== 'undefined' && navigator.language) || 'zh';
  return String(lang).toLowerCase();
}

function tr(key, params) {
  const lang = activeLocale().startsWith('zh') ? 'zh' : 'en';
  let out = (DICTS[lang] && DICTS[lang][key] != null) ? DICTS[lang][key] : (DICTS.zh[key] != null ? DICTS.zh[key] : key);
  if (params) {
    out = String(out).replace(/\{(\w+)\}/g, (match, name) => (params[name] != null ? String(params[name]) : match));
  }
  return out;
}

function useRuntimeRevision() {
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const listener = () => setRev((n) => n + 1);
    runtimeListeners.add(listener);
    return () => { runtimeListeners.delete(listener); };
  }, []);
  return rev;
}

function readWaveColors(el) {
  const read = (name) => {
    try {
      const target = el || document.documentElement;
      const value = getComputedStyle(target).getPropertyValue(name).trim();
      return value || '';
    } catch { return ''; }
  };
  return {
    wave: read('--dsw-alias-border-l2') || 'GrayText',
    progress: read('--dsw-alias-brand-primary') || 'Highlight',
    cursor: read('--dsw-alias-label-primary') || 'CanvasText',
  };
}

/* ------------------------------------------------------------------ *
 * Small presentational components
 * ------------------------------------------------------------------ */
function RangeControl({ label, value, display, min, max, step, onChange, disabled }) {
  return (
    <div className="rs-control-row">
      <label>{label}</label>
      <span className="rs-value">{display}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

function CheckRow({ label, checked, onChange, disabled }) {
  return (
    <label className="rs-check-row">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function NavIcon(props) {
  const size = props && props.size ? props.size : 16;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'currentColor' }} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="8.5" y="2.5" width="7" height="12" rx="3.5" />
        <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" />
        <path d="M12 18v3.5M8.5 21.5h7" />
        <path d="M3.5 7.5v3M20.5 7.5v3" />
      </svg>
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * Studio page
 * ------------------------------------------------------------------ */
function StudioPage() {
  const runtimeRev = useRuntimeRevision();
  const mountedRef = useRef(true);

  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState('');
  const [files, setFiles] = useState([]);

  const [pcm, setPcm] = useState(null);
  const pcmRef = useRef(null);
  const [selection, setSelection] = useState(null);
  const selectionRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [waveLoading, setWaveLoading] = useState(false);
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const [projectName, setProjectName] = useState(() => defaultProjectName(activeLocale()));

  const [params, setParams] = useState(() => paramsForPreset('asmr'));
  const paramsRef = useRef(params);
  const [effectsOn, setEffectsOn] = useState(true);
  const effectsRef = useRef(true);
  const [presetId, setPresetId] = useState('asmr');
  const [captureMode, setCaptureMode] = useState(null);
  const [exportBits, setExportBits] = useState(24);
  const [exportNormalize, setExportNormalize] = useState(true);
  const [lufsTarget, setLufsTarget] = useState(DEFAULT_LUFS_TARGET);
  const [draftInfo, setDraftInfo] = useState(null);

  const [fadeInMs, setFadeInMs] = useState(20);
  const [fadeOutMs, setFadeOutMs] = useState(80);
  const [historyInfo, setHistoryInfo] = useState({ undo: 0, redo: 0 });
  const [isDirty, setIsDirty] = useState(false);
  const undoRef = useRef([]);
  const redoRef = useRef([]);

  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState('');
  const [recording, setRecording] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [micPermission, setMicPermission] = useState('unknown');
  const [recSeconds, setRecSeconds] = useState(0);

  const containerRef = useRef(null);
  const hostRef = useRef(null);
  const overlayRef = useRef(null);
  const timeLabelRef = useRef(null);
  const meterRef = useRef(null);
  const wsRef = useRef(null);
  const engineRef = useRef(null);
  const recRef = useRef(null);
  const dragRef = useRef(null);
  const kbdAnchorRef = useRef(null);
  const fileInputRef = useRef(null);
  const lastPosRef = useRef(0);

  if (!engineRef.current) engineRef.current = new StudioEngine();

  const setClock = useCallback((seconds) => {
    if (timeLabelRef.current) timeLabelRef.current.textContent = fmtTime(seconds);
  }, []);

  const metrics = useMemo(() => {
    if (!pcm) return null;
    const peakDb = pcmPeakDb(pcm);
    return {
      duration: pcmDuration(pcm),
      peakDb,
      channels: pcm.channels.length,
      sampleRate: pcm.sampleRate,
    };
  }, [pcm]);

  useEffect(() => {
    paramsRef.current = params;
    engineRef.current?.setParams(params, effectsRef.current);
  }, [params]);

  useEffect(() => {
    effectsRef.current = effectsOn;
    engineRef.current?.setParams(paramsRef.current, effectsOn);
  }, [effectsOn]);

  /* ---------------------------- runtime data ---------------------------- */
  const refreshFiles = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/recordings`, { cache: 'no-store' });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
      if (mountedRef.current) setFiles(data.files || []);
      return data;
    } catch (error) {
      if (mountedRef.current) setHealthError(String((error && error.message) || error));
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (!alive) return;
        if (res.ok && data && data.ok) { setHealth(data); setHealthError(''); }
        else setHealthError((data && data.error) || `HTTP ${res.status}`);
      } catch (error) {
        if (alive) setHealthError(String((error && error.message) || error));
      }
    })();
    refreshFiles();
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/draft`, { cache: 'no-store' });
        const data = await res.json();
        if (alive && res.ok && data && data.ok && data.draft) setDraftInfo(data.draft);
      } catch { /* draft recovery is optional */ }
    })();
    return () => { alive = false; };
  }, [refreshFiles]);

  const refreshDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return;
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all.filter((device) => device.kind === 'audioinput');
      if (!mountedRef.current) return;
      setDevices(inputs);
      setDeviceId((prev) => (prev && inputs.some((d) => d.deviceId === prev) ? prev : (inputs[0] ? inputs[0].deviceId : '')));
    } catch { /* device labels may be hidden until permission is granted */ }
  }, []);

  useEffect(() => { refreshDevices(); }, [refreshDevices]);

  useEffect(() => {
    let alive = true;
    let permissionStatus = null;
    const sync = () => { if (alive && permissionStatus) setMicPermission(permissionStatus.state); };
    (async () => {
      try {
        if (!navigator.permissions || typeof navigator.permissions.query !== 'function') return;
        permissionStatus = await navigator.permissions.query({ name: 'microphone' });
        sync();
        permissionStatus.onchange = sync;
      } catch { /* the Permissions API may not know the microphone name */ }
    })();
    return () => {
      alive = false;
      if (permissionStatus) permissionStatus.onchange = null;
    };
  }, []);

  /* Auto-save the raw working audio as a recoverable draft (raw PCM only; the
   * effect chain is not stored in the draft). Debounced so rapid edits coalesce. */
  useEffect(() => {
    if (!pcm || !isDirty) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const name = (projectName || '').trim() || defaultProjectName(activeLocale());
        const bytes = encodeWav16(pcm);
        const res = await fetch(
          `${API_BASE}/draft?name=${encodeURIComponent(name)}&duration=${encodeURIComponent(pcmDuration(pcm).toFixed(2))}`,
          { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: bytes },
        );
        if (!res.ok && !cancelled) { /* draft recovery stays optional */ }
      } catch { /* a failed draft save must not interrupt the session */ }
    }, 1500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pcm, projectName, isDirty]);

  /* ------------------------------ waveform ------------------------------ */
  useEffect(() => {
    if (!hostRef.current) return undefined;
    const colors = readWaveColors(containerRef.current);
    const ws = WaveSurfer.create({
      container: hostRef.current,
      height: 150,
      waveColor: colors.wave,
      progressColor: colors.progress,
      cursorColor: colors.cursor,
      cursorWidth: 2,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      normalize: true,
      interact: false,
      backend: 'WebAudio',
      hideScrollbar: true,
      autoScroll: false,
    });
    wsRef.current = ws;
    ws.on('ready', () => {
      setWaveLoading(false);
      try { ws.setTime(0); } catch { /* ready may race with unmount */ }
    });
    ws.on('error', (error) => {
      if (!mountedRef.current) return;
      setWaveLoading(false);
      setNotice({ kind: 'error', text: `${tr('decodeFailed')} ${(error && error.message) || ''}`.trim() });
    });
    return () => {
      wsRef.current = null;
      try { ws.destroy(); } catch { /* already gone */ }
    };
  }, []);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    const colors = readWaveColors(containerRef.current);
    try {
      ws.setOptions({ waveColor: colors.wave, progressColor: colors.progress, cursorColor: colors.cursor });
    } catch { /* theme refresh is best effort */ }
  }, [runtimeRev]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !pcm) return undefined;
    let cancelled = false;
    setWaveLoading(true);
    let blob;
    try {
      blob = new Blob([encodeWav16(pcm)], { type: 'audio/wav' });
    } catch (error) {
      setWaveLoading(false);
      setNotice({ kind: 'error', text: `${tr('decodeFailed')} ${(error && error.message) || ''}`.trim() });
      return undefined;
    }
    (async () => {
      try {
        await ws.loadBlob(blob);
      } catch (error) {
        if (!cancelled && mountedRef.current && !/abort/i.test(String((error && error.name) || '') + String((error && error.message) || ''))) {
          setNotice({ kind: 'error', text: `${tr('decodeFailed')} ${(error && error.message) || ''}`.trim() });
        }
      } finally {
        if (!cancelled && mountedRef.current) setWaveLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [pcm]);

  /* ------------------------------ playback ------------------------------ */
  const startPlayback = useCallback(async (from, to) => {
    const engine = engineRef.current;
    const current = pcmRef.current;
    if (!engine || !current) return;
    try {
      await engine.ensureContext();
      engine.setParams(paramsRef.current, effectsRef.current);
      const ok = await engine.play(from, to, {
        onStarted: () => { if (mountedRef.current) setIsPlaying(true); },
        onTime: (seconds) => {
          try { wsRef.current?.setTime(seconds); } catch { /* WaveSurfer may be reloading */ }
          setClock(seconds);
        },
        onEnded: (seconds) => {
          if (!mountedRef.current) return;
          setIsPlaying(false);
          const duration = pcmRef.current ? pcmDuration(pcmRef.current) : seconds;
          lastPosRef.current = seconds >= duration - 0.02 ? 0 : seconds;
          setClock(seconds);
        },
      });
      if (!ok) setIsPlaying(false);
    } catch (error) {
      if (mountedRef.current) {
        setIsPlaying(false);
        setNotice({ kind: 'error', text: tr('playFailed', { message: String((error && error.message) || error) }) });
      }
    }
  }, [setClock]);

  const stopPlayback = useCallback(() => {
    engineRef.current?.stop();
    lastPosRef.current = 0;
    if (mountedRef.current) setIsPlaying(false);
    try { wsRef.current?.setTime(0); } catch { /* ignore */ }
    setClock(0);
  }, [setClock]);

  const togglePlay = useCallback(async () => {
    const engine = engineRef.current;
    const current = pcmRef.current;
    if (!engine || !current) return;
    if (engine.isPlaying()) {
      const at = engine.pause();
      setIsPlaying(false);
      lastPosRef.current = at;
      try { wsRef.current?.setTime(at); } catch { /* ignore */ }
      setClock(at);
      return;
    }
    const duration = pcmDuration(current);
    let from = lastPosRef.current;
    if (from >= duration - 0.05 || from < 0) from = 0;
    await startPlayback(from, duration);
  }, [setClock, startPlayback]);

  const playSelection = useCallback(async () => {
    const sel = selectionRef.current;
    if (!sel || sel.end - sel.start < 0.005) {
      setNotice({ kind: 'info', text: tr('selectionRequired') });
      return;
    }
    await startPlayback(sel.start, sel.end);
  }, [startPlayback]);

  /* ------------------------------- editing ------------------------------ */
  const pushHistory = useCallback((stack, entry) => {
    stack.push(entry);
    trimStack(stack);
  }, []);

  const applyPcm = useCallback((next, options = {}) => {
    const { recordHistory = true, clearRedo = true, clearHistory = false, dirty = true } = options;
    const previous = pcmRef.current;
    if (clearHistory) {
      undoRef.current = [];
      redoRef.current = [];
    } else {
      if (recordHistory && previous) pushHistory(undoRef.current, { pcm: previous, bytes: pcmBytes(previous) });
      if (clearRedo) redoRef.current = [];
      trimStack(undoRef.current);
      trimStack(redoRef.current);
    }
    engineRef.current?.stop();
    lastPosRef.current = 0;
    kbdAnchorRef.current = null;
    pcmRef.current = next;
    setPcm(next);
    selectionRef.current = null;
    setSelection(null);
    try { wsRef.current?.setTime(0); } catch { /* ignore */ }
    setClock(0);
    engineRef.current?.setPcm(next);
    engineRef.current?.setParams(paramsRef.current, effectsRef.current);
    setHistoryInfo({ undo: undoRef.current.length, redo: redoRef.current.length });
    setIsDirty(dirty);
    setNotice((prev) => (prev && prev.kind === 'success' ? null : prev));
    if (mountedRef.current) setIsPlaying(false);
  }, [pushHistory, setClock]);

  const undo = useCallback(() => {
    const stack = undoRef.current;
    if (!stack.length || !pcmRef.current) return;
    const entry = stack.pop();
    pushHistory(redoRef.current, { pcm: pcmRef.current, bytes: pcmBytes(pcmRef.current) });
    applyPcm(entry.pcm, { recordHistory: false, clearRedo: false });
  }, [applyPcm, pushHistory]);

  const redo = useCallback(() => {
    const stack = redoRef.current;
    if (!stack.length || !pcmRef.current) return;
    const entry = stack.pop();
    pushHistory(undoRef.current, { pcm: pcmRef.current, bytes: pcmBytes(pcmRef.current) });
    applyPcm(entry.pcm, { recordHistory: false, clearRedo: false });
  }, [applyPcm, pushHistory]);

  const requireSelection = useCallback(() => {
    const sel = selectionRef.current;
    if (!pcmRef.current || !sel || sel.end - sel.start < 0.005) {
      setNotice({ kind: 'info', text: tr('selectionRequired') });
      return null;
    }
    return sel;
  }, []);

  const editTrim = useCallback(() => {
    const sel = requireSelection();
    if (!sel) return;
    applyPcm(slicePcm(pcmRef.current, sel.start, sel.end));
  }, [applyPcm, requireSelection]);

  const editDelete = useCallback(() => {
    const sel = requireSelection();
    if (!sel) return;
    applyPcm(deleteRangePcm(pcmRef.current, sel.start, sel.end));
  }, [applyPcm, requireSelection]);

  const editSilence = useCallback(() => {
    const sel = requireSelection();
    if (!sel) return;
    applyPcm(silenceRangePcm(pcmRef.current, sel.start, sel.end));
  }, [applyPcm, requireSelection]);

  const applyFades = useCallback(() => {
    if (!pcmRef.current) return;
    const inSec = Math.max(0, Math.min(60000, Number(fadeInMs) || 0)) / 1000;
    const outSec = Math.max(0, Math.min(60000, Number(fadeOutMs) || 0)) / 1000;
    applyPcm(applyFadePcm(pcmRef.current, inSec, outSec));
  }, [applyPcm, fadeInMs, fadeOutMs]);

  const normalize = useCallback(() => {
    if (!pcmRef.current) return;
    applyPcm(normalizePcm(pcmRef.current, -1));
  }, [applyPcm]);

  const normalizeLoudness = useCallback(() => {
    if (!pcmRef.current) return;
    const target = Number(lufsTarget) || DEFAULT_LUFS_TARGET;
    const result = normalizeLoudnessPcm(pcmRef.current, target);
    if (!Number.isFinite(result.lufsBefore)) {
      setNotice({ kind: 'info', text: tr('lufsSilent') });
      return;
    }
    applyPcm(result.pcm);
    let text = tr('lufsDone', {
      before: result.lufsBefore.toFixed(1),
      after: result.lufsAfter.toFixed(1),
      gain: result.gainDb.toFixed(1),
      target,
    });
    if (result.peakDb > -0.1) text += ` ${tr('lufsPeakWarn')}`;
    setNotice({ kind: result.peakDb > -0.1 ? 'info' : 'success', text });
  }, [applyPcm, lufsTarget]);

  /* ------------------------------ waveform pointer ------------------------------ */
  const timeFromPointer = useCallback((event) => {
    const rect = overlayRef.current ? overlayRef.current.getBoundingClientRect() : null;
    const current = pcmRef.current;
    if (!rect || rect.width <= 0 || !current) return 0;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    return ratio * pcmDuration(current);
  }, []);

  const onOverlayDown = useCallback((event) => {
    if (!pcmRef.current) return;
    event.preventDefault();
    try { overlayRef.current?.focus({ preventScroll: true }); } catch { /* focus is best effort */ }
    try { if (overlayRef.current?.setPointerCapture) overlayRef.current.setPointerCapture(event.pointerId); } catch { /* optional */ }
    const startT = timeFromPointer(event);
    kbdAnchorRef.current = startT;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startT, moved: false };
  }, [timeFromPointer]);

  const onOverlayMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || !pcmRef.current) return;
    if (Math.abs(event.clientX - drag.startX) > 3) drag.moved = true;
    if (!drag.moved) return;
    const t = timeFromPointer(event);
    if (Math.abs(t - drag.startT) < 0.005) return;
    const sel = { start: Math.min(drag.startT, t), end: Math.max(drag.startT, t) };
    selectionRef.current = sel;
    setSelection(sel);
  }, [timeFromPointer]);

  const onOverlayUp = useCallback((event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try { if (overlayRef.current?.releasePointerCapture) overlayRef.current.releasePointerCapture(event.pointerId); } catch { /* optional */ }
    if (!drag || !pcmRef.current) return;
    const t = timeFromPointer(event);
    if (!drag.moved) {
      selectionRef.current = null;
      setSelection(null);
      if (engineRef.current?.isPlaying()) {
        const at = engineRef.current.pause();
        setIsPlaying(false);
        lastPosRef.current = at;
      }
      try { wsRef.current?.setTime(t); } catch { /* ignore */ }
      lastPosRef.current = t;
      kbdAnchorRef.current = t;
      setClock(t);
      return;
    }
    const start = Math.min(drag.startT, t);
    const end = Math.max(drag.startT, t);
    if (end - start > 0.005) {
      const sel = { start, end };
      selectionRef.current = sel;
      setSelection(sel);
    } else {
      selectionRef.current = null;
      setSelection(null);
    }
  }, [setClock, timeFromPointer]);

  const onOverlayCancel = useCallback(() => { dragRef.current = null; }, []);

  const onOverlayKeyDown = useCallback((event) => {
    const current = pcmRef.current;
    if (!current) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const duration = pcmDuration(current);
    let pos = lastPosRef.current;
    if (engineRef.current?.isPlaying()) {
      pos = engineRef.current.pause();
      lastPosRef.current = pos;
      setIsPlaying(false);
    }
    if (event.key === 'Home') pos = 0;
    else if (event.key === 'End') pos = duration;
    else {
      const step = event.shiftKey ? 1 : 0.1;
      pos = Math.max(0, Math.min(duration, pos + (event.key === 'ArrowRight' ? step : -step)));
    }
    if (event.shiftKey) {
      const anchor = kbdAnchorRef.current == null ? lastPosRef.current : kbdAnchorRef.current;
      kbdAnchorRef.current = anchor;
      const sel = { start: Math.min(anchor, pos), end: Math.max(anchor, pos) };
      if (sel.end - sel.start > 0.001) {
        selectionRef.current = sel;
        setSelection(sel);
      } else {
        selectionRef.current = null;
        setSelection(null);
      }
    } else {
      kbdAnchorRef.current = pos;
      if (selectionRef.current) {
        selectionRef.current = null;
        setSelection(null);
      }
    }
    lastPosRef.current = pos;
    try { wsRef.current?.setTime(pos); } catch { /* ignore */ }
    setClock(pos);
  }, [setClock]);

  const clearSelection = useCallback(() => {
    selectionRef.current = null;
    setSelection(null);
    kbdAnchorRef.current = lastPosRef.current;
  }, []);

  /* ------------------------------ recording ------------------------------ */
  const cleanupRecNodes = (state) => {
    try { for (const track of state.stream.getTracks()) track.stop(); } catch { /* ignore */ }
    try { state.source.disconnect(); state.analyser.disconnect(); state.mute.disconnect(); } catch { /* ignore */ }
    if (state.pcmCapture) {
      try { state.pcmCapture.node.port.onmessage = null; state.pcmCapture.node.disconnect(); } catch { /* ignore */ }
    }
  };

  const startRecording = useCallback(async () => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setNotice({ kind: 'error', text: tr('micUnavailable') });
      return;
    }
    const hasMediaRecorder = typeof window.MediaRecorder === 'function';
    setRequestingMic(true);
    setNotice(null);
    try {
      const constraints = {
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          // ASMR needs the raw capsule: browser DSP eats whispers, breath and
          // delicate trigger textures. Do the cleanup ourselves, subtractively.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 },
          sampleRate: { ideal: 48000 },
        },
        video: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (!mountedRef.current) {
        try { for (const track of stream.getTracks()) track.stop(); } catch { /* ignore */ }
        return;
      }
      if (mountedRef.current) {
        setRequestingMic(false);
        setMicPermission('granted');
      }
      const engine = engineRef.current;
      const audioContext = await engine.ensureContext();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      const mute = audioContext.createGain();
      mute.gain.value = 0;
      source.connect(analyser);
      analyser.connect(mute);
      mute.connect(audioContext.destination);

      // Preferred path: float32 PCM straight from an AudioWorklet (lossless).
      // Fallback: MediaRecorder (Opus/WebM or best format available).
      let pcmCapture = null;
      try { pcmCapture = await createPcmCapture(audioContext); } catch { pcmCapture = null; }
      if (pcmCapture) {
        source.connect(pcmCapture.node);
        pcmCapture.node.connect(mute);
      }
      const state = {
        stream, analyser, source, mute, pcmCapture,
        chunks: [], recorder: null,
        mode: pcmCapture ? 'pcm' : 'media',
        raf: 0, timer: 0, startAt: performance.now(),
        finalized: false, stopping: false, mime: 'audio/webm',
      };
      if (mountedRef.current) setCaptureMode(state.mode);
      recRef.current = state;

      const finalize = async (recoveredPcm) => {
        if (state.finalized) return;
        state.finalized = true;
        if (state.timer) clearInterval(state.timer);
        if (state.raf) cancelAnimationFrame(state.raf);
        cleanupRecNodes(state);
        if (mountedRef.current) {
          setRecording(false);
          setRecSeconds(0);
          if (meterRef.current) meterRef.current.style.width = '0%';
          setBusy('decode');
        }
        try {
          let decoded = recoveredPcm;
          if (!decoded) {
            const blob = new Blob(state.chunks, { type: state.mime || 'audio/webm' });
            if (!blob.size) {
              if (mountedRef.current) setNotice({ kind: 'error', text: tr('noAudioData') });
              return;
            }
            decoded = await engineRef.current.decodeToPcm(await blob.arrayBuffer());
          }
          if (!decoded || !decoded.length) {
            if (mountedRef.current) setNotice({ kind: 'error', text: tr('noAudioData') });
            return;
          }
          const finalPcm = pcmDuration(decoded) > MAX_RECORD_SECONDS ? slicePcm(decoded, 0, MAX_RECORD_SECONDS) : decoded;
          if (!mountedRef.current) return;
          applyPcm(finalPcm, { recordHistory: false, clearHistory: true });
          setProjectName(defaultProjectName(activeLocale()));
          setNotice({ kind: 'success', text: tr('recorded') });
        } catch (error) {
          if (mountedRef.current) setNotice({ kind: 'error', text: `${tr('decodeFailed')} ${(error && error.message) || ''}`.trim() });
        } finally {
          recRef.current = null;
          if (mountedRef.current) setBusy(null);
        }
      };

      if (state.mode === 'pcm') {
        state.stop = async () => {
          if (state.stopping || state.finalized) return;
          state.stopping = true;
          try {
            const captured = await state.pcmCapture.stop();
            await finalize(captured);
          } catch {
            await finalize(null);
          }
        };
      } else {
        if (!hasMediaRecorder) throw new Error('MediaRecorder unavailable');
        const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        const mimeType = candidates.find((type) => {
          try { return window.MediaRecorder.isTypeSupported(type); } catch { return false; }
        }) || '';
        let recorder;
        try {
          recorder = mimeType
            ? new window.MediaRecorder(stream, { mimeType, audioBitsPerSecond: 160000 })
            : new window.MediaRecorder(stream);
        } catch {
          recorder = new window.MediaRecorder(stream);
        }
        state.recorder = recorder;
        state.mime = recorder.mimeType || mimeType || 'audio/webm';
        recorder.ondataavailable = (event) => { if (event.data && event.data.size > 0) state.chunks.push(event.data); };
        recorder.onstop = () => { finalize(null); };
        state.stop = async () => {
          if (state.stopping || state.finalized) return;
          state.stopping = true;
          try {
            if (recorder.state !== 'inactive') recorder.stop();
            else await finalize(null);
          } catch {
            await finalize(null);
          }
        };
        recorder.start(250);
      }

      setRecording(true);
      setRecSeconds(0);
      setNotice(null);
      refreshDevices();

      const data = new Uint8Array(analyser.fftSize);
      const loop = () => {
        if (recRef.current !== state) return;
        try {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const x = (data[i] - 128) / 128;
            sum += x * x;
          }
          const rms = Math.sqrt(sum / data.length);
          const pct = Math.max(0, Math.min(100, Math.round(Math.pow(rms, 0.5) * 120)));
          if (meterRef.current) meterRef.current.style.width = `${pct}%`;
        } catch { /* meter is best effort */ }
        state.raf = requestAnimationFrame(loop);
      };
      state.raf = requestAnimationFrame(loop);
      state.timer = setInterval(() => {
        if (recRef.current !== state) return;
        const seconds = (performance.now() - state.startAt) / 1000;
        if (mountedRef.current) setRecSeconds(seconds);
        if (seconds >= MAX_RECORD_SECONDS && !state.finalized) {
          if (mountedRef.current) setNotice({ kind: 'info', text: tr('recordingTooLong') });
          state.stop();
        }
      }, 200);
    } catch (error) {
      if (mountedRef.current) setRequestingMic(false);
      const detail = String((error && error.message) || error || '');
      if (mountedRef.current) {
        if (error && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) setMicPermission('denied');
        setNotice({ kind: 'error', text: `${tr('micDenied')}${detail ? ` (${detail})` : ''}` });
      }
    }
  }, [applyPcm, deviceId, refreshDevices]);

  const stopRecording = useCallback(() => {
    const state = recRef.current;
    if (!state) return;
    if (typeof state.stop === 'function') {
      try { state.stop(); } catch { state.finalize?.(null); }
    }
  }, []);

  const handleImportFile = useCallback(async (event) => {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setNotice({ kind: 'error', text: tr('importTooLarge') });
      return;
    }
    setBusy('decode');
    setNotice(null);
    try {
      const bytes = await file.arrayBuffer();
      const decoded = await engineRef.current.decodeToPcm(bytes);
      if (!mountedRef.current) return;
      applyPcm(decoded, { recordHistory: false, clearHistory: true });
      setProjectName(file.name.replace(/\.[^.]+$/, '') || defaultProjectName(activeLocale()));
      setNotice({ kind: 'success', text: tr('imported', { name: file.name }) });
    } catch (error) {
      if (mountedRef.current) setNotice({ kind: 'error', text: `${tr('decodeFailed')} ${(error && error.message) || ''}`.trim() });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [applyPcm]);

  /* ------------------------------- effects ------------------------------ */
  const markDirty = useCallback(() => {
    if (pcmRef.current) setIsDirty(true);
    setNotice((prev) => (prev && prev.kind === 'success' ? null : prev));
  }, []);

  const updateParam = useCallback((key, value) => {
    setParams((prev) => ({ ...prev, [key]: value }));
    setPresetId('custom');
    markDirty();
  }, [markDirty]);

  const applyPreset = useCallback((id) => {
    if (id === 'custom') return;
    setParams(paramsForPreset(id));
    setPresetId(id);
    markDirty();
  }, [markDirty]);

  const resetEffects = useCallback(() => {
    setParams(paramsForPreset('asmr'));
    setPresetId('asmr');
    setEffectsOn(true);
    markDirty();
  }, [markDirty]);

  const toggleEffects = useCallback((checked) => {
    setEffectsOn(checked);
    markDirty();
  }, [markDirty]);

  /* ------------------------------- export ------------------------------- */
  const exportAndSave = useCallback(async () => {
    const current = pcmRef.current;
    if (!current) { setNotice({ kind: 'info', text: tr('exportEmpty') }); return; }
    setBusy('render');
    setNotice(null);
    try {
      let processed = await renderProcessedPcm(current, paramsRef.current, effectsRef.current);
      if (!mountedRef.current) return;
      if (exportNormalize) processed = alignExportLoudness(processed, Number(lufsTarget) || DEFAULT_LUFS_TARGET);
      setBusy('save');
      const wav = encodeWav(processed, exportBits);
      const name = (projectName || '').trim() || defaultProjectName(activeLocale());
      const res = await fetch(`${API_BASE}/save?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: wav,
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
      if (!mountedRef.current) return;
      setNotice({ kind: 'success', text: tr('saved', { path: data.path }) });
      setProjectName(String(data.name || name).replace(/\.wav$/i, ''));
      setIsDirty(false);
      setDraftInfo(null);
      fetch(`${API_BASE}/draft`, { method: 'DELETE' }).catch(() => {});
      await refreshFiles();
    } catch (error) {
      if (mountedRef.current) setNotice({ kind: 'error', text: tr('exportFailed', { message: String((error && error.message) || error) }) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [exportBits, exportNormalize, lufsTarget, projectName, refreshFiles]);

  const exportDownload = useCallback(async () => {
    const current = pcmRef.current;
    if (!current) { setNotice({ kind: 'info', text: tr('exportEmpty') }); return; }
    setBusy('render');
    setNotice(null);
    try {
      let processed = await renderProcessedPcm(current, paramsRef.current, effectsRef.current);
      if (!mountedRef.current) return;
      if (exportNormalize) processed = alignExportLoudness(processed, Number(lufsTarget) || DEFAULT_LUFS_TARGET);
      const wav = encodeWav(processed, exportBits);
      const blob = new Blob([wav], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${(projectName || '').trim() || defaultProjectName(activeLocale())}.wav`;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 4000);
      setIsDirty(false);
      setNotice({ kind: 'success', text: tr('downloaded') });
    } catch (error) {
      setNotice({ kind: 'error', text: tr('exportFailed', { message: String((error && error.message) || error) }) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [exportBits, exportNormalize, lufsTarget, projectName]);

  const loadRecent = useCallback(async (file) => {
    setBusy('load');
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/file?name=${encodeURIComponent(file.name)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const decoded = await engineRef.current.decodeToPcm(bytes);
      if (!mountedRef.current) return;
      applyPcm(decoded, { recordHistory: false, clearHistory: true, dirty: false });
      setProjectName(file.name.replace(/\.wav$/i, ''));
      setNotice({ kind: 'success', text: tr('loaded', { name: file.name }) });
    } catch (error) {
      if (mountedRef.current) setNotice({ kind: 'error', text: tr('loadFailed', { message: String((error && error.message) || error) }) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [applyPcm]);

  const restoreDraft = useCallback(async () => {
    setBusy('load');
    setNotice(null);
    try {
      const res = await fetch(`${API_BASE}/draft/file`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const decoded = await engineRef.current.decodeToPcm(bytes);
      if (!mountedRef.current) return;
      applyPcm(decoded, { recordHistory: false, clearHistory: true, dirty: true });
      if (draftInfo && draftInfo.name) setProjectName(draftInfo.name);
      setDraftInfo(null);
      setNotice({ kind: 'success', text: tr('draftRestored') });
    } catch (error) {
      if (mountedRef.current) setNotice({ kind: 'error', text: tr('draftFailed', { message: String((error && error.message) || error) }) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [applyPcm, draftInfo]);

  const dismissDraft = useCallback(async () => {
    setDraftInfo(null);
    try { await fetch(`${API_BASE}/draft`, { method: 'DELETE' }); } catch { /* draft is optional */ }
  }, []);

  /* ------------------------------- cleanup ------------------------------ */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const state = recRef.current;
      recRef.current = null;
      if (state) {
        if (state.timer) clearInterval(state.timer);
        if (state.raf) cancelAnimationFrame(state.raf);
        if (state.recorder) {
          try { state.recorder.onstop = null; if (state.recorder.state !== 'inactive') state.recorder.stop(); } catch { /* ignore */ }
        }
        cleanupRecNodes(state);
      }
      try { engineRef.current?.destroy(); } catch { /* ignore */ }
    };
  }, []);

  /* ------------------------------- render ------------------------------- */
  const locked = !!busy;
  const blocked = locked || recording;
  const fxLocked = busy === 'render' || busy === 'save';
  let statusText = tr('status.ready');
  let statusDot = '';
  if (requestingMic) { statusText = tr('status.requesting'); statusDot = 'busy'; }
  else if (recording) { statusText = tr('status.recording'); statusDot = 'rec'; }
  else if (busy) { statusText = tr('status.busy'); statusDot = 'busy'; }
  else if (isPlaying) { statusText = tr('status.playing'); statusDot = 'playing'; }

  const peakText = metrics && Number.isFinite(metrics.peakDb) ? `${metrics.peakDb.toFixed(1)} dBFS` : '-∞ dBFS';
  const selectionText = selection
    ? `${fmtTime(selection.start)} – ${fmtTime(selection.end)} (${(selection.end - selection.start).toFixed(2)} s)`
    : tr('noSelection');

  return (
    <div className="rs-page" ref={containerRef}>
      <style>{CSS}</style>
      <div className="rs-wrap">
        <header className="rs-header">
          <div>
            <div className="rs-kicker">{tr('kicker')}</div>
            <h1 className="rs-title">{tr('title')}</h1>
            <p className="rs-sub">{tr('subtitle')}</p>
          </div>
          <div className="rs-header-side">
            <span className="rs-status"><span className={`rs-status-dot ${statusDot}`} />{statusText}</span>
            <div className="rs-savedir">
              <span>{tr('saveDir')}:</span>
              <code title={health && health.outputDir ? health.outputDir : ''}>
                {health && health.outputDir ? health.outputDir : (healthError ? tr('serverError', { message: healthError }) : '…')}
              </code>
            </div>
          </div>
        </header>

        {notice ? (
          <div className={`rs-notice rs-notice-${notice.kind || 'info'}`} role="status" onClick={() => setNotice(null)}>
            {notice.text}
          </div>
        ) : null}

        {draftInfo ? (
          <div className="rs-draft-banner" role="status">
            <span>
              {tr('draftFound', {
                name: draftInfo.name || '',
                duration: fmtTime(draftInfo.durationSec || 0),
                date: fmtDate(Date.parse(draftInfo.savedAt)),
              })}
            </span>
            <span className="rs-draft-actions">
              <button type="button" className="rs-btn rs-btn-small" disabled={!!busy} onClick={restoreDraft}>{tr('restoreDraft')}</button>
              <button type="button" className="rs-btn rs-btn-ghost rs-btn-small" disabled={!!busy} onClick={dismissDraft}>{tr('dismissDraft')}</button>
            </span>
          </div>
        ) : null}

        <div className="rs-grid">
          <div className="rs-col">
            {/* 01 Record & import */}
            <section className="rs-card rs-card-record">
              <div className="rs-card-head">
                <h2 className="rs-card-title"><span className="rs-card-num">01</span>{tr('section.record')}</h2>
              </div>
              <div className="rs-device-row">
                <span className="rs-device-label">{tr('device')}</span>
                <select
                  className="rs-select"
                  aria-label={tr('device')}
                  value={deviceId}
                  disabled={recording}
                  onChange={(event) => setDeviceId(event.target.value)}
                >
                  {devices.length === 0 ? <option value="">{tr('defaultMic')}</option> : null}
                  {devices.map((device, index) => (
                    <option key={device.deviceId || index} value={device.deviceId}>
                      {device.label || `${tr('defaultMic')} ${index + 1}`}
                    </option>
                  ))}
                </select>
                <button type="button" className="rs-btn rs-btn-small" disabled={recording} onClick={refreshDevices}>{tr('refreshDevices')}</button>
              </div>
              <div className="rs-rec-row">
                <button
                  type="button"
                  className={`rs-btn ${recording ? 'rs-btn-record' : 'rs-btn-primary'}`}
                  disabled={requestingMic || (!recording && !!busy)}
                  onClick={() => (recording ? stopRecording() : startRecording())}
                >
                  {recording ? <span className="rs-rec-dot" /> : null}
                  {requestingMic ? tr('micRequesting') : recording ? tr('stopRecord') : tr('startRecord')}
                </button>
                <button type="button" className="rs-btn" disabled={blocked} onClick={() => fileInputRef.current && fileInputRef.current.click()}>
                  {tr('importFile')}
                </button>
                <div className="rs-rec-meter" aria-hidden="true"><div className="rs-rec-meter-fill" ref={meterRef} /></div>
                <span className="rs-rec-time">{fmtClock(recSeconds)}</span>
              </div>
              <p className="rs-hint">
                {tr('recordHint')}
                {captureMode === 'pcm' ? ` ${tr('capturePcm')}` : captureMode === 'media' ? ` ${tr('recordedFallbackHint')}` : ''}
                {micPermission === 'prompt' ? ` ${tr('micPermissionPrompt')}` : ''}
              </p>
              {micPermission === 'denied' ? (
                <p className="rs-hint" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{tr('micPermissionDenied')}</p>
              ) : null}
            </section>

            {/* 02 Waveform & editing */}
            <section className="rs-card rs-card-editor">
              <div className="rs-card-head">
                <h2 className="rs-card-title"><span className="rs-card-num">02</span>{tr('section.editor')}</h2>
                <span className="rs-card-meta">{metrics ? `${metrics.sampleRate} Hz · ${tr('peak')} ${peakText}` : (waveLoading ? '…' : '')}</span>
              </div>
              <div className="rs-wave-shell">
                <div className="rs-wave-box">
                  <div className="rs-wave-host" ref={hostRef} />
                  {selection && metrics && metrics.duration > 0 ? (
                    <div
                      className="rs-wave-selection"
                      style={{
                        left: `${(selection.start / metrics.duration) * 100}%`,
                        width: `${((selection.end - selection.start) / metrics.duration) * 100}%`,
                      }}
                    />
                  ) : null}
                  <div
                    ref={overlayRef}
                    className={`rs-wave-overlay${pcm ? '' : ' disabled'}`}
                    tabIndex={pcm ? 0 : -1}
                    role="group"
                    aria-label={tr('editKeyboardHint')}
                    onPointerDown={onOverlayDown}
                    onPointerMove={onOverlayMove}
                    onPointerUp={onOverlayUp}
                    onPointerCancel={onOverlayCancel}
                    onKeyDown={onOverlayKeyDown}
                  />
                  {!pcm ? <div className="rs-wave-empty">{tr('emptyWave')}</div> : null}
                </div>
              </div>

              <div className="rs-meta-row">
                <span>{tr('current')} <strong ref={timeLabelRef}>00:00.0</strong> / {metrics ? fmtTime(metrics.duration) : '00:00.0'}</span>
                <span>{tr('duration')} <strong>{metrics ? fmtTime(metrics.duration) : '00:00.0'}</strong></span>
                <span>{tr('selection')} <strong>{selectionText}</strong></span>
              </div>

              <div className="rs-transport">
                <button type="button" className="rs-btn rs-btn-primary" disabled={!pcm || recording} onClick={togglePlay}>
                  {isPlaying ? tr('pause') : tr('play')}
                </button>
                <button type="button" className="rs-btn" disabled={!pcm || recording || !selection} onClick={playSelection}>
                  {tr('playSelection')}
                </button>
                <button type="button" className="rs-btn" disabled={!pcm || recording} onClick={stopPlayback}>{tr('stop')}</button>
                <button type="button" className="rs-btn rs-btn-ghost" disabled={!pcm || !selection} onClick={clearSelection}>{tr('clearSelection')}</button>
              </div>

              <div className="rs-edit-grid">
                <button type="button" className="rs-btn" disabled={blocked || !pcm || !selection} onClick={editTrim}>{tr('trimToSelection')}</button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm || !selection} onClick={editDelete}>{tr('deleteSelection')}</button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm || !selection} onClick={editSilence}>{tr('silenceSelection')}</button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm} onClick={normalize}>{tr('normalize')}</button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm || historyInfo.undo === 0} onClick={undo}>{tr('undo')}</button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm || historyInfo.redo === 0} onClick={redo}>{tr('redo')}</button>
              </div>

              <div className="rs-rec-row">
                <label className="rs-inline-field">
                  {tr('fadeIn')}
                  <input
                    className="rs-input"
                    type="number"
                    min="0"
                    max="60000"
                    step="10"
                    value={fadeInMs}
                    onChange={(event) => setFadeInMs(event.target.value)}
                    aria-label={tr('fadeIn')}
                  />
                </label>
                <label className="rs-inline-field">
                  {tr('fadeOut')}
                  <input
                    className="rs-input"
                    type="number"
                    min="0"
                    max="60000"
                    step="10"
                    value={fadeOutMs}
                    onChange={(event) => setFadeOutMs(event.target.value)}
                    aria-label={tr('fadeOut')}
                  />
                </label>
                <button type="button" className="rs-btn" disabled={blocked || !pcm} onClick={applyFades}>{tr('applyFades')}</button>
              </div>
              <div className="rs-rec-row">
                <label className="rs-inline-field">
                  {tr('lufsTarget')}
                  <select
                    className="rs-select"
                    value={lufsTarget}
                    disabled={blocked || !pcm}
                    aria-label={tr('lufsTarget')}
                    onChange={(event) => setLufsTarget(Number(event.target.value))}
                  >
                    {LUFS_TARGETS.map((value) => <option key={value} value={value}>{value} LUFS</option>)}
                  </select>
                </label>
                <button type="button" className="rs-btn" disabled={blocked || !pcm} onClick={normalizeLoudness}>{tr('normalizeLufs')}</button>
              </div>
              <p className="rs-hint">{tr('editHint')}</p>
            </section>

            {/* 04 Export */}
            <section className="rs-card rs-card-export">
              <div className="rs-card-head">
                <h2 className="rs-card-title"><span className="rs-card-num">04</span>{tr('section.export')}</h2>
                {isDirty ? <span className="rs-card-meta">{tr('unsaved')}</span> : null}
              </div>
              <div className="rs-export-row">
                <label className="rs-inline-field" style={{ flex: '1 1 220px' }}>
                  {tr('fileName')}
                  <input
                    className="rs-input"
                    style={{ flex: 1, width: 'auto' }}
                    type="text"
                    value={projectName}
                    disabled={blocked}
                    onChange={(event) => setProjectName(event.target.value)}
                    aria-label={tr('fileName')}
                  />
                </label>
                <label className="rs-inline-field">
                  {tr('bitDepth')}
                  <select
                    className="rs-select"
                    aria-label={tr('bitDepth')}
                    value={exportBits}
                    disabled={blocked}
                    onChange={(event) => setExportBits(Number(event.target.value))}
                  >
                    <option value={24}>24-bit PCM</option>
                    <option value={16}>16-bit PCM</option>
                  </select>
                </label>
              </div>
              <div className="rs-rec-row">
                <button type="button" className="rs-btn rs-btn-primary" disabled={blocked || !pcm} onClick={exportAndSave}>
                  {busy === 'render' ? tr('rendering') : busy === 'save' ? tr('saving') : tr('exportSave')}
                </button>
                <button type="button" className="rs-btn" disabled={blocked || !pcm} onClick={exportDownload}>{tr('exportDownload')}</button>
              </div>
              <label className="rs-check-row">
                <span>{tr('normalizeOnExport', { target: lufsTarget })}</span>
                <input
                  type="checkbox"
                  checked={exportNormalize}
                  disabled={blocked}
                  onChange={(event) => setExportNormalize(event.target.checked)}
                />
              </label>
              <p className="rs-hint">{tr('exportHint')}</p>
            </section>
          </div>

          <aside className="rs-col">
            {/* 03 Effects & tuning */}
            <section className="rs-card rs-card-effects">
              <div className="rs-card-head">
                <h2 className="rs-card-title"><span className="rs-card-num">03</span>{tr('section.effects')}</h2>
                <div className="rs-card-actions">
                  <button type="button" className="rs-btn rs-btn-small" disabled={!pcm || recording || !!busy} onClick={togglePlay}>
                    {isPlaying ? tr('pause') : tr('play')}
                  </button>
                  <button type="button" className="rs-btn rs-btn-ghost rs-btn-small" disabled={fxLocked} onClick={resetEffects}>{tr('resetEffects')}</button>
                </div>
              </div>
              <CheckRow label={tr('enableEffects')} checked={effectsOn} onChange={toggleEffects} disabled={fxLocked} />
              <div className="rs-preset-row">
                <span className="rs-device-label">{tr('preset')}</span>
                <select className="rs-select" aria-label={tr('preset')} value={presetId} disabled={fxLocked || !effectsOn} onChange={(event) => applyPreset(event.target.value)}>
                  {PRESET_ORDER.map((id) => <option key={id} value={id}>{tr(`preset.${id}`)}</option>)}
                  {presetId === 'custom' ? <option value="custom">{tr('preset.custom')}</option> : null}
                </select>
              </div>

              <div className="rs-fx-group">
                <h3 className="rs-fx-group-title">{tr('eq')}</h3>
                <RangeControl
                  label={tr('lowcut')}
                  value={params.hpHz}
                  display={params.hpHz === 0 ? tr('lowcutOff') : `${params.hpHz} Hz`}
                  min={0} max={200} step={5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('hpHz', value)}
                />
                <RangeControl
                  label={tr('low')}
                  value={params.lowDb}
                  display={`${params.lowDb > 0 ? '+' : ''}${Number(params.lowDb).toFixed(1)} ${tr('db')}`}
                  min={-12} max={12} step={0.5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('lowDb', value)}
                />
                <RangeControl
                  label={tr('mid')}
                  value={params.midDb}
                  display={`${params.midDb > 0 ? '+' : ''}${Number(params.midDb).toFixed(1)} ${tr('db')}`}
                  min={-12} max={12} step={0.5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('midDb', value)}
                />
                <RangeControl
                  label={tr('high')}
                  value={params.highDb}
                  display={`${params.highDb > 0 ? '+' : ''}${Number(params.highDb).toFixed(1)} ${tr('db')}`}
                  min={-12} max={12} step={0.5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('highDb', value)}
                />
                <RangeControl
                  label={tr('sib')}
                  value={params.sibDb ?? 0}
                  display={`${(params.sibDb ?? 0) > 0 ? '+' : ''}${Number(params.sibDb ?? 0).toFixed(1)} ${tr('db')}`}
                  min={-12} max={6} step={0.5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('sibDb', value)}
                />
              </div>

              <div className="rs-fx-group">
                <CheckRow label={tr('compressor')} checked={params.compEnabled} disabled={fxLocked || !effectsOn} onChange={(checked) => updateParam('compEnabled', checked)} />
                <RangeControl
                  label={tr('compThreshold')}
                  value={params.compThreshold}
                  display={`${params.compThreshold} ${tr('db')}`}
                  min={-40} max={-6} step={1}
                  disabled={fxLocked || !effectsOn || !params.compEnabled}
                  onChange={(value) => updateParam('compThreshold', value)}
                />
                <RangeControl
                  label={tr('compRatio')}
                  value={params.compRatio}
                  display={`${Number(params.compRatio).toFixed(1)}:1`}
                  min={1} max={12} step={0.5}
                  disabled={fxLocked || !effectsOn || !params.compEnabled}
                  onChange={(value) => updateParam('compRatio', value)}
                />
              </div>

              <div className="rs-fx-group">
                <h3 className="rs-fx-group-title">{tr('reverb')}</h3>
                <RangeControl
                  label={tr('reverbDecay')}
                  value={params.reverbDecay}
                  display={`${Number(params.reverbDecay).toFixed(1)} ${tr('seconds')}`}
                  min={0.2} max={5} step={0.1}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('reverbDecay', value)}
                />
                <RangeControl
                  label={tr('reverbWet')}
                  value={params.reverbWet}
                  display={`${Math.round(params.reverbWet * 100)}%`}
                  min={0} max={1} step={0.01}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('reverbWet', value)}
                />
              </div>

              <div className="rs-fx-group">
                <h3 className="rs-fx-group-title">{tr('delay')}</h3>
                <RangeControl
                  label={tr('delayTime')}
                  value={params.delayTime}
                  display={`${Number(params.delayTime).toFixed(2)} ${tr('seconds')}`}
                  min={0.05} max={0.8} step={0.01}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('delayTime', value)}
                />
                <RangeControl
                  label={tr('delayFeedback')}
                  value={params.delayFeedback}
                  display={`${Math.round(params.delayFeedback * 100)}%`}
                  min={0} max={0.7} step={0.01}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('delayFeedback', value)}
                />
                <RangeControl
                  label={tr('delayWet')}
                  value={params.delayWet}
                  display={`${Math.round(params.delayWet * 100)}%`}
                  min={0} max={1} step={0.01}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('delayWet', value)}
                />
              </div>

              <div className="rs-fx-group">
                <h3 className="rs-fx-group-title">{tr('output')}</h3>
                <RangeControl
                  label={tr('output')}
                  value={params.outputDb}
                  display={`${params.outputDb > 0 ? '+' : ''}${Number(params.outputDb).toFixed(1)} ${tr('db')}`}
                  min={-12} max={12} step={0.5}
                  disabled={fxLocked || !effectsOn}
                  onChange={(value) => updateParam('outputDb', value)}
                />
                <CheckRow label={tr('limiter')} checked={params.limiter} disabled={fxLocked || !effectsOn} onChange={(checked) => updateParam('limiter', checked)} />
              </div>
              <p className="rs-hint">{tr('effectHint')}</p>
            </section>

            {/* Recent files */}
            <section className="rs-card rs-card-recent">
              <div className="rs-card-head">
                <h2 className="rs-card-title">{tr('recent')}</h2>
                <button type="button" className="rs-btn rs-btn-ghost rs-btn-small" disabled={!!busy} onClick={() => refreshFiles()}>{tr('refresh')}</button>
              </div>
              {files.length === 0 ? (
                <div className="rs-empty-small">{tr('recentEmpty')}</div>
              ) : (
                <ul className="rs-recent-list">
                  {files.map((file) => (
                    <li className="rs-recent-item" key={file.name}>
                      <div className="rs-recent-main">
                        <div className="rs-recent-name" title={file.name}>{file.name}</div>
                        <div className="rs-recent-meta">{fmtBytes(file.size)} · {fmtDate(file.mtimeMs)}</div>
                      </div>
                      <div className="rs-recent-actions">
                        <button type="button" className="rs-link-btn" disabled={!!busy || recording} onClick={() => loadRecent(file)}>{tr('load')}</button>
                        <a className="rs-link-btn" href={`${API_BASE}/file?name=${encodeURIComponent(file.name)}`} download={file.name}>{tr('download')}</a>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
        <p className="rs-footer-note">{tr('footer')}</p>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm,.aac"
        style={{ display: 'none' }}
        onChange={handleImportFile}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Client plugin entry
 * ------------------------------------------------------------------ */
export function apply(ctx) {
  ctxRef = ctx;
  ensureLocaleBound(ctx);

  ctx.effect(() => {
    const disposers = [];
    try {
      if (typeof ctx.on === 'function') {
        const offLocale = ctx.on('locale/change', notifyRuntime);
        if (typeof offLocale === 'function') disposers.push(offLocale);
        const offTheme = ctx.on('theme/change', notifyRuntime);
        if (typeof offTheme === 'function') disposers.push(offTheme);
      }
    } catch { /* events are optional */ }
    return () => {
      for (const dispose of disposers) { try { dispose(); } catch { /* ignore */ } }
    };
  }, 'recording-studio:runtime-events');

  ctx.effect(() => () => {
    try { if (typeof localeUnsubscribe === 'function') localeUnsubscribe(); } catch { /* ignore */ }
    localeUnsubscribe = null;
    for (const dispose of localeDisposers.splice(0)) {
      try { if (typeof dispose === 'function') dispose(); } catch { /* ignore */ }
    }
    localeRef = null;
  }, 'recording-studio:locale');

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: 'recording-studio',
    order: 35,
    label: () => tr('nav'),
  }, NavIcon));

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: 'recording-studio',
  }, StudioPage));
}

export const inject = ['slots'];
