// src/components/settings/SettingField.jsx - Generic control renderer for one app setting.
//
// One field = label + description + control + optional "restart required" badge.
// Supported controls: toggle | select | number | slider | text | path | color | priority-list.
import React from 'react';
import { ChevronDown, ChevronUp, Folder, RotateCcw } from 'lucide-react';
import { SOURCE_IDS, SOURCE_LABELS } from '../../utils/appSettings.js';

function fieldLabel(meta, lang) {
  if (!meta) return '';
  if (lang === 'en' && meta.labelEn) return meta.labelEn;
  return meta.label || '';
}

function FieldHeader({ settingKey, meta, lang, labelId, showRestart = true }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <label
          id={labelId}
          htmlFor={`setting-control-${settingKey}`}
          className="block text-xs font-bold text-white cursor-pointer"
        >
          {fieldLabel(meta, lang)}
        </label>
        {meta?.description && (
          <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">{meta.description}</p>
        )}
      </div>
      {showRestart && meta?.restartRequired && (
        <span
          className="shrink-0 inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-600/50 bg-amber-950/40 text-amber-300"
          title="此設定需要重新啟動 AniFlix 才會生效"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          需重啟
        </span>
      )}
    </div>
  );
}

function ToggleControl({ settingKey, value, onChange, labelId }) {
  const checked = Boolean(value);
  return (
    <button
      id={`setting-control-${settingKey}`}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelId}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
        checked ? 'bg-emerald-500' : 'bg-zinc-700'
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ease-in-out ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

function SelectControl({ settingKey, meta, value, onChange }) {
  return (
    <select
      id={`setting-control-${settingKey}`}
      value={String(value ?? '')}
      onChange={(event) => onChange(event.target.value)}
      className="w-full sm:w-auto sm:min-w-[190px] sm:max-w-[260px] bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] cursor-pointer"
    >
      {(meta.options || []).map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

function NumberControl({ settingKey, meta, value, onChange }) {
  const min = typeof meta.min === 'number' ? meta.min : undefined;
  const max = typeof meta.max === 'number' ? meta.max : undefined;
  const step = typeof meta.step === 'number' ? meta.step : 1;
  const numeric = Number(value);

  return (
    <div className="flex items-center gap-2 w-full sm:w-auto">
      <input
        id={`setting-control-${settingKey}`}
        type="number"
        inputMode="numeric"
        value={Number.isFinite(numeric) ? numeric : ''}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = event.target.value === '' ? 0 : Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
        className="w-full sm:w-28 bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
      />
      {meta.unit && <span className="text-[11px] text-zinc-400 font-mono">{meta.unit}</span>}
    </div>
  );
}

function SliderControl({ settingKey, meta, value, onChange }) {
  const numeric = Number(value);
  const min = typeof meta.min === 'number' ? meta.min : 0;
  const max = typeof meta.max === 'number' ? meta.max : 100;
  const step = typeof meta.step === 'number' ? meta.step : 1;

  return (
    <div className="flex items-center gap-3 w-full max-w-[280px]">
      <input
        id={`setting-control-${settingKey}`}
        type="range"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(numeric) ? numeric : min}
        onChange={(event) => onChange(Number(event.target.value))}
        className="flex-1 accent-[#E50914] cursor-pointer"
      />
      <span className="w-16 shrink-0 text-right text-xs font-mono font-bold text-emerald-300">
        {Number.isFinite(numeric) ? numeric : min}{meta.unit || ''}
      </span>
    </div>
  );
}

function TextControl({ settingKey, meta, value, onChange }) {
  return (
    <input
      id={`setting-control-${settingKey}`}
      type="text"
      value={typeof value === 'string' ? value : ''}
      placeholder={meta.placeholder || ''}
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => onChange(event.target.value)}
      className="w-full max-w-[360px] bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-zinc-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
    />
  );
}

function PathControl({ settingKey, meta, value, onChange, onPickPath }) {
  const current = typeof value === 'string' ? value : '';
  return (
    <div className="flex flex-col sm:flex-row gap-2 w-full">
      <input
        id={`setting-control-${settingKey}`}
        type="text"
        value={current}
        placeholder={meta.placeholder || '選擇或輸入資料夾路徑'}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        className="flex-1 min-w-0 bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-xs text-white font-mono placeholder-zinc-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
      />
      <button
        type="button"
        onClick={() => onPickPath?.(settingKey)}
        className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-bold text-zinc-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
      >
        <Folder className="w-3.5 h-3.5" aria-hidden="true" />
        選擇資料夾
      </button>
    </div>
  );
}

function ColorControl({ settingKey, value, onChange }) {
  const current = /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value).toUpperCase() : '#FFFFFF';
  return (
    <div className="flex items-center gap-2">
      <input
        id={`setting-control-${settingKey}`}
        type="color"
        value={current}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        className="h-9 w-12 cursor-pointer rounded-lg border border-zinc-700 bg-zinc-950 p-0.5"
      />
      <input
        type="text"
        value={current}
        aria-label="顏色色碼"
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        className="w-24 bg-zinc-950 border border-zinc-700 rounded-xl px-2.5 py-2 text-xs text-white font-mono uppercase focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
      />
    </div>
  );
}

function PriorityListControl({ settingKey, value, onChange, labelId }) {
  const list = Array.isArray(value) && value.length > 0 ? value.filter(id => SOURCE_IDS.includes(id)) : [];
  // Always show every known source: known ids first in the saved order, then any missing ones.
  const ordered = [...list, ...SOURCE_IDS.filter(id => !list.includes(id))];

  const move = (index, direction) => {
    const next = [...ordered];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <ul
      id={`setting-control-${settingKey}`}
      role="group"
      aria-labelledby={labelId}
      className="w-full max-w-[420px] space-y-1.5"
    >
      {ordered.map((sourceId, index) => (
        <li
          key={sourceId}
          className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="w-5 shrink-0 text-[10px] font-mono font-bold text-zinc-500">{index + 1}.</span>
            <span className="text-xs font-semibold text-zinc-200 truncate">
              {SOURCE_LABELS[sourceId] || sourceId}
            </span>
          </span>
          <span className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => move(index, -1)}
              disabled={index === 0}
              aria-label={`將 ${SOURCE_LABELS[sourceId] || sourceId} 上移`}
              className="p-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            >
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => move(index, 1)}
              disabled={index === ordered.length - 1}
              aria-label={`將 ${SOURCE_LABELS[sourceId] || sourceId} 下移`}
              className="p-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            >
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * @param {object} props
 * @param {string} props.settingKey
 * @param {object} props.meta            entry from SETTING_META
 * @param {*} props.value                current value
 * @param {(value:*) => void} props.onChange
 * @param {(key:string) => void} [props.onPickPath]
 * @param {'zh-TW'|'zh-CN'|'ja'|'en'} [props.lang]
 */
export default function SettingField({ settingKey, meta, value, onChange, onPickPath, lang = 'zh-TW' }) {
  if (!meta) return null;

  const labelId = `setting-label-${settingKey}`;
  const control = meta.control || (
    meta.type === 'boolean' ? 'toggle'
      : meta.type === 'enum' ? 'select'
        : meta.type === 'number' ? 'number'
          : meta.type === 'color' ? 'color'
            : meta.type === 'path' ? 'path'
              : meta.type === 'array' ? 'priority-list'
                : 'text'
  );

  const isInlineControl = control === 'toggle' || control === 'select';

  return (
    <div
      className={`rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-3.5 py-3 ${
        control === 'priority-list' ? '' : 'sm:flex sm:items-start sm:justify-between sm:gap-5'
      }`}
      data-setting-key={settingKey}
    >
      <div className={control === 'priority-list' ? 'mb-2' : 'min-w-0 flex-1'}>
        <FieldHeader settingKey={settingKey} meta={meta} lang={lang} labelId={labelId} />
      </div>

      <div className={`mt-2.5 ${isInlineControl ? 'sm:mt-0 sm:shrink-0' : 'sm:mt-0 sm:shrink-0'}`}>
        {control === 'toggle' && (
          <ToggleControl settingKey={settingKey} value={value} onChange={onChange} labelId={labelId} />
        )}
        {control === 'select' && (
          <SelectControl settingKey={settingKey} meta={meta} value={value} onChange={onChange} />
        )}
        {control === 'number' && (
          <NumberControl settingKey={settingKey} meta={meta} value={value} onChange={onChange} />
        )}
        {control === 'slider' && (
          <SliderControl settingKey={settingKey} meta={meta} value={value} onChange={onChange} />
        )}
        {control === 'text' && (
          <TextControl settingKey={settingKey} meta={meta} value={value} onChange={onChange} />
        )}
        {control === 'path' && (
          <PathControl
            settingKey={settingKey}
            meta={meta}
            value={value}
            onChange={onChange}
            onPickPath={onPickPath}
          />
        )}
        {control === 'color' && (
          <ColorControl settingKey={settingKey} value={value} onChange={onChange} />
        )}
        {control === 'priority-list' && (
          <PriorityListControl
            settingKey={settingKey}
            value={value}
            onChange={onChange}
            labelId={labelId}
          />
        )}
      </div>
    </div>
  );
}
