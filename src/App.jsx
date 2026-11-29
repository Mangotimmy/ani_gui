// src/App.jsx - AniFlix Desktop Netflix Application
import React, { useState, useEffect, useMemo, useCallback, useRef, startTransition, Suspense } from 'react';
import Navbar from './components/Navbar';
import HeroBanner from './components/HeroBanner';
import AnimeCarousel from './components/AnimeCarousel';
import DownloadManager from './components/DownloadManager';
import AnimeCard from './components/AnimeCard';
import MarqueeTicker from './components/animata/MarqueeTicker';
import { getDayRange, fetchSchedule, getMaxAiredCap } from './utils/schedule';
import { getPlatformInfo } from './utils/platform';
import { fetchJsonWithRetry } from './utils/fetchWithRetry';

// Code-split heavy modals to eliminate main-thread evaluation on boot and minimize INP latency
const DetailModal = React.lazy(() => import('./components/DetailModal'));
const BatchDownloadModal = React.lazy(() => import('./components/BatchDownloadModal'));
const VideoPlayer = React.lazy(() => import('./components/VideoPlayer'));
// Heavy, rarely-opened surfaces are split out of the boot bundle: parsing them up front
// delayed first paint and the hero image (LCP).
const SettingsModal = React.lazy(() => import('./components/SettingsModal'));
const SetupWizardModal = React.lazy(() => import('./components/SetupWizardModal'));
const DownloadedFilesModal = React.lazy(() => import('./components/DownloadedFilesModal'));
const UserProfileModal = React.lazy(() => import('./components/UserProfileModal'));
const ScheduleView = React.lazy(() => import('./components/ScheduleView'));
import { 
  Flame, Star, Trophy, Swords, Sparkles, Loader2, 
  Search, Heart, Calendar, History, Trash2, Clock, Play,
  Compass, Filter, Layers, ChevronDown, Building2, X
} from 'lucide-react';
import { getSavedLanguage, saveLanguage, createTranslator } from './utils/i18n';
import { 
  sendAnimeNotification, 
  requestNotificationPermission, 
  checkFavoritesForNewAiring,
  applyTrayNotificationSetting
} from './utils/notifications';
import { loadAppSettings, saveAppSettings, onSettingsChanged, getCachedAppSettings } from './utils/appSettings';
import { RUNTIME_MODES, resolveRuntimeMode } from './utils/deployment';
import { getAnimeCoverUrl } from './utils/image';
import { pickAnimeTitle } from './utils/titles';

// Trim the profiles we push to the server: descriptions and external links are not needed
// for cross-device favourites/history and made every sync payload needlessly large.
const slimAnimeForSync = (anime) => {
  if (!anime || typeof anime !== 'object') return anime;
  const { externalLinks, trailer, relations, characters, staff, streamingEpisodes, ...rest } = anime;
  return {
    ...rest,
    description: typeof anime.description === 'string' ? anime.description.slice(0, 240) : ''
  };
};

// Dynamically compute future years so catalog, UI and scraper seamlessly scale to 2027, 2028 and beyond
const CURRENT_YEAR = new Date().getFullYear();
const MAX_FUTURE_YEAR = CURRENT_YEAR + 3; // e.g. 2026 -> 2029
const ALL_YEARS = Array.from({ length: MAX_FUTURE_YEAR - 1970 + 1 }, (_, i) => MAX_FUTURE_YEAR - i);
const QUICK_YEARS = Array.from({ length: Math.min(18, MAX_FUTURE_YEAR - 2010 + 1) }, (_, i) => MAX_FUTURE_YEAR - i);
// A decade is a RANGE (1970 -> 1970-01-01 .. 1979-12-31), not a single representative year.
const DECADES = [
  ...(MAX_FUTURE_YEAR >= 2030 ? [{ label: '2030s', from: 2030, to: 2039 }] : []),
  { label: '2020s', from: 2020, to: Math.max(2029, CURRENT_YEAR) },
  { label: '2010s', from: 2010, to: 2019 },
  { label: '2000s', from: 2000, to: 2009 },
  { label: '1990s', from: 1990, to: 1999 },
  { label: '1980s', from: 1980, to: 1989 },
  { label: '1970s', from: 1970, to: 1979 }
];

const ROUTE_ANIME_CACHE_PREFIX = 'aniflix_route_anime_';

function parseAnimeRoutePath(pathname) {
  if (!pathname) return null;
  const match = String(pathname).match(/^\/anime\/([0-9a-zA-Z_-]+)(?:\/(\d+))?\/?$/);
  if (!match) return null;
  return {
    animeId: match[1],
    episode: match[2] ? Math.max(1, parseInt(match[2], 10)) : 1,
    hasEpisode: Boolean(match[2])
  };
}

function saveRouteAnimeCache(anime) {
  if (typeof window === 'undefined' || !anime || !anime.id) return;
  try {
    sessionStorage.setItem(`${ROUTE_ANIME_CACHE_PREFIX}${anime.id}`, JSON.stringify(anime));
  } catch {}
}

function findCachedAnimeById(animeId) {
  if (typeof window === 'undefined' || !animeId) return null;
  const target = String(animeId);
  try {
    const rawSession = sessionStorage.getItem(`${ROUTE_ANIME_CACHE_PREFIX}${target}`);
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed && String(parsed.id) === target) return parsed;
    }
  } catch {}

  try {
    const rawFavs = localStorage.getItem('aniflix_favorites');
    if (rawFavs) {
      const favs = JSON.parse(rawFavs);
      if (Array.isArray(favs)) {
        const hit = favs.find(item => item && String(item.id) === target);
        if (hit) return hit;
      }
    }
  } catch {}

  try {
    const rawHist = localStorage.getItem('aniflix_watch_history');
    if (rawHist) {
      const hist = JSON.parse(rawHist);
      if (Array.isArray(hist)) {
        const hit = hist.find(item => item?.anime && String(item.anime.id) === target);
        if (hit?.anime) return hit.anime;
      }
    }
  } catch {}

  try {
    const rawHome = localStorage.getItem('aniflix_home_cache_v2');
    if (rawHome) {
      const parsed = JSON.parse(rawHome);
      for (const key of Object.keys(parsed || {})) {
        const list = parsed[key];
        if (!Array.isArray(list)) continue;
        const hit = list.find(item => item && String(item.id) === target);
        if (hit) return hit;
      }
    }
  } catch {}

  return null;
}

export default function App() {
  // Navigation & Search State
  const [activeTab, setActiveTab] = useState('home');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);

  // Theme State: 'dark' | 'light' | 'system'
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('aniflix_theme') || 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const syncThemeClass = (el, addClass, removeClass) => {
      if (!el) return;
      if (el.classList.contains(removeClass)) el.classList.remove(removeClass);
      if (!el.classList.contains(addClass)) el.classList.add(addClass);
    };
    const applyTheme = (tMode) => {
      const isLight = tMode === 'light' || (tMode === 'system' && typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
      const addClass = isLight ? 'theme-light' : 'theme-dark';
      const removeClass = isLight ? 'theme-dark' : 'theme-light';
      syncThemeClass(document.documentElement, addClass, removeClass);
    };
    applyTheme(theme);
    try {
      localStorage.setItem('aniflix_theme', theme);
    } catch {}

    if (theme === 'system' && typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const listener = () => applyTheme('system');
      mq.addEventListener('change', listener);
      return () => mq.removeEventListener('change', listener);
    }
  }, [theme]);

  // Localization State
  const [currentLang, setCurrentLang] = useState(getSavedLanguage);
  const t = useMemo(() => createTranslator(currentLang), [currentLang]);

  const handleSelectLang = (langCode) => {
    saveLanguage(langCode);
    setCurrentLang(langCode);
  };

const HOME_CACHE_KEY = 'aniflix_home_cache_v3';

function getHomeCache(key) {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed[key]) ? parsed[key] : [];
  } catch {
    return [];
  }
}

function hasHomeCache() {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.trending) && parsed.trending.length > 0;
  } catch {
    return false;
  }
}

  // Content Data with Instant Local Cache Hydration (0ms F5 reload)
  const [trending, setTrending] = useState(() => getHomeCache('trending'));
  const [popular, setPopular] = useState(() => getHomeCache('popular'));
  const [topRated, setTopRated] = useState(() => getHomeCache('topRated'));
  const [upcoming, setUpcoming] = useState(() => getHomeCache('upcoming'));
  const [actionAnimes, setActionAnimes] = useState(() => getHomeCache('actionAnimes'));
  const [fantasyAnimes, setFantasyAnimes] = useState(() => getHomeCache('fantasyAnimes'));
  const [recommendations, setRecommendations] = useState([]);
  const [isLoading, setIsLoading] = useState(() => !hasHomeCache());
  // Declared early: quickYears/availableFutureYears below read them during render.
  const [futureYears, setFutureYears] = useState([]);
  const [isDesktopShell, setIsDesktopShell] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.aniflixDesktop?.isDesktop)
  ));
  const [desktopRuntime, setDesktopRuntime] = useState(null);

  // Today's airing episodes for the announcement ticker (refreshed every 30 min)
  const [todayAiring, setTodayAiring] = useState([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const { start, end } = getDayRange();
      fetchSchedule(start, end)
        .then((data) => { if (!cancelled) setTodayAiring(data); })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 30 * 60 * 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  // Desktop shell (Electron): integrated title bar + native window controls
  useEffect(() => {
    const desktop = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    if (!desktop?.isDesktop) return undefined;
    setIsDesktopShell(true);
    document.body.classList.add('desktop-shell');
    if (desktop.platform === 'darwin') document.body.classList.add('desktop-shell-mac');

    // Ask main whether this Electron shell owns a local worker or talks to a remote server.
    // This is more reliable than using the server's own `isElectron` flag (another Electron
    // instance could be remote too).
    const runtimeApi = desktop.desktop?.getRuntimeInfo;
    if (typeof runtimeApi === 'function') {
      Promise.resolve(runtimeApi())
        .then((info) => { if (info) setDesktopRuntime(info); })
        .catch(() => {});
    }

    return () => {
      document.body.classList.remove('desktop-shell', 'desktop-shell-mac');
    };
  }, []);

  // Future catalog years that actually have releases (hides empty pills such as 2029)
  useEffect(() => {
    let cancelled = false;
    fetch('/api/catalog/years')
      .then(r => r.json())
      .then(d => {
        if (!cancelled && d?.success && Array.isArray(d.future)) setFutureYears(d.future);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Chinese titles resolve in the background server-side. Fetch the ones that finished and
  // patch the already-rendered lists once, so a Chinese UI stops showing Japanese names.
  useEffect(() => {
    let cancelled = false;
    const timers = [];
    const patchTitles = async () => {
      const lists = [trending, popular, topRated, actionAnimes, fantasyAnimes, upcoming, thisSeasonAnimes, catalogAnimes, recommendations, searchResults, favorites];
      const ids = Array.from(new Set(
        lists.flat().filter(a => a && a.id && !(a.titleZhTW || a.titleZh)).map(a => a.id)
      )).slice(0, 150);
      if (ids.length === 0) return;
      try {
        const res = await fetch(`/api/anime/titles?ids=${ids.join(',')}`);
        const d = await res.json();
        if (cancelled || !d?.success || !d.data || Object.keys(d.data).length === 0) return;
        const apply = (list) => list.map(a => (
          a && a.id && d.data[String(a.id)]
            ? { ...a, ...d.data[String(a.id)], titleZhStatus: 'ok' }
            : a
        ));
        setTrending(apply);
        setPopular(apply);
        setTopRated(apply);
        setActionAnimes(apply);
        setFantasyAnimes(apply);
        setUpcoming(apply);
        setThisSeasonAnimes(apply);
        setCatalogAnimes(apply);
        setRecommendations(apply);
        setSearchResults(apply);
        setFavorites(apply);
      } catch {}
    };
    timers.push(setTimeout(patchTitles, 6000));
    timers.push(setTimeout(patchTitles, 18000));
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Infinite Horizontal Carousel Pagination State
  const [carouselPages, setCarouselPages] = useState({
    thisSeason: 1,
    trending: 1,
    topRated: 1,
    popular: 1,
    upcoming: 1,
    action: 1,
    fantasy: 1,
    recommendations: 1,
  });
  const [carouselLoadingMore, setCarouselLoadingMore] = useState({});
  const [carouselHasMore, setCarouselHasMore] = useState({
    thisSeason: true,
    trending: true,
    topRated: true,
    popular: true,
    upcoming: true,
    action: true,
    fantasy: true,
    recommendations: true,
  });

  // Prefetch cache for instant 0ms "Load More" pagination
  const paginationPrefetchRef = useRef(new Map());
  const loadMoreSentinelRef = useRef(null);

  const getCarouselPageUrl = useCallback((category, pageNum, seasonYear = CURRENT_YEAR, seasonName = 'FALL') => {
    if (category === 'trending') return `/api/trending?page=${pageNum}&perPage=50`;
    if (category === 'topRated') return `/api/top-rated?page=${pageNum}&perPage=50`;
    if (category === 'popular') return `/api/popular?page=${pageNum}&perPage=50`;
    if (category === 'upcoming') return `/api/upcoming?page=${pageNum}&perPage=50`;
    if (category === 'action') return `/api/genre/Action?page=${pageNum}&perPage=50`;
    if (category === 'fantasy') return `/api/genre/Fantasy?page=${pageNum}&perPage=50`;
    if (category === 'thisSeason') return `/api/catalog?year=${seasonYear}&season=${seasonName}&page=${pageNum}&perPage=50`;
    if (category === 'recommendations') return `/api/trending?page=${pageNum}&perPage=50`;
    return '';
  }, []);

  const prefetchUrlInBackground = useCallback((url) => {
    if (!url || paginationPrefetchRef.current.has(url)) return;
    const promise = fetch(url)
      .then(r => r.json())
      .catch(() => null);
    paginationPrefetchRef.current.set(url, promise);
  }, []);

  const mergeUniqueAnimes = useCallback((prevList, newItems) => {
    if (!Array.isArray(newItems) || newItems.length === 0) return prevList;
    const seen = new Set(prevList.map(a => a?.id));
    const filtered = newItems.filter(a => a && a.id && !seen.has(a.id));
    return filtered.length > 0 ? [...prevList, ...filtered] : prevList;
  }, []);

  const handleLoadMoreCarousel = async (category) => {
    if (carouselLoadingMore[category] || carouselHasMore[category] === false) return;
    setCarouselLoadingMore(prev => ({ ...prev, [category]: true }));
    const nextPage = (carouselPages[category] || 1) + 1;

    try {
      const url = getCarouselPageUrl(category, nextPage, currentSeasonInfo.year, currentSeasonInfo.season);

      if (url) {
        let res = null;
        if (paginationPrefetchRef.current.has(url)) {
          res = await paginationPrefetchRef.current.get(url);
          paginationPrefetchRef.current.delete(url);
        }
        if (!res) {
          res = await fetch(url).then(r => r.json());
        }
        const items = res?.data || res?.media || [];
        if (items && items.length > 0) {
          if (category === 'trending') setTrending(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'topRated') setTopRated(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'popular') setPopular(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'upcoming') setUpcoming(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'action') setActionAnimes(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'fantasy') setFantasyAnimes(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'thisSeason') setThisSeasonAnimes(prev => mergeUniqueAnimes(prev, items));
          else if (category === 'recommendations') setRecommendations(prev => mergeUniqueAnimes(prev, items));

          setCarouselPages(prev => ({ ...prev, [category]: nextPage }));

          // Prefetch N+1 page in the background for instant next click
          const nextPrefetchUrl = getCarouselPageUrl(category, nextPage + 1, currentSeasonInfo.year, currentSeasonInfo.season);
          prefetchUrlInBackground(nextPrefetchUrl);
        } else {
          setCarouselHasMore(prev => ({ ...prev, [category]: false }));
        }
      }
    } catch (err) {
      console.warn(`Failed to load more for ${category}:`, err);
    } finally {
      setCarouselLoadingMore(prev => ({ ...prev, [category]: false }));
    }
  };

  // Catalog & Seasonal Content State
  const [currentSeasonInfo, setCurrentSeasonInfo] = useState({ year: CURRENT_YEAR, season: 'FALL', label: `Fall ${CURRENT_YEAR}` });
  const [thisSeasonAnimes, setThisSeasonAnimes] = useState(() => getHomeCache('thisSeasonAnimes'));
  const [catalogYear, setCatalogYear] = useState(CURRENT_YEAR);
  const [catalogRange, setCatalogRange] = useState(null);

  const availableFutureYears = useMemo(
    () => new Set(futureYears.map(f => f.year)),
    [futureYears]
  );

  // Quick year pills: dynamically adapts to the selected decade or year range!
  const quickYears = useMemo(() => {
    if (catalogRange?.from && catalogRange?.to) {
      const decadeYears = [];
      for (let y = catalogRange.to; y >= catalogRange.from; y--) {
        if (y <= CURRENT_YEAR || availableFutureYears.has(y)) {
          decadeYears.push(y);
        }
      }
      return decadeYears;
    }
    // If a specific past year is active (e.g. 1975) that's not in the 2010s/2020s:
    if (typeof catalogYear === 'number' && catalogYear < 2010) {
      const decadeStart = Math.floor(catalogYear / 10) * 10;
      const decadeEnd = Math.min(CURRENT_YEAR, decadeStart + 9);
      const decadeYears = [];
      for (let y = decadeEnd; y >= decadeStart; y--) {
        decadeYears.push(y);
      }
      return decadeYears;
    }
    // Default current/recent era:
    const years = new Set([...futureYears.map(f => f.year), CURRENT_YEAR]);
    for (let y = CURRENT_YEAR - 1; y >= 2010 && years.size < 18; y--) years.add(y);
    return Array.from(years).sort((a, b) => b - a);
  }, [futureYears, catalogRange, catalogYear, availableFutureYears]);
  const [catalogSeason, setCatalogSeason] = useState('ALL');
  const [catalogStudio, setCatalogStudio] = useState('ALL');
  const [catalogSort, setCatalogSort] = useState('POPULARITY_DESC');
  const [catalogAnimes, setCatalogAnimes] = useState([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogPage, setCatalogPage] = useState(1);
  const [hasMoreCatalog, setHasMoreCatalog] = useState(false);

  // Content Safety & R-18 Filter State (Defaults to TRUE - Hiding R-18 adult content)
  const [hideR18, setHideR18] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_hide_r18');
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  const handleToggleHideR18 = (val) => {
    const nextVal = typeof val === 'boolean' ? val : !hideR18;
    setHideR18(nextVal);
    try {
      localStorage.setItem('aniflix_hide_r18', String(nextVal));
    } catch {}
  };

  const filterAnimeList = useCallback((list) => {
    if (!Array.isArray(list)) return [];
    if (!hideR18) return list;
    return list.filter(a => !a.isAdult && !(a.genres && a.genres.includes('Hentai')));
  }, [hideR18]);

  // Memoized carousel pipelines - Prevents 9x array re-allocations and stops UI draw thrashing
  const filteredTrending = useMemo(() => filterAnimeList(trending), [trending, filterAnimeList]);
  const filteredPopular = useMemo(() => filterAnimeList(popular), [popular, filterAnimeList]);
  const filteredTopRated = useMemo(() => filterAnimeList(topRated), [topRated, filterAnimeList]);
  const filteredAction = useMemo(() => filterAnimeList(actionAnimes), [actionAnimes, filterAnimeList]);
  const filteredFantasy = useMemo(() => filterAnimeList(fantasyAnimes), [fantasyAnimes, filterAnimeList]);
  const filteredUpcoming = useMemo(() => filterAnimeList(upcoming), [upcoming, filterAnimeList]);
  const filteredThisSeason = useMemo(() => filterAnimeList(thisSeasonAnimes), [thisSeasonAnimes, filterAnimeList]);
  const filteredRecommendations = useMemo(() => filterAnimeList(recommendations), [recommendations, filterAnimeList]);

  // User Preferences & Persistence (Favorites & Watch History)
  const [favorites, setFavorites] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_favorites');
      if (!stored) return [];
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(item => {
        if (!item || typeof item !== 'object') return item;
        const { matchPercent, recommendationReason, recReason, ...rest } = item;
        return rest;
      });
    } catch {
      return [];
    }
  });

  const [watchHistory, setWatchHistory] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_watch_history');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Live catalog map to keep favorites synchronized with the freshest main page data (titles, score, episodes, status)
  const catalogAnimeMap = useMemo(() => {
    const map = new Map();
    const lists = [trending, popular, topRated, actionAnimes, fantasyAnimes, upcoming, thisSeasonAnimes, catalogAnimes, recommendations, searchResults];
    lists.forEach(list => {
      if (Array.isArray(list)) {
        list.forEach(item => {
          if (item && item.id) map.set(item.id, item);
        });
      }
    });
    return map;
  }, [trending, popular, topRated, actionAnimes, fantasyAnimes, upcoming, thisSeasonAnimes, catalogAnimes, recommendations, searchResults]);

  // Synchronized favorites: merged with fresh catalog data so titles, episodes, score, cover, and status match the main page 100%
  const synchronizedFavorites = useMemo(() => {
    return favorites.map(fav => {
      if (!fav || !fav.id) return fav;
      const fresh = catalogAnimeMap.get(fav.id);
      if (!fresh) {
        const { matchPercent, recommendationReason, recReason, ...rest } = fav;
        return rest;
      }
      const { matchPercent, recommendationReason, recReason, ...cleanFresh } = fresh;
      return {
        ...fav,
        ...cleanFresh
      };
    });
  }, [favorites, catalogAnimeMap]);

  const favoriteIds = useMemo(() => new Set(favorites.map(f => f.id)), [favorites]);
  const filteredFavorites = useMemo(() => filterAnimeList(synchronizedFavorites), [synchronizedFavorites, filterAnimeList]);
  const filteredWatchHistoryAnimes = useMemo(
    () => filterAnimeList(watchHistory.map(w => w.anime).filter(Boolean)), 
    [watchHistory, filterAnimeList]
  );

  // User Profile & Cross-Device Account State
  const [isUserProfileOpen, setIsUserProfileOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_current_user');
      return stored ? JSON.parse(stored) : { username: 'Default', displayName: 'Default', avatar: 'cat' };
    } catch {
      return { username: 'Default', displayName: 'Default', avatar: 'cat' };
    }
  });

  const skipNextSyncRef = useRef(false);

  // Switch or Login User Handler
  const handleSwitchUser = useCallback((userObj) => {
    if (!userObj || !userObj.username) return;
    skipNextSyncRef.current = true;
    setCurrentUser(userObj);
    try {
      localStorage.setItem('aniflix_current_user', JSON.stringify({
        username: userObj.username,
        displayName: userObj.displayName || userObj.username,
        avatar: userObj.avatar || 'cat'
      }));
    } catch {}

    // Support both direct userObj and wrapped userObj.data
    const incomingFavs = Array.isArray(userObj.favorites) 
      ? userObj.favorites 
      : (Array.isArray(userObj.data?.favorites) ? userObj.data.favorites : null);
    const incomingHist = Array.isArray(userObj.watchHistory) 
      ? userObj.watchHistory 
      : (Array.isArray(userObj.data?.watchHistory) ? userObj.data.watchHistory : null);

    if (incomingFavs !== null) {
      setFavorites(incomingFavs);
      try {
        localStorage.setItem('aniflix_favorites', JSON.stringify(incomingFavs));
      } catch {}
    }
    if (incomingHist !== null) {
      setWatchHistory(incomingHist);
      try {
        localStorage.setItem('aniflix_watch_history', JSON.stringify(incomingHist));
      } catch {}
    }
  }, []);

  // On startup / cross-device boot: pull user profile from server and merge with local state
  useEffect(() => {
    const uname = currentUser?.username || 'Default';
    fetch(`/api/users/${encodeURIComponent(uname)}`)
      .then(r => r.json())
      .then(d => {
        if (!d.success || !d.user) return;
        const serverFavs = Array.isArray(d.user.favorites) ? d.user.favorites : [];
        const serverHist = Array.isArray(d.user.watchHistory) ? d.user.watchHistory : [];

        // If local is completely empty (e.g. Device 2 first open), adopt server profile directly
        setFavorites(prevFavs => {
          if (!prevFavs || prevFavs.length === 0) {
            if (serverFavs.length > 0) {
              try { localStorage.setItem('aniflix_favorites', JSON.stringify(serverFavs)); } catch {}
              return serverFavs;
            }
            return prevFavs;
          }
          // Merge by id (union so nothing is lost across devices)
          const map = new Map();
          for (const f of serverFavs) if (f?.id) map.set(f.id, f);
          for (const f of prevFavs) if (f?.id && !map.has(f.id)) map.set(f.id, f);
          const merged = Array.from(map.values());
          try { localStorage.setItem('aniflix_favorites', JSON.stringify(merged)); } catch {}
          return merged;
        });

        setWatchHistory(prevHist => {
          if (!prevHist || prevHist.length === 0) {
            if (serverHist.length > 0) {
              try { localStorage.setItem('aniflix_watch_history', JSON.stringify(serverHist)); } catch {}
              return serverHist;
            }
            return prevHist;
          }
          // Merge by animeId + episode keeping the most recent watchedAt
          const map = new Map();
          for (const h of serverHist) {
            const key = `${h.anime?.id || h.animeId || ''}_${h.episode || 1}`;
            map.set(key, h);
          }
          for (const h of prevHist) {
            const key = `${h.anime?.id || h.animeId || ''}_${h.episode || 1}`;
            const existing = map.get(key);
            if (!existing || (h.watchedAt || 0) > (existing.watchedAt || 0)) {
              map.set(key, h);
            }
          }
          const merged = Array.from(map.values()).sort((a, b) => (b.watchedAt || 0) - (a.watchedAt || 0));
          try { localStorage.setItem('aniflix_watch_history', JSON.stringify(merged)); } catch {}
          return merged;
        });
      })
      .catch(err => {
        console.warn('Initial server user sync error:', err.message);
      });
  }, []);

  // Sync user data to server with 1.2s debounce whenever favorites or watchHistory changes
  const isInitialUserSyncRef = useRef(true);
  useEffect(() => {
    if (isInitialUserSyncRef.current) {
      isInitialUserSyncRef.current = false;
      return;
    }
    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false;
      return;
    }
    if (!currentUser || !currentUser.username) return;

    const timer = setTimeout(() => {
      fetch('/api/users/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: currentUser.username,
          displayName: currentUser.displayName,
          avatar: currentUser.avatar,
          favorites: favorites.map(slimAnimeForSync),
          watchHistory: watchHistory.map(item => (
            item && item.anime ? { ...item, anime: slimAnimeForSync(item.anime) } : item
          ))
        })
      }).catch((err) => {
        console.warn('Background user profile sync warning:', err);
      });
    }, 1200);

    return () => clearTimeout(timer);
  }, [favorites, watchHistory, currentUser]);

  // Modals & Overlays (synchronously hydrate /anime/:id routes on F5 reload)
  const initialRoute = useMemo(() => (
    typeof window !== 'undefined' ? parseAnimeRoutePath(window.location.pathname) : null
  ), []);
  const initialRouteAnime = useMemo(() => (
    initialRoute ? findCachedAnimeById(initialRoute.animeId) : null
  ), [initialRoute]);

  const [selectedAnime, setSelectedAnime] = useState(() => (
    initialRoute && !initialRoute.hasEpisode ? initialRouteAnime : null
  ));
  const [activePlayer, setActivePlayer] = useState(() => (
    initialRoute && initialRoute.hasEpisode && initialRouteAnime
      ? { anime: initialRouteAnime, episode: initialRoute.episode, audioMode: 'sub' }
      : null
  )); // { anime, episode, audioMode }
  const [pendingRoute, setPendingRoute] = useState(() => (
    initialRoute && !initialRouteAnime ? initialRoute : null
  ));
  const [batchDownloadData, setBatchDownloadData] = useState(null); // { anime, audioMode, initialRange }
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  const isDownloadsOpenRef = useRef(false);
  useEffect(() => {
    isDownloadsOpenRef.current = isDownloadsOpen;
  }, [isDownloadsOpen]);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState('content');
  const [isSetupWizardOpen, setIsSetupWizardOpen] = useState(false);
  const [isDownloadedFilesOpen, setIsDownloadedFilesOpen] = useState(false);
  const [serverInfo, setServerInfo] = useState({
    loaded: false,
    isContainer: false,
    platform: 'win32',
    isElectron: false,
    serverMode: null
  });
  const [runtimeFallback, setRuntimeFallback] = useState(null);

  const detectedRuntimeMode = useMemo(() => resolveRuntimeMode({
    desktopShell: isDesktopShell,
    desktopRuntime,
    serverInfo
  }), [isDesktopShell, desktopRuntime, serverInfo]);

  const runtimeMode = detectedRuntimeMode === RUNTIME_MODES.DETECTING && runtimeFallback
    ? runtimeFallback
    : detectedRuntimeMode;

  const runtimeModeRef = useRef(runtimeMode);
  runtimeModeRef.current = runtimeMode;

  // If the desktop bridge/backend probe never answers (backend down), fall back after 2.5s
  // so Settings is not stuck on "detecting".
  useEffect(() => {
    if (detectedRuntimeMode !== RUNTIME_MODES.DETECTING) {
      setRuntimeFallback(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      setRuntimeFallback(isDesktopShell ? RUNTIME_MODES.DESKTOP_LOCAL : RUNTIME_MODES.WEB_SERVER);
    }, 2500);
    return () => clearTimeout(timer);
  }, [detectedRuntimeMode, isDesktopShell]);

  const handleOpenSettings = (tab = 'content') => {
    setSettingsInitialTab(tab);
    setIsSettingsOpen(true);
  };

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    fetch('/api/system/info', { signal: controller.signal })
      .then(r => r.json())
      .then(data => {
        if (data.success) {
          setServerInfo({
            loaded: true,
            isContainer: Boolean(data.isContainer),
            platform: data.platform || 'win32',
            isElectron: Boolean(data.isElectron),
            serverMode: data.serverMode || null,
            osName: data.osName || '',
            hostname: data.hostname || ''
          });
        } else {
          setServerInfo(prev => ({ ...prev, loaded: true }));
        }
      })
      .catch(() => {
        setServerInfo(prev => ({ ...prev, loaded: true }));
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      try { controller.abort(); } catch {}
    };
  }, []);

  // Downloader Real-Time State (SSE)
  const [downloadTasks, setDownloadTasks] = useState([]);
  const [downloadDir, setDownloadDir] = useState('');
  const [uiScale, setUiScale] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_ui_scale');
      if (stored) return parseFloat(stored) || 1.0;
    } catch {}
    return 1.0;
  });
  const [gpuSettings, setGpuSettings] = useState(() => {
    try {
      const stored = localStorage.getItem('aniflix_gpu_settings');
      if (stored) return JSON.parse(stored);
    } catch {}
    return {
      gpuProfile: 'igpu',
      enableUpscale: false,
      enableBackdropBlur: false,
      mpvProfile: 'igpu'
    };
  });

  // ---- 63-key application settings (mirror of shared/settings.defaults.cjs) ----
  const [appSettings, setAppSettings] = useState(() => getCachedAppSettings());
  const [backendToast, setBackendToast] = useState(null);
  const startupPageAppliedRef = useRef(false);
  const appSettingsStateRef = useRef(null);
  const persistSettingsTimerRef = useRef(null);
  appSettingsStateRef.current = appSettings;

  /**
   * Merge a settings patch into state.
   * `meta.persisted === true` means the caller already wrote it (SettingsModal auto-save,
   * reset, import); other callers (VideoPlayer inline controls) are persisted here with a
   * short debounce so dragging a slider does not spam POST /api/settings.
   */
  const handleUpdateAppSettings = useCallback((patch, meta) => {
    if (!patch || typeof patch !== 'object') return;
    const keys = Object.keys(patch).filter(key => patch[key] !== undefined);
    if (keys.length === 0) return;

    const current = appSettingsStateRef.current || {};
    const changed = keys.some(key => JSON.stringify(current[key]) !== JSON.stringify(patch[key]));
    const nextState = { ...current, ...patch };
    appSettingsStateRef.current = nextState;
    setAppSettings(nextState);

    if (typeof nextState.downloadDir === 'string' && nextState.downloadDir) setDownloadDir(nextState.downloadDir);
    if (typeof nextState.showTrayNotifications === 'boolean') {
      applyTrayNotificationSetting(nextState.showTrayNotifications);
    }

    if (meta?.persisted || !changed) return;

    if (persistSettingsTimerRef.current) clearTimeout(persistSettingsTimerRef.current);
    persistSettingsTimerRef.current = setTimeout(() => {
      saveAppSettings(patch, { mode: runtimeModeRef.current })
        .then((merged) => {
          if (!merged) return;
          const mergedState = { ...(appSettingsStateRef.current || {}), ...merged };
          appSettingsStateRef.current = mergedState;
          setAppSettings(mergedState);
        })
        .catch(() => {});
    }, 200);
  }, []);

  // Load settings for the resolved runtime mode; re-run when desktop-local/remote is known.
  useEffect(() => {
    if (runtimeMode === RUNTIME_MODES.DETECTING) return undefined;
    let cancelled = false;

    loadAppSettings({ mode: runtimeMode })
      .then((loaded) => {
        if (cancelled || !loaded) return;
        handleUpdateAppSettings(loaded, { persisted: true });
        // startupPage decides the first tab exactly once per app launch (not on every update).
        if (!startupPageAppliedRef.current) {
          startupPageAppliedRef.current = true;
          if (loaded.startupPage === 'favorites') setActiveTab('favorites');
          else if (loaded.startupPage === 'history') setActiveTab('history');
        }
      })
      .catch(() => {});

    const unsubscribe = onSettingsChanged((next, source) => {
      if (cancelled || !next) return;
      if (source === 'save') return; // local saves already apply the server response
      handleUpdateAppSettings(next, { persisted: true });
    }, { mode: runtimeMode });

    return () => {
      cancelled = true;
      if (persistSettingsTimerRef.current) clearTimeout(persistSettingsTimerRef.current);
      try { unsubscribe?.(); } catch {}
    };
  }, [handleUpdateAppSettings, runtimeMode]);

  // Desktop-local only: hydrate legacy GPU/MPV profile from the local settings.json. Remote
  // server values must never overwrite this client's Electron flags.
  useEffect(() => {
    if (runtimeMode !== RUNTIME_MODES.DESKTOP_LOCAL) return undefined;
    let cancelled = false;
    fetch('/api/settings')
      .then(r => r.json())
      .then((d) => {
        if (cancelled || !d?.success) return;
        setGpuSettings(prev => {
          const merged = {
            ...prev,
            ...(d.gpuProfile !== undefined ? { gpuProfile: d.gpuProfile } : {}),
            ...(d.enableUpscale !== undefined ? { enableUpscale: d.enableUpscale } : {}),
            ...(d.enableBackdropBlur !== undefined ? { enableBackdropBlur: d.enableBackdropBlur } : {}),
            ...(d.mpvProfile !== undefined ? { mpvProfile: d.mpvProfile } : {})
          };
          try { localStorage.setItem('aniflix_gpu_settings', JSON.stringify(merged)); } catch {}
          return merged;
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [runtimeMode]);

  // uiLanguage <-> currentLang (two-way sync; each direction stops when values match).
  useEffect(() => {
    const langSetting = appSettings?.uiLanguage;
    if (!langSetting || langSetting === currentLang) return;
    handleSelectLang(langSetting);
  }, [appSettings?.uiLanguage]);

  useEffect(() => {
    if (!appSettings?.uiLanguage || appSettings.uiLanguage === currentLang) return;
    saveAppSettings({ uiLanguage: currentLang }, { mode: runtimeModeRef.current })
      .then((merged) => { if (merged) setAppSettings(prev => ({ ...(prev || {}), ...merged })); })
      .catch(() => {});
  }, [currentLang]);

  // pauseAnimationsInBackground: pause CSS animations while the window is not visible.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const enabled = appSettings?.pauseAnimationsInBackground !== false;
    const desktop = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    const desktopApi = desktop?.desktop || null;
    let desktopHidden = false;

    const apply = () => {
      const hidden = Boolean(document.hidden) || document.visibilityState === 'hidden' || desktopHidden;
      if (enabled && hidden) document.body.classList.add('aniflix-pause-animations');
      else document.body.classList.remove('aniflix-pause-animations');
    };

    apply();
    document.addEventListener('visibilitychange', apply);

    const offs = [];
    if (typeof desktop?.onVisibilityChanged === 'function') {
      offs.push(desktop.onVisibilityChanged((visible) => { desktopHidden = visible === false; apply(); }));
    } else if (typeof desktop?.onWindowVisibility === 'function') {
      offs.push(desktop.onWindowVisibility((visible) => { desktopHidden = visible === false; apply(); }));
    } else if (desktopApi) {
      if (typeof desktopApi.onWindowHidden === 'function') {
        offs.push(desktopApi.onWindowHidden(() => { desktopHidden = true; apply(); }));
      }
      if (typeof desktopApi.onWindowShown === 'function') {
        offs.push(desktopApi.onWindowShown(() => { desktopHidden = false; apply(); }));
      }
    }

    return () => {
      document.removeEventListener('visibilitychange', apply);
      document.body.classList.remove('aniflix-pause-animations');
      offs.forEach((off) => { try { off?.(); } catch {} });
    };
  }, [appSettings?.pauseAnimationsInBackground]);

  // Tray actions: "Downloads" opens the download manager, "Settings" opens this modal.
  useEffect(() => {
    const desktop = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    const desktopApi = desktop?.desktop || null;
    const onTrayAction = desktop?.onTrayAction || desktopApi?.onTrayAction;
    const onOpenDownloads = desktop?.onOpenDownloads;
    if (typeof onTrayAction !== 'function' && typeof onOpenDownloads !== 'function') return undefined;

    const offs = [];
    const handleAction = (payload) => {
      const action = typeof payload === 'string' ? payload : payload?.action || payload?.id || payload?.name;
      if (!action) return;
      if (action === 'downloads' || action === 'open-downloads') setIsDownloadsOpen(true);
      else if (action === 'settings' || action === 'open-settings') handleOpenSettings('content');
    };

    if (typeof onTrayAction === 'function') {
      const off = onTrayAction(handleAction);
      if (typeof off === 'function') offs.push(off);
    }
    if (typeof onOpenDownloads === 'function') {
      const off = onOpenDownloads(() => setIsDownloadsOpen(true));
      if (typeof off === 'function') offs.push(off);
    }

    return () => offs.forEach((off) => { try { off(); } catch {} });
  }, []);

  // Backend status: toast when the desktop shell reports a reconnect / failure.
  useEffect(() => {
    const desktop = typeof window !== 'undefined' ? window.aniflixDesktop : null;
    const onBackendStatus = desktop?.onBackendStatus || desktop?.desktop?.onBackendStatus;
    let toastTimer = null;
    let lastState = null;

    const showToast = (message, tone = 'success') => {
      setBackendToast({ message, tone, id: Date.now() });
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => setBackendToast(null), 4000);
    };

    const runtimeApi = desktop?.desktop?.getRuntimeInfo;
    const refreshRuntime = () => {
      if (typeof runtimeApi !== 'function') return;
      Promise.resolve(runtimeApi())
        .then((info) => { if (info) setDesktopRuntime(info); })
        .catch(() => {});
    };

    let offStatus = null;
    if (typeof onBackendStatus === 'function') {
      offStatus = onBackendStatus((status) => {
        const state = typeof status === 'string' ? status : status?.state || status?.status;
        if (!state) return;
        // The worker may have been spawned after the first getRuntimeInfo() call (fast
        // startup draws the window before the fork finishes). Re-read ownership on ready.
        if (state === 'ready') refreshRuntime();
        const wasDown = lastState === 'error' || lastState === 'disconnected' || lastState === 'offline';
        if (state === 'ready' && wasDown) {
          showToast(currentLang.startsWith('zh') ? '已重新連線至後端服務' : 'Reconnected to the backend service');
        } else if (state === 'error' || state === 'disconnected' || state === 'offline') {
          showToast(currentLang.startsWith('zh') ? '後端服務連線中斷，正在重新連線…' : 'Backend disconnected — reconnecting…', 'warn');
        }
        lastState = state;
      });
    }

    const onOnline = () => showToast(currentLang.startsWith('zh') ? '網路已恢復連線' : 'Network connection restored');
    window.addEventListener('online', onOnline);

    return () => {
      window.removeEventListener('online', onOnline);
      if (toastTimer) clearTimeout(toastTimer);
      if (typeof offStatus === 'function') offStatus();
    };
  }, []);

  // 1. Initial Content Data Fetching (Parallelized SWR Background Revalidation)
  useEffect(() => {
    async function loadInitialData() {
      // Only show full-screen blocking spinner if we have no cached data at all
      if (!hasHomeCache()) {
        setIsLoading(true);
      }

      try {
        const now = new Date();
        const currentYear = now.getFullYear();
        const m = now.getMonth() + 1;
        const currentSeason = (m >= 1 && m <= 3) ? 'WINTER' : (m >= 4 && m <= 6) ? 'SPRING' : (m >= 7 && m <= 9) ? 'SUMMER' : 'FALL';

        const safeFetch = (url) =>
          fetchJsonWithRetry(url, {}, { retries: 1, retryDelayMs: 800, requireSuccess: true })
            .catch(() => ({ success: false }));

        // Wave 1: Above-the-fold primary data (avoids 10-request AniList rate-limit spike on boot)
        const [trendRes, seasonRes, thisSeasonData] = await Promise.all([
          safeFetch('/api/trending?perPage=50'),
          safeFetch('/api/catalog/current-season'),
          safeFetch(`/api/catalog?year=${currentYear}&season=${currentSeason}&perPage=50`)
        ]);

        const newCache = {};
        if (trendRes.success && Array.isArray(trendRes.data) && trendRes.data.length > 0) {
          setTrending(trendRes.data);
          newCache.trending = trendRes.data;
        }
        if (thisSeasonData.success && Array.isArray(thisSeasonData.media) && thisSeasonData.media.length > 0) {
          setThisSeasonAnimes(thisSeasonData.media);
          newCache.thisSeasonAnimes = thisSeasonData.media;
        }
        if (seasonRes && seasonRes.success) {
          setCurrentSeasonInfo({ year: seasonRes.year, season: seasonRes.season, label: seasonRes.label });
          setCatalogYear(seasonRes.year);
        }

        // Unblock initial render as soon as above-the-fold shelves arrive
        setIsLoading(false);

        // Wave 2: Secondary shelves staggered slightly to stay well within AniList rate limits
        await new Promise((r) => setTimeout(r, 250));
        const [popRes, topRes, upRes, actRes, fanRes] = await Promise.all([
          safeFetch('/api/popular?perPage=50'),
          safeFetch('/api/top-rated?perPage=50'),
          safeFetch('/api/upcoming?perPage=50'),
          safeFetch('/api/genre/Action?perPage=50'),
          safeFetch('/api/genre/Fantasy?perPage=50')
        ]);

        if (popRes.success && Array.isArray(popRes.data) && popRes.data.length > 0) { setPopular(popRes.data); newCache.popular = popRes.data; }
        if (topRes.success && Array.isArray(topRes.data) && topRes.data.length > 0) { setTopRated(topRes.data); newCache.topRated = topRes.data; }
        if (actRes.success && Array.isArray(actRes.data) && actRes.data.length > 0) { setActionAnimes(actRes.data); newCache.actionAnimes = actRes.data; }
        if (fanRes.success && Array.isArray(fanRes.data) && fanRes.data.length > 0) { setFantasyAnimes(fanRes.data); newCache.fantasyAnimes = fanRes.data; }
        if (upRes.success && Array.isArray(upRes.data) && upRes.data.length > 0) { setUpcoming(upRes.data); newCache.upcoming = upRes.data; }

        try {
          if (Object.keys(newCache).length > 0) {
            localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(newCache));
          }
        } catch {}
      } catch (err) {
        console.error('Failed to load anime categories:', err);
      } finally {
        setIsLoading(false);
      }
    }

    loadInitialData();

    // Check environment status quietly (built-in HTML5 web player is always ready)
    fetch('/api/environment/status')
      .then(r => r.json())
      .catch(() => {});

    // Load persistent settings (Downloads & GPU profile)
    fetch('/api/settings')
      .then(r => r.json())
      .then(d => {
        if (d.success) {
          if (d.downloadDir) setDownloadDir(d.downloadDir);
          if (d.uiScale && !localStorage.getItem("aniflix_ui_scale")) { handleUpdateUiScale(d.uiScale); }
          // GPU profile/upscale/MPV profile are client-side (Electron flags / local MPV);
          // never hydrate them from a remote server's settings. The local mirror below is
          // initialized from localStorage and updated only by this client's own controls.
        }
      })
      .catch(() => {});
  }, []);

  // 2. Fetch Personalized Recommendations
  useEffect(() => {
    async function loadRecs() {
      try {
        const res = await fetch('/api/recommendations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            favoriteIds: favorites.map(f => f.id),
            favorites: favorites.map(slimAnimeForSync),
            watchHistory: watchHistory.slice(0, 300).map(item => (
              item && item.anime ? { ...item, anime: slimAnimeForSync(item.anime) } : item
            )),
            limit: 60
          })
        });
        const d = await res.json();
        if (d.success && Array.isArray(d.data)) {
          setRecommendations(d.data);
        }
      } catch (err) {
        console.warn('Failed to fetch recommendations:', err);
      }
    }

    loadRecs();
  }, [favorites, watchHistory]);

  // 3. Catalog Fetching Handler (with background next-page prefetch)
  const buildCatalogUrl = useCallback((year, season, sort, page, studio, range) => {
    const sParam = season && season !== 'ALL' ? `&season=${season}` : '';
    const adultParam = `&isAdult=${!hideR18}`;
    const studioParam = studio && studio !== 'ALL' ? `&studio=${encodeURIComponent(studio)}` : '';
    const rangeParam = range?.from && range?.to ? `&yearFrom=${range.from}&yearTo=${range.to}` : '';
    return `/api/catalog?year=${year}${sParam}${rangeParam}&sort=${sort}&page=${page}&perPage=50${adultParam}${studioParam}`;
  }, [hideR18]);

  const loadCatalogData = async (year, season, sort, page = 1, append = false, studio = catalogStudio, range = catalogRange) => {
    setCatalogLoading(true);
    try {
      const url = buildCatalogUrl(year, season, sort, page, studio, range);
      let res = null;
      if (paginationPrefetchRef.current.has(url)) {
        res = await paginationPrefetchRef.current.get(url);
        paginationPrefetchRef.current.delete(url);
      }
      if (!res) {
        res = await fetchJsonWithRetry(url, {}, { retries: 1, retryDelayMs: 800, requireSuccess: true });
      }
      if (res?.success && Array.isArray(res.media)) {
        if (append) {
          setCatalogAnimes(prev => mergeUniqueAnimes(prev, res.media));
        } else {
          setCatalogAnimes(res.media);
        }
        const hasNext = !!res.pageInfo?.hasNextPage;
        setHasMoreCatalog(hasNext);
        setCatalogPage(page);

        // Immediately prefetch page + 1 in the background so "Load More" is instantaneous
        if (hasNext) {
          const nextUrl = buildCatalogUrl(year, season, sort, page + 1, studio, range);
          prefetchUrlInBackground(nextUrl);
        }
      }
    } catch (err) {
      console.error('Failed to load catalog anime:', err);
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'catalog') {
      loadCatalogData(catalogYear, catalogSeason, catalogSort, 1, false, catalogStudio, catalogRange);
    } else if (activeTab === 'upcoming') {
      prefetchUrlInBackground(getCarouselPageUrl('upcoming', (carouselPages.upcoming || 1) + 1));
    } else if (['trending', 'top-rated', 'Action', 'Fantasy'].includes(activeTab)) {
      const keyMap = { trending: 'trending', 'top-rated': 'topRated', Action: 'action', Fantasy: 'fantasy' };
      const k = keyMap[activeTab];
      if (k) prefetchUrlInBackground(getCarouselPageUrl(k, (carouselPages[k] || 1) + 1));
    }
  }, [activeTab, catalogYear, catalogSeason, catalogSort, catalogStudio, hideR18, catalogRange]);

  // IntersectionObserver early auto-trigger when scrolling within 600px of Load More button
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (activeTab === 'catalog' && hasMoreCatalog && !catalogLoading) {
          loadCatalogData(catalogYear, catalogSeason, catalogSort, catalogPage + 1, true, catalogStudio, catalogRange);
        } else if (activeTab === 'upcoming' && carouselHasMore.upcoming && !carouselLoadingMore.upcoming) {
          handleLoadMoreCarousel('upcoming');
        } else if (['trending', 'top-rated', 'Action', 'Fantasy'].includes(activeTab)) {
          const keyMap = { trending: 'trending', 'top-rated': 'topRated', Action: 'action', Fantasy: 'fantasy' };
          const k = keyMap[activeTab];
          if (k && carouselHasMore[k] && !carouselLoadingMore[k]) {
            handleLoadMoreCarousel(k);
          }
        }
      },
      { rootMargin: '600px 0px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeTab,
    hasMoreCatalog,
    catalogLoading,
    catalogYear,
    catalogSeason,
    catalogSort,
    catalogPage,
    catalogStudio,
    catalogRange,
    carouselHasMore,
    carouselLoadingMore,
    carouselPages
  ]);

  // 3. Real-Time Downloader updates: SSE with an automatic polling fallback.
  // Reverse proxies that terminate HTTP/2 (Synology DSM nginx) intermittently reset
  // long-lived SSE streams (ERR_HTTP2_PROTOCOL_ERROR). Rather than showing a dead
  // download list, fall back to polling until a fresh SSE stream connects again.
  useEffect(() => {
    let eventSource = null;
    let pollTimer = null;
    let sseFailures = 0;
    let disposed = false;

    const applyEvent = (data) => {
      if (!data || !data.type) return;
      if (data.type === 'SNAPSHOT') {
        setDownloadTasks(data.tasks || []);
      } else if (data.type === 'TASKS_ADDED') {
        setDownloadTasks(prev => [...(data.tasks || []), ...prev]);
      } else if (data.type === 'TASK_UPDATED' && data.task) {
        if (isDownloadsOpenRef.current) {
          setDownloadTasks(prev => prev.map(t => (t.id === data.task.id ? data.task : t)));
        } else {
          setDownloadTasks(prev => {
            const existing = prev.find(t => t.id === data.task.id);
            if (existing && existing.status !== data.task.status) {
              return prev.map(t => (t.id === data.task.id ? data.task : t));
            }
            return prev; // Same reference -> React skips re-render!
          });
        }
      }
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPolling = () => {
      if (pollTimer || disposed) return;
      const poll = async () => {
        try {
          const res = await fetch('/api/downloads');
          const data = await res.json();
          if (!disposed && data?.success && Array.isArray(data.tasks)) {
            setDownloadTasks(data.tasks);
          }
        } catch {}
      };
      poll();
      pollTimer = setInterval(poll, 6000);
    };

    const connect = () => {
      if (disposed) return;
      try {
        eventSource = new EventSource('/api/downloads/events');
      } catch {
        startPolling();
        return;
      }
      eventSource.onopen = () => {
        sseFailures = 0;
        stopPolling();
      };
      eventSource.onmessage = (e) => {
        try {
          applyEvent(JSON.parse(e.data));
        } catch (err) {
          console.warn('SSE parse error:', err?.message || err);
        }
      };
      eventSource.onerror = (err) => {
        sseFailures += 1;
        console.warn('SSE connection notice (auto-reconnecting):', err?.type || err);
        // Give EventSource one automatic retry, then close it to stop infinite HTTP/2 reconnect spam and guarantee live data via polling.
        if (sseFailures >= 2) {
          try {
            eventSource?.close();
            eventSource = null;
          } catch {}
          startPolling();
        }
      };
    };

    connect();

    // Load initial settings
    fetch('/api/settings')
      .then(r => r.json())
      .then(d => { if (d.downloadDir) setDownloadDir(d.downloadDir); })
      .catch(() => {});

    return () => {
      disposed = true;
      stopPolling();
      try { eventSource?.close(); } catch {}
    };
  }, []);

  // 4. Debounced Search
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    const delayDebounceFn = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(searchQuery)}`);
        const data = await res.json();
        if (data.success) {
          setSearchResults(data.data);
        }
      } catch (err) {
        console.error('Search failed:', err);
      } finally {
        setIsSearching(false);
      }
    }, 350);

    return () => clearTimeout(delayDebounceFn);
  }, [searchQuery]);

  // Featured Anime for Netflix Hero Banner
  const featuredAnime = useMemo(() => {
    const list = filterAnimeList(trending.length > 0 ? trending : popular);
    return list[0] || null;
  }, [trending, popular, hideR18]);

  // Favorite toggle handler with real-time notification trigger
  const handleToggleFavorite = (anime) => {
    if (!anime || !anime.id) return;
    setFavorites(prev => {
      const exists = prev.some(f => f.id === anime.id);
      let updated;
      if (exists) {
        updated = prev.filter(f => f.id !== anime.id);
      } else {
        const { matchPercent, recommendationReason, recReason, ...cleanAnime } = anime;
        updated = [cleanAnime, ...prev];
        const title = anime.title?.chinese || anime.title?.romaji || anime.title?.english || '動漫';
        sendAnimeNotification({
          title: `💖 已加入追蹤關注`,
          body: `當《${title}》開播或有新集數發布時，將第一時間向您通知！`,
          icon: getAnimeCoverUrl(anime) || '/build/icon.png',
          animeId: anime.id
        });
        requestNotificationPermission().catch(() => {});
      }
      try {
        localStorage.setItem('aniflix_favorites', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  // Listen for open anime event triggered by notification click
  useEffect(() => {
    const handleOpenAnimeFromNotif = async (e) => {
      const animeId = e.detail?.animeId;
      if (!animeId) return;
      try {
        const res = await fetch(`/api/anime/${animeId}`);
        const data = await res.json();
        if (data.success && data.data) {
          setSelectedAnime(data.data);
        }
      } catch (err) {
        console.warn('Failed to load anime from notification:', err);
      }
    };
    window.addEventListener('aniflix:open_anime', handleOpenAnimeFromNotif);
    return () => window.removeEventListener('aniflix:open_anime', handleOpenAnimeFromNotif);
  }, []);

  // Periodic Favorite Airing Status Checker
  useEffect(() => {
    if (favorites.length > 0) {
      checkFavoritesForNewAiring(favorites);
      const interval = setInterval(() => checkFavoritesForNewAiring(favorites), 15 * 60 * 1000);
      return () => clearInterval(interval);
    }
  }, [favorites]);

  // Handlers for Player & Downloads
  const handlePlay = (anime, episode = 1, audioMode = 'sub') => {
    startTransition(() => {
      setActivePlayer({ anime, episode, audioMode });
    });
    // Append to watch history deferred out of pointer interaction frame to eliminate INP latency
    setTimeout(() => {
      setWatchHistory(prev => {
        const filtered = prev.filter(item => item.anime?.id !== anime.id);
        const updated = [{ anime, episode, timestamp: Date.now() }, ...filtered].slice(0, 30);
        try {
          localStorage.setItem('aniflix_watch_history', JSON.stringify(updated));
        } catch {}
        return updated;
      });
    }, 0);
  };

  const handleMoreInfo = (anime) => {
    startTransition(() => {
      setSelectedAnime(anime);
    });
  };

  // --- URL Routing & Deep-Linking Engine ---
  const activePlayerRef = useRef(activePlayer);
  activePlayerRef.current = activePlayer;
  const selectedAnimeRef = useRef(selectedAnime);
  selectedAnimeRef.current = selectedAnime;

  useEffect(() => {
    if (activePlayer?.anime) saveRouteAnimeCache(activePlayer.anime);
    else if (selectedAnime) saveRouteAnimeCache(selectedAnime);
  }, [activePlayer, selectedAnime]);

  const fetchAnimeByIdWithRetry = useCallback(async (animeId, signal, retries = 2) => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(`/api/anime/${encodeURIComponent(animeId)}`, { signal });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data?.success && data.data) return data.data;
        if (attempt === retries) return null;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        if (attempt === retries) return null;
      }
      await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
    }
    return null;
  }, []);

  // 1. Initial Route Deep-Linking: e.g. /anime/30203/1 or /anime/30203
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.pathname) return undefined;
    const route = parseAnimeRoutePath(window.location.pathname);
    if (!route) return undefined;

    const hadInitialAnime = Boolean(initialRouteAnime);
    const controller = new AbortController();
    fetchAnimeByIdWithRetry(route.animeId, controller.signal)
      .then(anime => {
        if (controller.signal.aborted) return;
        if (hadInitialAnime) {
          const curId = route.hasEpisode ? activePlayerRef.current?.anime?.id : selectedAnimeRef.current?.id;
          if (String(curId) !== String(route.animeId)) return;
        }
        if (anime) {
          saveRouteAnimeCache(anime);
          if (route.hasEpisode) {
            setActivePlayer(prev => ({
              anime,
              episode: prev?.episode || route.episode,
              audioMode: prev?.audioMode || 'sub',
              directStreamUrl: prev?.directStreamUrl
            }));
          } else {
            setSelectedAnime(anime);
          }
        }
      })
      .catch(err => {
        if (err?.name !== 'AbortError') {
          console.warn('[Router] Failed to restore anime from URL:', err);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setPendingRoute(null);
        }
      });

    return () => controller.abort();
  }, [fetchAnimeByIdWithRetry]);

  // 2. Handle Browser Back & Forward Navigation (popstate)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const onPopState = () => {
      const route = parseAnimeRoutePath(window.location.pathname);
      if (!route) {
        setPendingRoute(null);
        setActivePlayer(null);
        setSelectedAnime(null);
        document.title = 'AniFlix - Anime Streaming & Downloader';
        return;
      }

      const { animeId, episode, hasEpisode } = route;
      const curPlayer = activePlayerRef.current;
      const curSelected = selectedAnimeRef.current;

      if (hasEpisode) {
        if (curPlayer?.anime?.id === Number(animeId) || String(curPlayer?.anime?.id) === animeId) {
          setActivePlayer(prev => prev ? { ...prev, episode } : null);
        } else {
          const cached = findCachedAnimeById(animeId);
          if (cached) {
            setActivePlayer({ anime: cached, episode, audioMode: 'sub' });
            setSelectedAnime(null);
          }
          fetchAnimeByIdWithRetry(animeId)
            .then(anime => {
              if (anime) {
                setActivePlayer({ anime, episode, audioMode: 'sub' });
                setSelectedAnime(null);
              }
            })
            .catch(() => {});
        }
      } else {
        setActivePlayer(null);
        if (curSelected?.id === Number(animeId) || String(curSelected?.id) === animeId) {
          // Already on this modal
        } else {
          const cached = findCachedAnimeById(animeId);
          if (cached) {
            setSelectedAnime(cached);
          }
          fetchAnimeByIdWithRetry(animeId)
            .then(anime => {
              if (anime) setSelectedAnime(anime);
            })
            .catch(() => {});
        }
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [fetchAnimeByIdWithRetry]);

  // 3. Keep URL bar synchronized with active anime & episode in real time
  useEffect(() => {
    if (typeof window === 'undefined' || !window.location.protocol.startsWith('http')) return;
    // Never overwrite the deep-link URL while initial F5 route restoration is still pending.
    if (pendingRoute) return;

    let targetPath = '/';
    let targetTitle = 'AniFlix - Anime Streaming & Downloader';

    if (activePlayer && activePlayer.anime) {
      const animeId = activePlayer.anime.id;
      const ep = activePlayer.episode || 1;
      targetPath = `/anime/${animeId}/${ep}`;
      const title = pickAnimeTitle(activePlayer.anime, currentLang) || 'Anime';
      targetTitle = `${title} - 第 ${ep} 集 | AniFlix`;
    } else if (selectedAnime) {
      const animeId = selectedAnime.id;
      targetPath = `/anime/${animeId}`;
      const title = pickAnimeTitle(selectedAnime, currentLang) || 'Anime';
      targetTitle = `${title} | AniFlix`;
    }

    if (window.location.pathname !== targetPath) {
      window.history.pushState(
        {
          animeId: activePlayer?.anime?.id || selectedAnime?.id,
          episode: activePlayer?.episode,
          type: activePlayer ? 'play' : selectedAnime ? 'detail' : 'home'
        },
        '',
        targetPath
      );
    }
    document.title = targetTitle;
  }, [activePlayer, selectedAnime, currentLang, pendingRoute]);

  const handleClearWatchHistory = () => {
    setWatchHistory([]);
    try {
      localStorage.removeItem('aniflix_watch_history');
    } catch {}
  };

  const handleRemoveWatchHistory = (animeId) => {
    setWatchHistory(prev => {
      const updated = prev.filter(item => item.anime?.id !== animeId);
      try {
        localStorage.setItem('aniflix_watch_history', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const formatTimeAgo = (timestamp) => {
    if (!timestamp) return '';
    const diffMs = Date.now() - timestamp;
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'Yesterday';
    return `${diffDays}d ago`;
  };

  const handlePlayMpv = async (anime, episode = 1, audioMode = 'sub', directStreamUrl = null) => {
    const title = anime.title?.english || anime.title?.romaji || 'Anime';
    try {
      let streamUrl = directStreamUrl;
      let referer = 'https://zokoanime.video/';
      if (!streamUrl) {
        const candidates = [
          anime.title?.romaji, 
          anime.title?.english, 
          anime.title?.native, 
          anime.titleZhTW,
          anime.titleZhCN,
          anime.titleZh
        ].filter(Boolean);
        const maxAiredCap = getMaxAiredCap(anime);

        const res = await fetch('/api/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            animeTitle: title, 
            episode, 
            mode: audioMode, 
            candidates, 
            maxAiredCap 
          })
        });
        const d = await res.json();
        streamUrl = d.data?.streamUrl;
        if (d.data?.referer) referer = d.data.referer;
      }

      await fetch('/api/play/mpv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamUrl,
          title: `${title} - Ep ${episode}`,
          referer,
          profile: gpuSettings.mpvProfile,
          enableUpscale: gpuSettings.enableUpscale
        })
      });
    } catch (err) {
      console.error('MPV launch error:', err);
    }
  };

  const handleOpenBatchDownload = (anime, audioMode = 'sub', initialRange = '') => {
    startTransition(() => {
      setBatchDownloadData({ anime, audioMode, initialRange });
      setSelectedAnime(null);
    });
  };

  const handleStartDownload = async (payload) => {
    try {
      if (payload.downloadTarget === 'device') {
        // Direct browser file download onto the local device
        setBatchDownloadData(null);
        const eps = payload.episodeNumbers || [];
        const epCount = eps.length;
        for (const ep of eps) {
          try {
            const streamRes = await fetch('/api/stream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                animeTitle: payload.animeTitle,
                episode: ep,
                audio: payload.audio || 'sub'
              })
            });
            const streamData = await streamRes.json();
            const targetUrl = streamData.streamUrl || streamData.url;
            if (targetUrl) {
              const a = document.createElement('a');
              a.href = targetUrl;
              a.download = `${payload.animeTitle}_EP${ep}.mp4`;
              a.target = '_blank';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            }
          } catch (e) {
            console.warn('Device download stream resolve error:', e);
          }
        }
        return;
      }

      await fetch('/api/downloads/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      setBatchDownloadData(null);
      setIsDownloadsOpen(true);
    } catch (err) {
      console.error('Download queue error:', err);
    }
  };

  const handleCancelTask = async (id) => {
    await fetch('/api/downloads/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
  };

  const handleClearCompleted = async () => {
    await fetch('/api/downloads/clear', { method: 'POST' });
  };

  const handleOpenFolder = async (folderPath) => {
    const platform = getPlatformInfo();
    const cleanPath = typeof folderPath === 'string' && folderPath.trim() ? folderPath.trim() : null;

    // On mobile devices (iOS / Android) or remote web browser, launch the in-app DownloadedFilesModal
    if (platform.isMobile || !platform.isLocalhost) {
      setIsDownloadedFilesOpen(true);
      return;
    }

    try {
      const res = await fetch('/api/downloads/open-folder', { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cleanPath ? { folderPath: cleanPath } : {})
      });
      const data = await res.json();
      if (data.mode === 'web') {
        setIsDownloadedFilesOpen(true);
      }
    } catch {
      setIsDownloadedFilesOpen(true);
    }
  };

  const handlePlayDownloadedFile = (fileInfo) => {
    setActivePlayer({
      anime: {
        id: `local_${Date.now()}`,
        title: {
          english: fileInfo.title,
          romaji: fileInfo.title,
          native: fileInfo.title
        },
        episodes: 1,
        isLocal: true
      },
      episode: 1,
      audioMode: 'sub',
      directStreamUrl: fileInfo.streamUrl
    });
  };

  // UI Zoom & Scale Handler
  const applyWebZoom = (scale) => {
    const nextZoom = scale === 1 ? '' : String(scale);
    if (document.documentElement.style.zoom !== nextZoom) {
      document.documentElement.style.zoom = nextZoom;
    }
  };

  const handleUpdateUiScale = useCallback((nextScale) => {
    const s = Math.max(0.6, Math.min(2.0, Math.round((Number(nextScale) || 1.0) * 100) / 100));
    setUiScale(s);
    try {
      localStorage.setItem("aniflix_ui_scale", String(s));
    } catch {}
    if (window.aniflixDesktop?.setZoomFactor) {
      window.aniflixDesktop.setZoomFactor(s);
    } else {
      applyWebZoom(s);
    }
  }, []);

  useEffect(() => {
    if (window.aniflixDesktop?.setZoomFactor) {
      window.aniflixDesktop.setZoomFactor(uiScale);
    } else {
      applyWebZoom(uiScale);
    }
    if (window.aniflixDesktop?.onZoomChange) {
      return window.aniflixDesktop.onZoomChange((factor) => {
        setUiScale(factor);
        try {
          localStorage.setItem("aniflix_ui_scale", String(factor));
        } catch {}
      });
    }
  }, [uiScale]);

  const handleSaveSettings = async (settings) => {
    if (!settings || typeof settings !== 'object') return;

    // 1. Optimistically update local GPU mirror & localStorage immediately (0ms UI reaction)
    setGpuSettings(prev => {
      const updated = {
        ...prev,
        ...(settings.gpuProfile !== undefined ? { gpuProfile: settings.gpuProfile } : {}),
        ...(settings.enableUpscale !== undefined ? { enableUpscale: settings.enableUpscale } : {}),
        ...(settings.enableBackdropBlur !== undefined ? { enableBackdropBlur: settings.enableBackdropBlur } : {}),
        ...(settings.mpvProfile !== undefined ? { mpvProfile: settings.mpvProfile } : {})
      };
      try {
        localStorage.setItem('aniflix_gpu_settings', JSON.stringify(updated));
      } catch {}
      return updated;
    });

    // 2. Persist through the shared settings store (desktop bridge when present, REST otherwise).
    try {
      const merged = await saveAppSettings(settings, { mode: runtimeModeRef.current });
      if (merged) {
        setAppSettings(prev => ({ ...(prev || {}), ...merged }));
        if (merged.downloadDir) setDownloadDir(merged.downloadDir);
        if (typeof merged.showTrayNotifications === 'boolean') {
          applyTrayNotificationSetting(merged.showTrayNotifications);
        }
      }

      // 3. Keep the GPU mirror in sync with whatever the server accepted.
      if (merged) {
        setGpuSettings(prev => {
          const synced = {
            ...prev,
            ...(merged.gpuProfile !== undefined ? { gpuProfile: merged.gpuProfile } : {}),
            ...(merged.enableUpscale !== undefined ? { enableUpscale: merged.enableUpscale } : {}),
            ...(merged.enableBackdropBlur !== undefined ? { enableBackdropBlur: merged.enableBackdropBlur } : {}),
            ...(merged.mpvProfile !== undefined ? { mpvProfile: merged.mpvProfile } : {})
          };
          try {
            localStorage.setItem('aniflix_gpu_settings', JSON.stringify(synced));
          } catch {}
          return synced;
        });
      }
    } catch (err) {
      console.warn('Failed to save settings:', err);
    }
  };

  // Open an anime picked from the search typeahead: paint immediately with the light
  // suggestion object, then hydrate with full details (description, episodes, trailers).
  const handleOpenAnimeFromSearch = useCallback(async (anime) => {
    if (!anime) return;
    setSelectedAnime(anime);
    if (!anime.id) return;
    try {
      const res = await fetch(`/api/anime/${anime.id}`);
      const data = await res.json();
      if (data?.success && data.data) {
        setSelectedAnime(prev => (prev && String(prev.id) === String(anime.id) ? data.data : prev));
      }
    } catch {}
  }, []);

  const activeDownloadsCount = downloadTasks.filter(
    t => t.status === 'DOWNLOADING' || t.status === 'QUEUED'
  ).length;

  return (
    <div className="min-h-screen bg-[#141414] text-white flex flex-col justify-between selection:bg-[#E50914] selection:text-white">
      {/* Desktop title bar: drag strip under the native window controls */}
      {isDesktopShell && (
        <div className="desktop-titlebar" aria-hidden="true">
          <span className="desktop-titlebar__brand">AniFlix</span>
        </div>
      )}

      {/* Top Navigation */}
      <Navbar
        searchQuery={searchQuery}
        onSearch={setSearchQuery}
        activeDownloadsCount={activeDownloadsCount}
        onOpenDownloads={() => setIsDownloadsOpen(true)}
        onOpenSettings={() => handleOpenSettings('content')}
        onOpenUserProfile={() => setIsUserProfileOpen(true)}
        currentUser={currentUser}
        onOpenAnime={handleOpenAnimeFromSearch}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        favoritesCount={favorites.length}
        watchHistoryCount={watchHistory.length}
        currentLang={currentLang}
        onSelectLang={handleSelectLang}
        t={t}
        theme={theme}
        onToggleTheme={(nextTheme) => setTheme(nextTheme)}
      />

      {/* Top Status & Announcement Marquee Bar */}
      {activeTab === 'home' && !searchQuery && (
        <div className="pt-[58px] sm:pt-[64px] relative z-30">
          <MarqueeTicker 
            currentLang={currentLang}
            isContainer={serverInfo.isContainer}
            todayAiring={todayAiring}
            onOpenAnime={setSelectedAnime}
          />
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 pb-16">
        {/* Search Results Grid View */}
        {searchQuery ? (
          <div className="pt-24 px-4 md:px-12">
            <div className="flex items-center gap-2 mb-6">
              <Search className="w-5 h-5 text-[#E50914]" />
              <h2 className="text-xl font-bold">
                Search results for <span className="text-rose-400 font-semibold">"{searchQuery}"</span>
              </h2>
            </div>

            {isSearching ? (
              <div className="h-64 flex items-center justify-center">
                <Loader2 className="w-10 h-10 text-[#E50914] animate-spin" />
              </div>
            ) : searchResults.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                {filterAnimeList(searchResults).map((anime) => (
                  <AnimeCard
                    key={anime.id}
                    anime={anime}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={setSelectedAnime}
                    isFavorite={favoriteIds.has(anime.id)}
                    onToggleFavorite={handleToggleFavorite}
                  />
                ))}
              </div>
            ) : (
              <div className="h-64 flex flex-col items-center justify-center text-zinc-500">
                <p className="text-base font-semibold">{t('noAnimeFound')} "{searchQuery}"</p>
                <p className="text-xs mt-1">{t('tryAnotherQuery')}</p>
              </div>
            )}
          </div>
        ) : activeTab === 'favorites' ? (
          /* Favorites Tab Grid */
          <div className="pt-24 px-4 md:px-12">
            <div className="flex items-center gap-2 mb-6">
              <Heart className="w-6 h-6 text-red-500 fill-red-500" />
              <h2 className="text-2xl font-black text-white">{t('myFavorites')} ({filteredFavorites.length})</h2>
            </div>

            {filteredFavorites.length === 0 ? (
              <div className="h-80 flex flex-col items-center justify-center text-zinc-400 bg-zinc-900/30 rounded-2xl border border-zinc-800">
                <Heart className="w-12 h-12 text-zinc-500 mb-3" />
                <p className="text-base font-bold text-zinc-300">{t('favoritesEmpty')}</p>
                <p className="text-xs text-zinc-500 mt-1 max-w-sm text-center">
                  {t('favoritesEmptyDesc')}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                {filteredFavorites.map((anime) => (
                  <AnimeCard
                    key={anime.id}
                    anime={anime}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={setSelectedAnime}
                    isFavorite={true}
                    onToggleFavorite={handleToggleFavorite}
                    isRecommendation={false}
                  />
                ))}
              </div>
            )}
          </div>
        ) : activeTab === 'history' ? (
          /* Watch History Tab Grid */
          <div className="pt-24 px-4 md:px-12">
            <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
              <div className="flex items-center gap-2">
                <History className="w-6 h-6 text-indigo-400" />
                <h2 className="text-2xl font-black text-white">{t('watchHistoryTitle')} ({watchHistory.filter(i => i.anime && (!hideR18 || (!i.anime.isAdult && !i.anime.genres?.includes('Hentai')))).length})</h2>
              </div>
              {watchHistory.length > 0 && (
                <button
                  onClick={handleClearWatchHistory}
                  className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-red-400 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-red-900/50 transition-colors shadow-sm"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('clearWatchHistory')}</span>
                </button>
              )}
            </div>

            {watchHistory.filter(i => i.anime && (!hideR18 || (!i.anime.isAdult && !i.anime.genres?.includes('Hentai')))).length === 0 ? (
              <div className="h-80 flex flex-col items-center justify-center text-zinc-400 bg-zinc-900/30 rounded-2xl border border-zinc-800">
                <History className="w-12 h-12 text-zinc-500 mb-3" />
                <p className="text-base font-bold text-zinc-300">{t('watchHistoryEmpty')}</p>
                <p className="text-xs text-zinc-500 mt-1 max-w-sm text-center">
                  {t('watchHistoryEmptyDesc')}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                {watchHistory.filter(i => i.anime && (!hideR18 || (!i.anime.isAdult && !i.anime.genres?.includes('Hentai')))).map((item) => {
                  const anime = item.anime;
                  if (!anime) return null;
                  return (
                    <div key={anime.id} className="relative group/history">
                      <AnimeCard
                        anime={anime}
                        currentLang={currentLang}
                        onPlay={(a) => handlePlay(a, item.episode || 1)}
                        onDownload={handleOpenBatchDownload}
                        onMoreInfo={setSelectedAnime}
                        isFavorite={favoriteIds.has(anime.id)}
                        onToggleFavorite={handleToggleFavorite}
                      />
                      {/* Watch Progress Pill & Actions */}
                      <div className="mt-1.5 flex items-center justify-between text-xs px-1">
                        <span className="font-semibold text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded text-[11px] border border-emerald-500/30 flex items-center gap-1">
                          <Play className="w-2.5 h-2.5 fill-emerald-400" />
                          {currentLang === 'ja' ? `第 ${item.episode || 1} 話` : currentLang.startsWith('zh') ? `第 ${item.episode || 1} 集` : `Ep ${item.episode || 1}`}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-zinc-400">
                            {formatTimeAgo(item.timestamp)}
                          </span>
                          <button
                            onClick={() => handleRemoveWatchHistory(anime.id)}
                            className="text-zinc-500 hover:text-red-400 p-0.5 transition-colors"
                            title={currentLang === 'ja' ? '履歴から削除' : currentLang.startsWith('zh') ? '從觀看歷史移除' : 'Remove from history'}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : activeTab === 'catalog' ? (
          /* Anime Catalog by Year & Season Tab Grid */
          <div className="pt-24 px-4 md:px-12">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
                  <Compass className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-2xl font-black text-white flex items-center gap-2">
                    Anime Catalog
                    <span className="text-xs font-semibold text-amber-400 bg-amber-950/60 px-2.5 py-0.5 rounded-full border border-amber-500/30">
                      {catalogRange ? `${catalogRange.from}–${catalogRange.to}` : catalogYear} {catalogSeason !== 'ALL' ? catalogSeason : 'All Seasons'}
                    </span>
                  </h2>
                  <p className="text-xs text-zinc-400">Browse anime releases by year, seasonal broadcast, and popularity</p>
                </div>
              </div>

              {/* Sort Select */}
              <div className="flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 self-start sm:self-auto">
                <Filter className="w-3.5 h-3.5 text-zinc-400" />
                <label htmlFor="catalog-sort-select" className="text-xs text-zinc-400 font-medium cursor-pointer">
                  {t('filterSort')}
                </label>
                <select
                  id="catalog-sort-select"
                  name="catalogSort"
                  aria-label={t('filterSort') || '排序方式'}
                  value={catalogSort}
                  onChange={(e) => setCatalogSort(e.target.value)}
                  className="bg-transparent text-xs text-white font-semibold focus:outline-none cursor-pointer"
                >
                  <option value="POPULARITY_DESC" className="bg-zinc-900 text-white">{t('sortPopular')}</option>
                  <option value="SCORE_DESC" className="bg-zinc-900 text-white">{t('sortScore')}</option>
                  <option value="TRENDING_DESC" className="bg-zinc-900 text-white">{t('sortTrending')}</option>
                  <option value="START_DATE_DESC" className="bg-zinc-900 text-white">{t('sortNewest')}</option>
                </select>
              </div>
            </div>

            {/* Filter Pills Bar */}
            <div className="space-y-3 mb-8 bg-zinc-900/50 p-4 rounded-2xl border border-zinc-800/80">
              {/* Decade Fast Jumps */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                <span className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider shrink-0 mr-1">
                  {t('decades')}
                </span>
                {DECADES.map(d => (
                  <button
                    key={d.label}
                    type="button"
                    aria-pressed={catalogRange?.from === d.from}
                    onClick={() => {
                      setCatalogRange({ from: d.from, to: d.to });
                      if (catalogYear < d.from || catalogYear > d.to) setCatalogYear(d.from);
                    }}
                    title={`${d.from}–${d.to}`}
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                      catalogRange?.from === d.from
                        ? 'bg-rose-600 text-white font-bold shadow'
                        : 'bg-zinc-800 text-zinc-400 hover:text-white hover:bg-zinc-700'
                    }`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>

              {/* Year Selector with Dropdown */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                <label htmlFor="catalog-year-select" className="text-xs font-bold text-zinc-400 uppercase tracking-wider shrink-0 mr-1 cursor-pointer">
                  {t('filterYear')}
                </label>

                {/* Full Year Dropdown Picker (1970 - 2026 + ALL) */}
                <div className="flex items-center gap-1.5 bg-zinc-800/90 border border-zinc-700 px-3.5 py-1 rounded-full shrink-0 min-w-[100px]">
                  <select
                    id="catalog-year-select"
                    name="catalogYear"
                    aria-label={t('filterYear') || '年份篩選'}
                    value={catalogYear}
                    onChange={(e) => {
                      setCatalogRange(null);
                      setCatalogYear(e.target.value === 'ALL' ? 'ALL' : parseInt(e.target.value));
                    }}
                    className="bg-transparent text-xs text-amber-400 font-bold focus:outline-none cursor-pointer"
                  >
                    <option value="ALL" className="bg-zinc-900 text-white">{t('allYears')}</option>
                    {ALL_YEARS.filter((yr) => yr <= CURRENT_YEAR || availableFutureYears.has(yr)).map((yr) => (
                      <option key={yr} value={yr} className="bg-zinc-900 text-white">
                        {yr === currentSeasonInfo.year ? `${yr} (${t('thisYear')})` : `${yr}`}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Quick Year Pills (2026 down to 2010) */}
                {quickYears.map((yr) => (
                  <button
                    key={yr}
                    type="button"
                    aria-pressed={catalogYear === yr}
                    onClick={() => {
                      setCatalogYear(yr);
                    }}
                    className={`px-3 py-1 rounded-full text-xs font-semibold shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                      catalogYear === yr
                        ? 'bg-[#E50914] text-white shadow-md shadow-red-600/30 font-bold'
                        : 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 hover:text-white border border-zinc-700/50'
                    }`}
                  >
                    {yr === currentSeasonInfo.year ? `${yr} (${t('thisYear')})` : yr}
                  </button>
                ))}
              </div>

              {/* Season Selector */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                <span className="text-xs font-bold text-zinc-400 uppercase tracking-wider shrink-0 mr-1">
                  {t('filterSeason')}
                </span>
                {[
                  { id: 'ALL', label: t('allSeasons') || '全部季度 (All)', emoji: '🌟' },
                  { id: 'FALL', label: '10 - 12 月 (秋季新番 / Fall)', emoji: '🍁' },
                  { id: 'SUMMER', label: '7 - 9 月 (夏季新番 / Summer)', emoji: '☀️' },
                  { id: 'SPRING', label: '4 - 6 月 (春季新番 / Spring)', emoji: '🌸' },
                  { id: 'WINTER', label: '1 - 3 月 (冬季新番 / Winter)', emoji: '❄️' }
                ].map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setCatalogSeason(s.id)}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold shrink-0 transition-colors motion-safe:active:scale-[0.96] ${
                      catalogSeason === s.id
                        ? 'bg-amber-500 text-black shadow-md shadow-amber-500/30 font-bold'
                        : 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 hover:text-white border border-zinc-700/50'
                    }`}
                  >
                    <span>{s.emoji}</span>
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>

              {/* Studio / Mainfactory Selector */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none mt-2">
                <span className="text-xs font-bold text-zinc-400 uppercase tracking-wider shrink-0 mr-1 flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-rose-400" />
                  動畫公司 (Studio)
                </span>
                {[
                  { id: 'ALL', label: '全部動畫製作公司 (All Studios)' },
                  { id: 'ufotable', label: 'ufotable (幽浮社)' },
                  { id: 'MAPPA', label: 'MAPPA' },
                  { id: 'Kyoto Animation', label: 'Kyoto Animation (京阿尼)' },
                  { id: 'CloverWorks', label: 'CloverWorks' },
                  { id: 'A-1 Pictures', label: 'A-1 Pictures' },
                  { id: 'Bones', label: 'Bones (骨頭社)' },
                  { id: 'WIT Studio', label: 'WIT Studio (霸權社)' },
                  { id: 'Madhouse', label: 'MADHOUSE' },
                  { id: 'Production I.G', label: 'Production I.G' },
                  { id: 'Shaft', label: 'SHAFT' },
                  { id: 'TRIGGER', label: 'TRIGGER (扳機社)' },
                  { id: 'Toei Animation', label: 'Toei Animation (東映)' }
                ].map((st) => (
                  <button
                    key={st.id}
                    onClick={() => setCatalogStudio(st.id)}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold shrink-0 transition-colors motion-safe:active:scale-[0.96] ${
                      catalogStudio === st.id
                        ? 'bg-rose-600 text-white shadow-md shadow-rose-600/30 font-bold'
                        : 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 hover:text-white border border-zinc-700/50'
                    }`}
                  >
                    <span>🏢</span>
                    <span>{st.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Content Grid */}
            {catalogLoading && catalogAnimes.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-zinc-500">
                <Loader2 className="w-8 h-8 text-amber-400 animate-spin" />
                <p className="text-sm mt-3">{t('loadingCatalog')}</p>
              </div>
            ) : catalogAnimes.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-zinc-500">
                <p className="text-base font-semibold text-zinc-400">{t('noCatalogFound')}</p>
                <p className="text-xs text-zinc-500 mt-1">{t('tryDifferentFilters')}</p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {filterAnimeList(catalogAnimes).map((anime) => (
                    <AnimeCard
                      key={anime.id}
                      anime={anime}
                      currentLang={currentLang}
                      onPlay={handlePlay}
                      onDownload={handleOpenBatchDownload}
                      onMoreInfo={setSelectedAnime}
                      isFavorite={favoriteIds.has(anime.id)}
                      onToggleFavorite={handleToggleFavorite}
                    />
                  ))}
                </div>

                {/* Load More Button + Early Auto-Load Sentinel */}
                {hasMoreCatalog && (
                  <div ref={loadMoreSentinelRef} className="mt-8 mb-12 flex justify-center">
                    <button
                      onClick={() => loadCatalogData(catalogYear, catalogSeason, catalogSort, catalogPage + 1, true, catalogStudio, catalogRange)}
                      disabled={catalogLoading}
                      className="px-6 py-2.5 rounded-full bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs border border-zinc-700 flex items-center gap-2 transition-colors motion-safe:active:scale-[0.96] disabled:opacity-50"
                    >
                      {catalogLoading ? <Loader2 className="w-4 h-4 animate-spin text-amber-400" /> : <Layers className="w-4 h-4 text-amber-400" />}
                      <span>{catalogLoading ? 'Loading more...' : t('loadMore')}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        ) : activeTab === 'schedule' ? (
          <Suspense fallback={
            <div className="pt-28 px-4 md:px-12 text-zinc-400 text-sm flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" /> Loading schedule…
            </div>
          }>
            <ScheduleView currentLang={currentLang} t={t} onOpenAnime={setSelectedAnime} />
          </Suspense>
        ) : activeTab === 'upcoming' ? (
          /* Upcoming / Coming Soon Tab Grid */
          <div className="pt-24 px-4 md:px-12">
            <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-6 h-6 text-indigo-400" />
                <h2 className="text-2xl font-black text-white">Coming Soon / Anticipated Releases ({filterAnimeList(upcoming).length})</h2>
              </div>
            </div>

            {filterAnimeList(upcoming).length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-zinc-500">
                <Loader2 className="w-8 h-8 text-indigo-400 animate-spin" />
                <p className="text-sm mt-3">Loading upcoming releases...</p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {filterAnimeList(upcoming).map((anime) => (
                    <AnimeCard
                      key={anime.id}
                      anime={anime}
                      currentLang={currentLang}
                      onPlay={handlePlay}
                      onDownload={handleOpenBatchDownload}
                      onMoreInfo={setSelectedAnime}
                      isFavorite={favoriteIds.has(anime.id)}
                      onToggleFavorite={handleToggleFavorite}
                    />
                  ))}
                </div>

                {carouselHasMore.upcoming && (
                  <div ref={loadMoreSentinelRef} className="mt-8 mb-12 flex justify-center">
                    <button
                      onClick={() => handleLoadMoreCarousel('upcoming')}
                      disabled={carouselLoadingMore.upcoming}
                      className="px-6 py-2.5 rounded-full bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs border border-zinc-700 flex items-center gap-2 transition-all disabled:opacity-50"
                    >
                      {carouselLoadingMore.upcoming ? <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> : <Layers className="w-4 h-4 text-indigo-400" />}
                      <span>{carouselLoadingMore.upcoming ? 'Loading more...' : t('loadMore')}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        ) : ['trending', 'top-rated', 'Action', 'Fantasy'].includes(activeTab) ? (
          /* Dedicated Category Discover Grid with Unlimited Infinite Load More */
          <div className="pt-24 px-4 md:px-12">
            {(() => {
              const catMap = {
                trending: { title: t('trending'), icon: Flame, list: filteredTrending, key: 'trending', color: 'text-amber-400' },
                'top-rated': { title: t('highScoreClassics'), icon: Trophy, list: filteredTopRated, key: 'topRated', color: 'text-yellow-400' },
                Action: { title: t('actionCarousel'), icon: Swords, list: filteredAction, key: 'action', color: 'text-rose-400' },
                Fantasy: { title: t('fantasyCarousel'), icon: Sparkles, list: filteredFantasy, key: 'fantasy', color: 'text-purple-400' },
              };
              const config = catMap[activeTab] || catMap.trending;
              const IconComp = config.icon;
              return (
                <>
                  <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                      <IconComp className={`w-6 h-6 ${config.color}`} />
                      <h2 className="text-2xl font-black text-white">{config.title} ({config.list.length})</h2>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {config.list.map((anime) => (
                      <AnimeCard
                        key={anime.id}
                        anime={anime}
                        currentLang={currentLang}
                        onPlay={handlePlay}
                        onDownload={handleOpenBatchDownload}
                        onMoreInfo={setSelectedAnime}
                        isFavorite={favoriteIds.has(anime.id)}
                        onToggleFavorite={handleToggleFavorite}
                      />
                    ))}
                  </div>

                  {carouselHasMore[config.key] && (
                    <div ref={loadMoreSentinelRef} className="mt-8 mb-12 flex justify-center">
                      <button
                        onClick={() => handleLoadMoreCarousel(config.key)}
                        disabled={carouselLoadingMore[config.key]}
                        className="px-6 py-2.5 rounded-full bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs border border-zinc-700 flex items-center gap-2 transition-all disabled:opacity-50"
                      >
                        {carouselLoadingMore[config.key] ? <Loader2 className="w-4 h-4 animate-spin text-red-500" /> : <Layers className="w-4 h-4 text-red-500" />}
                        <span>{carouselLoadingMore[config.key] ? 'Loading more...' : t('loadMore')}</span>
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        ) : (
          /* Normal Netflix Browsing Rows */
          <>
            {/* Top Featured Hero Banner (with zero-CLS skeleton placeholder) */}
            {activeTab === 'home' && (
              featuredAnime ? (
                <HeroBanner
                  anime={featuredAnime}
                  currentLang={currentLang}
                  t={t}
                  onPlay={handlePlay}
                  onDownload={handleOpenBatchDownload}
                  onMoreInfo={handleMoreInfo}
                />
              ) : (
                <div className="relative w-full h-[76vh] min-h-[580px] max-h-[820px] select-none overflow-hidden bg-gradient-to-b from-zinc-950 via-zinc-900/60 to-[#141414] flex flex-col justify-end pt-20 pb-16 sm:pb-20 md:pb-24 px-4 md:px-12">
                  <div className="max-w-xl space-y-4 animate-pulse">
                    <div className="h-5 w-28 bg-zinc-800/80 rounded-full" />
                    <div className="h-10 w-72 sm:w-96 bg-zinc-800/90 rounded-xl" />
                    <div className="h-14 w-full max-w-md bg-zinc-800/40 rounded-xl hidden sm:block" />
                    <div className="flex gap-3 pt-2">
                      <div className="h-10 w-28 bg-zinc-800/90 rounded-xl" />
                      <div className="h-10 w-28 bg-zinc-800/50 rounded-xl" />
                    </div>
                  </div>
                  {/* Bottom fade gradient */}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#141414] via-[#141414]/70 to-transparent pointer-events-none" />
                </div>
              )
            )}

            {/* Loading Indicator */}
            {isLoading && (
              <div className="h-96 flex items-center justify-center">
                <Loader2 className="w-12 h-12 text-[#E50914] animate-spin" />
              </div>
            )}

            {/* Horizontal Carousels */}
            {!isLoading && (
              <div className={`space-y-6 min-h-[600px] ${activeTab === 'home' ? 'relative z-20 -mt-8 md:-mt-12' : 'pt-24'}`}>
                {/* 0. Continue Watching Carousel */}
                {activeTab === 'home' && watchHistory.length > 0 && (
                  <AnimeCarousel
                    title={t('continueWatching')}
                    subtitle={t('continueWatchingSub')}
                    icon={History}
                    animes={filteredWatchHistoryAnimes}
                    currentLang={currentLang}
                    onPlay={(anime) => {
                      const historyItem = watchHistory.find(w => w.anime?.id === anime.id);
                      handlePlay(anime, historyItem?.episode || 1);
                    }}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                  />
                )}

                {/* 1. Personalized Recommendations Carousel */}
                {activeTab === 'home' && recommendations.length > 0 && (
                  <AnimeCarousel
                    title={t('recommendedForYou')}
                    subtitle={
                      watchHistory.length > 0 && favorites.length > 0
                        ? t('recommendedSubBoth')
                        : favorites.length > 0
                        ? t('recommendedSubFav')
                        : t('recommendedSubHist')
                    }
                    icon={Sparkles}
                    animes={filteredRecommendations}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('recommendations')}
                    isLoadingMore={Boolean(carouselLoadingMore.recommendations)}
                    hasMore={Boolean(carouselHasMore.recommendations)}
                    isRecommendation={true}
                  />
                )}

                {/* 2. This Season's Anime Carousel */}
                {activeTab === 'home' && thisSeasonAnimes.length > 0 && (
                  <AnimeCarousel
                    title={`${t('seasonNow')} (${currentSeasonInfo.label})`}
                    subtitle={t('seasonNowSub')}
                    icon={Compass}
                    animes={filteredThisSeason}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('thisSeason')}
                    isLoadingMore={Boolean(carouselLoadingMore.thisSeason)}
                    hasMore={Boolean(carouselHasMore.thisSeason)}
                  />
                )}

                {/* 3. Trending Now (TRENDING_DESC — 熱門新番) */}
                {activeTab === 'home' && (
                  <AnimeCarousel
                    title={t('trending')}
                    subtitle={currentLang.startsWith('zh') ? '目前最受討論的當季熱門新番' : 'Currently trending anime right now'}
                    icon={Flame}
                    animes={filteredTrending}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('trending')}
                    isLoadingMore={Boolean(carouselLoadingMore.trending)}
                    hasMore={Boolean(carouselHasMore.trending)}
                  />
                )}

                {/* 3b. All-Time Most Popular (POPULARITY_DESC — 人氣熱播) */}
                {activeTab === 'home' && popular.length > 0 && (
                  <AnimeCarousel
                    title={t('trendingNow')}
                    subtitle={t('trendingNowSub')}
                    icon={Star}
                    animes={filterAnimeList(popular)}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('popular')}
                    isLoadingMore={Boolean(carouselLoadingMore.popular)}
                    hasMore={Boolean(carouselHasMore.popular)}
                  />
                )}

                {/* 4. Top Rated Anime */}
                {activeTab === 'home' && (
                  <AnimeCarousel
                    title={t('highScoreClassics')}
                    subtitle={t('highScoreClassicsSub')}
                    icon={Trophy}
                    animes={filteredTopRated}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('topRated')}
                    isLoadingMore={Boolean(carouselLoadingMore.topRated)}
                    hasMore={Boolean(carouselHasMore.topRated)}
                  />
                )}

                {/* 6. Coming Soon & Anticipated Releases */}
                {activeTab === 'home' && upcoming.length > 0 && (
                  <AnimeCarousel
                    title={t('upcoming')}
                    subtitle={t('unreleasedNotice')}
                    icon={Calendar}
                    animes={filteredUpcoming}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('upcoming')}
                    isLoadingMore={Boolean(carouselLoadingMore.upcoming)}
                    hasMore={Boolean(carouselHasMore.upcoming)}
                  />
                )}

                {/* 7. Action & Adventure */}
                {activeTab === 'home' && (
                  <AnimeCarousel
                    title={t('actionCarousel')}
                    icon={Swords}
                    animes={filteredAction}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('action')}
                    isLoadingMore={Boolean(carouselLoadingMore.action)}
                    hasMore={Boolean(carouselHasMore.action)}
                  />
                )}

                {/* 8. Sci-Fi & Fantasy */}
                {activeTab === 'home' && (
                  <AnimeCarousel
                    title={t('fantasyCarousel')}
                    icon={Sparkles}
                    animes={filteredFantasy}
                    currentLang={currentLang}
                    onPlay={handlePlay}
                    onDownload={handleOpenBatchDownload}
                    onMoreInfo={handleMoreInfo}
                    favoriteIds={favoriteIds}
                    onToggleFavorite={handleToggleFavorite}
                    onLoadMore={() => handleLoadMoreCarousel('fantasy')}
                    isLoadingMore={Boolean(carouselLoadingMore.fantasy)}
                    hasMore={Boolean(carouselHasMore.fantasy)}
                  />
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-800/80 pt-6 pb-[calc(4.5rem+env(safe-area-inset-bottom))] sm:pb-6 px-4 md:px-12 text-center text-xs text-zinc-500">
        <p>AniFlix • Powered by AllAnime (ani-cli), 5dm, Bahamut, yt-dlp, aria2c, and AniList</p>
      </footer>

      {/* Backend reconnect / offline toast (header/status transitions from the desktop shell) */}
      {backendToast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-[70] max-w-[min(360px,90vw)] flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs font-semibold shadow-2xl backdrop-blur-md ${
            backendToast.tone === 'warn'
              ? 'bg-amber-950/90 border-amber-600/60 text-amber-200'
              : 'bg-emerald-950/90 border-emerald-600/60 text-emerald-200'
          }`}
        >
          <span className={`mt-0.5 w-2 h-2 rounded-full shrink-0 ${backendToast.tone === 'warn' ? 'bg-amber-400' : 'bg-emerald-400'}`} aria-hidden="true" />
          <span className="leading-relaxed">{backendToast.message}</span>
          <button
            type="button"
            onClick={() => setBackendToast(null)}
            className="ml-1 p-0.5 rounded opacity-70 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            aria-label={currentLang.startsWith('zh') ? '關閉通知' : 'Dismiss'}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Modals & Overlays */}
      {pendingRoute && (
        <div className="fixed inset-0 z-50 bg-[#0d0d11]/95 flex flex-col items-center justify-center gap-3 text-zinc-300">
          <Loader2 className="w-9 h-9 text-[#E50914] animate-spin" />
          <p className="text-sm font-medium">
            {currentLang.startsWith('zh') ? '正在載入動漫頁面...' : currentLang === 'ja' ? 'アニメページを読み込み中...' : 'Loading anime page...'}
          </p>
        </div>
      )}

      {/* Lazy-Loaded Modals & Overlays wrapped in Suspense for zero main-thread blocking */}
      <Suspense fallback={
        (selectedAnime || activePlayer) ? (
          <div className="fixed inset-0 z-50 bg-[#0d0d11]/95 flex items-center justify-center">
            <Loader2 className="w-9 h-9 text-[#E50914] animate-spin" />
          </div>
        ) : null
      }>
        {/* Anime Detail & Episode Picker Modal */}
        {selectedAnime && (
          <DetailModal
            anime={selectedAnime}
            onClose={() => setSelectedAnime(null)}
            onPlay={handlePlay}
            onOpenBatchDownload={handleOpenBatchDownload}
            onPlayMpv={handlePlayMpv}
            isFavorite={favoriteIds.has(selectedAnime.id)}
            onToggleFavorite={handleToggleFavorite}
            onSelectAnime={(newAnime) => setSelectedAnime(newAnime)}
            currentLang={currentLang}
            currentUser={currentUser}
            hideR18={hideR18}
            gpuSettings={gpuSettings}
            onUpdateGpuSettings={handleSaveSettings}
            t={t}
          />
        )}

        {/* Batch Downloader Modal */}
        {batchDownloadData && (
          <BatchDownloadModal
            anime={batchDownloadData.anime}
            initialAudioMode={batchDownloadData.audioMode}
            initialRange={batchDownloadData.initialRange}
            onClose={() => setBatchDownloadData(null)}
            onStartDownload={handleStartDownload}
          />
        )}

        {/* Embedded In-Browser Video Player */}
        {activePlayer && (
          <VideoPlayer
            anime={activePlayer.anime}
            episode={activePlayer.episode}
            audioMode={activePlayer.audioMode}
            directStreamUrl={activePlayer.directStreamUrl}
            totalEpisodes={activePlayer.anime?.episodes}
            onClose={() => setActivePlayer(null)}
            onSelectEpisode={(ep) => setActivePlayer(prev => ({ ...prev, episode: ep }))}
            onNextEpisode={() => setActivePlayer(prev => ({ ...prev, episode: prev.episode + 1 }))}
            onPrevEpisode={() => setActivePlayer(prev => ({ ...prev, episode: Math.max(1, prev.episode - 1) }))}
            onLaunchMpv={(anime, ep, mode, stream) => handlePlayMpv(anime, ep, mode, stream)}
            currentLang={currentLang}
            gpuSettings={gpuSettings}
            onUpdateGpuSettings={handleSaveSettings}
            appSettings={appSettings}
            onUpdateAppSettings={handleUpdateAppSettings}
            t={t}
          />
        )}
      </Suspense>

      {/* Slide-Out Download Manager Drawer */} 
      <DownloadManager
        isOpen={isDownloadsOpen}
        onClose={() => setIsDownloadsOpen(false)}
        tasks={downloadTasks}
        downloadDir={downloadDir}
        onCancelTask={handleCancelTask}
        onClearCompleted={handleClearCompleted}
        onOpenFolder={handleOpenFolder}
        onOpenDownloadedFiles={() => setIsDownloadedFilesOpen(true)}
      />

      <Suspense fallback={null}>
        {/* Settings & Plugins Modal */}
        {isSettingsOpen && (
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            currentDir={downloadDir}
            onSaveSettings={handleSaveSettings}
            onOpenFolder={handleOpenFolder}
            onOpenDownloadedFiles={() => setIsDownloadedFilesOpen(true)}
            hideR18={hideR18}
            onToggleHideR18={handleToggleHideR18}
            currentLang={currentLang}
            gpuSettings={gpuSettings}
            onUpdateGpuSettings={handleSaveSettings}
            initialTab={settingsInitialTab}
            serverInfo={serverInfo}
            trendingCount={filteredTrending.length}
            activeDownloadsCount={downloadTasks.length}
            appSettings={appSettings}
            onUpdateAppSettings={handleUpdateAppSettings}
            runtimeMode={runtimeMode}
            uiScale={uiScale}
            onUpdateUiScale={handleUpdateUiScale}
            theme={theme}
            onUpdateTheme={setTheme}
          />
        )}

        {/* User Profile & Account Switcher Modal */}
        {isUserProfileOpen && (
          <UserProfileModal
            isOpen={isUserProfileOpen}
            onClose={() => setIsUserProfileOpen(false)}
            currentUser={currentUser}
            onSwitchUser={handleSwitchUser}
            currentLang={currentLang}
            favoritesCount={favorites.length}
            historyCount={watchHistory.length}
          />
        )}

        {/* Downloaded Anime Files Browser Modal (Mobile & Web) */}
        {isDownloadedFilesOpen && (
          <DownloadedFilesModal
            isOpen={isDownloadedFilesOpen}
            onClose={() => setIsDownloadedFilesOpen(false)}
            onPlayFile={handlePlayDownloadedFile}
            currentLang={currentLang}
            t={t}
          />
        )}

        {/* First-Run Environment Setup Wizard */}
        {isSetupWizardOpen && (
          <SetupWizardModal
            isOpen={isSetupWizardOpen}
            onClose={() => setIsSetupWizardOpen(false)}
            onComplete={() => setIsSetupWizardOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
}
