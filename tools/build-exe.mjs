#!/usr/bin/env node
/* Портативная сборка: сервер + сайт в один исполняемый файл.
 *
 *   npm run build:exe                              → release/sim-energy-lab.exe (Windows x64)
 *   node tools/build-exe.mjs --manifest-only        → только site-manifest.js
 *   node tools/build-exe.mjs --target node20-linux-x64   → проверка на Linux
 *
 * Как устроено:
 *   1) index.html (самодостаточная сборка стенда) упаковывается в site-manifest.js
 *      — модуль с base64-копией сайта, его require() подхватывает server.js;
 *   2) @yao-pkg/pkg собирает server.js + манифест в один бинарник:
 *      на целевой машине не нужны ни Node.js, ни Python, ни интернет.
 *
 * Требования для сборки: Node.js 18+ и доступ в интернет (pkg скачивает
 * базовый бинарник Node под нужную платформу один раз, кладёт в ~/.pkg-cache).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const manifestPath = path.join(root, 'site-manifest.js');

// Что встраиваем: один самодостаточный файл лаборатории (без внешних ссылок).
// index.html собирается из src/ командой node tools/build.mjs.
const SITE_FILES = ['index.html'];

function argValue(name) {
  const i = process.argv.indexOf(name);
  if (i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const withEq = process.argv.find((a) => a.startsWith(`${name}=`));
  return withEq ? withEq.slice(name.length + 1) : null;
}

// ── 1. Сайт должен быть собран ───────────────────────────────────────
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.log('index.html нет — собираю из src/...');
  const r = spawnSync(process.execPath, [path.join(root, 'tools', 'build.mjs')], { stdio: 'inherit', cwd: root });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// ── 2. Манифест встроенного сайта ────────────────────────────────────
const files = {};
for (const rel of SITE_FILES) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) {
    console.error(`Нет файла для встраивания: ${rel}`);
    process.exit(1);
  }
  const buf = fs.readFileSync(abs);
  files[`/${rel}`] = {
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    b64: buf.toString('base64')
  };
  console.log(`встраиваю ${rel}: ${(buf.length / 1024).toFixed(0)} КБ`);
}

const manifest = { generated: new Date().toISOString(), files };
fs.writeFileSync(
  manifestPath,
  '// Генерируется tools/build-exe.mjs — не редактируйте вручную.\n' +
    '// Встроенный сайт портативного .exe (base64 + контрольные суммы).\n' +
    'module.exports = ' + JSON.stringify(manifest) + ';\n'
);
console.log(`site-manifest.js: ${(fs.statSync(manifestPath).size / 1024).toFixed(0)} КБ`);

if (process.argv.includes('--manifest-only')) process.exit(0);

// ── 3. Бинарник через pkg ────────────────────────────────────────────
const customTarget = argValue('--target');
const targets = customTarget
  ? [customTarget]
  : ['node20-win-x64', 'node18-win-x64']; // .exe для Windows, запасной target на случай снятия node20

function outputFor(target) {
  const parts = target.split('-'); // node20-win-x64
  const platform = parts[1] || 'win';
  return path.join(root, 'release', platform === 'win' ? 'sim-energy-lab.exe' : `sim-energy-lab-${platform}`);
}

let built = null;
for (const target of targets) {
  const out = outputFor(target);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) fs.rmSync(out);

  console.log(`\nСобираю ${path.relative(root, out)} (цель: ${target})...`);
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const args = [
    '--yes',
    '--package=@yao-pkg/pkg@6',
    'pkg',
    'server.js',
    '--targets', target,
    '--output', out
  ];
  const r = spawnSync(npx, args, {
    stdio: 'inherit',
    cwd: root,
    shell: process.platform === 'win32'
  });
  if (r.status === 0 && fs.existsSync(out)) {
    built = { target, out };
    break;
  }
  console.error(`Сборка для ${target} не удалась${targets.length > 1 ? ', пробую следующую цель' : ''}...`);
}

if (!built) {
  console.error('\nНе удалось собрать бинарник. Проверьте доступ в интернет и повторите: npm run build:exe');
  process.exit(1);
}

const buf = fs.readFileSync(built.out);
console.log('\nГотово:');
console.log(`  файл:   ${path.relative(root, built.out)}`);
console.log(`  цель:   ${built.target}`);
console.log(`  размер: ${(buf.length / (1024 * 1024)).toFixed(1)} МБ`);
console.log(`  sha256: ${crypto.createHash('sha256').update(buf).digest('hex')}`);
console.log('\nЗапуск на Windows: двойной клик по файлу (откроется браузер).');
console.log('Обновление содержимого без пересборки: положите рядом папку site\\ с новым index.html.');
