import React, { useState, useEffect, useRef } from 'react';
import { 
  Search, Download, X, Settings, Heart, Bell,
  Clock, Trash2, Flame, History, Compass, Globe, ChevronDown, Check,
  Clipboard, Sparkles, Swords, Star, Menu, CalendarDays, Sun, Moon
} from 'lucide-react';
import { SUPPORTED_LANGS } from '../utils/i18n';
import { 
  getStoredNotifications, 
  markAllNotificationsAsRead, 
  clearAllNotifications,
  getNotificationPermission,
  requestNotificationPermission,
  isDesktopApp,
  isDesktopNotificationsEnabled,
  setDesktopNotificationsEnabled
} from '../utils/notifications.js';
import { toCachedImageUrl } from '../utils/image.js';

const POPULAR_SEARCHES = [
  'Solo Leveling',
  'Demon Slayer',
  'One Piece',
  'Jujutsu Kaisen',
  'Attack on Titan',
  'Chainsaw Man',
  'Bleach'
];

function Navbar({ 
  onSearch, 
  searchQuery, 
  activeDownloadsCount, 
  onOpenDownloads,
  onOpenSettings,
  onOpenUserProfile,
  currentUser,
  onOpenAnime = () => {},
  activeTab,
  setActiveTab,
  favoritesCount = 0,
  watchHistoryCount = 0,
  currentLang = 'zh-TW',
  onSelectLang = () => {},
  t = (k) => k,
  theme = 'dark',
  onToggleTheme = () => {},
  enableBackdropBlur = false
}) {
  const [isScrolled, setIsScrolled] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [showLangMenu, setShowLangMenu] = useState(false);
  const [showDiscoverMenu, setShowDiscoverMenu] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const headerRef = useRef(null);
  const lastScrolledRef = useRef(false);
  const langContainerRef = useRef(null);
  const discoverContainerRef = useRef(null);
  const discoverHoverTimerRef = useRef(null);
  const langHoverTimerRef = useRef(null);
  const searchHoverTimerRef = useRef(null);
  const searchInputRef = useRef(null);
  const [searchHistory, setSearchHistory] = useState(() => {
    try {
      const saved = localStorage.getItem('aniflix_search_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [showHistoryDropdown, setShowHistoryDropdown] = useState(false);
  const searchContainerRef = useRef(null);

  // Live typeahead: real anime matches (Japanese / English / Chinese / short names).
  const [suggestions, setSuggestions] = useState([]);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);

  useEffect(() => {
    const q = searchQuery.trim();
    setActiveSuggestion(-1);
    if (!q) {
      setSuggestions([]);
      setIsLoadingSuggestions(false);
      return;
    }
    let cancelled = false;
    setIsLoadingSuggestions(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(q)}&limit=8`);
        const data = await res.json();
        if (!cancelled) setSuggestions(Array.isArray(data?.data) ? data.data : []);
      } catch {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setIsLoadingSuggestions(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const animeDisplayTitle = (anime) => (
    anime?.titleZhTW || anime?.titleZh || anime?.titleZhCN ||
    anime?.title?.chinese || anime?.title?.english || anime?.title?.romaji || anime?.title?.native || ''
  );

  const animeAltTitle = (anime) => {
    const primary = animeDisplayTitle(anime);
    const pool = [anime?.title?.romaji, anime?.title?.english, anime?.title?.native];
    return pool.find(t => t && t !== primary) || '';
  };

  const handleSelectSuggestion = (anime) => {
    if (!anime) return;
    const title = animeDisplayTitle(anime);
    if (title) saveToHistory(title);
    setShowHistoryDropdown(false);
    setActiveSuggestion(-1);
    onOpenAnime(anime);
  };

  // Notification center state
  const [notifications, setNotifications] = useState(() => getStoredNotifications());
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [showNotificationsDropdown, setShowNotificationsDropdown] = useState(false);
  const [notifPermission, setNotifPermission] = useState(() => getNotificationPermission());
  const [desktopNotificationsOn, setDesktopNotificationsOn] = useState(() => isDesktopNotificationsEnabled());
  const notifDropdownRef = useRef(null);

  useEffect(() => {
    const handleUpdate = () => {
      const items = getStoredNotifications();
      setNotifications(items);
      // Announce the newest item politely so screen-reader users hear new arrivals.
      if (items[0]) setLiveAnnouncement(`${items[0].title}。${items[0].body || ''}`);
    };
    window.addEventListener('aniflix:notification', handleUpdate);
    window.addEventListener('aniflix:notification_read', handleUpdate);
    return () => {
      window.removeEventListener('aniflix:notification', handleUpdate);
      window.removeEventListener('aniflix:notification_read', handleUpdate);
    };
  }, []);

  const unreadCount = notifications.filter(n => !n.read).length;

  useEffect(() => {
    const handleClickOutsideNotif = (e) => {
      if (notifDropdownRef.current && !notifDropdownRef.current.contains(e.target)) {
        setShowNotificationsDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutsideNotif);
    return () => document.removeEventListener('mousedown', handleClickOutsideNotif);
  }, []);

  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof document === 'undefined') return undefined;
    const updateHeight = () => {
      const rect = el.getBoundingClientRect();
      const h = Math.ceil(el.offsetHeight || rect.height || 64);
      const bottom = Math.ceil(rect.bottom || h);
      if (h > 0) {
        document.documentElement.style.setProperty('--navbar-h', `${h}px`);
      }
      if (bottom > 0) {
        document.documentElement.style.setProperty('--chrome-top-h', `${bottom}px`);
      }
    };
    updateHeight();
    const rafId = requestAnimationFrame(updateHeight);
    const fontsReady = document.fonts?.ready;
    if (fontsReady && typeof fontsReady.then === 'function') {
      fontsReady.then(updateHeight).catch(() => {});
    }
    window.addEventListener('resize', updateHeight, { passive: true });
    window.visualViewport?.addEventListener?.('resize', updateHeight, { passive: true });
    const unsubZoom = typeof window !== 'undefined' && window.aniflixDesktop?.onZoomChange
      ? window.aniflixDesktop.onZoomChange(() => requestAnimationFrame(updateHeight))
      : null;
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateHeight);
      observer.observe(el);
    }
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateHeight);
      window.visualViewport?.removeEventListener?.('resize', updateHeight);
      try { unsubZoom?.(); } catch {}
      try { observer?.disconnect(); } catch {}
    };
  }, []);

  useEffect(() => () => {
    clearTimeout(discoverHoverTimerRef.current);
    clearTimeout(langHoverTimerRef.current);
    clearTimeout(searchHoverTimerRef.current);
  }, []);

  useEffect(() => {
    const handleScroll = () => {
      const next = window.scrollY > 25;
      if (next !== lastScrolledRef.current) {
        lastScrolledRef.current = next;
        setIsScrolled(next);
      }
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setShowHistoryDropdown(false);
        if (!searchQuery) {
          setIsSearchOpen(false);
        }
      }
      if (langContainerRef.current && !langContainerRef.current.contains(e.target)) {
        setShowLangMenu(false);
      }
      if (discoverContainerRef.current && !discoverContainerRef.current.contains(e.target)) {
        setShowDiscoverMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [searchQuery]);

  const saveToHistory = (query) => {
    const trimmed = query.trim();
    if (!trimmed || trimmed.length < 2) return;
    setSearchHistory(prev => {
      const filtered = prev.filter(item => item.toLowerCase() !== trimmed.toLowerCase());
      const updated = [trimmed, ...filtered].slice(0, 10);
      try {
        localStorage.setItem('aniflix_search_history', JSON.stringify(updated));
      } catch (e) {
        console.error(e);
      }
      return updated;
    });
  };

  // Auto-save search history when user pauses typing a query >= 2 chars
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || trimmed.length < 2) return;
    const timer = setTimeout(() => {
      saveToHistory(trimmed);
    }, 1200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      setShowHistoryDropdown(true);
      setActiveSuggestion(prev => (prev + 1) % suggestions.length);
      return;
    }
    if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault();
      setActiveSuggestion(prev => (prev - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (e.key === 'Escape') {
      setShowHistoryDropdown(false);
      setActiveSuggestion(-1);
      return;
    }
    if (e.key === 'Enter') {
      if (activeSuggestion >= 0 && suggestions[activeSuggestion]) {
        e.preventDefault();
        handleSelectSuggestion(suggestions[activeSuggestion]);
        return;
      }
      if (searchQuery.trim()) {
        saveToHistory(searchQuery);
        setShowHistoryDropdown(false);
      }
    }
  };

  const handleSelectHistory = (item) => {
    onSearch(item);
    saveToHistory(item);
    setShowHistoryDropdown(false);
  };

  const handleRemoveHistoryItem = (e, itemToRemove) => {
    e.stopPropagation();
    setSearchHistory(prev => {
      const updated = prev.filter(item => item !== itemToRemove);
      try {
        localStorage.setItem('aniflix_search_history', JSON.stringify(updated));
      } catch (e) {
        console.error(e);
      }
      return updated;
    });
  };

  const handleClearHistory = (e) => {
    e.stopPropagation();
    setSearchHistory([]);
    try {
      localStorage.removeItem('aniflix_search_history');
    } catch (e) {
      console.error(e);
    }
  };

  const matchingHistory = searchQuery.trim()
    ? searchHistory.filter(item => item.toLowerCase().includes(searchQuery.toLowerCase()))
    : searchHistory;

  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        const query = text.trim();
        onSearch(query);
        saveToHistory(query);
        setIsSearchOpen(true);
        setShowHistoryDropdown(false);
      }
    } catch (err) {
      console.warn('Clipboard read failed:', err);
    }
  };

  const isDiscoverActive = ['trending', 'upcoming', 'top-rated', 'Action', 'Fantasy'].includes(activeTab);
  const discoverLabels = {
    'trending': t('trending'),
    'upcoming': t('upcoming'),
    'top-rated': t('topRated'),
    'Action': t('action'),
    'Fantasy': t('fantasy')
  };

  return (
    <>
    {/* Polite status region: new notifications and their text are announced once. */}
    <div role="status" aria-live="polite" className="sr-only">
      {liveAnnouncement}
    </div>
    <header ref={headerRef} className={`app-header fixed top-0 left-0 right-0 z-50 transition-[background-color,border-color,box-shadow] duration-200 px-2.5 sm:px-4 lg:px-6 2xl:px-8 max-w-full overflow-x-clip py-2.5 sm:py-3 ${
      enableBackdropBlur ? '' : 'bg-[#0e0e11]'
    } ${
      isScrolled 
        ? 'border-b border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.7)]' 
        : 'border-b border-white/[0.05] shadow-[0_4px_30px_rgba(0,0,0,0.4)]'
    } flex items-center justify-between gap-2`}>
      {enableBackdropBlur && (
        <div
          aria-hidden="true"
          className={`absolute inset-0 -z-10 pointer-events-none backdrop-blur-xl ${
            theme === 'light' ? 'bg-transparent' : 'bg-[#0e0e11]/85'
          }`}
        />
      )}
      {/* Top subtle ambient highlight */}
      <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-red-500/30 to-transparent pointer-events-none" />

      {/* Brand + Left Nav */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        {/* Hamburger - mobile only */}
        <button
          className="lg:hidden p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          onClick={() => setShowMobileMenu(v => !v)}
          aria-label="Menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => { setActiveTab('home'); onSearch(''); setShowMobileMenu(false); }}
          aria-label="AniFlix — 回到首頁 / Home"
          className="flex items-center gap-2 cursor-pointer group select-none shrink-0 rounded-lg focus-visible:ring-2 focus-visible:ring-[#E50914] focus-visible:outline-none"
        >
          <div className="relative">
            <img 
              src="/icon.png" 
              alt="AniFlix Logo" 
              width="32"
              height="32"
              loading="eager"
              decoding="async"
              style={{ aspectRatio: '1/1' }}
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl shadow-md shadow-red-600/20 group-hover:scale-105 group-hover:shadow-red-600/40 transition-[transform,box-shadow] object-cover ring-1 ring-white/10" 
            />
          </div>
          <span className="max-[420px]:hidden text-xl sm:text-2xl font-black tracking-wider bg-gradient-to-r from-red-500 via-rose-400 to-amber-200 bg-clip-text text-transparent uppercase drop-shadow group-hover:brightness-110 transition-[filter]">
            AniFlix
          </span>
          <span className="hidden xl:inline-flex items-center text-[10px] tracking-wider bg-red-500/10 text-red-400 px-2 py-0.5 rounded-full border border-red-500/25 font-bold font-mono shadow-sm">
            v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.4.8'}
          </span>
        </button>

        {/* Primary Navigation Pills — desktop only */}
        <nav className="hidden lg:flex items-center gap-1 xl:gap-1.5 p-1 rounded-full bg-white/[0.03] border border-white/[0.06]">
          <button 
            onClick={() => { setActiveTab('home'); onSearch(''); }}
            className={`whitespace-nowrap shrink-0 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color,box-shadow] ${
              activeTab === 'home' && !searchQuery 
                ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            {t('home')}
          </button>

          {/* Discover Dropdown (expands on hover or press) */}
          <div
            className="relative"
            ref={discoverContainerRef}
            onMouseEnter={() => {
              clearTimeout(discoverHoverTimerRef.current);
              setShowDiscoverMenu(true);
            }}
            onMouseLeave={() => {
              clearTimeout(discoverHoverTimerRef.current);
              discoverHoverTimerRef.current = setTimeout(() => setShowDiscoverMenu(false), 160);
            }}
          >
            <button
              type="button"
              onClick={() => setShowDiscoverMenu(v => !v)}
              className={`whitespace-nowrap shrink-0 flex items-center gap-1 xl:gap-1.5 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color,box-shadow] ${
                isDiscoverActive 
                  ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              <span>{isDiscoverActive ? discoverLabels[activeTab] || t('discover') || 'Discover' : (t('discover') || 'Discover')}</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${showDiscoverMenu ? 'rotate-180 text-white' : 'text-zinc-400'}`} />
            </button>

            {showDiscoverMenu && (
              <div className={`absolute left-0 top-full mt-2 w-48 border border-white/[0.1] rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] p-1.5 z-50 animate-in fade-in zoom-in-95 ${
                enableBackdropBlur ? 'bg-[#16161a]/92 backdrop-blur-2xl' : 'bg-[#16161a]'
              }`}>
                <button
                  onClick={() => { setActiveTab('trending'); onSearch(''); setShowDiscoverMenu(false); }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors flex items-center gap-2.5 ${
                    activeTab === 'trending' ? 'bg-[#E50914] text-white font-bold shadow-md shadow-red-600/30' : 'text-zinc-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  <span>{t('trending')}</span>
                </button>
                <button
                  onClick={() => { setActiveTab('upcoming'); onSearch(''); setShowDiscoverMenu(false); }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors flex items-center gap-2.5 ${
                    activeTab === 'upcoming' ? 'bg-[#E50914] text-white font-bold shadow-md shadow-red-600/30' : 'text-zinc-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{t('upcoming')}</span>
                </button>
                <button
                  onClick={() => { setActiveTab('top-rated'); onSearch(''); setShowDiscoverMenu(false); }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors flex items-center gap-2.5 ${
                    activeTab === 'top-rated' ? 'bg-[#E50914] text-white font-bold shadow-md shadow-red-600/30' : 'text-zinc-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Star className="w-3.5 h-3.5 text-yellow-400 fill-yellow-400" />
                  <span>{t('topRated')}</span>
                </button>
                <div className="border-t border-white/[0.08] my-1 mx-1"></div>
                <button
                  onClick={() => { setActiveTab('Action'); onSearch(''); setShowDiscoverMenu(false); }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors flex items-center gap-2.5 ${
                    activeTab === 'Action' ? 'bg-[#E50914] text-white font-bold shadow-md shadow-red-600/30' : 'text-zinc-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Swords className="w-3.5 h-3.5 text-rose-400" />
                  <span>{t('action')}</span>
                </button>
                <button
                  onClick={() => { setActiveTab('Fantasy'); onSearch(''); setShowDiscoverMenu(false); }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors flex items-center gap-2.5 ${
                    activeTab === 'Fantasy' ? 'bg-[#E50914] text-white font-bold shadow-md shadow-red-600/30' : 'text-zinc-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                  <span>{t('fantasy')}</span>
                </button>
              </div>
            )}
          </div>

          <button 
            onClick={() => { setActiveTab('catalog'); onSearch(''); }}
            className={`whitespace-nowrap shrink-0 flex items-center gap-1.5 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color,box-shadow] ${
              activeTab === 'catalog' 
                ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            <Compass className="w-3.5 h-3.5 text-amber-400" />
            <span>{t('catalog')}</span>
          </button>
          <button 
            onClick={() => { setActiveTab('schedule'); onSearch(''); }}
            aria-current={activeTab === 'schedule' ? 'page' : undefined}
            className={`whitespace-nowrap shrink-0 flex items-center gap-1.5 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color] duration-150 ${
              activeTab === 'schedule' 
                ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5 text-cyan-400" />
            <span>{t('schedule')}</span>
          </button>
          <button 
            onClick={() => { setActiveTab('favorites'); onSearch(''); }}
            className={`whitespace-nowrap shrink-0 flex items-center gap-1.5 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color,box-shadow] ${
              activeTab === 'favorites' 
                ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${favoritesCount > 0 ? 'text-red-500 fill-red-500' : 'text-zinc-400'}`} />
            <span>{t('favorites')}</span>
            {favoritesCount > 0 && (
              <span className="text-[10px] bg-red-500/20 text-red-400 px-1.5 py-0.2 rounded-full font-bold ring-1 ring-red-500/30">
                {favoritesCount}
              </span>
            )}
          </button>
          <button 
            onClick={() => { setActiveTab('history'); onSearch(''); }}
            className={`whitespace-nowrap shrink-0 flex items-center gap-1.5 px-2.5 xl:px-3.5 py-1 xl:py-1.5 rounded-full text-xs font-semibold transition-[background-color,color,box-shadow] ${
              activeTab === 'history' 
                ? 'bg-white/15 text-white font-bold shadow-sm ring-1 ring-white/20' 
                : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            <History className={`w-3.5 h-3.5 ${watchHistoryCount > 0 ? 'text-indigo-400' : 'text-zinc-400'}`} />
            <span>{t('history')}</span>
            {watchHistoryCount > 0 && (
              <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.2 rounded-full font-bold ring-1 ring-indigo-500/30">
                {watchHistoryCount}
              </span>
            )}
          </button>
        </nav>
      </div>

      {/* Right Side: Search, Downloader, Language & Settings */}
      <div className="flex items-center gap-1 min-[360px]:gap-1.5 sm:gap-2 shrink-0">
        {/* Search Bar & Dropdown (expands on hover or press) */}
        <div
          className="relative flex items-center"
          ref={searchContainerRef}
          onMouseEnter={() => {
            clearTimeout(searchHoverTimerRef.current);
            setIsSearchOpen(true);
            setShowHistoryDropdown(true);
          }}
          onMouseLeave={() => {
            clearTimeout(searchHoverTimerRef.current);
            searchHoverTimerRef.current = setTimeout(() => {
              const inputFocused = searchInputRef.current && document.activeElement === searchInputRef.current;
              if (!inputFocused && !searchQuery) {
                setShowHistoryDropdown(false);
                setIsSearchOpen(false);
              }
            }, 180);
          }}
        >
          <div
            onClick={() => {
              clearTimeout(searchHoverTimerRef.current);
              setIsSearchOpen(true);
              setShowHistoryDropdown(true);
              requestAnimationFrame(() => searchInputRef.current?.focus?.());
            }}
            className={`flex items-center transition-[width,background-color,border-color,box-shadow] duration-300 rounded-full ${
              isSearchOpen || searchQuery 
                ? 'w-36 min-[420px]:w-48 sm:w-56 md:w-64 lg:w-72 bg-zinc-900/95 border border-white/20 px-3 py-1.5 shadow-xl ring-2 ring-red-500/20' 
                : 'w-8 h-8 sm:w-9 sm:h-9 justify-center cursor-pointer bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] hover:border-white/20 rounded-full text-zinc-300 hover:text-white shadow-sm'
            }`}
          >
            <Search 
              className={`w-4 h-4 cursor-pointer shrink-0 transition-colors ${isSearchOpen || searchQuery ? 'text-[#E50914]' : 'text-zinc-400 hover:text-white'}`} 
            />
            {(isSearchOpen || searchQuery) && (
              <input
                ref={searchInputRef}
                id="navbar-search-input"
                name="searchQuery"
                type="text"
                autoComplete="off"
                value={searchQuery}
                onChange={(e) => onSearch(e.target.value)}
                onFocus={() => {
                  clearTimeout(searchHoverTimerRef.current);
                  setShowHistoryDropdown(true);
                }}
                onKeyDown={handleKeyDown}
                placeholder={t('searchPlaceholder')}
                aria-label={t('searchPlaceholder') || '搜尋動漫'}
                className="w-full bg-transparent text-xs sm:text-sm text-white placeholder-zinc-500 focus:outline-none ml-2 font-medium"
              />
            )}
            {(isSearchOpen || searchQuery) && (
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/10 transition-colors shrink-0 ml-1"
                title="貼上剪貼簿內容 / Paste from clipboard"
              >
                <Clipboard className="w-3.5 h-3.5" />
              </button>
            )}
            {searchQuery && (
              <X 
                className="w-4 h-4 text-zinc-400 hover:text-white cursor-pointer shrink-0 ml-1 transition-colors"
                onClick={() => { onSearch(''); setIsSearchOpen(false); setShowHistoryDropdown(false); }}
              />
            )}
          </div>

          {/* Search History & Trending Suggestions Dropdown */}
          {showHistoryDropdown && (
            <div className={`fixed left-3 right-3 top-[calc(var(--titlebar-h,0px)+var(--navbar-h,58px)+4px)] w-auto max-h-[calc(100dvh-var(--titlebar-h,0px)-var(--navbar-h,58px)-16px)] overflow-y-auto sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 border border-white/[0.12] rounded-2xl shadow-[0_25px_50px_rgba(0,0,0,0.8)] z-50 p-2.5 animate-in fade-in zoom-in-95 ${
              enableBackdropBlur ? 'bg-[#16161a]/92 backdrop-blur-2xl' : 'bg-[#16161a]'
            }`}>
              {/* Live anime suggestions: real matches for Japanese / English / short names */}
              {searchQuery.trim() && (
                <div className="mb-2 pb-2 border-b border-white/[0.08]">
                  <div className="flex items-center justify-between px-2.5 py-1 text-[11px]">
                    <span className="flex items-center gap-1.5 font-bold text-zinc-300">
                      <Sparkles className="w-3.5 h-3.5 text-[#E50914]" />
                      {isLoadingSuggestions ? '搜尋動漫中…' : '動漫建議'}
                    </span>
                    <span className="text-zinc-500">↑↓ 選擇 · Enter 開啟</span>
                  </div>
                  {suggestions.length > 0 ? (
                    <div className="max-h-72 overflow-y-auto custom-scrollbar">
                      {suggestions.map((anime, idx) => {
                        const cover = anime?.coverImage?.large || anime?.coverImage?.medium || anime?.coverImage?.extraLarge;
                        const alt = animeAltTitle(anime);
                        const meta = [anime?.format, anime?.seasonYear, anime?.episodes ? `${anime.episodes} 集` : null]
                          .filter(Boolean).join(' · ');
                        return (
                          <button
                            key={anime?.id || idx}
                            type="button"
                            onMouseEnter={() => setActiveSuggestion(idx)}
                            onClick={() => handleSelectSuggestion(anime)}
                            className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-xl text-left transition-colors ${
                              activeSuggestion === idx ? 'bg-white/[0.12]' : 'hover:bg-white/[0.07]'
                            }`}
                          >
                            <div className="w-8 h-11 rounded-md overflow-hidden bg-zinc-800 shrink-0">
                              {cover ? (
                                <img src={cover} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                              ) : null}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-semibold text-white">{animeDisplayTitle(anime) || alt}</div>
                              <div className="truncate text-[10px] text-zinc-400">
                                {alt && alt !== animeDisplayTitle(anime) ? alt : ''}
                                {alt && meta ? ' · ' : ''}
                                {meta}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    !isLoadingSuggestions && (
                      <div className="px-2.5 py-2 text-xs text-zinc-500">
                        沒有相符的動漫，仍可按下 Enter 搜尋完整目錄
                      </div>
                    )
                  )}
                </div>
              )}

              {/* Recent Searches Section */}
              {matchingHistory.length > 0 ? (
                <>
                  <div className="flex items-center justify-between px-2.5 py-1 text-xs text-zinc-400 border-b border-white/[0.08] pb-2 mb-1.5">
                    <span className="flex items-center gap-1.5 font-bold text-zinc-300">
                      <Clock className="w-3.5 h-3.5 text-zinc-400" /> {t('recentSearches')}
                    </span>
                    <button 
                      onClick={handleClearHistory}
                      className="hover:text-red-400 transition-colors text-[11px] flex items-center gap-1 text-zinc-500 font-medium"
                    >
                      <Trash2 className="w-3 h-3" /> Clear
                    </button>
                  </div>
                  <div className="max-h-48 overflow-y-auto custom-scrollbar">
                    {matchingHistory.map((item, idx) => (
                      <div 
                        key={idx}
                        onClick={() => handleSelectHistory(item)}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs text-zinc-200 hover:text-white hover:bg-white/[0.08] cursor-pointer transition-colors group"
                      >
                        <div className="flex items-center gap-2 truncate pr-2">
                          <Clock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                          <span className="truncate">{item}</span>
                        </div>
                        <button
                          onClick={(e) => handleRemoveHistoryItem(e, item)}
                          className="opacity-0 group-hover:opacity-100 p-1 text-zinc-500 hover:text-white hover:bg-white/10 rounded-lg transition-[opacity,color,background-color]"
                          title="Remove from history"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="px-2.5 py-2 text-xs text-zinc-400 flex items-center gap-2 border-b border-white/[0.08] pb-2 mb-2">
                  <Clock className="w-3.5 h-3.5 text-zinc-500" />
                  <span>{searchQuery ? `No matching searches` : 'No recent searches yet'}</span>
                </div>
              )}

              {/* Trending / Popular Suggestions Quick Chips */}
              <div className="px-2.5 pt-2">
                <span className="text-[11px] uppercase tracking-wider font-bold text-zinc-400 flex items-center gap-1 mb-2">
                  <Flame className="w-3.5 h-3.5 text-[#E50914]" /> {t('trendingSearches')}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {POPULAR_SEARCHES.map((query) => (
                    <button
                      key={query}
                      onClick={() => handleSelectHistory(query)}
                      className="text-xs bg-white/[0.06] hover:bg-[#E50914] text-zinc-300 hover:text-white px-2.5 py-1 rounded-full transition-colors border border-white/[0.08] font-medium"
                    >
                      {query}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Download Manager Launcher Button */}
        <button
          onClick={onOpenDownloads}
          className="relative flex items-center gap-1.5 bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 hover:text-white p-2 sm:px-3.5 sm:py-1.5 rounded-full border border-white/[0.08] hover:border-white/20 transition-colors shadow-sm group"
          title="Download Manager & Queue"
        >
          <Download className="w-4 h-4 text-[#E50914] group-hover:scale-110 transition-transform" />
          <span className="text-xs font-semibold hidden min-[1680px]:inline ml-1">{t('downloads')}</span>
          {activeDownloadsCount > 0 && (
            <span className="flex items-center justify-center w-4 h-4 bg-[#E50914] text-white text-[10px] font-black rounded-full shadow-md shadow-red-600/50">
              {activeDownloadsCount}
            </span>
          )}
        </button>

        {/* Notification Center Bell */}
        <div className="relative" ref={notifDropdownRef}>
          <button
            type="button"
            onClick={() => {
              setShowNotificationsDropdown(prev => { const next = !prev; if (next) { setShowMobileMenu(false); setShowLangMenu(false); setShowHistoryDropdown(false); } return next; });
              if (!showNotificationsDropdown && unreadCount > 0) {
                markAllNotificationsAsRead();
              }
            }}
            className="relative flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 bg-white/[0.06] hover:bg-white/[0.12] motion-safe:active:scale-[0.96] text-zinc-300 hover:text-white rounded-full border border-white/[0.08] hover:border-white/20 transition-[transform,background-color] duration-150 shadow-sm"
            title="通知中心 (Notifications)"
            aria-label={unreadCount > 0 ? `通知中心，${unreadCount} 則未讀` : '通知中心'}
            aria-expanded={showNotificationsDropdown}
            aria-haspopup="menu"
          >
            <Bell className="w-4 h-4 text-amber-400" />
            {unreadCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 flex items-center justify-center min-w-4 h-4 px-1 bg-red-600 text-white text-[10px] font-black rounded-full shadow-md">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {/* Notifications Dropdown Panel */}
          {showNotificationsDropdown && (
            <div className={`fixed left-3 right-3 top-[calc(var(--titlebar-h,0px)+var(--navbar-h,58px)+4px)] w-auto max-h-[calc(100dvh-var(--titlebar-h,0px)-var(--navbar-h,58px)-16px)] sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96 border border-white/[0.12] rounded-2xl shadow-[0_25px_50px_rgba(0,0,0,0.85)] overflow-hidden z-50 animate-in fade-in zoom-in-95 flex flex-col ${
              enableBackdropBlur ? 'bg-[#16161a]/92 backdrop-blur-2xl' : 'bg-[#16161a]'
            }`}>
              {/* Header */}
              <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/[0.08] bg-white/[0.02]">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#E50914]" />
                  <span className="text-xs font-bold text-white">動漫更新與開播通知</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllNotifications}
                      className="text-[11px] text-zinc-400 hover:text-zinc-200 transition-colors px-2 py-0.5 rounded hover:bg-white/10"
                    >
                      清空
                    </button>
                  )}
                  {isDesktopApp() && (
                    <button
                      type="button"
                      aria-pressed={desktopNotificationsOn}
                      onClick={() => {
                        const next = !desktopNotificationsOn;
                        setDesktopNotificationsOn(next);
                        setDesktopNotificationsEnabled(next);
                      }}
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold transition-colors border ${
                        desktopNotificationsOn
                          ? 'bg-emerald-600/25 text-emerald-300 border-emerald-500/40 hover:bg-emerald-600/40'
                          : 'bg-zinc-700/40 text-zinc-300 border-zinc-600/50 hover:bg-zinc-700/70'
                      }`}
                      title="開啟或關閉 Windows 桌面通知"
                    >
                      {desktopNotificationsOn ? '桌面通知：開' : '桌面通知：關'}
                    </button>
                  )}
                  {notifPermission !== 'granted' && !isDesktopApp() && (
                    <button
                      type="button"
                      onClick={async () => {
                        const p = await requestNotificationPermission();
                        setNotifPermission(p);
                      }}
                      className="text-[10px] bg-red-600/30 text-red-300 hover:bg-red-600 hover:text-white px-2 py-0.5 rounded-full font-bold transition-colors border border-red-500/40"
                    >
                      開啟桌面推播
                    </button>
                  )}
                </div>
              </div>

              {/* Notification List */}
              <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.04]">
                {notifications.length === 0 ? (
                  <div className="p-6 text-center text-zinc-500 text-xs">
                    <Bell className="w-8 h-8 text-zinc-700 mx-auto mb-2 opacity-60" />
                    <p>目前尚無更新通知</p>
                    <p className="text-[10px] text-zinc-600 mt-1">點擊愛心收藏動漫，開播時將第一時間提醒您！</p>
                  </div>
                ) : (
                  notifications.map(item => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => {
                        if (item.animeId) {
                          window.dispatchEvent(new CustomEvent('aniflix:open_anime', { detail: { animeId: item.animeId } }));
                          setShowNotificationsDropdown(false);
                        }
                      }}
                      className={`w-full text-left p-3 flex items-start gap-2.5 hover:bg-white/[0.06] focus-visible:bg-white/[0.08] transition-colors cursor-pointer ${
                        item.read ? 'opacity-75' : 'bg-red-500/[0.05]'
                      }`}
                    >
                      {(() => {
                        const rawIcon = typeof item.icon === 'string' && item.icon && item.icon !== '[object Object]'
                          ? item.icon
                          : (item.icon && typeof item.icon === 'object' ? (item.icon.large || item.icon.medium || item.icon.extraLarge || '') : '');
                        const iconUrl = rawIcon ? toCachedImageUrl(rawIcon) : '';

                        return (
                          <div className="relative shrink-0">
                            {iconUrl ? (
                              <img
                                src={iconUrl}
                                alt=""
                                width="36"
                                height="48"
                                loading="lazy"
                                decoding="async"
                                style={{ aspectRatio: '3/4' }}
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                  const fallback = e.currentTarget.nextElementSibling;
                                  if (fallback) fallback.classList.remove('hidden');
                                }}
                                className="w-9 h-12 rounded-lg object-cover border border-zinc-800 shadow-sm"
                              />
                            ) : null}
                            <div className={`w-9 h-12 rounded-lg bg-red-600/20 text-red-400 flex items-center justify-center border border-red-500/30 ${iconUrl ? 'hidden' : ''}`}>
                              <Bell className="w-4 h-4" />
                            </div>
                          </div>
                        );
                      })()}
                      <div className="flex-1 min-w-0">
                        <h5 className="text-xs font-bold text-zinc-200 line-clamp-1">{item.title}</h5>
                        <p className="text-[11px] text-zinc-400 mt-0.5 line-clamp-2 leading-relaxed">{item.body}</p>
                        <span className="text-[9px] text-zinc-500 font-mono mt-1 block">
                          {new Date(item.timestamp).toLocaleString()}
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Language Switcher Dropdown (expands on hover or press) */}
        <div
          className="relative"
          ref={langContainerRef}
          onMouseEnter={() => {
            clearTimeout(langHoverTimerRef.current);
            setShowLangMenu(true);
          }}
          onMouseLeave={() => {
            clearTimeout(langHoverTimerRef.current);
            langHoverTimerRef.current = setTimeout(() => setShowLangMenu(false), 160);
          }}
        >
          <button
            type="button"
            onClick={() => setShowLangMenu(v => !v)}
            className="flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 hover:text-white text-xs font-semibold border border-white/[0.08] hover:border-white/20 transition-colors shadow-sm group"
            title="Switch Language / 切換語言"
          >
            <Globe className="w-3.5 h-3.5 text-rose-400 group-hover:rotate-45 transition-transform" />
            <span className="tracking-wide font-medium hidden sm:inline">{SUPPORTED_LANGS.find(l => l.code === currentLang)?.short || '繁中'}</span>
            <ChevronDown className="w-3 h-3 text-zinc-400 group-hover:text-white transition-colors hidden sm:block" />
          </button>

          {showLangMenu && (
            <div className="absolute right-0 top-full mt-2 bg-[#18181c] border border-zinc-700/90 rounded-2xl p-1.5 shadow-[0_25px_60px_rgba(0,0,0,0.95)] z-50 min-w-[180px] animate-in fade-in zoom-in-95">
              <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-400 border-b border-zinc-800 mb-1">
                Language / 介面語言 / 言語
              </div>
              {SUPPORTED_LANGS.map((langItem) => (
                <button
                  key={langItem.code}
                  onClick={() => {
                    onSelectLang(langItem.code);
                    setShowLangMenu(false);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs flex items-center justify-between transition-colors ${
                    currentLang === langItem.code 
                      ? 'bg-red-600/20 text-rose-400 font-bold' 
                      : 'text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <span>{langItem.label}</span>
                  {currentLang === langItem.code && <Check className="w-3.5 h-3.5" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Dark / Light Mode Toggle Button */}
        <button
          type="button"
          onClick={() => onToggleTheme(theme === 'light' ? 'dark' : 'light')}
          className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] hover:border-white/20 text-zinc-300 hover:text-white transition-[transform,background-color,border-color,color] shadow-sm group motion-safe:active:scale-95"
          title={theme === 'light' ? '切換為深色模式 (Dark Mode)' : '切換為淺色模式 (Light Mode)'}
          aria-label={theme === 'light' ? '切換為深色模式' : '切換為淺色模式'}
        >
          {theme === 'light' ? (
            <Moon className="w-4 h-4 text-indigo-400 hover:rotate-12 transition-transform duration-200" />
          ) : (
            <Sun className="w-4 h-4 text-amber-400 hover:rotate-45 transition-transform duration-200" />
          )}
        </button>

        {/* User Profile Switcher Button */}
        <button
          type="button"
          onClick={onOpenUserProfile}
          className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] hover:border-white/20 text-zinc-200 hover:text-white text-xs font-semibold transition-[transform,background-color] duration-150 shadow-sm group motion-safe:active:scale-[0.96]"
          title={`使用者帳號 (${currentUser?.displayName || currentUser?.username || 'Default'})`}
        >
          <span className="text-sm">
            {currentUser?.avatar === 'fox' ? '🦊' : currentUser?.avatar === 'ninja' ? '🥷' : currentUser?.avatar === 'robot' ? '🤖' : currentUser?.avatar === 'ghost' ? '👻' : currentUser?.avatar === 'dragon' ? '🐲' : currentUser?.avatar === 'star' ? '⭐' : '🐱'}
          </span>
          <span className="max-w-[70px] sm:max-w-[100px] truncate hidden min-[1680px]:inline ml-1">
            {currentUser?.displayName || currentUser?.username || '用戶'}
          </span>
        </button>

        {/* Settings & Plugins Button */}
        <button
          onClick={onOpenSettings}
          className="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] hover:border-white/20 text-zinc-300 hover:text-white transition-colors shadow-sm group"
          title={t('settings')}
        >
          <Settings className="w-4 h-4 group-hover:rotate-90 transition-transform duration-300" />
        </button>
      </div>
    </header>

    {/* Mobile Navigation Drawer */}
    {showMobileMenu && (
      <div className={`fixed top-[calc(var(--titlebar-h,0px)+var(--navbar-h,58px))] left-0 right-0 z-40 lg:hidden max-h-[calc(100dvh-var(--titlebar-h,0px)-var(--navbar-h,58px))] overflow-y-auto border-b border-white/[0.08] shadow-2xl px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex flex-col gap-1 animate-in fade-in slide-in-from-top-2 ${
        enableBackdropBlur ? 'bg-[#0e0e11]/92 backdrop-blur-2xl' : 'bg-[#0e0e11]'
      }`}>
        <button onClick={() => { setActiveTab('home'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'home' && !searchQuery ? 'bg-white/10 text-white' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}>{t('home')}</button>
        <button onClick={() => { setActiveTab('trending'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'trending' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><Flame className="w-4 h-4 text-amber-400" />{t('trending')}</button>
        <button onClick={() => { setActiveTab('upcoming'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'upcoming' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><Clock className="w-4 h-4 text-cyan-400" />{t('upcoming')}</button>
        <button onClick={() => { setActiveTab('top-rated'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'top-rated' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><Star className="w-4 h-4 text-yellow-400 fill-yellow-400" />{t('topRated')}</button>
        <button onClick={() => { setActiveTab('catalog'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'catalog' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><Compass className="w-4 h-4 text-amber-400" />{t('catalog')}</button>
              <button onClick={() => { setActiveTab('schedule'); onSearch(''); setShowMobileMenu(false); }} aria-current={activeTab === 'schedule' ? 'page' : undefined} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'schedule' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><CalendarDays className="w-4 h-4 text-cyan-400" />{t('schedule')}</button>
        <button onClick={() => { setActiveTab('favorites'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'favorites' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><Heart className={`w-4 h-4 ${favoritesCount > 0 ? 'text-red-500 fill-red-500' : ''}`} />{t('favorites')}{favoritesCount > 0 && <span className="ml-auto text-[10px] bg-red-500/20 text-red-400 px-1.5 py-0.5 rounded-full font-bold">{favoritesCount}</span>}</button>
        <button onClick={() => { setActiveTab('history'); onSearch(''); setShowMobileMenu(false); }} className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors ${activeTab === 'history' ? 'bg-red-600/20 text-rose-400' : 'text-zinc-400 hover:text-white hover:bg-white/[0.06]'}`}><History className={`w-4 h-4 ${watchHistoryCount > 0 ? 'text-indigo-400' : ''}`} />{t('history')}{watchHistoryCount > 0 && <span className="ml-auto text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded-full font-bold">{watchHistoryCount}</span>}</button>
      </div>
    )}
    </>
  );
}

export default React.memo(Navbar);

