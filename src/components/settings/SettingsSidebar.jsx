// src/components/settings/SettingsSidebar.jsx - Left rail of the Settings modal.
//
// Desktop: a fixed 232px vertical rail with a search box and icon + label category buttons
// (active item gets a red rail bar). Mobile: the same tablist collapses into a horizontally
// scrollable chip row so every category stays reachable on a phone.
//
// ARIA: the rail is a `tablist`; each button is a `tab` with roving tabindex and
// ArrowUp/ArrowDown (desktop) / ArrowLeft/ArrowRight (mobile) navigation.
import React, { useRef } from 'react';
import {
  Archive, Captions, Cpu, Database, Download, FastForward, Gauge,
  Layers, MonitorPlay, Network, Rocket, Search, Shield, Volume2, X
} from 'lucide-react';

const ICONS = {
  rocket: Rocket,
  gauge: Gauge,
  database: Database,
  monitor: MonitorPlay,
  fastforward: FastForward,
  captions: Captions,
  volume: Volume2,
  layers: Layers,
  network: Network,
  download: Download,
  shield: Shield,
  cpu: Cpu,
  archive: Archive
};

function categoryLabel(category, lang) {
  if (lang === 'en' && category.labelEn) return category.labelEn;
  return category.label || category.id;
}

export default function SettingsSidebar({
  categories = [],
  activeId,
  onSelect,
  search = '',
  onSearchChange,
  lang = 'zh-TW',
  searchPlaceholder = '搜尋設定',
  counts = {}
}) {
  const tabRefs = useRef(new Map());

  const focusTab = (id) => {
    const el = tabRefs.current.get(id);
    if (el) el.focus();
  };

  const handleKeyDown = (event, index) => {
    const key = event.key;
    const isNext = key === 'ArrowDown' || key === 'ArrowRight';
    const isPrev = key === 'ArrowUp' || key === 'ArrowLeft';
    const isHome = key === 'Home';
    const isEnd = key === 'End';
    if (!isNext && !isPrev && !isHome && !isEnd) return;
    event.preventDefault();

    let nextIndex = index;
    if (isNext) nextIndex = (index + 1) % categories.length;
    if (isPrev) nextIndex = (index - 1 + categories.length) % categories.length;
    if (isHome) nextIndex = 0;
    if (isEnd) nextIndex = categories.length - 1;

    const next = categories[nextIndex];
    if (next) {
      onSelect?.(next.id);
      focusTab(next.id);
    }
  };

  return (
    <div className="flex flex-col w-full lg:w-[232px] lg:shrink-0 lg:h-full lg:border-r border-zinc-800/80">
      {/* Search */}
      <div className="p-2.5 lg:p-3 shrink-0">
        <div className="relative">
          <Search
            className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearchChange?.(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-8 pr-8 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearchChange?.('')}
              aria-label="清除搜尋"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-zinc-500 hover:text-white hover:bg-zinc-800 transition-colors"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Category tabs: vertical rail on desktop, chips on mobile */}
      <div
        role="tablist"
        aria-label="設定分類"
        aria-orientation="vertical"
        className="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-y-auto lg:overflow-x-hidden custom-scrollbar px-2 pb-2 lg:pb-3 flex-nowrap lg:flex-nowrap"
      >
        {categories.map((category, index) => {
          const Icon = ICONS[category.icon] || Gauge;
          const isActive = category.id === activeId;
          const count = counts[category.id] ?? 0;

          return (
            <button
              key={category.id}
              ref={(el) => {
                if (el) tabRefs.current.set(category.id, el);
                else tabRefs.current.delete(category.id);
              }}
              id={`settings-tab-${category.id}`}
              role="tab"
              type="button"
              aria-selected={isActive}
              aria-controls={`settings-panel-${category.id}`}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onSelect?.(category.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              title={categoryLabel(category, lang)}
              className={`relative shrink-0 flex items-center gap-2 px-3 lg:px-2.5 lg:py-2 py-1.5 rounded-xl lg:rounded-lg text-xs font-semibold whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                isActive
                  ? 'bg-[#E50914]/15 text-white lg:bg-zinc-800/80'
                  : 'text-zinc-400 hover:text-white hover:bg-zinc-800/60'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="hidden lg:block absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-full bg-[#E50914]"
                />
              )}
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[#E50914]' : 'text-zinc-500'}`}
                aria-hidden="true"
              />
              <span className="truncate">{categoryLabel(category, lang)}</span>
              {search && count > 0 && (
                <span className="ml-1 shrink-0 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-zinc-800 text-emerald-300">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
