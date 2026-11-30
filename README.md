# 🎬 AniFlix 2.0 

<div align="center">

![AniFlix Banner](https://img.shields.io/badge/AniFlix-v2.13.0-E50914?style=for-the-badge&logoColor=white)
[![Docker Image](https://img.shields.io/badge/Docker-Ready-2496ED?style=for-the-badge&logo=docker&logoColor=white)](https://github.com/Atszl/aniflix)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Multi-Platform](https://img.shields.io/badge/Platforms-Web%20|%20iOS%20|%20iPadOS%20|%20Android%20|%20Windows%20|%20NAS-blueviolet?style=for-the-badge)](https://github.com/Atszl/aniflix)

<p align="center">
  <b>A Cinematic streaming platform Web & Desktop Anime Streaming Hub, Batch Downloader & NAS Media Server</b><br>
  streaming platform 風格影院級動漫串流平台 • 批次下載器 • Synology NAS / Docker 私有雲伺服器
</p>
platform 
[English] | [繁體中文]| 

</div>

---

## 🌟 Highlights & Features / 核心特色

### 📺 1. straming platform-Style Streaming Experience
- **Cinematic Hero Spotlight**: High-definition backdrop art, ratings, synopsis, and instant play controls.
- **Dynamic Year & Seasonal Catalog**: Real-time browsing for **2026, 2027, 2028+** and historical archives down to 1970.
- **9 Auto-Filtered Carousels**: *Trending Now*, *This Season*, *Top Rated*, *Recommendations*, *Favorites*, *Continue Watching*, *Action*, *Fantasy*, and *Upcoming*.
- **Safe Mode Protection**: Default R-18 / Adult content filter toggle across carousels, search, and BitTorrent magnets.

### 🎯 2. Intelligent Anime Resolver & Accurate Episode Tracking
- **Multi-Candidate Querying**: Concurrently queries Romaji, English, and Japanese native titles to eliminate wrong-video mismatches.
- **Strict Similarity Matching**: Token overlap threshold ($\ge 0.40$) and `data-jname` scraping ensure 100% correct anime streams.
- **Aired-Episodes Cap**: Automatically caps released episodes based on AniList next airing schedule (`maxAiredCap = nextAiring.episode - 1`). Upcoming episodes are accurately marked as *Airing Soon*.

### 📱 3. Cross-Platform Mobile & Tablet Support (iOS, iPadOS, Android)
- **Automatic Client Detection**: Detects mobile devices and LAN remote access to adapt controls.
- **External Player Deep-Links**: Direct 1-tap playback via **Infuse**, **VLC**, **IINA**, **PotPlayer**, and **nPlayer** on iPad, iPhone, and Android.
- **Local Desktop MPV Acceleration**: Hardware-accelerated local desktop MPV playback when accessed on localhost.

### ⚡ 4. High-Throughput Batch Downloader
- **Aria2c & yt-dlp Turbo Acceleration**: 16 concurrent fragments with multi-thread download management.
- **Clean Process Tree Termination**: Clean termination of child processes (`taskkill /pid /T /F` on Windows, `SIGTERM` on Linux) to prevent orphaned background CPU/RAM leaks.
- **Throttled SSE Real-Time Updates**: Progress broadcast capped to prevent browser re-render thrashing.

### 💾 5. Complete User Data Backup & Restore
- **Multiple Export Formats**: Export favorites, watch history, playback progress, and settings to **JSON**, **XML**, or **CSV**.
- **1-Click Restore**: Seamless restoration of user backups with XML and JSON parsing.

### 🌐 6. Multi-Language Localization (i18n)
- Full user interface and anime metadata localization in **繁體中文 (Traditional Chinese)**, **简体中文 (Simplified Chinese)**, **日本語 (Japanese)**, and **English**.
- Real-time subtitle translation via AI WebVTT engine.

---

## 🐳 Docker & NAS Deployment

Deploy AniFlix effortlessly on **Synology DSM 7.2 (Container Manager)**, **QNAP Container Station**, **Unraid**, **TrueNAS**, or any Linux Docker host.

### Quick Start with Docker Compose

1. Create a `docker-compose.yml` file:

```yaml
version: '3.8'

services:
  aniflix:
    image: ghcr.io/mangotimmy/ani_gui:latest
    build:
      context: .
      dockerfile: Dockerfile
    container_name: aniflix
    restart: unless-stopped
    ports:
      - "3000:3000"
    dns:
      - 1.1.1.1
      - 8.8.8.8
      - 1.0.0.1
    environment:
      - NODE_ENV=production
      - PORT=3000
      - TZ=Asia/Taipei
      - ANIFLIX_DATA_DIR=/data
      - ANIFLIX_DOWNLOADS_DIR=/downloads
      # LightFM + Annoy micro-service. When it is unreachable the API silently falls
      # back to the built-in content-based ranking, so this is safe to leave on.
      - REC_SERVICE_URL=http://rec-service:8080
      - REC_TIMEOUT_MS=600
    depends_on:
      - rec-service
    volumes:
      - ./data:/data
      - ./downloads:/downloads
    labels:
      - "com.centurylinklabs.watchtower.enable=true"
      - "com.centurylinklabs.watchtower.scope=aniflix"
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3000/api/trending"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 15s
    deploy:
      resources:
        limits:
          memory: 1024M

  # 🧠 LightFM + Annoy recommender (learned item embeddings, memory-mapped index).
  #    Train the artifacts once with:
  #      docker compose run --rm rec-trainer
  #    Both services share ./data, so the trainer reads data/users/*.json (the real
  #    interaction data) and the server reads the artifacts next to it.
  rec-service:
    image: ghcr.io/mangotimmy/ani_gui-rec:latest
    build:
      context: ./lightfm-annoy-rec
      dockerfile: Dockerfile
    container_name: aniflix-rec
    restart: unless-stopped
    environment:
      - REC_ARTIFACT_DIR=/app/data
      - REC_PLATFORM_DATA_DIR=/app/data
      - REC_DEFAULT_K=10
      # 0 keeps the Annoy index memory-mapped instead of prefaulting it into RAM.
      - REC_PREFETCH=0
    volumes:
      - ./data:/app/data
    expose:
      - "8080"
    mem_limit: 2000m
    deploy:
      resources:
        limits:
          memory: 2000M
    healthcheck:
      test: ["CMD", "python", "-c", "import sys,urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4).status == 200 else 1)"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s

  # One-shot trainer: builds/trains the artifacts into ./data, then exits.
  rec-trainer:
    image: ghcr.io/mangotimmy/ani_gui-rec:latest
    build:
      context: ./lightfm-annoy-rec
      dockerfile: Dockerfile
    profiles: ["train"]
    environment:
      - REC_PLATFORM_DATA_DIR=/app/data
      - REC_ARTIFACT_DIR=/app/data
    volumes:
      - ./data:/app/data
    command: ["python", "-m", "src.train", "--data-dir", "/app/data", "--artifact-dir", "/app/data"]

  # 🚀 Auto-Updater: Watchtower automatically polls GHCR and updates AniFlix with zero downtime
  watchtower:
    image: containrrr/watchtower:latest
    container_name: aniflix-watchtower
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      - WATCHTOWER_CLEANUP=true
      - WATCHTOWER_POLL_INTERVAL=3600
      - WATCHTOWER_INCLUDE_STOPPED=false
      - WATCHTOWER_REVIVE_STOPPED=false
      - WATCHTOWER_SCOPE=aniflix
      # watchtower 1.7.1 speaks Docker API 1.25, which modern engines reject
      - DOCKER_API_VERSION=1.40
    labels:
      - "com.centurylinklabs.watchtower.scope=aniflix"
```

2. Launch container:
```bash
docker compose up -d
```

3. Open `http://<your-nas-ip>:3000` on any device (PC, iPad, iPhone, Android TV, Mac).

### Synology Container Manager Setup
1. Open **Container Manager** > **Project** > **Create**.
2. Set Project Name to `aniflix` and upload or paste the `docker-compose.yml`.
3. Map `/data` to your Docker share folder (e.g., `/docker/aniflix/data`).
4. Map `/downloads` to your media storage folder (e.g., `/volume1/video/Anime`).
5. Click **Apply** and access AniFlix directly in your browser!

---

## 💻 Local Desktop Setup (Windows / macOS / Linux)

### Prerequisites
- [Node.js](https://nodejs.org/) v20.0.0 or higher
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [ffmpeg](https://ffmpeg.org/) (optional for local downloading and MPV playback)

### Installation

```bash
# Clone the repository
git clone https://github.com/Atszl/aniflix.git
cd aniflix

# Install dependencies
npm install

# Start development mode (Client on :3000, Server on :3001)
npm run dev
```

### Production Build
```bash
# Build frontend assets
npm run build

# Start production server on port 3000
npm start
```

---

## ⌨️ Player Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| <kbd>Space</kbd> / <kbd>K</kbd> | Play / Pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Seek Backward / Forward 10 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Increase / Decrease Volume |
| <kbd>F</kbd> | Toggle Fullscreen |
| <kbd>M</kbd> | Toggle Mute |
| <kbd>Esc</kbd> | Exit Player / Close Modal |

---

## 🏗️ Technical Architecture

```
┌────────────────────────────────────────────────────────┐
│                   AniFlix Web Client                   │
│   React 19 • Vite • TailwindCSS • HLS.js • Lucide UI   │
└───────────────────────────┬────────────────────────────┘
                            │ (REST / SSE / WebSockets)
┌───────────────────────────▼────────────────────────────┐
│                  AniFlix Express Core                  │
│       Node.js • BoundedCache LRU • ChineseTitleService │
└──────┬────────────────────┬────────────────────┬───────┘
       │                    │                    │
┌──────▼──────┐      ┌──────▼──────┐      ┌──────▼──────┐
│ Stream & Ep │      │  Metadata   │      │ Downloader  │
│  Resolver   │      │   Aggregator│      │   Engine    │
│ (Similarity │      │  (AniList & │      │  (yt-dlp &  │
│ Cutoff ≥0.4)│      │   Bangumi)  │      │   aria2c)   │
└─────────────┘      └─────────────┘      └─────────────┘
```

---

## 🧠 Recommendation Engine (LightFM + Annoy)

Personalised ranking runs through `server/services/recommendation.js`, which now has two paths behind
one unchanged API (`POST /api/recommendations`):

1. **LightFM + Annoy service** (`lightfm-annoy-rec/`) — learned 32-dimensional item embeddings served
   from a **memory-mapped** Annoy index. `REC_SERVICE_URL` turns it on.
2. **Content-based graph scorer** — the original AniList-recommendation + genre-affinity ranking. It is
   always available and is used automatically whenever the service is missing, slow, empty or unhealthy.

GitHub Actions publishes both images (see [`.github/workflows/docker.yml`](.github/workflows/docker.yml)):

| Image | Purpose |
| --- | --- |
| `ghcr.io/mangotimmy/ani_gui:latest` | web server + API |
| `ghcr.io/mangotimmy/ani_gui-rec:latest` | LightFM + Annoy recommender (multi-arch amd64/arm64) |

Both also get `:sha-<short>` tags and `:X.Y.Z` on `v*` tags, and both are updated by watchtower.

```bash
# pull both published images (watchtower keeps them fresh afterwards)
docker compose pull

# train the artifacts once (reads ./data/users/*.json = real favourites + watch history)
docker compose run --rm rec-trainer

# bring the stack up (aniflix + rec-service + watchtower)
docker compose up -d
curl http://localhost:8080/api/v1/recommend/21?k=10     # item-to-item
curl http://localhost:8080/healthz                      # readiness + backend + item counts
```

GHCR packages are **private by default**: on the NAS run
`echo <token> | docker login ghcr.io -u <user> --password-stdin` once (or make the package public), otherwise
`docker compose pull` cannot fetch either image.

Memory: the index is opened with `prefault=False` (mmap) in a single worker with a 2 GB container cap, so
online inference stays well inside the NAS budget. See [`lightfm-annoy-rec/README.md`](lightfm-annoy-rec/README.md)
for endpoints, environment variables, retraining and troubleshooting.

**Is the learned ranking actually connected?** The server reports which engine is serving:

```bash
curl http://localhost:3000/api/recommendations/engine
# {"success":true,"mode":"lightfm-annoy","serviceUrl":"http://rec-service:8080","healthy":true,
#  "backend":"annoy","items":13,"dataQuality":"insufficient","requireGoodData":true}
```

`mode` stays `content-based` until the recommender is reachable **and** `dataQuality` is `ok`
(set `REC_USE_ONLY_WITH_GOOD_DATA=0` to force the learned path on sparse data).

| Env var | Default | Purpose |
| --- | --- | --- |
| `REC_SERVICE_URL` | (unset) | e.g. `http://rec-service:8080`; unset = content-based only |
| `REC_TIMEOUT_MS` | 600 | per-query budget before falling back |
| `REC_USE_ONLY_WITH_GOOD_DATA` | 0 | 1 = ignore learned results while `train_meta.json` reports `data_quality: insufficient` |

`computeRecommendations()` also exports `getRecommendationEngineStatus()` for diagnostics.

---

## 🌏 Chinese Title Resolution

`server/services/chineseTitleService.js` resolves titles through a validated pipeline:
exact dictionary → **identity + season checked** Bangumi match (with subject-detail lookup) →
machine translation → original title.

* Every cached entry stores a fingerprint of the anime's own titles (`titleZhKey`), so a translation
  that belongs to a different anime can never be served, re-saved, or trusted from storage
  (the v1 cache was keyed by title text, which had mixed up e.g. Dragon Ball with Dragon Ball Daima).
* Season markers are normalised to Chinese (`第2期` → `第二季`) instead of being dropped.
* Hand-curated names win over everything: add them to `data/title_overrides.json`
  (`{ "214968": "老鼠小弟的背心" }`, keys may be an AniList id or a title).
* If the public translators rate-limit your IP, point the app at any LibreTranslate-compatible
  endpoint with `TRANSLATE_ENDPOINT` (+ `TRANSLATE_API_KEY`).
* Repair existing installs once after upgrading:

```bash
node scripts/repair-titles.mjs --dry-run   # report
node scripts/repair-titles.mjs             # rewrite profiles (timestamped backups)
```

---

## 🚀 Release & Docker Image Automation

Docker images are automatically built and published by GitHub Actions **only when a version tag is pushed** (`v*`):

- **Automatic Git Tag & Push**:
  ```bash
  # Automatically stage changes, commit, tag current package.json version, and push to GitHub:
  npm run release

  # Bump patch version (e.g. 2.7.0 -> 2.7.1), commit, tag, and push:
  npm run release patch

  # Bump minor version (e.g. 2.7.0 -> 2.8.0), commit, tag, and push:
  npm run release minor

  # Preview with dry-run:
  npm run release -- --dry-run
  ```
- **Workflows triggered on tag (`v*`)**:
  - [`.github/workflows/docker.yml`](.github/workflows/docker.yml): Builds and publishes multi-arch images to GitHub Container Registry (`ghcr.io`).
  - [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml): Builds and pushes images with tag metadata to Docker Hub.
  - [`.github/workflows/release.yml`](.github/workflows/release.yml): Creates GitHub Release with **automated Release notes from commits** and builds cross-platform Electron packages.

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
Built with passion for anime fans worldwide.
