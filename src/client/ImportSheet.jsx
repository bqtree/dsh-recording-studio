import React, { useCallback, useEffect, useRef, useState } from 'react';
import { patchAsset, uploadLibraryFile } from './library-client.js';
import { inferRoleFromName } from '../shared/library-model.js';
import { fmtTime } from './format.js';
import { errorMessage } from './error-text.js';

let rowCounter = 0;
function nextRowKey() { rowCounter += 1; return `row-${Date.now()}-${rowCounter}`; }

function channelLabel(index, total) {
  if (total === 2) return index === 0 ? 'L' : 'R';
  return String(index + 1);
}

/**
 * Reusable "import to timeline" sheet. It uploads/analyzes files into the
 * asset library (dedupe + role inference included) and returns a plan:
 * `{ assets, dest: 'new'|'existing', targetTrackId, startSec, splitChannels }`.
 */
export default function ImportSheet({ t, existingTracks = [], playheadSec = 0, onClose, onImport }) {
  const text = typeof t === 'function' ? t : (key) => key;
  const inputRef = useRef(null);
  const mountedRef = useRef(true);
  const [rows, setRows] = useState([]);
  const [dest, setDest] = useState('new');
  const [targetTrackId, setTargetTrackId] = useState(existingTracks[0] ? existingTracks[0].id : '');
  const [startMode, setStartMode] = useState('playhead');
  const [splitChannels, setSplitChannels] = useState(false);
  const [busyFiles, setBusyFiles] = useState(false);
  const [busyImport, setBusyImport] = useState(false);
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape' && !busyFiles && !busyImport) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busyFiles, busyImport]);

  useEffect(() => {
    if (existingTracks.length === 0) {
      if (dest === 'existing') setDest('new');
      if (targetTrackId) setTargetTrackId('');
    } else if (!existingTracks.some((track) => track.id === targetTrackId)) {
      setTargetTrackId(existingTracks[0].id);
    }
  }, [existingTracks, targetTrackId, dest]);

  const updateRow = useCallback((key, patch) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }, []);

  const processFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    setError('');
    setBusyFiles(true);
    const entries = files.map((file) => ({ key: nextRowKey(), fileName: file.name || 'audio', file, status: 'uploading', asset: null, error: '' }));
    setRows((prev) => [...prev, ...entries]);
    for (const entry of entries) {
      try {
        let result = await uploadLibraryFile(entry.file, {
          onStage: (stage) => { if (mountedRef.current) updateRow(entry.key, { status: stage === 'upload' ? 'uploading' : 'analyzing' }); },
        });
        let asset = result.asset;
        if (asset && !asset.role) {
          const inferred = inferRoleFromName(asset.name);
          if (inferred) {
            try { asset = await patchAsset(asset.id, { role: inferred }); } catch { /* role inference is optional */ }
          }
        }
        if (mountedRef.current) updateRow(entry.key, { status: 'done', asset });
      } catch (err) {
        if (mountedRef.current) updateRow(entry.key, { status: 'error', error: errorMessage(err, text) });
      }
    }
    if (mountedRef.current) setBusyFiles(false);
  }, [updateRow, text]);

  const onFileInput = useCallback((event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    processFiles(files);
  }, [processFiles]);

  const onDrop = useCallback((event) => {
    event.preventDefault();
    setDragOver(false);
    if (event.dataTransfer && event.dataTransfer.files) processFiles(event.dataTransfer.files);
  }, [processFiles]);

  const doneRows = rows.filter((row) => row.status === 'done' && row.asset);
  const startSec = startMode === 'zero' ? 0 : Math.max(0, Number(playheadSec) || 0);
  const targetTrack = existingTracks.find((track) => track.id === targetTrackId) || null;
  const canImport = doneRows.length > 0 && !busyFiles && !busyImport && (dest === 'new' || !!targetTrack);

  const targetLabel = (row) => {
    const asset = row.asset;
    if (!asset) return '—';
    if (dest === 'existing' && targetTrack) return targetTrack.name;
    const channelCount = splitChannels && asset.channels > 1 ? asset.channels : 1;
    if (channelCount === 1) return asset.name;
    return text('multitrack.import.axisCount', { name: asset.name, count: channelCount });
  };

  const submit = async () => {
    if (!canImport) return;
    setBusyImport(true);
    setError('');
    try {
      await onImport({
        assets: doneRows.map((row) => row.asset),
        dest: dest === 'existing' && targetTrack ? 'existing' : 'new',
        targetTrackId: dest === 'existing' && targetTrack ? targetTrack.id : null,
        startSec,
        splitChannels: dest === 'new' && splitChannels,
      });
      if (mountedRef.current) onClose();
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err, text));
    } finally {
      if (mountedRef.current) setBusyImport(false);
    }
  };

  return (
    <div className="mt-modal-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busyFiles && !busyImport) onClose(); }}>
      <div className="mt-import-sheet" role="dialog" aria-modal="true" aria-label={text('multitrack.import.title')}>
        <div className="mt-import-head">
          <div>
            <h2>{text('multitrack.import.title')}</h2>
            <p>{text('multitrack.import.subtitle')}</p>
          </div>
          <button type="button" className="rs-btn rs-btn-small" onClick={onClose} disabled={busyFiles || busyImport} aria-label={text('multitrack.import.close')}>{text('multitrack.import.close')}</button>
        </div>

        <div
          className={`mt-import-drop${dragOver ? ' is-over' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
          onDragLeave={(event) => { event.preventDefault(); setDragOver(false); }}
          onDrop={onDrop}
        >
          <input ref={inputRef} className="mt-import-file-input" type="file" multiple accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm,.opus" onChange={onFileInput} aria-label={text('multitrack.import.pickAria')} />
          <span>{text('multitrack.import.dropHint')}</span>
          <button type="button" className="rs-btn rs-btn-primary rs-btn-small" disabled={busyFiles} onClick={() => inputRef.current && inputRef.current.click()}>{text('multitrack.import.pick')}</button>
        </div>

        <div className="mt-import-option-grid">
          <div className="mt-import-option-block" role="group" aria-label={text('multitrack.import.destLabel')}>
            <span className="mt-import-option-title">{text('multitrack.import.destLabel')}</span>
            <div className="mt-import-pills">
              <button type="button" className={`mt-pill${dest === 'new' ? ' is-active' : ''}`} aria-pressed={dest === 'new'} onClick={() => setDest('new')}>{text('multitrack.import.destNew')}</button>
              <button type="button" className={`mt-pill${dest === 'existing' ? ' is-active' : ''}`} aria-pressed={dest === 'existing'} disabled={existingTracks.length === 0} onClick={() => setDest('existing')}>{text('multitrack.import.destExisting')}</button>
            </div>
            {dest === 'existing' ? (
              <label className="mt-import-select-row">
                <span>{text('multitrack.import.targetTrack')}</span>
                <select className="rs-select mt-select" value={targetTrackId} onChange={(event) => setTargetTrackId(event.target.value)} aria-label={text('multitrack.import.targetTrack')}>
                  {existingTracks.map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
                </select>
              </label>
            ) : null}
          </div>

          <div className="mt-import-option-block" role="group" aria-label={text('multitrack.import.startLabel')}>
            <span className="mt-import-option-title">{text('multitrack.import.startLabel')}</span>
            <div className="mt-import-pills">
              <button type="button" className={`mt-pill${startMode === 'playhead' ? ' is-active' : ''}`} aria-pressed={startMode === 'playhead'} onClick={() => setStartMode('playhead')}>{text('multitrack.import.startPlayhead', { time: fmtTime(startSec) })}</button>
              <button type="button" className={`mt-pill${startMode === 'zero' ? ' is-active' : ''}`} aria-pressed={startMode === 'zero'} onClick={() => setStartMode('zero')}>{text('multitrack.import.startZero')}</button>
            </div>
          </div>

          <div className="mt-import-option-block" role="group" aria-label={text('multitrack.import.channelLabel')}>
            <span className="mt-import-option-title">{text('multitrack.import.channelLabel')}</span>
            <label className="mt-import-check">
              <input type="checkbox" checked={splitChannels && dest === 'new'} disabled={dest !== 'new'} onChange={(event) => setSplitChannels(event.target.checked)} />
              <span>{text('multitrack.import.splitChannels')}</span>
            </label>
            <span className="mt-import-option-hint">{text('multitrack.import.splitHint')}</span>
          </div>
        </div>

        {rows.length > 0 ? (
          <div className="mt-import-table" role="table" aria-label={text('multitrack.import.filesAria')}>
            <div className="mt-import-row mt-import-row-head" role="row">
              <span>{text('multitrack.import.colFile')}</span>
              <span>{text('multitrack.import.colTarget')}</span>
              <span>{text('multitrack.import.colInfo')}</span>
              <span>{text('multitrack.import.colStatus')}</span>
              <span aria-hidden="true" />
            </div>
            {rows.map((row) => (
              <div className={`mt-import-row${row.status === 'error' ? ' is-error' : ''}`} role="row" key={row.key}>
                <span className="mt-import-file" title={row.fileName}>{row.fileName}</span>
                <span title={targetLabel(row)}>{targetLabel(row)}</span>
                <span className="mt-import-info">{row.asset ? text('multitrack.import.info', { duration: fmtTime(row.asset.durationSec || 0), channels: row.asset.channels || 1 }) : '—'}</span>
                <span className="mt-import-status">
                  {row.status === 'uploading' ? text('multitrack.import.statusUploading') : null}
                  {row.status === 'analyzing' ? text('multitrack.import.statusAnalyzing') : null}
                  {row.status === 'done' ? text('multitrack.import.statusDone') : null}
                  {row.status === 'error' ? text('multitrack.import.statusError') : null}
                </span>
                <button type="button" className="rs-link-btn mt-import-remove" aria-label={text('multitrack.import.remove', { name: row.fileName })} disabled={busyFiles} onClick={() => setRows((prev) => prev.filter((item) => item.key !== row.key))}>×</button>
                {row.status === 'error' ? <span className="mt-import-error" role="alert">{row.error}</span> : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-import-empty">{text('multitrack.import.empty')}</div>
        )}

        {error ? <div className="rs-notice rs-notice-error" role="alert">{error}</div> : null}
        <div className="mt-import-foot">
          <span className="rs-hint">{text('multitrack.import.footHint', { count: doneRows.length })}</span>
          <div className="mt-import-actions">
            <button type="button" className="rs-btn" disabled={busyFiles || busyImport} onClick={onClose}>{text('multitrack.import.cancel')}</button>
            <button type="button" className="rs-btn rs-btn-primary" disabled={!canImport} onClick={submit}>{busyImport ? text('multitrack.import.importing') : text('multitrack.import.confirm', { count: doneRows.length })}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
