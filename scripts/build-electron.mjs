#!/usr/bin/env node
// scripts/build-electron.mjs
// Local Electron desktop build script for AniFlix (never publishes to GitHub).
//
// Usage:
//   node scripts/build-electron.mjs           # Build Vite bundle + Windows NSIS & portable .exe
//   node scripts/build-electron.mjs --dir     # Fast unpacked directory build (dist-electron/win-unpacked)
//   node scripts/build-electron.mjs --skip-verify

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const dirOnly = args.has('--dir');
const skipVerify = args.has('--skip-verify');

function runStep(label, cmd, cmdArgs) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.status !== 0) {
    console.error(`\n[build-electron] Step failed (${cmd} ${cmdArgs.join(' ')}) with exit code ${result.status}`);
    process.exit(result.status || 1);
  }
}

function main() {
  const icoPath = path.join(ROOT, 'build', 'icon.ico');
  const pngPath = path.join(ROOT, 'build', 'icon.png');
  if (!fs.existsSync(icoPath) || !fs.existsSync(pngPath)) {
    console.error('[build-electron] Missing build/icon.ico or build/icon.png');
    process.exit(1);
  }

  if (!skipVerify) {
    runStep('Verifying settings schema & modes', 'npm', ['run', 'verify:settings']);
  }

  runStep('Building Vite frontend bundle', 'npm', ['run', 'build']);

  const builderArgs = ['electron-builder', '--win', '--publish', 'never'];
  const localElectronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (fs.existsSync(path.join(localElectronDist, 'electron.exe'))) {
    builderArgs.push(`--config.electronDist=${localElectronDist}`);
  }
  if (dirOnly) {
    builderArgs.push('--dir');
  }

  runStep(
    dirOnly ? 'Packaging unpacked Electron app (win-unpacked)' : 'Packaging Windows Electron installers & portable EXE',
    'npx',
    builderArgs
  );

  const unpackedExe = path.join(ROOT, 'dist-electron', 'win-unpacked', 'AniFlix.exe');
  const unpackedIco = path.join(ROOT, 'dist-electron', 'win-unpacked', 'resources', 'app.asar.unpacked', 'build', 'icon.ico');

  console.log('\n==> Build Summary');
  if (fs.existsSync(unpackedExe)) {
    console.log(`  OK  Unpacked EXE : ${unpackedExe}`);
  }
  if (fs.existsSync(unpackedIco)) {
    console.log(`  OK  Unpacked ICO : ${unpackedIco}`);
  } else {
    console.warn(`  WARN Missing unpacked icon: ${unpackedIco}`);
  }

  const distElectron = path.join(ROOT, 'dist-electron');
  if (fs.existsSync(distElectron)) {
    const exeFiles = fs.readdirSync(distElectron).filter(f => f.endsWith('.exe'));
    for (const f of exeFiles) {
      const full = path.join(distElectron, f);
      const mb = (fs.statSync(full).size / (1024 * 1024)).toFixed(1);
      console.log(`  OK  Installer/Portable: ${full} (${mb} MB)`);
    }
  }
}

main();
