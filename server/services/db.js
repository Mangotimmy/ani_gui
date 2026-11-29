// server/services/db.js - Resilient Embedded Storage (Native SQLite with zero-crash fallback)
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Data directory: ANIFLIX_DATA_DIR (Docker /data, Electron userData) or <server>/data.
// Must not depend on process.cwd(); in Docker that put the SQLite DB outside the mounted
// volume and every container update silently dropped aliases, caches and comments.
const DATA_DIR = process.env.ANIFLIX_DATA_DIR && process.env.ANIFLIX_DATA_DIR.trim()
  ? path.resolve(process.env.ANIFLIX_DATA_DIR.trim())
  : path.resolve(__dirname, '../data');
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
}

const DB_PATH = path.join(DATA_DIR, 'aniflix.db');
const FALLBACK_JSON_PATH = path.join(DATA_DIR, 'aniflix_store.json');
// Metadata cache lifetime. ANIFLIX_METADATA_TTL_HOURS mirrors the metadataCacheTtlHours app
// setting (Electron/launcher exports it before the server boots; 0 disables the TTL cache).
const METADATA_TTL_HOURS = (() => {
  const raw = Number(process.env.ANIFLIX_METADATA_TTL_HOURS);
  return Number.isFinite(raw) && raw >= 0 ? Math.min(24 * 365, raw) : 24;
})();
const SEARCH_TTL_MS = Math.max(0, METADATA_TTL_HOURS) * 60 * 60 * 1000; // default 24 hours

// Pre-populate common anime aliases and abbreviations
const SEED_ALIASES = [
  { alias: 'sao', canonical: 'Sword Art Online', romaji: 'Sword Art Online', chinese: '刀劍神域', franchise: 'Sword Art Online' },
  { alias: 'konosuba', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: 'aot', canonical: 'Attack on Titan', romaji: 'Shingeki no Kyojin', chinese: '進擊的巨人', franchise: 'Attack on Titan' },
  { alias: 'snk', canonical: 'Attack on Titan', romaji: 'Shingeki no Kyojin', chinese: '進擊的巨人', franchise: 'Attack on Titan' },
  { alias: 'opm', canonical: 'One Punch Man', romaji: 'One Punch Man', chinese: '一拳超人', franchise: 'One Punch Man' },
  { alias: 'mha', canonical: 'My Hero Academia', romaji: 'Boku no Hero Academia', chinese: '我的英雄學院', franchise: 'My Hero Academia' },
  { alias: 'bnha', canonical: 'My Hero Academia', romaji: 'Boku no Hero Academia', chinese: '我的英雄學院', franchise: 'My Hero Academia' },
  { alias: 'jjk', canonical: 'Jujutsu Kaisen', romaji: 'Jujutsu Kaisen', chinese: '咒術迴戰', franchise: 'Jujutsu Kaisen' },
  { alias: 'ds', canonical: 'Demon Slayer', romaji: 'Kimetsu no Yaiba', chinese: '鬼滅之刃', franchise: 'Demon Slayer' },
  { alias: 'kny', canonical: 'Demon Slayer', romaji: 'Kimetsu no Yaiba', chinese: '鬼滅之刃', franchise: 'Demon Slayer' },
  { alias: 'fma', canonical: 'Fullmetal Alchemist', romaji: 'Hagane no Renkinjutsushi', chinese: '鋼之鍊金術師', franchise: 'Fullmetal Alchemist' },
  { alias: 'fmab', canonical: 'Fullmetal Alchemist: Brotherhood', romaji: 'Hagane no Renkinjutsushi: Brotherhood', chinese: '鋼之鍊金術師 FULLMETAL ALCHEMIST', franchise: 'Fullmetal Alchemist' },
  { alias: 'csm', canonical: 'Chainsaw Man', romaji: 'Chainsaw Man', chinese: '鏈鋸人', franchise: 'Chainsaw Man' },
  { alias: 'rezero', canonical: 'Re:Zero - Starting Life in Another World', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu', chinese: 'Re:從零開始的異世界生活', franchise: 'Re:Zero' },
  { alias: 'oregairu', canonical: 'My Teen Romantic Comedy SNAFU', romaji: 'Yahari Ore no Seishun Love Come wa Machigatteiru.', chinese: '果然我的青春戀愛喜劇搞錯了。', franchise: 'Oregairu' },
  { alias: 'danmachi', canonical: 'Is It Wrong to Try to Pick Up Girls in a Dungeon?', romaji: 'Dungeon ni Deai wo Motomeru no wa Machigatteiru Darou ka', chinese: '在地下城尋求邂逅是否搞錯了什麼', franchise: 'Danmachi' },
  { alias: 'bocchi', canonical: 'BOCCHI THE ROCK!', romaji: 'Bocchi the Rock!', chinese: '孤獨搖滾！', franchise: 'Bocchi the Rock!' },
  { alias: 'frieren', canonical: 'Frieren: Beyond Journey\'s End', romaji: 'Sousou no Frieren', chinese: '葬送的芙莉蓮', franchise: 'Frieren' },
  { alias: 'slime', canonical: 'That Time I Got Reincarnated as a Slime', romaji: 'Tensei shitara Slime Datta Ken', chinese: '關於我轉生變成史萊姆這檔事', franchise: 'That Time I Got Reincarnated as a Slime' },
  { alias: 'tensura', canonical: 'That Time I Got Reincarnated as a Slime', romaji: 'Tensei shitara Slime Datta Ken', chinese: '關於我轉生變成史萊姆這檔事', franchise: 'That Time I Got Reincarnated as a Slime' },
  { alias: 'mushoku', canonical: 'Mushoku Tensei: Jobless Reincarnation', romaji: 'Mushoku Tensei: Isekai Ittara Honki Dasu', chinese: '無職轉生～到了異世界就拿出真本事～', franchise: 'Mushoku Tensei' },
  { alias: 'oshi no ko', canonical: 'Oshi no Ko', romaji: 'Oshi no Ko', chinese: '【我推的孩子】', franchise: 'Oshi no Ko' },
  { alias: 'bleach', canonical: 'Bleach', romaji: 'Bleach', chinese: '死神', franchise: 'Bleach' },
  { alias: 'naruto', canonical: 'Naruto', romaji: 'Naruto', chinese: '火影忍者', franchise: 'Naruto' },
  // One Piece mappings (Taiwan: 航海王, HK/CN: 海賊王)
  { alias: 'one piece', canonical: 'One Piece', romaji: 'One Piece', chinese: '航海王', franchise: 'One Piece' },
  { alias: 'op', canonical: 'One Piece', romaji: 'One Piece', chinese: '航海王', franchise: 'One Piece' },
  { alias: '海賊王', canonical: 'One Piece', romaji: 'One Piece', chinese: '航海王', franchise: 'One Piece' },
  { alias: '海贼王', canonical: 'One Piece', romaji: 'One Piece', chinese: '航海王', franchise: 'One Piece' },
  { alias: '航海王', canonical: 'One Piece', romaji: 'One Piece', chinese: '海賊王', franchise: 'One Piece' },
  // Seven Deadly Sins mappings
  { alias: 'seven deadly sins', canonical: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', chinese: '七大罪', franchise: 'The Seven Deadly Sins' },
  { alias: 'the seven deadly sins', canonical: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', chinese: '七大罪', franchise: 'The Seven Deadly Sins' },
  { alias: 'nanatsu no taizai', canonical: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', chinese: '七大罪', franchise: 'The Seven Deadly Sins' },
  { alias: '七大罪', canonical: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', chinese: '七大罪', franchise: 'The Seven Deadly Sins' },
  { alias: '七つの大罪', canonical: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', chinese: '七大罪', franchise: 'The Seven Deadly Sins' },
  { alias: 'gintama', canonical: 'Gintama', romaji: 'Gintama', chinese: '銀魂', franchise: 'Gintama' },
  { alias: 'eva', canonical: 'Neon Genesis Evangelion', romaji: 'Shin Seiki Evangelion', chinese: '新世紀福音戰士', franchise: 'Evangelion' },

  // Japanese-native titles and katakana-only names: AniList's search is unreliable for
  // these (ワンピース used to return an unrelated short), and they are what Japanese users
  // actually type into the search bar.
  { alias: 'ワンピース', canonical: 'One Piece', romaji: 'One Piece', chinese: '航海王', franchise: 'One Piece' },
  { alias: 'ナルト', canonical: 'Naruto', romaji: 'Naruto', chinese: '火影忍者', franchise: 'Naruto' },
  { alias: 'ブリーチ', canonical: 'Bleach', romaji: 'Bleach', chinese: '死神', franchise: 'Bleach' },
  { alias: 'ドラゴンボール', canonical: 'Dragon Ball', romaji: 'Dragon Ball', chinese: '七龍珠', franchise: 'Dragon Ball' },
  { alias: 'エヴァンゲリオン', canonical: 'Neon Genesis Evangelion', romaji: 'Shin Seiki Evangelion', chinese: '新世紀福音戰士', franchise: 'Evangelion' },
  { alias: 'ガンダム', canonical: 'Mobile Suit Gundam', romaji: 'Kidou Senshi Gundam', chinese: '機動戰士鋼彈', franchise: 'Gundam' },
  { alias: 'ポケモン', canonical: 'Pokemon', romaji: 'Pokemon', chinese: '寶可夢', franchise: 'Pokemon' },
  { alias: 'ポケットモンスター', canonical: 'Pokemon', romaji: 'Pokemon', chinese: '寶可夢', franchise: 'Pokemon' },
  { alias: 'コナン', canonical: 'Detective Conan', romaji: 'Meitantei Conan', chinese: '名偵探柯南', franchise: 'Detective Conan' },
  { alias: '名探偵コナン', canonical: 'Detective Conan', romaji: 'Meitantei Conan', chinese: '名偵探柯南', franchise: 'Detective Conan' },
  { alias: '鬼滅の刃', canonical: 'Demon Slayer', romaji: 'Kimetsu no Yaiba', chinese: '鬼滅之刃', franchise: 'Demon Slayer' },
  { alias: '進撃の巨人', canonical: 'Attack on Titan', romaji: 'Shingeki no Kyojin', chinese: '進擊的巨人', franchise: 'Attack on Titan' },
  { alias: '呪術廻戦', canonical: 'Jujutsu Kaisen', romaji: 'Jujutsu Kaisen', chinese: '咒術迴戰', franchise: 'Jujutsu Kaisen' },
  { alias: '葬送のフリーレン', canonical: 'Frieren: Beyond Journey\'s End', romaji: 'Sousou no Frieren', chinese: '葬送的芙莉蓮', franchise: 'Frieren' },
  { alias: '僕のヒーローアカデミア', canonical: 'My Hero Academia', romaji: 'Boku no Hero Academia', chinese: '我的英雄學院', franchise: 'My Hero Academia' },
  { alias: 'スパイファミリー', canonical: 'SPY x FAMILY', romaji: 'Spy x Family', chinese: '間諜家家酒', franchise: 'Spy x Family' },
  { alias: 'チェンソーマン', canonical: 'Chainsaw Man', romaji: 'Chainsaw Man', chinese: '鏈鋸人', franchise: 'Chainsaw Man' },
  { alias: 'ハンターハンター', canonical: 'Hunter x Hunter', romaji: 'Hunter x Hunter', chinese: '獵人', franchise: 'Hunter x Hunter' },
  { alias: '東京リベンジャーズ', canonical: 'Tokyo Revengers', romaji: 'Tokyo Revengers', chinese: '東京復仇者', franchise: 'Tokyo Revengers' },
  { alias: '無職転生', canonical: 'Mushoku Tensei: Jobless Reincarnation', romaji: 'Mushoku Tensei: Isekai Ittara Honki Dasu', chinese: '無職轉生', franchise: 'Mushoku Tensei' },
  { alias: '転生したらスライムだった件', canonical: 'That Time I Got Reincarnated as a Slime', romaji: 'Tensei shitara Slime Datta Ken', chinese: '關於我轉生變成史萊姆這檔事', franchise: 'That Time I Got Reincarnated as a Slime' },
  { alias: 'かぐや様は告らせたい', canonical: 'Kaguya-sama: Love is War', romaji: 'Kaguya-sama wa Kokurasetai', chinese: '輝夜姬想讓人告白', franchise: 'Kaguya-sama' },
  { alias: '五等分の花嫁', canonical: 'The Quintessential Quintuplets', romaji: 'Gotoubun no Hanayome', chinese: '五等分的新娘', franchise: 'The Quintessential Quintuplets' },

  // Latin short names / romanised fragments
  { alias: 'shingeki', canonical: 'Attack on Titan', romaji: 'Shingeki no Kyojin', chinese: '進擊的巨人', franchise: 'Attack on Titan' },
  { alias: 'kimetsu', canonical: 'Demon Slayer', romaji: 'Kimetsu no Yaiba', chinese: '鬼滅之刃', franchise: 'Demon Slayer' },
  { alias: 'hxh', canonical: 'Hunter x Hunter', romaji: 'Hunter x Hunter', chinese: '獵人', franchise: 'Hunter x Hunter' },
  { alias: 'spy family', canonical: 'SPY x FAMILY', romaji: 'Spy x Family', chinese: '間諜家家酒', franchise: 'Spy x Family' },
  { alias: 'spy x family', canonical: 'SPY x FAMILY', romaji: 'Spy x Family', chinese: '間諜家家酒', franchise: 'SPY x FAMILY' },
  { alias: 'tokyo revengers', canonical: 'Tokyo Revengers', romaji: 'Tokyo Revengers', chinese: '東京復仇者', franchise: 'Tokyo Revengers' },
  { alias: 'kaguya', canonical: 'Kaguya-sama: Love is War', romaji: 'Kaguya-sama wa Kokurasetai', chinese: '輝夜姬想讓人告白', franchise: 'Kaguya-sama' },
  { alias: 'gotoubun', canonical: 'The Quintessential Quintuplets', romaji: 'Gotoubun no Hanayome', chinese: '五等分的新娘', franchise: 'The Quintessential Quintuplets' },
  { alias: 'quintuplets', canonical: 'The Quintessential Quintuplets', romaji: 'Gotoubun no Hanayome', chinese: '五等分的新娘', franchise: 'The Quintessential Quintuplets' },

  // Doraemon mappings (TW: 哆啦A夢, HK: 叮噹/哆啦A夢, CN: 哆啦A梦)
  { alias: 'doraemon', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },
  { alias: '哆啦a夢', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },
  { alias: '哆啦a梦', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },
  { alias: 'ドラえもん', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },
  { alias: '小叮噹', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },
  { alias: '叮噹', canonical: 'Doraemon', romaji: 'Doraemon', chinese: '哆啦A夢', franchise: 'Doraemon' },

  // KonoSuba mappings
  { alias: 'konosuba', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: 'このすば', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: 'この素晴らしい世界に祝福を', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: 'この素晴らしい世界に祝福を!', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: 'この素晴らしい世界に祝福を！', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '為美好的世界獻上祝福', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '為美好的世界獻上祝福！', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '为美好的世界献上祝福', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '为美好的世界献上祝福！', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '為美好的世界', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '为美好的世界', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '美好的世界', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' },
  { alias: '美好世界', canonical: 'KonoSuba: God\'s Blessing on this Wonderful World!', romaji: 'Kono Subarashii Sekai ni Shukufuku wo!', chinese: '為美好的世界獻上祝福！', franchise: 'KonoSuba' }
];

// Fallback in-memory stores
const fallbackAliases = new Map();
const fallbackSearchCache = new Map();
const fallbackStudioCache = new Map();
const fallbackDetailsCache = new Map();

for (const a of SEED_ALIASES) {
  fallbackAliases.set(a.alias.toLowerCase(), a);
}

// Debounced persistence helper for fallback mode
let saveTimeout = null;
function persistFallbackStore() {
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    try {
      const data = {
        aliases: Object.fromEntries(fallbackAliases),
        searchCache: Object.fromEntries(fallbackSearchCache),
        studioCache: Object.fromEntries(fallbackStudioCache),
        detailsCache: Object.fromEntries(fallbackDetailsCache)
      };
      fs.writeFileSync(FALLBACK_JSON_PATH, JSON.stringify(data, null, 2), 'utf-8');
    } catch {}
  }, 1500);
}

// Attempt to load persisted fallback store if present
try {
  if (fs.existsSync(FALLBACK_JSON_PATH)) {
    const raw = fs.readFileSync(FALLBACK_JSON_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed.aliases) {
      for (const [k, v] of Object.entries(parsed.aliases)) {
        fallbackAliases.set(k.toLowerCase(), v);
      }
    }
    if (parsed.searchCache) {
      for (const [k, v] of Object.entries(parsed.searchCache)) {
        fallbackSearchCache.set(k.toLowerCase(), v);
      }
    }
    if (parsed.studioCache) {
      for (const [k, v] of Object.entries(parsed.studioCache)) {
        fallbackStudioCache.set(k.toLowerCase(), v);
      }
    }
    if (parsed.detailsCache) {
      for (const [k, v] of Object.entries(parsed.detailsCache)) {
        fallbackDetailsCache.set(Number(k) || k, v);
      }
    }
  }
} catch {}

// Dynamically attempt to load native node:sqlite
let DatabaseSync = null;
try {
  const sqliteModule = await import('node:sqlite');
  DatabaseSync = sqliteModule.DatabaseSync || sqliteModule.default?.DatabaseSync || null;
} catch (err) {
  // node:sqlite is only available on Node.js v22.5.0+ and v24+
}

let db = null;
let isNativeSqlite = false;
let getAliasStmt = null;
let getAllAliasesStmt = null;
let getSearchCacheStmt = null;
let setSearchCacheStmt = null;
let deleteExpiredSearchStmt = null;
let getAnimeDetailsStmt = null;
let setAnimeDetailsStmt = null;

if (DatabaseSync) {
  try {
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    isNativeSqlite = true;
  } catch (err) {
    console.warn('[SQLite] Failed to open disk database, falling back to in-memory SQLite:', err.message);
    try {
      db = new DatabaseSync(':memory:');
      isNativeSqlite = true;
    } catch {}
  }
}

if (isNativeSqlite && db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS aliases (
        alias TEXT PRIMARY KEY,
        canonical TEXT NOT NULL,
        romaji TEXT,
        chinese TEXT,
        franchise TEXT
      );

      CREATE TABLE IF NOT EXISTS search_cache (
        query TEXT PRIMARY KEY,
        results_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS studio_cache (
        studio TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS anime_details (
        id INTEGER PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const insertAliasStmt = db.prepare(`
      INSERT OR REPLACE INTO aliases (alias, canonical, romaji, chinese, franchise)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const a of SEED_ALIASES) {
      insertAliasStmt.run(a.alias.toLowerCase(), a.canonical, a.romaji, a.chinese, a.franchise);
    }

    getAliasStmt = db.prepare('SELECT * FROM aliases WHERE alias = ?');
    getAllAliasesStmt = db.prepare('SELECT * FROM aliases');
    getSearchCacheStmt = db.prepare('SELECT results_json, updated_at FROM search_cache WHERE query = ?');
    setSearchCacheStmt = db.prepare('INSERT OR REPLACE INTO search_cache (query, results_json, updated_at) VALUES (?, ?, ?)');
    deleteExpiredSearchStmt = db.prepare('DELETE FROM search_cache WHERE updated_at < ?');
    getAnimeDetailsStmt = db.prepare('SELECT data_json, updated_at FROM anime_details WHERE id = ?');
    setAnimeDetailsStmt = db.prepare('INSERT OR REPLACE INTO anime_details (id, data_json, updated_at) VALUES (?, ?, ?)');
    console.log('[DB] Native Node.js SQLite (WAL mode) successfully initialized.');
  } catch (e) {
    console.warn('[SQLite] Table initialization warning:', e.message);
  }
} else {
  console.log(`[DB] Running on Node ${process.version} without native node:sqlite. Using resilient persistent fallback store.`);
}

export function lookupAlias(rawAlias) {
  if (!rawAlias) return null;
  const clean = rawAlias.trim().toLowerCase();
  if (isNativeSqlite && getAliasStmt) {
    try {
      return getAliasStmt.get(clean) || null;
    } catch (e) {
      console.warn('[SQLite] Error looking up alias:', e.message);
    }
  }
  return fallbackAliases.get(clean) || null;
}

export function getAliasCandidates(raw) {
  if (!raw) return [];
  const clean = raw.trim().toLowerCase();
  const candidates = new Set();
  
  const record = lookupAlias(clean);
  if (record) {
    if (record.canonical) candidates.add(record.canonical);
    if (record.romaji) candidates.add(record.romaji);
    if (record.chinese) {
      const parts = record.chinese.split(/[\/、，,\|\+]/).map(s => s.trim()).filter(Boolean);
      parts.forEach(p => candidates.add(p));
    }
  }

  return Array.from(candidates);
}

export function getAllAliases() {
  if (isNativeSqlite && getAllAliasesStmt) {
    try {
      return getAllAliasesStmt.all();
    } catch (e) {
      console.warn('[SQLite] Error fetching all aliases:', e.message);
    }
  }
  return Array.from(fallbackAliases.values());
}

export function getCachedSearch(query) {
  if (!query) return null;
  const key = query.trim().toLowerCase();
  if (isNativeSqlite && getSearchCacheStmt) {
    try {
      const row = getSearchCacheStmt.get(key);
      if (!row) return null;
      if (Date.now() - Number(row.updated_at) > SEARCH_TTL_MS) {
        return null;
      }
      return JSON.parse(row.results_json);
    } catch {
      return null;
    }
  }

  const item = fallbackSearchCache.get(key);
  if (!item) return null;
  if (Date.now() - Number(item.updatedAt || item.updated_at || 0) > SEARCH_TTL_MS) {
    fallbackSearchCache.delete(key);
    return null;
  }
  return item.results || item;
}

export function setCachedSearch(query, results) {
  if (!query || !results) return;
  const key = query.trim().toLowerCase();
  if (isNativeSqlite && setSearchCacheStmt) {
    try {
      setSearchCacheStmt.run(key, JSON.stringify(results), Date.now());
      return;
    } catch (e) {
      console.warn('[SQLite] Error saving search cache:', e.message);
    }
  }

  fallbackSearchCache.set(key, { results, updatedAt: Date.now() });
  persistFallbackStore();
}

export function cleanExpiredCache() {
  if (isNativeSqlite && deleteExpiredSearchStmt) {
    try {
      const expiry = Date.now() - SEARCH_TTL_MS;
      deleteExpiredSearchStmt.run(expiry);
      return;
    } catch {}
  }

  const now = Date.now();
  let changed = false;
  for (const [k, item] of fallbackSearchCache.entries()) {
    if (now - Number(item.updatedAt || 0) > SEARCH_TTL_MS) {
      fallbackSearchCache.delete(k);
      changed = true;
    }
  }
  if (changed) persistFallbackStore();
}

const DETAILS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function getCachedAnimeDetailsEntry(id, maxAgeMs = DETAILS_TTL_MS) {
  if (!id) return null;
  const numId = Number(id);
  if (!numId || isNaN(numId)) return null;

  if (isNativeSqlite && getAnimeDetailsStmt) {
    try {
      const row = getAnimeDetailsStmt.get(numId);
      if (!row) return null;
      const updatedAt = Number(row.updated_at) || 0;
      if (maxAgeMs && maxAgeMs > 0 && Date.now() - updatedAt > maxAgeMs) {
        return null;
      }
      return { data: JSON.parse(row.data_json), updatedAt };
    } catch {
      return null;
    }
  }

  const item = fallbackDetailsCache.get(numId);
  if (!item) return null;
  const updatedAt = Number(item.updatedAt || item.updated_at || 0);
  if (maxAgeMs && maxAgeMs > 0 && Date.now() - updatedAt > maxAgeMs) {
    fallbackDetailsCache.delete(numId);
    return null;
  }
  return { data: item.data || item, updatedAt };
}

export function getCachedAnimeDetails(id, maxAgeMs = DETAILS_TTL_MS) {
  const entry = getCachedAnimeDetailsEntry(id, maxAgeMs);
  return entry ? entry.data : null;
}

export function setCachedAnimeDetails(id, data) {
  if (!id || !data) return;
  const numId = Number(id);
  if (!numId || isNaN(numId)) return;

  if (isNativeSqlite && setAnimeDetailsStmt) {
    try {
      setAnimeDetailsStmt.run(numId, JSON.stringify(data), Date.now());
      return;
    } catch (e) {
      console.warn('[SQLite] Error saving anime details cache:', e.message);
    }
  }

  fallbackDetailsCache.set(numId, { data, updatedAt: Date.now() });
  persistFallbackStore();
}

export default {
  lookupAlias,
  getAliasCandidates,
  getAllAliases,
  getCachedSearch,
  setCachedSearch,
  getCachedAnimeDetailsEntry,
  getCachedAnimeDetails,
  setCachedAnimeDetails,
  cleanExpiredCache
};
