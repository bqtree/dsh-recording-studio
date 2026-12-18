import React from 'react';
import { PRESET_ORDER } from '../shared/effects.js';
import { LUFS_TARGETS } from '../shared/loudness.js';

function Slider({ label, value, display, min, max, step, disabled, onChange }) {
  return (
    <div className="rs-control-row">
      <label>{label}</label>
      <span className="rs-value">{display}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} />
    </div>
  );
}

const dB = (value) => `${Number(value) > 0 ? '+' : ''}${Number(value).toFixed(1)} dB`;
const pct = (value) => `${Math.round(Number(value) * 100)}%`;

/** Right-panel tuning controls; edits the active master ASMR chain. */
export default function TuningPanel({
  t, params, effectsOn, presetId, lufsTarget, disabled, onParamChange, onPresetChange, onToggleEffects, onLufsChange, onResetEffects,
  playing = false, playDisabled = false, onTogglePlay,
}) {
  const text = typeof t === 'function' ? t : (key) => key;
  const off = disabled || !effectsOn;
  return (
    <div className="st-tuning-panel">
      <div className="st-tuning-head">
        <label className="rs-check-row"><span>{text('enableEffects')}</span><input type="checkbox" checked={effectsOn} disabled={disabled} onChange={(event) => onToggleEffects(event.target.checked)} /></label>
        <div className="st-tuning-actions">
          {onTogglePlay ? (
            <button type="button" className="rs-btn rs-btn-small" disabled={playDisabled} onClick={onTogglePlay}>{playing ? text('pause') : text('play')}</button>
          ) : null}
          <button type="button" className="rs-btn rs-btn-ghost rs-btn-small" disabled={disabled} onClick={onResetEffects}>{text('resetEffects')}</button>
        </div>
      </div>
      <div className="rs-preset-row">
        <span className="rs-device-label">{text('preset')}</span>
        <select className="rs-select" aria-label={text('preset')} value={presetId} disabled={off} onChange={(event) => onPresetChange(event.target.value)}>
          {PRESET_ORDER.map((id) => <option key={id} value={id}>{text(`preset.${id}`)}</option>)}
          {presetId === 'custom' ? <option value="custom">{text('preset.custom')}</option> : null}
        </select>
      </div>
      <div className="rs-fx-group">
        <h3 className="rs-fx-group-title">{text('eq')}</h3>
        <Slider label={text('lowcut')} value={params.hpHz} display={params.hpHz === 0 ? text('lowcutOff') : `${params.hpHz} Hz`} min={0} max={200} step={5} disabled={off} onChange={(v) => onParamChange('hpHz', v)} />
        <Slider label={text('low')} value={params.lowDb} display={dB(params.lowDb)} min={-12} max={12} step={0.5} disabled={off} onChange={(v) => onParamChange('lowDb', v)} />
        <Slider label={text('mid')} value={params.midDb} display={dB(params.midDb)} min={-12} max={12} step={0.5} disabled={off} onChange={(v) => onParamChange('midDb', v)} />
        <Slider label={text('high')} value={params.highDb} display={dB(params.highDb)} min={-12} max={12} step={0.5} disabled={off} onChange={(v) => onParamChange('highDb', v)} />
        <Slider label={text('sib')} value={params.sibDb ?? 0} display={dB(params.sibDb ?? 0)} min={-12} max={6} step={0.5} disabled={off} onChange={(v) => onParamChange('sibDb', v)} />
      </div>
      <div className="rs-fx-group">
        <label className="rs-check-row"><span>{text('compressor')}</span><input type="checkbox" checked={!!params.compEnabled} disabled={off} onChange={(event) => onParamChange('compEnabled', event.target.checked)} /></label>
        <Slider label={text('compThreshold')} value={params.compThreshold} display={`${params.compThreshold} dB`} min={-40} max={-6} step={1} disabled={off || !params.compEnabled} onChange={(v) => onParamChange('compThreshold', v)} />
        <Slider label={text('compRatio')} value={params.compRatio} display={`${Number(params.compRatio).toFixed(1)}:1`} min={1} max={12} step={0.5} disabled={off || !params.compEnabled} onChange={(v) => onParamChange('compRatio', v)} />
      </div>
      <div className="rs-fx-group">
        <h3 className="rs-fx-group-title">{text('reverb')}</h3>
        <Slider label={text('reverbDecay')} value={params.reverbDecay} display={`${Number(params.reverbDecay).toFixed(1)} ${text('seconds')}`} min={0.2} max={5} step={0.1} disabled={off} onChange={(v) => onParamChange('reverbDecay', v)} />
        <Slider label={text('reverbWet')} value={params.reverbWet} display={pct(params.reverbWet)} min={0} max={1} step={0.01} disabled={off} onChange={(v) => onParamChange('reverbWet', v)} />
      </div>
      <div className="rs-fx-group">
        <h3 className="rs-fx-group-title">{text('delay')}</h3>
        <Slider label={text('delayTime')} value={params.delayTime} display={`${Number(params.delayTime).toFixed(2)} ${text('seconds')}`} min={0.05} max={0.8} step={0.01} disabled={off} onChange={(v) => onParamChange('delayTime', v)} />
        <Slider label={text('delayFeedback')} value={params.delayFeedback} display={pct(params.delayFeedback)} min={0} max={0.7} step={0.01} disabled={off} onChange={(v) => onParamChange('delayFeedback', v)} />
        <Slider label={text('delayWet')} value={params.delayWet} display={pct(params.delayWet)} min={0} max={1} step={0.01} disabled={off} onChange={(v) => onParamChange('delayWet', v)} />
      </div>
      <div className="rs-fx-group">
        <h3 className="rs-fx-group-title">{text('output')}</h3>
        <Slider label={text('output')} value={params.outputDb} display={dB(params.outputDb)} min={-12} max={12} step={0.5} disabled={off} onChange={(v) => onParamChange('outputDb', v)} />
        <label className="rs-check-row"><span>{text('limiter')}</span><input type="checkbox" checked={!!params.limiter} disabled={off} onChange={(event) => onParamChange('limiter', event.target.checked)} /></label>
      </div>
      <div className="rs-fx-group">
        <h3 className="rs-fx-group-title">{text('lufsTarget')}</h3>
        <select className="rs-select st-lufs-select" value={lufsTarget} onChange={(event) => onLufsChange(Number(event.target.value))} aria-label={text('lufsTarget')}>
          {LUFS_TARGETS.map((value) => <option key={value} value={value}>{value} LUFS</option>)}
        </select>
        <p className="rs-hint">{text('multitrack.effectsHint')}</p>
      </div>
    </div>
  );
}
