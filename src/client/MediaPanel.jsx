import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decodeAudioBuffer, fetchAssetBytes, getSharedAudioContext, patchAsset, uploadLibraryFile } from './library-client.js';
import { inferRoleFromName, sanitizeDisplayName } from '../shared/library-model.js';
import { fmtTime } from './format.js';
import { errorMessage } from './error-text.js';
import WaveThumb from './WaveThumb.jsx';

/** Compact media bay for the unified studio: import, search, audition, drag to timeline. */
export default function MediaPanel({ t, assets = [], selectedAssetId, onSelect, onImported, onChanged, onAddToTimeline }) {
  const text = typeof t === 'function' ? t : (key) => key;
  const inputRef = useRef(null);
  const audioRef = useRef(null);
  const loadingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('all');
  const [importing, setImporting] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [auditionId, setAuditionId] = useState(null);
  const [error, setError] = useState('');

  const stopAudition = useCallback(() => {
    const state = audioRef.current;
    audioRef.current = null;
    if (state) {
      try { state.source.onended = null; state.source.stop(); } catch { /* ignore */ }
      try { cancelAnimationFrame(state.raf); } catch { /* ignore */ }
    }
    loadingRef.current = false;
    setAuditionId(null);
  }, []);

  useEffect(() => () => {
    const state = audioRef.current;
    audioRef.current = null;
    if (state) {
      try { state.source.onended = null; state.source.stop(); } catch { /* ignore */ }
      try { cancelAnimationFrame(state.raf); } catch { /* ignore */ }
    }
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets
      .filter((asset) => !asset.deletedAt && (scope !== 'favorite' || asset.favorite))
      .filter((asset) => !q || [asset.name, asset.originalName || '', asset.role || '', asset.notes || '', ...(asset.tags || [])].join(' ').toLowerCase().includes(q))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [assets, query, scope]);

  const importFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    setError('');
    let lastId = null;
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setImporting({ index, total: files.length, name: file.name, stage: 'upload' });
      try {
        let result = await uploadLibraryFile(file, { onStage: (stage) => setImporting({ index, total: files.length, name: file.name, stage }) });
        let asset = result.asset;
        if (asset && !asset.role) {
          const inferred = inferRoleFromName(asset.name);
          if (inferred) { try { asset = await patchAsset(asset.id, { role: inferred }); } catch { /* optional */ } }
        }
        if (asset) { lastId = asset.id; onImported && onImported(asset); }
      } catch (err) {
        setError(`${file.name}: ${errorMessage(err, text)}`);
      }
    }
    setImporting(null);
    if (lastId && onSelect) onSelect(lastId);
    if (onChanged) onChanged();
  }, [onImported, onChanged, onSelect]);

  const onFileInput = useCallback((event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    importFiles(files);
  }, [importFiles]);

  const toggleFavorite = useCallback(async (event, asset) => {
    event.stopPropagation();
    try {
      await patchAsset(asset.id, { favorite: !asset.favorite });
      if (onChanged) onChanged();
    } catch (err) { setError(errorMessage(err, text)); }
  }, [onChanged, text]);

  const audition = useCallback(async (event, asset) => {
    event.stopPropagation();
    if (audioRef.current && audioRef.current.id === asset.id) { stopAudition(); return; }
    if (loadingRef.current) return;
    stopAudition();
    loadingRef.current = true;
    setError('');
    try {
      const bytes = await fetchAssetBytes(asset.id);
      const buffer = await decodeAudioBuffer(bytes);
      const ctx = getSharedAudioContext();
      try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* ignore */ }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = 0.9;
      source.connect(gain); gain.connect(ctx.destination);
      const state = { id: asset.id, source, raf: 0 };
      source.onended = () => { if (audioRef.current === state) { audioRef.current = null; loadingRef.current = false; setAuditionId(null); } };
      source.start();
      audioRef.current = state;
      loadingRef.current = false;
      setAuditionId(asset.id);
    } catch (err) {
      loadingRef.current = false;
      setAuditionId(null);
      setError(errorMessage(err, text));
    }
  }, [stopAudition, text]);

  const onDragStart = useCallback((event, asset) => {
    try {
      event.dataTransfer.setData('application/x-rs-asset', asset.id);
      event.dataTransfer.setData('text/plain', asset.name || asset.id);
      event.dataTransfer.effectAllowed = 'copy';
    } catch { /* ignore */ }
  }, []);

  const onDragEnter = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault(); dragDepthRef.current += 1; setDragging(true);
  }, []);
  const onDragLeave = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault(); dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (dragDepthRef.current === 0) setDragging(false);
  }, []);
  const onDragOver = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
  }, []);
  const onDrop = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault(); dragDepthRef.current = 0; setDragging(false); importFiles(event.dataTransfer.files);
  }, [importFiles]);

  return (
    <aside
      className="st-media-panel"
      aria-label={text('multitrack.mediaTitle')}
      onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}
    >
      <input ref={inputRef} className="st-media-input" type="file" multiple accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,.opus" onChange={onFileInput} aria-label={text('library.importAria')} />
      <div className="st-panel-head">
        <span className="st-panel-title">{text('multitrack.mediaTitle')}</span>
        <button type="button" className="rs-btn rs-btn-primary rs-btn-small" disabled={!!importing} onClick={() => inputRef.current && inputRef.current.click()}>＋ {text('library.importButton')}</button>
      </div>
      <div className="st-media-search-wrap">
        <input className="rs-input st-media-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={text('library.searchPlaceholder')} aria-label={text('library.searchAria')} />
      </div>
      <div className="st-media-scope" role="group">
        <button type="button" className={`mt-pill${scope === 'all' ? ' is-active' : ''}`} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>{text('library.scope.all')}</button>
        <button type="button" className={`mt-pill${scope === 'favorite' ? ' is-active' : ''}`} aria-pressed={scope === 'favorite'} onClick={() => setScope('favorite')}>{text('library.scope.favorite')}</button>
      </div>
      {importing ? <div className="st-media-progress" role="status"><span className="rs-lib-spinner" aria-hidden="true" /><span>{text('library.importing', { current: importing.index + 1, total: importing.total, name: importing.name })}</span></div> : null}
      {error ? <div className="rs-notice rs-notice-error" role="alert" onClick={() => setError('')}>{error}</div> : null}
      <div className="st-media-dropzone">
        {filtered.length === 0 ? (
          <div className="st-media-empty">
            <WaveThumb peaks={null} />
            <span>{assets.length === 0 ? text('multitrack.mediaEmpty') : text('library.noResults')}</span>
          </div>
        ) : (
          <div className="st-media-list" role="list">
            {filtered.map((asset) => (
              <div
                key={asset.id}
                role="listitem"
                className={`st-media-item${selectedAssetId === asset.id ? ' is-selected' : ''}${auditionId === asset.id ? ' is-playing' : ''}`}
                tabIndex={0}
                draggable
                onDragStart={(event) => onDragStart(event, asset)}
                onClick={() => onSelect && onSelect(asset.id)}
                onDoubleClick={() => { onSelect && onSelect(asset.id); }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect && onSelect(asset.id); }
                  if (event.key === 'd' || event.key === 'D') { event.preventDefault(); onDragStart(event, asset); }
                }}
                title={text('multitrack.dragHint')}
                aria-label={`${asset.name} ${text('multitrack.dragHint')}`}
              >
                <div className="st-media-thumb" data-role={asset.role || 'none'}><WaveThumb peaks={asset.analysis && asset.analysis.thumbPeaks} /></div>
                <div className="st-media-item-main">
                  <div className="st-media-name" title={asset.name}>{asset.name}</div>
                  <div className="st-media-sub">{asset.durationSec != null ? fmtTime(asset.durationSec) : '—'} · {text(`library.role.${asset.role || 'none'}`)}</div>
                </div>
                <div className="st-media-item-actions">
                  <button type="button" className={`st-media-icon-btn${asset.favorite ? ' is-on' : ''}`} aria-label={asset.favorite ? text('library.unfavorite') : text('library.favorite')} aria-pressed={!!asset.favorite} onClick={(event) => toggleFavorite(event, asset)}>{asset.favorite ? '★' : '☆'}</button>
                  <button type="button" className="st-media-add" aria-label={text('multitrack.addToTimelineShort')} title={text('multitrack.addToTimelineShort')} onClick={(event) => { event.stopPropagation(); if (onAddToTimeline) onAddToTimeline(asset); }}>＋</button>
                  <button type="button" className="st-media-play" aria-label={auditionId === asset.id ? text('library.stopAudition') : text('library.audition')} onClick={(event) => audition(event, asset)}>{auditionId === asset.id ? '■' : '▶'}</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="st-media-hint">{text('multitrack.dragHint')}</div>
      {dragging ? <div className="st-media-dropmask" aria-hidden="true"><strong>{text('library.dropTitle')}</strong><span>{text('library.dropHint')}</span></div> : null}
    </aside>
  );
}
