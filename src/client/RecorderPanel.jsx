import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPcmCapture } from './engine.js';
import { encodeWav16 } from '../shared/wav.js';
import { decodeAudioBytes } from './library-client.js';
import { assemblePcmChunks, deinterleaveFloat32Draft, interleavePcmChunks } from '../shared/recording-recovery.js';
import { fmtTime } from './format.js';
import { errorMessage } from './error-text.js';

const DRAFT_API = '/recording-studio/api/recording-draft';

function fmtWallClock(ms) {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

async function draftRequest(path, options = {}) {
  const res = await fetch(`${DRAFT_API}${path}`, options);
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.ok === false) {
    const error = new Error((data && data.error) || `HTTP ${res.status}`);
    error.status = res.status;
    error.code = data && data.code;
    throw error;
  }
  return data;
}

async function postDraftChunk(state, bytes, { channels, sampleRate, durationSec }) {
  const params = new URLSearchParams();
  if (channels) params.set('channels', String(channels));
  if (sampleRate) params.set('sampleRate', String(sampleRate));
  params.set('durationSec', Math.max(0, Number(durationSec) || 0).toFixed(3));
  return draftRequest(`/chunk?${params.toString()}`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes,
  });
}

async function flushPcmCheckpoint(state) {
  if (!state || state.checkpointBusy || !state.pendingPcm.length) return;
  const chunks = state.pendingPcm;
  state.pendingPcm = [];
  const { buffer, frames, channels, sampleRate } = interleavePcmChunks(chunks);
  if (!frames || !channels || !sampleRate) return;
  state.checkpointBusy = true;
  try {
    await postDraftChunk(state, new Uint8Array(buffer), { channels, sampleRate, durationSec: frames / sampleRate });
    state.checkpointAt = Date.now();
    state.lastCheckpointError = '';
    if (state.onCheckpointChange) state.onCheckpointChange();
  } catch (error) {
    state.pendingPcm = [...chunks, ...state.pendingPcm];
    state.lastCheckpointError = errorMessage(error, state.localize);
    if (state.onCheckpointChange) state.onCheckpointChange();
  } finally {
    state.checkpointBusy = false;
  }
}

async function flushEncodedCheckpoint(state) {
  if (!state || state.checkpointBusy || !state.pendingEncoded.length) return;
  const blobs = state.pendingEncoded;
  state.pendingEncoded = [];
  const total = blobs.reduce((sum, blob) => sum + blob.size, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const blob of blobs) { bytes.set(new Uint8Array(await blob.arrayBuffer()), offset); offset += blob.size; }
  state.checkpointBusy = true;
  try {
    const durationSec = Math.max(0, (performance.now() - state.startedAt) / 1000);
    await postDraftChunk(state, bytes, { durationSec });
    state.checkpointAt = Date.now();
    state.lastCheckpointError = '';
    if (state.onCheckpointChange) state.onCheckpointChange();
  } catch (error) {
    state.pendingEncoded = [...blobs, ...state.pendingEncoded];
    state.lastCheckpointError = errorMessage(error, state.localize);
    if (state.onCheckpointChange) state.onCheckpointChange();
  } finally {
    state.checkpointBusy = false;
  }
}

async function flushCheckpoint(state) {
  if (!state) return;
  if (state.capture) await flushPcmCheckpoint(state);
  else await flushEncodedCheckpoint(state);
}

/** Right-panel microphone recorder. Produces a WAV File for the host workbench. */
export default function RecorderPanel({ t, onRecordedFile, disabled = false }) {
  const text = typeof t === 'function' ? t : (key) => key;
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState('');
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [checkpointAt, setCheckpointAt] = useState(0);
  const [checkpointError, setCheckpointError] = useState('');
  const [hostState, setHostState] = useState('checking');
  const [hostError, setHostError] = useState('');
  const stateRef = useRef(null);
  const meterRef = useRef(null);
  const startedAtRef = useRef(0);
  const mountedRef = useRef(true);

  const checkHost = useCallback(async () => {
    try {
      const data = await draftRequest('');
      if (!mountedRef.current) return false;
      setHostState('ready');
      setHostError('');
      if (data.draft && Number(data.draft.bytes) > 0) setRecovery(data.draft);
      return true;
    } catch (err) {
      if (!mountedRef.current) return false;
      const status = Number(err && err.status);
      setHostState(status === 404 || status === 405 ? 'missing' : 'error');
      setHostError(errorMessage(err, text));
      return false;
    }
  }, [text]);

  useEffect(() => {
    mountedRef.current = true;
    (async () => {
      try {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return;
        const all = await navigator.mediaDevices.enumerateDevices();
        const inputs = all.filter((d) => d.kind === 'audioinput');
        if (!mountedRef.current) return;
        setDevices(inputs);
        setDeviceId((prev) => (prev && inputs.some((d) => d.deviceId === prev) ? prev : (inputs[0] ? inputs[0].deviceId : '')));
      } catch { /* labels may be hidden until permission */ }
    })();
    checkHost();
    return () => {
      mountedRef.current = false;
      const state = stateRef.current;
      stateRef.current = null;
      if (state) {
        try { if (state.timer) clearInterval(state.timer); if (state.checkpointTimer) clearInterval(state.checkpointTimer); if (state.raf) cancelAnimationFrame(state.raf); } catch { /* ignore */ }
        try { for (const track of state.stream.getTracks()) track.stop(); } catch { /* ignore */ }
        try { state.recorder && state.recorder.state !== 'inactive' && state.recorder.stop(); } catch { /* ignore */ }
        try { state.ctx && state.ctx.close(); } catch { /* ignore */ }
      }
    };
  }, [checkHost]);

  const recoverDraft = useCallback(async () => {
    if (!recovery || recoveryBusy) return;
    setRecoveryBusy(true);
    setError('');
    try {
      const res = await fetch(`${DRAFT_API}/file`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      let wavBytes;
      if (recovery.format === 'pcm-f32') {
        const pcm = deinterleaveFloat32Draft(bytes, recovery.channels, recovery.sampleRate);
        if (!pcm) throw new Error(text('noAudioData'));
        wavBytes = encodeWav16(pcm);
      } else {
        const pcm = await decodeAudioBytes(bytes);
        wavBytes = encodeWav16(pcm);
      }
      const base = (recovery.name || text('multitrack.recoveredName')).replace(/\.wav$/i, '');
      const file = new File([wavBytes], `${base}.wav`, { type: 'audio/wav' });
      await onRecordedFile(file);
      await draftRequest('', { method: 'DELETE' }).catch(() => {});
      if (mountedRef.current) { setRecovery(null); setError(''); }
    } catch (err) {
      if (mountedRef.current) setError(`${text('multitrack.recoveryFailed')} ${errorMessage(err, text)}`);
    } finally {
      if (mountedRef.current) setRecoveryBusy(false);
    }
  }, [recovery, recoveryBusy, onRecordedFile, text]);

  const discardDraft = useCallback(async () => {
    if (recoveryBusy) return;
    setRecoveryBusy(true);
    try {
      await draftRequest('', { method: 'DELETE' });
      if (mountedRef.current) setRecovery(null);
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err, text));
    } finally {
      if (mountedRef.current) setRecoveryBusy(false);
    }
  }, [recoveryBusy, text]);

  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all.filter((d) => d.kind === 'audioinput');
      setDevices(inputs);
      setDeviceId((prev) => (prev && inputs.some((d) => d.deviceId === prev) ? prev : (inputs[0] ? inputs[0].deviceId : '')));
    } catch { /* optional */ }
  }, []);

  const finish = useCallback(async (state, recovered) => {
    if (state.finished) return;
    state.finished = true;
    try {
      if (state.timer) clearInterval(state.timer);
      if (state.checkpointTimer) clearInterval(state.checkpointTimer);
      if (state.raf) cancelAnimationFrame(state.raf);
      if (stateRef.current === state) stateRef.current = null;
      for (const track of state.stream.getTracks()) track.stop();
      let bytes = null;
      if (state.capture) {
        let pcm = recovered;
        if (!pcm) { try { pcm = await state.capture.stop(); } catch { pcm = null; } }
        if (!pcm) pcm = assemblePcmChunks(state.capturedChunks);
        if (pcm && pcm.channels && pcm.length) bytes = encodeWav16(pcm);
      } else if (state.recorder && state.chunks.length) {
        const blob = new Blob(state.chunks, { type: state.mime || 'audio/webm' });
        const decoded = await decodeAudioBytes(new Uint8Array(await blob.arrayBuffer()));
        bytes = encodeWav16(decoded);
      }
      try { await state.ctx.close(); } catch { /* ignore */ }
      if (!bytes) throw new Error(text('noAudioData'));
      // Persist any final pending chunk before handing the take over; the draft
      // stays on disk if the library upload fails and becomes recoverable.
      await flushCheckpoint(state);
      const name = state.recordingName
        ? `${state.recordingName}.wav`
        : `${text('recordingName')}_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.wav`;
      const file = new File([bytes], name, { type: 'audio/wav' });
      if (mountedRef.current) { setRecording(false); setElapsed(0); setBusy(false); }
      stateRef.current = null;
      await onRecordedFile(file);
      await draftRequest('', { method: 'DELETE' }).catch(() => {});
      if (mountedRef.current) { setCheckpointAt(0); setCheckpointError(''); }
    } catch (err) {
      if (mountedRef.current) {
        setError(`${errorMessage(err, text)} ${text('multitrack.recoveryKept')}`.trim());
        setRecording(false); setBusy(false);
        // Refresh recovery banner from the still-present Host draft.
        try {
          const data = await draftRequest('');
          if (data.draft && Number(data.draft.bytes) > 0) setRecovery(data.draft);
        } catch { /* ignore */ }
      }
    }
  }, [onRecordedFile, text]);

  const start = useCallback(async () => {
    if (recording || busy || disabled || recovery) return;
    if (hostState !== 'ready') {
      const ok = await checkHost();
      if (!ok) { setError(text('multitrack.checkpointHostMissing')); return; }
    }
    setError('');
    setBusy(true);
    let stream = null;
    let ctx = null;
    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') throw new Error(text('micUnavailable'));
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 },
        },
        video: false,
      });
      if (!mountedRef.current) { for (const track of stream.getTracks()) track.stop(); return; }
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctor) throw new Error(text('micUnavailable'));
      ctx = new Ctor({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* ignore */ } }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(analyser);
      analyser.connect(mute);
      mute.connect(ctx.destination);
      const startedAt = performance.now();
      const state = {
        stream, ctx, capture: null, chunks: [], capturedChunks: [], pendingPcm: [], pendingEncoded: [],
        recorder: null, mime: '', finished: false, timer: 0, checkpointTimer: 0, raf: 0,
        startedAt, checkpointBusy: false, checkpointAt: 0, lastCheckpointError: '', localize: text,
        recordingName: `${text('recordingName')}_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`,
      };
      state.onCheckpointChange = () => {
        if (!mountedRef.current) return;
        setCheckpointAt(state.checkpointAt);
        setCheckpointError(state.lastCheckpointError);
      };
      try {
        state.capture = await createPcmCapture(ctx, {
          onChunk: (chunk) => {
            if (!chunk || !chunk.channels) return;
            state.capturedChunks.push(chunk);
            state.pendingPcm.push(chunk);
          },
        });
        source.connect(state.capture.node);
        state.capture.node.connect(mute);
      } catch { state.capture = null; }
      if (!state.capture) {
        if (typeof window.MediaRecorder !== 'function') throw new Error(text('micUnavailable'));
        const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        const mimeType = candidates.find((type) => { try { return window.MediaRecorder.isTypeSupported(type); } catch { return false; } }) || '';
        try { state.recorder = mimeType ? new window.MediaRecorder(stream, { mimeType, audioBitsPerSecond: 192000 }) : new window.MediaRecorder(stream); } catch { state.recorder = new window.MediaRecorder(stream); }
        state.mime = state.recorder.mimeType || mimeType || 'audio/webm';
        state.recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) { state.chunks.push(event.data); state.pendingEncoded.push(event.data); }
        };
        state.recorder.onstop = () => { finish(state, null); };
        state.recorder.onerror = () => { try { if (state.recorder.state !== 'inactive') state.recorder.stop(); else finish(state, null); } catch { finish(state, null); } };
      }
      try {
        await draftRequest(`/start?${new URLSearchParams({
          name: state.recordingName,
          format: state.capture ? 'pcm-f32' : 'encoded',
          mime: state.capture ? 'audio/wav' : state.mime,
          sampleRate: String(ctx.sampleRate),
          channels: '0',
        }).toString()}`, { method: 'POST' });
      } catch (err) {
        const status = Number(err && err.status);
        if (status === 404 || status === 405) {
          if (mountedRef.current) setHostState('missing');
          throw new Error(text('multitrack.checkpointHostMissing'));
        }
        throw new Error(`${text('multitrack.checkpointStartFailed')} ${errorMessage(err, text)}`);
      }
      if (state.recorder) state.recorder.start(250);
      const audioTrack = stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
      if (audioTrack) {
        audioTrack.onended = () => {
          if (stateRef.current !== state || state.finished) return;
          if (mountedRef.current) setError(text('multitrack.deviceLost'));
          stop(state);
        };
      }
      stateRef.current = state;
      startedAtRef.current = startedAt;
      setRecording(true);
      setBusy(false);
      setElapsed(0);
      setCheckpointAt(0);
      setCheckpointError('');
      const data = new Uint8Array(analyser.fftSize);
      const loop = () => {
        if (stateRef.current !== state) return;
        try {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) { const x = (data[i] - 128) / 128; sum += x * x; }
          const pct = Math.max(0, Math.min(100, Math.round(Math.pow(Math.sqrt(sum / data.length), 0.5) * 120)));
          if (meterRef.current) meterRef.current.style.width = `${pct}%`;
        } catch { /* best effort */ }
        state.raf = requestAnimationFrame(loop);
      };
      state.raf = requestAnimationFrame(loop);
      state.timer = setInterval(() => {
        if (stateRef.current !== state) return;
        const seconds = (performance.now() - startedAtRef.current) / 1000;
        if (mountedRef.current) setElapsed(seconds);
        if (seconds >= 1800 && !state.finished) stop(state);
      }, 200);
      state.checkpointTimer = setInterval(() => {
        if (stateRef.current !== state || state.finished) return;
        if (state.capture) flushPcmCheckpoint(state); else flushEncodedCheckpoint(state);
      }, 1000);
      // eslint-disable-next-line no-use-before-define
      state.stop = () => stop(state);
    } catch (err) {
      try { if (stream) for (const track of stream.getTracks()) track.stop(); } catch { /* ignore */ }
      try { if (ctx) await ctx.close(); } catch { /* ignore */ }
      stateRef.current = null;
      if (mountedRef.current) {
        setBusy(false);
        const detail = errorMessage(err, text);
        setError(detail || text('micDenied'));
      }
    }
  }, [deviceId, disabled, recording, busy, text, finish, recovery, hostState, checkHost]);

  function stop(state) {
    if (!state || state.finished) return;
    setBusy(true);
    if (state.capture) {
      state.capture.stop().then((pcm) => finish(state, pcm)).catch(() => finish(state, null));
    } else if (state.recorder) {
      try { if (state.recorder.state !== 'inactive') state.recorder.stop(); else finish(state, null); } catch { finish(state, null); }
    } else {
      finish(state, null);
    }
  }

  return (
    <div className="st-recorder-panel">
      {hostState !== 'ready' && !recording ? (
        <div className="st-recovery-banner" role="status">
          <div className="st-recovery-title">{hostState === 'checking' ? text('multitrack.hostChecking') : text('multitrack.hostNotReady')}</div>
          {hostState !== 'checking' ? (
            <p className="rs-hint">{hostState === 'missing' ? text('multitrack.checkpointHostMissing') : text('multitrack.checkpointHostError', { message: hostError })}</p>
          ) : null}
          {hostState !== 'checking' ? (
            <div className="st-recovery-actions">
              <button type="button" className="rs-btn rs-btn-small" onClick={() => { setHostState('checking'); checkHost(); }}>{text('multitrack.retryHost')}</button>
            </div>
          ) : null}
        </div>
      ) : null}
      {recovery ? (
        <div className="st-recovery-banner" role="status">
          <div className="st-recovery-title">{text('multitrack.recoveryFound', { name: recovery.name || text('recordingName'), duration: fmtTime(recovery.durationSec || 0) })}</div>
          <p className="rs-hint">{text('multitrack.recoveryHint')}</p>
          <div className="st-recovery-actions">
            <button type="button" className="rs-btn rs-btn-primary rs-btn-small" disabled={recoveryBusy || busy} onClick={recoverDraft}>{recoveryBusy ? text('multitrack.recovering') : text('multitrack.recover')}</button>
            <button type="button" className="rs-btn rs-btn-ghost rs-btn-small" disabled={recoveryBusy || busy} onClick={discardDraft}>{text('multitrack.discard')}</button>
          </div>
        </div>
      ) : null}
      <div className="st-record-row">
        <button type="button" className={`rs-btn${recording ? ' rs-btn-record' : ' rs-btn-primary'}`} disabled={busy || recoveryBusy || hostState !== 'ready' || (!!recovery && !recording) || (disabled && !recording)} onClick={() => (recording ? stop(stateRef.current) : start())}>
          {recording ? `■ ${text('stopRecord')}` : `● ${text('startRecord')}`}
        </button>
        <span className="rs-rec-time">{Math.floor(elapsed / 60).toString().padStart(2, '0')}:{Math.floor(elapsed % 60).toString().padStart(2, '0')}</span>
      </div>
      <div className="rs-rec-meter" aria-hidden="true"><div className="rs-rec-meter-fill" ref={meterRef} /></div>
      {recording ? (
        checkpointAt ? <div className="st-checkpoint-status" role="status">{text('multitrack.checkpointSaved', { time: fmtWallClock(checkpointAt) })}</div>
          : <div className="st-checkpoint-status" role="status">{text('multitrack.checkpointPending')}</div>
      ) : null}
      {checkpointError ? <div className="rs-notice rs-notice-info" role="status">{text('multitrack.checkpointFailed', { message: checkpointError })}</div> : null}
      <label className="st-record-device"><span>{text('device')}</span>
        <select className="rs-select" value={deviceId} disabled={recording || busy} onChange={(event) => setDeviceId(event.target.value)} aria-label={text('device')}>
          {devices.length === 0 ? <option value="">{text('defaultMic')}</option> : null}
          {devices.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `${text('defaultMic')} ${index + 1}`}</option>)}
        </select>
        <button type="button" className="rs-btn rs-btn-small" disabled={recording} onClick={refreshDevices}>{text('refreshDevices')}</button>
      </label>
      <p className="rs-hint">{text('recordHint')}</p>
      {error ? <div className="rs-notice rs-notice-error" role="alert">{error}</div> : null}
      <p className="rs-hint">{text('multitrack.recordHint')}</p>
    </div>
  );
}
