import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteLibraryAssetPermanently,
  fetchAllAssets,
  fetchAssetBytes,
  decodeAudioBuffer,
  getSharedAudioContext,
  patchAsset,
  restoreLibraryAsset,
  trashLibraryAsset,
  uploadLibraryFile,
} from './library-client.js';
import {
  filterAndSortAssets,
  inferRoleFromName,
  libraryStats,
  sanitizeDisplayName,
  sanitizeTags,
  tagCounts,
} from '../shared/library-model.js';
import { fmtBytes, fmtDate, fmtTime } from './format.js';

const ROLE_ORDER = ['voice', 'ambience', 'music', 'sfx', 'reference'];

function formatRate(sampleRate) {
  if (!sampleRate) return '—';
  const value = sampleRate / 1000;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} kHz`;
}

function waveformPath(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return 'M8 28 L232 28';
  const n = peaks.length;
  const max = Math.max(1e-4, ...peaks.map((v) => Number(v) || 0));
  const top = [];
  const bottom = [];
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? 120 : 8 + (i / (n - 1)) * 224;
    const amplitude = Math.pow(Math.max(0, Math.min(1, (Number(peaks[i]) || 0) / max)), 0.6);
    top.push([x, 28 - amplitude * 24]);
    bottom.push([x, 28 + amplitude * 24]);
  }
  const topPath = top.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L');
  const bottomPath = bottom.reverse().map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L');
  return `M8 28 L${topPath} L${bottomPath} Z`;
}

function WaveThumb({ peaks, className = '' }) {
  return (
    <svg className={`rs-lib-wave ${className}`} viewBox="0 0 240 56" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d={waveformPath(peaks)} />
    </svg>
  );
}

export default function LibraryWorkspace({ t, hasPcm, busy, onAddToTimeline }) {
  const text = typeof t === 'function' ? t : (key) => key;
  const fileInputRef = useRef(null);
  const dragDepthRef = useRef(0);
  const audioRef = useRef(null);
  const auditionLoadRef = useRef(false);
  const selectedRef = useRef(null);
  const tagQueueRef = useRef(Promise.resolve());

  const [assets, setAssets] = useState([]);
  const [trash, setTrash] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const [scope, setScope] = useState('all');
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [sort, setSort] = useState('recent');
  const [viewMode, setViewMode] = useState('grid');
  const [selectedId, setSelectedId] = useState(null);
  const [importing, setImporting] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [audition, setAudition] = useState(null);
  const [auditionLoadingId, setAuditionLoadingId] = useState(null);
  const [nameDraft, setNameDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [savingField, setSavingField] = useState('');
  const [confirmPermanent, setConfirmPermanent] = useState(false);

  const refresh = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    try {
      const [active, deleted] = await Promise.all([
        fetchAllAssets({ deleted: false }),
        fetchAllAssets({ deleted: true }),
      ]);
      setAssets(active.items);
      setTrash(deleted.items);
      setError('');
    } catch (err) {
      setError(String((err && err.message) || err));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const stopAudition = useCallback(() => {
    const state = audioRef.current;
    audioRef.current = null;
    if (state) {
      try { state.source.onended = null; state.source.stop(); } catch { /* already stopped */ }
      try { cancelAnimationFrame(state.raf); } catch { /* ignore */ }
    }
    setAudition(null);
    setAuditionLoadingId(null);
    auditionLoadRef.current = false;
  }, []);

  useEffect(() => () => {
    const state = audioRef.current;
    audioRef.current = null;
    if (state) {
      try { state.source.onended = null; state.source.stop(); } catch { /* ignore */ }
      try { cancelAnimationFrame(state.raf); } catch { /* ignore */ }
    }
  }, []);

  const stats = useMemo(() => libraryStats([...assets, ...trash]), [assets, trash]);
  const tags = useMemo(() => tagCounts(assets), [assets]);
  const sourceAssets = scope === 'trash' ? trash : assets;
  const selected = useMemo(() => sourceAssets.find((asset) => asset.id === selectedId) || null, [sourceAssets, selectedId]);
  selectedRef.current = selected;

  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  useEffect(() => {
    const asset = sourceAssets.find((item) => item.id === selectedId);
    setNameDraft(asset ? asset.name : '');
    setNotesDraft(asset ? asset.notes || '' : '');
    setTagDraft('');
    setConfirmPermanent(false);
  }, [selectedId, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    let base = sourceAssets;
    if (scope === 'recent') {
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
      base = base.filter((asset) => Date.parse(asset.createdAt || 0) >= cutoff);
    }
    const options = {
      q: query,
      role: roleFilter,
      tag: tagFilter,
      favorite: scope === 'favorite',
      sort: scope === 'trash' ? 'deleted' : sort,
      deleted: scope === 'trash' ? 'only' : 'exclude',
      limit: 200,
    };
    return filterAndSortAssets(base, options);
  }, [sourceAssets, scope, query, roleFilter, tagFilter, sort]);

  const recentCount = useMemo(() => {
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    return assets.filter((asset) => Date.parse(asset.createdAt || 0) >= cutoff).length;
  }, [assets]);

  const selectAsset = useCallback((asset) => {
    setSelectedId(asset.id);
    setConfirmPermanent(false);
  }, []);

  const patchOne = useCallback(async (asset, patch) => {
    const updated = await patchAsset(asset.id, patch);
    setAssets((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
    setTrash((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
    return updated;
  }, []);

  const patchSelected = useCallback(async (patch, field = '') => {
    if (!selected || selected.deletedAt) return false;
    setSavingField(field);
    try {
      await patchOne(selected, patch);
      return true;
    } catch (err) {
      setNotice({ kind: 'error', text: text('library.saveFailed', { message: String((err && err.message) || err) }) });
      return false;
    } finally {
      setSavingField('');
    }
  }, [selected, patchOne, text]);

  const importFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    setNotice(null);
    let imported = 0;
    let duplicates = 0;
    const failures = [];
    let latestId = null;
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      setImporting({ total: files.length, done: index, current: file.name, stage: 'upload' });
      try {
        let result = await uploadLibraryFile(file, {
          onStage: (stage) => setImporting({ total: files.length, done: index, current: file.name, stage }),
        });
        if (result.asset && !result.asset.role) {
          const inferred = inferRoleFromName(result.asset.name);
          if (inferred) {
            try { result = { ...result, asset: await patchAsset(result.asset.id, { role: inferred }) }; } catch { /* role inference is optional */ }
          }
        }
        if (result.duplicate) duplicates += 1;
        else imported += 1;
        latestId = result.asset.id;
      } catch (err) {
        failures.push(`${file.name}: ${String((err && err.message) || err)}`);
      }
    }
    setImporting(null);
    await refresh({ quiet: true });
    setScope('all');
    if (latestId) setSelectedId(latestId);
    if (failures.length) {
      setNotice({
        kind: 'error',
        text: failures.length === files.length
          ? text('library.importFailed', { detail: failures[0] })
          : text('library.importPartial', { ok: imported + duplicates, failed: failures.length, detail: failures[0] }),
      });
    } else if (duplicates > 0) {
      setNotice({ kind: 'success', text: text('library.importDoneDuplicates', { count: imported, duplicates }) });
    } else {
      setNotice({ kind: 'success', text: text('library.importDone', { count: imported }) });
    }
  }, [refresh, text]);

  const onFileInput = useCallback((event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    importFiles(files);
  }, [importFiles]);

  const onDragEnter = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  }, []);

  const onDragOver = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDragLeave = useCallback((event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  }, []);

  const onDrop = useCallback((event) => {
    if (!event.dataTransfer) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    importFiles(event.dataTransfer.files);
  }, [importFiles]);

  const toggleAudition = useCallback(async (asset) => {
    if (!asset || asset.deletedAt) return;
    const current = audioRef.current;
    if (current && current.id === asset.id) {
      stopAudition();
      return;
    }
    if (auditionLoadRef.current) return;
    stopAudition();
    auditionLoadRef.current = true;
    setAuditionLoadingId(asset.id);
    try {
      const bytes = await fetchAssetBytes(asset.id);
      const buffer = await decodeAudioBuffer(bytes);
      const ctx = getSharedAudioContext();
      try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* playback state below handles it */ }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = 0.9;
      source.connect(gain);
      gain.connect(ctx.destination);
      const duration = buffer.duration;
      const state = { id: asset.id, source, gain, ctx, startedAt: 0, duration, raf: 0 };
      source.onended = () => {
        if (audioRef.current === state) {
          audioRef.current = null;
          setAudition(null);
          setAuditionLoadingId(null);
        }
      };
      source.start();
      state.startedAt = ctx.currentTime;
      audioRef.current = state;
      auditionLoadRef.current = false;
      setAuditionLoadingId(null);
      setAudition({ id: asset.id, pos: 0, duration });
      const tick = () => {
        const active = audioRef.current;
        if (active !== state) return;
        const pos = Math.max(0, Math.min(duration, ctx.currentTime - state.startedAt));
        setAudition({ id: asset.id, pos, duration });
        state.raf = requestAnimationFrame(tick);
      };
      state.raf = requestAnimationFrame(tick);
    } catch (err) {
      audioRef.current = null;
      auditionLoadRef.current = false;
      setAuditionLoadingId(null);
      setAudition(null);
      setNotice({ kind: 'error', text: text('library.auditionFailed', { message: String((err && err.message) || err) }) });
    }
  }, [stopAudition, text]);

  const toggleFavorite = useCallback(async (asset) => {
    try {
      await patchOne(asset, { favorite: !asset.favorite });
    } catch (err) {
      setNotice({ kind: 'error', text: text('library.saveFailed', { message: String((err && err.message) || err) }) });
    }
  }, [patchOne, text]);

  const saveName = useCallback(async () => {
    if (!selected || selected.deletedAt) return;
    const clean = sanitizeDisplayName(nameDraft, selected.name);
    if (clean === selected.name) { setNameDraft(selected.name); return; }
    const ok = await patchSelected({ name: clean }, 'name');
    setNameDraft(ok ? clean : selected.name);
  }, [selected, nameDraft, patchSelected]);

  const saveNotes = useCallback(async () => {
    if (!selected || selected.deletedAt) return;
    if (notesDraft === (selected.notes || '')) return;
    const ok = await patchSelected({ notes: notesDraft }, 'notes');
    if (!ok) setNotesDraft(selected.notes || '');
  }, [selected, notesDraft, patchSelected]);

  const changeRole = useCallback(async (value) => {
    if (!selected || selected.deletedAt) return;
    const ok = await patchSelected({ role: value || null }, 'role');
    if (!ok) return;
  }, [selected, patchSelected]);

  const enqueueTagUpdate = useCallback((mutator) => {
    setSavingField('tags');
    tagQueueRef.current = tagQueueRef.current.then(async () => {
      const latest = selectedRef.current;
      if (!latest || latest.deletedAt) return;
      const updated = await patchAsset(latest.id, { tags: sanitizeTags(mutator(latest.tags || [])) });
      selectedRef.current = updated;
      setAssets((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
      setTrash((prev) => prev.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)));
    }).catch((err) => {
      setNotice({ kind: 'error', text: text('library.saveFailed', { message: String((err && err.message) || err) }) });
    }).finally(() => setSavingField(''));
  }, [text]);

  const addTag = useCallback(() => {
    const draft = sanitizeTags(tagDraft);
    if (!draft.length) { setTagDraft(''); return; }
    setTagDraft('');
    enqueueTagUpdate((tags) => [...tags, ...draft]);
  }, [tagDraft, enqueueTagUpdate]);

  const removeTag = useCallback((tag) => {
    enqueueTagUpdate((tags) => tags.filter((item) => item !== tag));
  }, [enqueueTagUpdate]);

  const trashSelected = useCallback(async () => {
    if (!selected || selected.deletedAt) return;
    if (audition && audition.id === selected.id) stopAudition();
    try {
      await trashLibraryAsset(selected.id);
      setNotice({ kind: 'success', text: text('library.trashed', { name: selected.name }) });
      setSelectedId(null);
      await refresh({ quiet: true });
    } catch (err) {
      if (err && err.code === 'ASSET_IN_USE') {
        setNotice({ kind: 'error', text: text('library.inUse', { count: Number(err.usage) || 0 }) });
      } else {
        setNotice({ kind: 'error', text: text('library.deleteFailed', { message: String((err && err.message) || err) }) });
      }
    }
  }, [selected, audition, stopAudition, refresh, text]);

  const restoreSelected = useCallback(async () => {
    if (!selected || !selected.deletedAt) return;
    try {
      await restoreLibraryAsset(selected.id);
      setNotice({ kind: 'success', text: text('library.restored', { name: selected.name }) });
      setSelectedId(null);
      await refresh({ quiet: true });
    } catch (err) {
      setNotice({ kind: 'error', text: text('library.deleteFailed', { message: String((err && err.message) || err) }) });
    }
  }, [selected, refresh, text]);

  const deletePermanently = useCallback(async () => {
    if (!selected || !selected.deletedAt) return;
    try {
      await deleteLibraryAssetPermanently(selected.id);
      setConfirmPermanent(false);
      setNotice({ kind: 'success', text: text('library.deleted', { name: selected.name }) });
      setSelectedId(null);
      await refresh({ quiet: true });
    } catch (err) {
      if (err && err.code === 'ASSET_IN_USE') {
        setNotice({ kind: 'error', text: text('library.inUse', { count: Number(err.usage) || 0 }) });
      } else {
        setNotice({ kind: 'error', text: text('library.deleteFailed', { message: String((err && err.message) || err) }) });
      }
      setConfirmPermanent(false);
    }
  }, [selected, refresh, text]);

  const addSelected = useCallback((mode) => {
    if (!selected || selected.deletedAt || busy) return;
    stopAudition();
    onAddToTimeline(selected, mode);
  }, [selected, busy, stopAudition, onAddToTimeline]);

  const clearFilters = useCallback(() => {
    setScope('all');
    setQuery('');
    setRoleFilter('');
    setTagFilter('');
  }, []);

  const roleLabel = (role) => text(role ? `library.role.${role}` : 'library.role.none');
  const scopeItems = [
    { id: 'all', label: text('library.scope.all'), count: stats.activeAssets },
    { id: 'favorite', label: text('library.scope.favorite'), count: stats.favorites },
    { id: 'recent', label: text('library.scope.recent'), count: recentCount },
    { id: 'trash', label: text('library.scope.trash'), count: stats.trashAssets },
  ];

  const renderRoleChip = (role) => (
    <span className={`rs-lib-role-chip role-${role || 'none'}`} data-role={role || 'none'}>
      <span className="rs-lib-role-dot" aria-hidden="true" />
      {roleLabel(role)}
    </span>
  );

  const renderCard = (asset) => {
    const playing = audition && audition.id === asset.id;
    const loadingThis = auditionLoadingId === asset.id;
    const displayTags = (asset.tags || []).slice(0, 3);
    return (
      <article
        key={asset.id}
        className={`rs-lib-card${selectedId === asset.id ? ' is-selected' : ''}${playing ? ' is-playing' : ''}${asset.deletedAt ? ' is-deleted' : ''}`}
        tabIndex={0}
        aria-label={`${asset.name} ${roleLabel(asset.role)} ${fmtTime(asset.durationSec || 0)}`}
        onClick={() => selectAsset(asset)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectAsset(asset); }
        }}
      >
        <div className="rs-lib-card-wave" data-role={asset.role || 'none'}>
          <WaveThumb peaks={asset.analysis && asset.analysis.thumbPeaks} />
          {renderRoleChip(asset.role)}
          <button
            type="button"
            className={`rs-lib-fav${asset.favorite ? ' is-on' : ''}`}
            onClick={(event) => { event.stopPropagation(); toggleFavorite(asset); }}
            aria-label={asset.favorite ? text('library.unfavorite') : text('library.favorite')}
            title={asset.favorite ? text('library.unfavorite') : text('library.favorite')}
            aria-pressed={!!asset.favorite}
          >{asset.favorite ? '★' : '☆'}</button>
          {!asset.deletedAt ? (
            <button
              type="button"
              className="rs-lib-play"
              onClick={(event) => { event.stopPropagation(); toggleAudition(asset); }}
              aria-label={playing ? text('library.stopAudition') : text('library.audition')}
              title={playing ? text('library.stopAudition') : text('library.audition')}
            >{loadingThis ? '…' : playing ? '■' : '▶'}</button>
          ) : null}
        </div>
        <div className="rs-lib-card-body">
          <div className="rs-lib-card-name" title={asset.name}>{asset.name}</div>
          <div className="rs-lib-card-meta">
            <span>{asset.durationSec != null ? fmtTime(asset.durationSec) : '—'}</span>
            <span>{formatRate(asset.sampleRate)}</span>
            <span>{asset.channels ? text('library.channelsShort', { count: asset.channels }) : '—'}</span>
            <span>{(asset.ext || '').toUpperCase() || 'AUDIO'}</span>
          </div>
          <div className="rs-lib-card-tags">
            {displayTags.map((tag) => <span key={tag} className="rs-lib-tag">{tag}</span>)}
            {(asset.tags || []).length > 3 ? <span className="rs-lib-tag rs-lib-tag-more">+{(asset.tags || []).length - 3}</span> : null}
            {asset.usageCount > 0 ? <span className="rs-lib-usage">{text('library.usedTimes', { count: asset.usageCount })}</span> : null}
            {asset.deletedAt ? <span className="rs-lib-deleted-chip">{text('library.deletedChip')}</span> : null}
          </div>
        </div>
      </article>
    );
  };

  const renderRow = (asset) => {
    const playing = audition && audition.id === asset.id;
    const loadingThis = auditionLoadingId === asset.id;
    return (
      <div
        key={asset.id}
        className={`rs-lib-row${selectedId === asset.id ? ' is-selected' : ''}${playing ? ' is-playing' : ''}${asset.deletedAt ? ' is-deleted' : ''}`}
        tabIndex={0}
        onClick={() => selectAsset(asset)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectAsset(asset); }
        }}
      >
        <div className="rs-lib-row-wave" data-role={asset.role || 'none'}>
          <WaveThumb peaks={asset.analysis && asset.analysis.thumbPeaks} />
        </div>
        <div className="rs-lib-row-main">
          <div className="rs-lib-row-name">{asset.name}</div>
          <div className="rs-lib-row-sub">{roleLabel(asset.role)} · {asset.durationSec != null ? fmtTime(asset.durationSec) : '—'} · {formatRate(asset.sampleRate)} · {asset.channels ? text('library.channelsShort', { count: asset.channels }) : '—'}</div>
        </div>
        <div className="rs-lib-row-size">{fmtBytes(asset.sizeBytes || 0)}</div>
        <div className="rs-lib-row-actions">
          {!asset.deletedAt ? (
            <button
              type="button"
              className="rs-lib-play rs-lib-play-small"
              onClick={(event) => { event.stopPropagation(); toggleAudition(asset); }}
              aria-label={playing ? text('library.stopAudition') : text('library.audition')}
              title={playing ? text('library.stopAudition') : text('library.audition')}
            >{loadingThis ? '…' : playing ? '■' : '▶'}</button>
          ) : null}
          <button
            type="button"
            className={`rs-lib-fav rs-lib-fav-small${asset.favorite ? ' is-on' : ''}`}
            onClick={(event) => { event.stopPropagation(); toggleFavorite(asset); }}
            aria-label={asset.favorite ? text('library.unfavorite') : text('library.favorite')}
            aria-pressed={!!asset.favorite}
          >{asset.favorite ? '★' : '☆'}</button>
        </div>
      </div>
    );
  };

  const noAssetsAtAll = !loading && !error && assets.length === 0 && trash.length === 0;
  const importStageLabel = importing ? text(`library.stage.${importing.stage}`) : '';
  const selectedPlaying = selected && audition && audition.id === selected.id;
  const selectedLoading = selected && auditionLoadingId === selected.id;

  return (
    <div
      className="rs-lib"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <input
        ref={fileInputRef}
        className="rs-lib-file-input"
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,.opus"
        multiple
        onChange={onFileInput}
        aria-label={text('library.importAria')}
      />

      {importing ? (
        <div className="rs-lib-progress" role="status" aria-live="polite">
          <div className="rs-lib-progress-top">
            <span className="rs-lib-spinner" aria-hidden="true" />
            <span>{text('library.importing', { current: importing.done + 1, total: importing.total, name: importing.current })}</span>
            <span className="rs-lib-progress-stage">{importStageLabel}</span>
          </div>
          <div className="rs-lib-progress-track" aria-hidden="true"><div className="rs-lib-progress-fill" style={{ width: `${Math.round(((importing.done + (importing.stage === 'done' ? 1 : 0.35)) / importing.total) * 100)}%` }} /></div>
        </div>
      ) : null}

      {notice ? (
        <div className={`rs-notice rs-notice-${notice.kind || 'info'}`} role="status" onClick={() => setNotice(null)}>
          {notice.text}
        </div>
      ) : null}

      {error ? (
        <div className="rs-lib-error" role="alert">
          <span>{text('library.loadFailed', { message: error })}</span>
          <button type="button" className="rs-btn rs-btn-small" onClick={() => refresh()}>{text('library.retry')}</button>
        </div>
      ) : null}

      <div className="rs-lib-layout">
        <aside className="rs-lib-side" aria-label={text('library.sidebarAria')}>
          <div className="rs-lib-side-title">{text('library.navTitle')}</div>
          <nav className="rs-lib-nav">
            {scopeItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`rs-lib-nav-item${scope === item.id ? ' is-active' : ''}`}
                aria-pressed={scope === item.id}
                onClick={() => { setScope(item.id); setSelectedId(null); setTagFilter(''); setRoleFilter(''); }}
              >
                <span>{item.label}</span>
                <span className="rs-lib-count">{item.count}</span>
              </button>
            ))}
          </nav>

          <div className="rs-lib-side-title">{text('library.rolesTitle')}</div>
          <div className="rs-lib-role-list">
            <button
              type="button"
              className={`rs-lib-role-item${roleFilter === '' ? ' is-active' : ''}`}
              aria-pressed={roleFilter === ''}
              onClick={() => setRoleFilter('')}
            >
              <span>{text('library.allRoles')}</span>
              <span className="rs-lib-count">{stats.activeAssets}</span>
            </button>
            {ROLE_ORDER.map((role) => (
              <button
                key={role}
                type="button"
                className={`rs-lib-role-item${roleFilter === role ? ' is-active' : ''}`}
                aria-pressed={roleFilter === role}
                onClick={() => setRoleFilter(roleFilter === role ? '' : role)}
              >
                <span className={`rs-lib-role-dot role-${role}`} aria-hidden="true" />
                <span>{text(`library.role.${role}`)}</span>
                <span className="rs-lib-count">{stats.byRole[role] || 0}</span>
              </button>
            ))}
          </div>

          <div className="rs-lib-side-title">{text('library.tagsTitle')}</div>
          <div className="rs-lib-tag-cloud">
            {tags.length === 0 ? <span className="rs-lib-side-empty">{text('library.tagsEmpty')}</span> : null}
            {tags.slice(0, 16).map((item) => (
              <button
                key={item.tag}
                type="button"
                className={`rs-lib-tag-button${tagFilter === item.tag ? ' is-active' : ''}`}
                aria-pressed={tagFilter === item.tag}
                onClick={() => setTagFilter(tagFilter === item.tag ? '' : item.tag)}
              >
                {item.tag}<span>{item.count}</span>
              </button>
            ))}
          </div>
        </aside>

        <section className="rs-lib-main" aria-label={text('library.mainAria')}>
          <div className="rs-lib-toolbar">
            <div className="rs-lib-search-wrap">
              <span className="rs-lib-search-icon" aria-hidden="true">⌕</span>
              <input
                className="rs-input rs-lib-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={text('library.searchPlaceholder')}
                aria-label={text('library.searchAria')}
              />
            </div>
            <div className="rs-lib-toolbar-actions">
              <div className="rs-lib-view-toggle" role="group" aria-label={text('library.viewAria')}>
                <button
                  type="button"
                  className={`rs-lib-view-btn${viewMode === 'grid' ? ' is-active' : ''}`}
                  aria-pressed={viewMode === 'grid'}
                  aria-label={text('library.viewGrid')}
                  title={text('library.viewGrid')}
                  onClick={() => setViewMode('grid')}
                >▦</button>
                <button
                  type="button"
                  className={`rs-lib-view-btn${viewMode === 'list' ? ' is-active' : ''}`}
                  aria-pressed={viewMode === 'list'}
                  aria-label={text('library.viewList')}
                  title={text('library.viewList')}
                  onClick={() => setViewMode('list')}
                >☰</button>
              </div>
              <label className="rs-lib-sort">
                <span>{text('library.sortLabel')}</span>
                <select
                  className="rs-select rs-lib-sort-select"
                  value={scope === 'trash' ? 'deleted' : sort}
                  onChange={(event) => setSort(event.target.value)}
                  disabled={scope === 'trash'}
                  aria-label={text('library.sortAria')}
                >
                  {scope === 'trash' ? <option value="deleted">{text('library.sort.deleted')}</option> : null}
                  <option value="recent">{text('library.sort.recent')}</option>
                  <option value="name">{text('library.sort.name')}</option>
                  <option value="duration">{text('library.sort.duration')}</option>
                  <option value="size">{text('library.sort.size')}</option>
                </select>
              </label>
              <button
                type="button"
                className="rs-btn rs-btn-primary rs-lib-import-btn"
                onClick={() => fileInputRef.current && fileInputRef.current.click()}
                disabled={!!importing}
              >
                ＋ {text('library.importButton')}
              </button>
            </div>
          </div>

          <div className="rs-lib-result-line">
            <span>{text('library.resultCount', { count: filtered.total })}</span>
            {query || roleFilter || tagFilter || scope !== 'all' ? (
              <button type="button" className="rs-link-btn" onClick={clearFilters}>{text('library.clearFilters')}</button>
            ) : null}
          </div>

          {loading && assets.length === 0 && trash.length === 0 ? (
            <div className="rs-lib-state" role="status"><span className="rs-lib-spinner" aria-hidden="true" /><span>{text('library.loading')}</span></div>
          ) : null}

          {!loading && noAssetsAtAll ? (
            <div className="rs-lib-empty">
              <div className="rs-lib-empty-wave" aria-hidden="true"><WaveThumb peaks={null} /></div>
              <h3>{text('library.emptyTitle')}</h3>
              <p>{text('library.emptyHint')}</p>
              <button type="button" className="rs-btn rs-btn-primary" onClick={() => fileInputRef.current && fileInputRef.current.click()}>
                ＋ {text('library.importButton')}
              </button>
              <div className="rs-lib-empty-roles">
                {ROLE_ORDER.map((role) => <span key={role} className={`rs-lib-role-dot role-${role}`} title={text(`library.role.${role}`)} />)}
              </div>
            </div>
          ) : null}

          {!noAssetsAtAll && !loading && filtered.items.length === 0 ? (
            <div className="rs-lib-state">
              <p>{text('library.noResults')}</p>
              <button type="button" className="rs-btn" onClick={clearFilters}>{text('library.clearFilters')}</button>
            </div>
          ) : null}

          {!noAssetsAtAll && filtered.items.length > 0 && viewMode === 'grid' ? (
            <div className="rs-lib-grid">{filtered.items.map(renderCard)}</div>
          ) : null}
          {!noAssetsAtAll && filtered.items.length > 0 && viewMode === 'list' ? (
            <div className="rs-lib-list" role="list">{filtered.items.map(renderRow)}</div>
          ) : null}
        </section>

        <aside className="rs-lib-inspector" aria-label={text('library.inspectorAria')}>
          {!selected ? (
            <div className="rs-lib-inspector-empty">
              <div className="rs-lib-inspector-empty-art" aria-hidden="true"><WaveThumb peaks={null} /></div>
              <h3>{text('library.inspectorEmptyTitle')}</h3>
              <p>{text('library.inspectorEmptyHint')}</p>
            </div>
          ) : (
            <>
              <div className="rs-lib-inspector-wave" data-role={selected.role || 'none'}>
                <WaveThumb peaks={selected.analysis && selected.analysis.thumbPeaks} />
                {audition && audition.id === selected.id ? (
                  <div className="rs-lib-inspector-playhead" style={{ left: `${Math.max(0, Math.min(100, (audition.pos / Math.max(0.001, audition.duration)) * 100))}%` }} aria-hidden="true" />
                ) : null}
              </div>
              <div className="rs-lib-inspector-top">
                <h3 className="rs-lib-inspector-title" title={selected.name}>{selected.name}</h3>
                {!selected.deletedAt ? (
                  <button
                    type="button"
                    className="rs-btn rs-btn-small"
                    onClick={() => toggleAudition(selected)}
                  >{selectedLoading ? '…' : selectedPlaying ? `■ ${text('library.stopAudition')}` : `▶ ${text('library.audition')}`}</button>
                ) : <span className="rs-lib-deleted-chip">{text('library.deletedChip')}</span>}
              </div>
              {selectedPlaying && audition ? (
                <div className="rs-lib-audition-bar" role="progressbar" aria-valuemin={0} aria-valuemax={Math.round(audition.duration)} aria-valuenow={Math.round(audition.pos)}>
                  <div className="rs-lib-audition-fill" style={{ width: `${Math.max(0, Math.min(100, (audition.pos / Math.max(0.001, audition.duration)) * 100))}%` }} />
                  <span className="rs-lib-audition-time">{fmtTime(audition.pos)} / {fmtTime(audition.duration)}</span>
                </div>
              ) : null}

              <div className="rs-lib-inspector-section">
                <div className="rs-lib-inspector-grid">
                  <span>{text('library.meta.duration')}</span><strong>{selected.durationSec != null ? fmtTime(selected.durationSec) : '—'}</strong>
                  <span>{text('library.meta.rate')}</span><strong>{formatRate(selected.sampleRate)}</strong>
                  <span>{text('library.meta.channels')}</span><strong>{selected.channels ? text('library.channelsShort', { count: selected.channels }) : '—'}</strong>
                  <span>{text('library.meta.format')}</span><strong>{(selected.format || selected.ext || '—').toUpperCase()}{selected.bitDepth ? ` · ${selected.bitDepth}-bit` : ''}</strong>
                  <span>{text('library.meta.size')}</span><strong>{fmtBytes(selected.sizeBytes || 0)}</strong>
                  <span>{text('library.meta.peak')}</span><strong>{selected.analysis && Number.isFinite(selected.analysis.peakDb) ? `${Number(selected.analysis.peakDb).toFixed(1)} dBFS` : '—'}</strong>
                  <span>{text('library.meta.lufs')}</span><strong>{selected.analysis && Number.isFinite(selected.analysis.lufs) ? `${Number(selected.analysis.lufs).toFixed(1)} LUFS` : '—'}</strong>
                  <span>{text('library.meta.imported')}</span><strong>{selected.createdAt ? fmtDate(Date.parse(selected.createdAt)) : '—'}</strong>
                </div>
              </div>

              {!selected.deletedAt ? (
                <>
                  <div className="rs-lib-inspector-section">
                    <div className="rs-lib-field-row">
                      <label htmlFor="rs-lib-name">{text('library.field.name')}</label>
                      <input
                        id="rs-lib-name"
                        className="rs-input rs-lib-field-input"
                        type="text"
                        value={nameDraft}
                        maxLength={120}
                        onChange={(event) => setNameDraft(event.target.value)}
                        onBlur={saveName}
                        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
                        aria-label={text('library.field.name')}
                      />
                    </div>
                    <div className="rs-lib-field-row">
                      <label htmlFor="rs-lib-role">{text('library.field.role')}</label>
                      <select
                        id="rs-lib-role"
                        className="rs-select rs-lib-field-input"
                        value={selected.role || ''}
                        onChange={(event) => changeRole(event.target.value)}
                        aria-label={text('library.field.role')}
                      >
                        <option value="">{text('library.role.none')}</option>
                        {ROLE_ORDER.map((role) => <option key={role} value={role}>{text(`library.role.${role}`)}</option>)}
                      </select>
                    </div>
                    <div className="rs-lib-field-row rs-lib-field-row-top">
                      <span className="rs-lib-field-label">{text('library.field.tags')}</span>
                      <div className="rs-lib-edit-tags">
                        {(selected.tags || []).map((tag) => (
                          <span key={tag} className="rs-lib-tag rs-lib-tag-editable">
                            {tag}
                            <button type="button" className="rs-lib-tag-remove" aria-label={text('library.removeTag', { tag })} title={text('library.removeTag', { tag })} onClick={() => removeTag(tag)}>×</button>
                          </span>
                        ))}
                        <input
                          className="rs-input rs-lib-tag-input"
                          type="text"
                          value={tagDraft}
                          onChange={(event) => setTagDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ',' || event.key === '，') { event.preventDefault(); addTag(); }
                          }}
                          onBlur={() => { if (tagDraft.trim()) addTag(); }}
                          placeholder={text('library.field.addTag')}
                          aria-label={text('library.field.addTag')}
                        />
                      </div>
                    </div>
                    <div className="rs-lib-field-row rs-lib-field-row-top">
                      <label htmlFor="rs-lib-notes">{text('library.field.notes')}</label>
                      <textarea
                        id="rs-lib-notes"
                        className="rs-input rs-lib-notes"
                        rows={2}
                        value={notesDraft}
                        maxLength={2000}
                        onChange={(event) => setNotesDraft(event.target.value)}
                        onBlur={saveNotes}
                        onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.blur(); } }}
                        placeholder={text('library.field.notesPlaceholder')}
                        aria-label={text('library.field.notes')}
                      />
                    </div>
                    <div className="rs-lib-inspector-actions">
                      <button
                        type="button"
                        className={`rs-btn rs-btn-small${selected.favorite ? ' rs-lib-fav-active' : ''}`}
                        onClick={() => toggleFavorite(selected)}
                        aria-pressed={!!selected.favorite}
                      >{selected.favorite ? '★' : '☆'} {selected.favorite ? text('library.unfavorite') : text('library.favorite')}</button>
                      {savingField ? <span className="rs-lib-saving" role="status">{text('library.saving')}</span> : null}
                    </div>
                  </div>

                  <div className="rs-lib-inspector-section rs-lib-add-section">
                    <div className="rs-lib-add-title">{text('library.addTitle')}</div>
                    <div className="rs-lib-add-actions">
                      {hasPcm ? (
                        <button type="button" className="rs-btn rs-btn-primary rs-lib-add-btn" disabled={busy} onClick={() => addSelected('replace')}>
                          {text('library.replaceCurrent')}
                        </button>
                      ) : (
                        <button type="button" className="rs-btn rs-btn-primary rs-lib-add-btn" disabled={busy} onClick={() => addSelected('replace')}>
                          {text('library.loadToEditor')}
                        </button>
                      )}
                      {hasPcm ? (
                        <button type="button" className="rs-btn rs-lib-add-btn" disabled={busy} onClick={() => addSelected('append')}>
                          {text('library.appendCurrent')}
                        </button>
                      ) : null}
                    </div>
                    <p className="rs-hint">{text('library.singleTrackHint')}</p>
                  </div>

                  <div className="rs-lib-inspector-section rs-lib-danger-section">
                    <button type="button" className="rs-btn rs-btn-ghost rs-btn-small rs-lib-danger-btn" onClick={trashSelected}>
                      {text('library.trash')}
                    </button>
                  </div>
                </>
              ) : (
                <div className="rs-lib-inspector-section">
                  <p className="rs-hint">{text('library.trashHint')}</p>
                  <div className="rs-lib-inspector-actions">
                    <button type="button" className="rs-btn rs-btn-primary rs-btn-small" onClick={restoreSelected}>{text('library.restore')}</button>
                    {!confirmPermanent ? (
                      <button type="button" className="rs-btn rs-btn-ghost rs-btn-small rs-lib-danger-btn" onClick={() => setConfirmPermanent(true)}>{text('library.deletePermanent')}</button>
                    ) : null}
                  </div>
                  {confirmPermanent ? (
                    <div className="rs-lib-confirm" role="alertdialog" aria-label={text('library.deleteConfirmTitle')}>
                      <p>{text('library.deleteConfirmText', { name: selected.name })}</p>
                      <div className="rs-lib-confirm-actions">
                        <button type="button" className="rs-btn rs-btn-small rs-lib-danger-btn" onClick={deletePermanently}>{text('library.deleteConfirm')}</button>
                        <button type="button" className="rs-btn rs-btn-small" onClick={() => setConfirmPermanent(false)}>{text('library.cancel')}</button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      <div className="rs-lib-statusbar">
        <span>{text('library.statusSummary', { assets: stats.activeAssets, bytes: fmtBytes(stats.activeBytes), trash: stats.trashAssets })}</span>
        {importing ? <span className="rs-lib-status-stage">{importStageLabel}</span> : null}
      </div>

      {dragging ? (
        <div className="rs-lib-dropmask" aria-hidden="true">
          <div className="rs-lib-dropmask-inner">
            <strong>{text('library.dropTitle')}</strong>
            <span>{text('library.dropHint')}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
