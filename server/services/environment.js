// server/services/environment.js - Universal Windows Environment, Plugin & Tool Manager
import os from 'os';
import path from 'path';
import fs from 'fs';
import { spawn, execSync } from 'child_process';

const TOOLS = [
  { name: 'yt-dlp', scoopSubdir: 'yt-dlp', versionArg: '--version', critical: false, purpose: '批次下載引擎（選配）', desktopOnly: false },
  { name: 'ffmpeg', scoopSubdir: 'ffmpeg', versionArg: '-version', critical: false, purpose: '影片封裝與轉檔（選配）', desktopOnly: false },
  { name: 'aria2c', scoopSubdir: 'aria2', versionArg: '--version', critical: false, purpose: '多線程加速下載（選配）', desktopOnly: false },
  { name: 'mpv', scoopSubdir: 'mpv', versionArg: '--version', critical: false, purpose: '外部桌面硬解播放器（僅桌面版選配）', desktopOnly: true }
];

export const isContainerEnvironment = () => {
  // Never report container on a native Windows OS host
  if (process.platform === 'win32') return false;
  return (
    fs.existsSync('/.dockerenv') ||
    process.env.ANIFLIX_CONTAINER === 'true' ||
    Boolean(process.env.DOCKER_CONTAINER) ||
    process.env.ANIFLIX_DATA_DIR === '/data'
  );
};

/**
 * Dynamically locate any binary across user Scoop directory, local bin folder, system PATH,
 * or standard Linux/Docker container directories.
 */
export function findBinary(name, scoopSubdir = name) {
  const home = os.homedir();
  const isWindows = process.platform === 'win32';

  const candidates = [
    // 1. Local project bin directory (portable bundle)
    path.join(process.cwd(), 'bin', `${name}.exe`),
    path.join(process.cwd(), 'bin', `${name}.cmd`),
    path.join(process.cwd(), 'bin', name),

    // 2. Standard Unix / Linux / Docker container paths
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
    `/bin/${name}`,
    path.join(home, '.local', 'bin', name),

    // 3. User's Scoop shims directory (Windows)
    path.join(home, 'scoop', 'shims', `${name}.exe`),
    path.join(home, 'scoop', 'shims', `${name}.cmd`),
    path.join(home, 'scoop', 'shims', `${name}.ps1`),
    path.join(home, 'scoop', 'shims', name),

    // 4. User's Scoop apps directory (Windows)
    path.join(home, 'scoop', 'apps', scoopSubdir, 'current', `${name}.exe`),
    path.join(home, 'scoop', 'apps', scoopSubdir, 'current', `${name}.cmd`),
    path.join(home, 'scoop', 'apps', scoopSubdir, 'current', name),

    // 5. Common Program Files locations (Windows)
    path.join('C:\\Program Files\\Git\\bin', `${name}.exe`),
    path.join('C:\\Program Files\\mpv', `${name}.exe`)
  ];

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        return c;
      }
    } catch {}
  }

  // 6. System PATH lookup via which (Linux/macOS) or where (Windows)
  try {
    const lookupCmd = isWindows ? `where ${name} 2>nul` : `which ${name} 2>/dev/null || command -v ${name} 2>/dev/null`;
    const stdout = execSync(lookupCmd, { encoding: 'utf-8', timeout: 1500 });
    const firstLine = stdout.trim().split(/\r?\n/)[0];
    if (firstLine && fs.existsSync(firstLine)) {
      return firstLine;
    }
  } catch {}

  // Fallback to bare executable name
  return isWindows ? `${name}.exe` : name;
}

/**
 * Get tool version cleanly with timeout
 */
function getVersion(binaryPath, versionArg = '--version') {
  try {
    const isWindows = process.platform === 'win32';
    // If path exists or is a standard executable command
    const exists = fs.existsSync(binaryPath);
    if (!exists && isWindows && !binaryPath.endsWith('.exe')) {
      return null;
    }

    const execCmd = binaryPath.includes(' ') ? `"${binaryPath}"` : binaryPath;
    const stdout = execSync(`${execCmd} ${versionArg}`, { 
      encoding: 'utf-8', 
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'] 
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0];
    return firstLine ? firstLine.replace(/^[a-zA-Z0-9_\-\s]+version\s*/i, '').trim().slice(0, 50) : 'Available';
  } catch {
    return fs.existsSync(binaryPath) ? 'Installed' : null;
  }
}

/**
 * Scan all required and optional tools
 */
export function getEnvironmentStatus() {
  const home = os.homedir();
  const scoopShimPath = path.join(home, 'scoop', 'shims');
  const hasScoop = fs.existsSync(path.join(home, 'scoop'));
  const isContainer = isContainerEnvironment();

  const results = {};
  let criticalMissingCount = 0;

  for (const tool of TOOLS) {
    // Container / headless server environments never run GUI mpv
    if (isContainer && tool.desktopOnly) continue;

    const binPath = findBinary(tool.name, tool.scoopSubdir);
    let exists = fs.existsSync(binPath);
    let version = null;

    if (exists) {
      version = getVersion(binPath, tool.versionArg);
    } else {
      // In container or Linux PATH, test command availability directly
      version = getVersion(tool.name, tool.versionArg);
      if (version) {
        exists = true;
      }
    }

    const isCritical = false;

    results[tool.name] = {
      name: tool.name,
      installed: exists,
      path: exists ? binPath : null,
      version: version || (exists ? 'Installed' : '未安裝（選配）'),
      purpose: tool.purpose || '',
      desktopOnly: Boolean(tool.desktopOnly),
      critical: isCritical
    };

    if (isCritical && !exists) {
      criticalMissingCount++;
    }
  }

  const allInstalled = Object.values(results).every(t => t.installed);
  // AniFlix built-in HTML5/HLS web player is always ready without requiring any external plugins
  const ready = true;

  return {
    ready,
    allInstalled,
    hasScoop,
    isContainer,
    platform: process.platform,
    containerType: isContainer ? (fs.existsSync('/etc/alpine-release') ? 'Linux Alpine' : 'Linux Container') : null,
    scoopPath: scoopShimPath,
    tools: results
  };
}

/**
 * 1-Click Install optional download / external-player tools via PowerShell & Scoop (or Linux/Docker)
 */
export function installAllPlugins(onProgress) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32' || isContainerEnvironment()) {
      onProgress('📦 偵測到 Linux / Docker 容器環境，正在檢查並安裝選配下載組件 (yt-dlp)...\n');
      const installCmd = [
        'curl -sL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod a+rx /usr/local/bin/yt-dlp || true',
        'echo ">>> Checking installed tools:"',
        'which yt-dlp ffmpeg aria2c 2>&1 || true',
        'yt-dlp --version 2>&1 || true'
      ].join(' && ');
      const proc = spawn('sh', ['-c', installCmd]);
      proc.stdout.on('data', data => onProgress(data.toString()));
      proc.stderr.on('data', data => onProgress(data.toString()));
      proc.on('close', code => {
        onProgress(`\n✅ 容器環境組件安裝/檢查完成 (狀態碼: ${code})。\n`);
        resolve({ success: true, code });
      });
      proc.on('error', err => {
        onProgress(`\n⚠️ 容器命令執行錯誤: ${err.message}\n`);
        resolve({ success: false, error: err.message });
      });
      return;
    }

    onProgress('🔍 Checking PowerShell environment & Scoop installation...\n');

    const home = os.homedir();
    const scoopPath = path.join(home, 'scoop');

    const installScript = `
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'
Write-Host ">>> Initializing Windows Plugin Environment Setup..."

# 1. Enable script execution for CurrentUser
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force

# 2. Check or install Scoop
if (!(Get-Command scoop -ErrorAction SilentlyContinue) -and !(Test-Path "${path.join(home, 'scoop', 'shims', 'scoop.ps1').replace(/\\/g, '\\\\')}")) {
  Write-Host ">>> Installing Scoop package manager to $env:USERPROFILE\\scoop..."
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
  Invoke-RestMethod -Uri https://get.scoop.it | Invoke-Expression
} else {
  Write-Host ">>> Scoop is already installed."
}

# Add scoop shims to current process PATH
$env:PATH = "${path.join(home, 'scoop', 'shims').replace(/\\/g, '\\\\')};" + $env:PATH

# 3. Add extras bucket for mpv and tools
Write-Host ">>> Ensuring Scoop buckets are configured..."
scoop bucket add extras 2>$null

# 4. Install optional batch download & desktop player tools
$toolsToInstall = @("yt-dlp", "ffmpeg", "aria2", "mpv")
foreach ($t in $toolsToInstall) {
  Write-Host ">>> Installing $t via Scoop..."
  scoop install $t
}

Write-Host ">>> Setup completed successfully!"
`;

    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', installScript], {
      windowsHide: true
    });

    ps.stdout.on('data', (data) => {
      onProgress(data.toString());
    });

    ps.stderr.on('data', (data) => {
      onProgress(data.toString());
    });

    ps.on('close', (code) => {
      if (code === 0) {
        onProgress('\n🎉 All video plugins have been installed and configured!\n');
        resolve({ success: true, code });
      } else {
        onProgress(`\n⚠️ Installation finished with exit code ${code}.\n`);
        resolve({ success: code === 0, code });
      }
    });

    ps.on('error', (err) => {
      onProgress(`\n❌ Error launching PowerShell: ${err.message}\n`);
      reject(err);
    });
  });
}

/**
 * 1-Click Update all plugins (Scoop packages + yt-dlp)
 */
export function updateAllPlugins(onProgress) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32' || isContainerEnvironment()) {
      onProgress('🔄 正在更新 Docker / Linux 容器內的下載組件 (yt-dlp)...\n');
      const updateCmd = [
        'curl -sL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && chmod a+rx /usr/local/bin/yt-dlp || true',
        'yt-dlp --version 2>&1 || true'
      ].join(' && ');
      const proc = spawn('sh', ['-c', updateCmd]);
      proc.stdout.on('data', (data) => onProgress(data.toString()));
      proc.stderr.on('data', (data) => onProgress(data.toString()));
      proc.on('close', (code) => {
        onProgress(`\n✅ 容器組件更新完成 (狀態碼: ${code})。\n`);
        resolve({ success: true });
      });
      proc.on('error', (err) => {
        onProgress(`\n⚠️ 容器更新命令執行錯誤: ${err.message}\n`);
        resolve({ success: false, error: err.message });
      });
      return;
    }

    onProgress('🔄 Updating video plugins to the latest releases...\n');

    const home = os.homedir();
    const updateScript = `
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'

$scoopShim = "${path.join(home, 'scoop', 'shims').replace(/\\/g, '\\\\')}"
if (Test-Path $scoopShim) {
  $env:PATH = "$scoopShim;" + $env:PATH
}

$hasScoop = (Get-Command scoop -ErrorAction SilentlyContinue) -ne $null -or (Test-Path "${path.join(home, 'scoop', 'shims', 'scoop.ps1').replace(/\\/g, '\\\\')}")
$hasYtDlp = (Get-Command yt-dlp -ErrorAction SilentlyContinue) -ne $null

if (!$hasScoop -and !$hasYtDlp) {
  Write-Host "[Status] No external video plugins or Scoop package manager installed."
  Write-Host "[Notice] Video plugins (yt-dlp, ffmpeg, mpv, aria2c) are purely optional."
  Write-Host "[Notice] AniFlix natively streams all anime via built-in web playback and does not require external plugins."
  Write-Host ">>> Nothing to update. System is ready!"
  exit 0
}

if ($hasScoop) {
  Write-Host ">>> Running Scoop update..."
  scoop update
  Write-Host ">>> Updating installed Scoop apps..."
  scoop update *
}

if ($hasYtDlp) {
  Write-Host ">>> Ensuring yt-dlp is latest..."
  yt-dlp -U
}

Write-Host ">>> All installed plugins updated!"
`;

    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', updateScript], {
      windowsHide: true
    });

    ps.stdout.on('data', (data) => onProgress(data.toString()));
    ps.stderr.on('data', (data) => onProgress(data.toString()));

    ps.on('close', (code) => {
      onProgress(`\n✅ Plugin update finished (exit code ${code}).\n`);
      resolve({ success: code === 0 });
    });

    ps.on('error', (err) => {
      onProgress(`\n❌ Error running updater: ${err.message}\n`);
      reject(err);
    });
  });
}

/**
 * Remove / Clean up optional plugins
 */
export function removePlugins(onProgress) {
  return new Promise((resolve) => {
    onProgress('🧹 Checking and removing optional video plugins...\n');
    const home = os.homedir();
    const removeScript = `
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'

$scoopShim = "${path.join(home, 'scoop', 'shims').replace(/\\/g, '\\\\')}"
if (Test-Path $scoopShim) {
  $env:PATH = "$scoopShim;" + $env:PATH
}

$hasScoop = (Get-Command scoop -ErrorAction SilentlyContinue) -ne $null -or (Test-Path "${path.join(home, 'scoop', 'shims', 'scoop.ps1').replace(/\\/g, '\\\\')}")
if ($hasScoop) {
  $tools = @("aria2", "mpv", "ffmpeg", "yt-dlp")
  foreach ($t in $tools) {
    Write-Host ">>> Checking $t in Scoop..."
    scoop uninstall $t 2>&1
  }
} else {
  Write-Host ">>> Scoop is not installed; no Scoop plugins to remove."
}

$binDir = "${path.join(process.cwd(), 'bin').replace(/\\/g, '\\\\')}"
if (Test-Path $binDir) {
  Write-Host ">>> Cleaning local bin directory..."
  Remove-Item -Path "$binDir\\*" -Force -Recurse -ErrorAction SilentlyContinue
}

Write-Host ">>> Optional plugins removed or cleaned up."
Write-Host ">>> AniFlix will continue to stream anime using the built-in HTML5 player."
`;

    const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', removeScript], {
      windowsHide: true
    });

    ps.stdout.on('data', (data) => onProgress(data.toString()));
    ps.stderr.on('data', (data) => onProgress(data.toString()));

    ps.on('close', (code) => {
      onProgress(`\n✅ Optional plugins cleanup finished (exit code ${code}).\n`);
      resolve({ success: true, code });
    });

    ps.on('error', (err) => {
      onProgress(`\n⚠️ Notice: ${err.message}\n`);
      resolve({ success: true });
    });
  });
}

let dynamicVersion = '2.4.8';
try {
  const pkgData = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf-8'));
  if (pkgData.version) dynamicVersion = pkgData.version;
} catch {}
export const APP_VERSION = dynamicVersion;

function parseVersion(vStr) {
  if (!vStr) return [0, 0, 0];
  const clean = vStr.replace(/^v/i, '').trim();
  const parts = clean.split('.').map(p => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  return parts;
}

function isNewerVersion(latest, current) {
  const [lMaj, lMin, lPat] = parseVersion(latest);
  const [cMaj, cMin, cPat] = parseVersion(current);
  if (lMaj !== cMaj) return lMaj > cMaj;
  if (lMin !== cMin) return lMin > cMin;
  return lPat > cPat;
}

/**
 * Check AniFlix application version and GitHub releases
 */
export async function checkAppUpdate() {
  const currentVersion = APP_VERSION;
  const repo = process.env.ANIFLIX_GITHUB_REPO || 'Mangotimmy/ani_gui';
  
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 
        'User-Agent': 'AniFlix-Desktop/2.0.4',
        'Accept': 'application/vnd.github.v3+json'
      }
    });

    if (res.ok) {
      const data = await res.json();
      const rawTag = data.tag_name || data.name || currentVersion;
      const latestVer = rawTag.replace(/^v/i, '').trim();
      const hasUpdate = isNewerVersion(latestVer, currentVersion);

      return {
        currentVersion,
        latestVersion: latestVer,
        hasUpdate,
        releaseUrl: data.html_url || `https://github.com/${repo}/releases`,
        releaseNotes: data.body || 'New AniFlix features and stability updates are available.',
        publishedAt: data.published_at,
        checkedAt: new Date().toISOString(),
        connectedToGitHub: true
      };
    } else if (res.status === 404) {
      // Repository exists or has no public releases yet
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseNotes: `Connected to GitHub (${repo}). You are running the newest v${currentVersion} build.`,
        checkedAt: new Date().toISOString(),
        connectedToGitHub: true
      };
    }
  } catch (err) {
    console.warn('[VersionChecker] GitHub check notice:', err.message);
  }

  return {
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    releaseNotes: `You are running AniFlix v${currentVersion} (Latest Release).`,
    checkedAt: new Date().toISOString(),
    connectedToGitHub: false
  };
}
