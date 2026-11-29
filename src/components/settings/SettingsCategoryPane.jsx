// src/components/settings/SettingsCategoryPane.jsx - Right-hand scroll pane for one category.
//
// Renders the category header, the generic SettingField list, and (for utility categories)
// any bespoke feature surface passed as `children` (R-18 safety, environment manager,
// backup, keyboard shortcuts, ...). Also used for the cross-category search result view.
import React from 'react';
import { Search } from 'lucide-react';
import SettingField from './SettingField.jsx';

export default function SettingsCategoryPane({
  id,
  title,
  description,
  icon: Icon,
  fields = [],
  onChange,
  onPickPath,
  lang = 'zh-TW',
  emptyMessage = '此分類目前沒有可調整的設定。',
  notice = null,
  searchMode = false,
  children
}) {
  return (
    <section
      id={`settings-panel-${id}`}
      role="tabpanel"
      aria-labelledby={`settings-tab-${id}`}
      tabIndex={-1}
      className="flex-1 min-w-0 overflow-y-auto custom-scrollbar px-3 sm:px-5 pb-6 pt-3 focus:outline-none"
    >
      <div className="mb-4">
        <div className="flex items-center gap-2.5">
          {Icon && (
            <span className="p-1.5 rounded-lg bg-zinc-800/80 border border-zinc-700/70 text-[#E50914] shrink-0">
              <Icon className="w-4 h-4" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-white">{title}</h3>
            {description && <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">{description}</p>}
          </div>
        </div>
      </div>

      {notice && (
        <div className="mb-3 rounded-xl border border-amber-700/40 bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-200 break-words">
          {notice}
        </div>
      )}

      {fields.length > 0 && (
        <div className="space-y-2">
          {fields.map(({ key, meta, value, categoryLabel }) => (
            <div key={key}>
              {searchMode && categoryLabel && (
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 px-1 mb-1">
                  {categoryLabel}
                </div>
              )}
              <SettingField
                settingKey={key}
                meta={meta}
                value={value}
                onChange={(next) => onChange?.(key, next)}
                onPickPath={onPickPath}
                lang={lang}
              />
            </div>
          ))}
        </div>
      )}

      {fields.length === 0 && !children && (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-zinc-500">
          <Search className="w-8 h-8 text-zinc-600" aria-hidden="true" />
          <p className="text-xs">{emptyMessage}</p>
        </div>
      )}

      {children}
    </section>
  );
}
