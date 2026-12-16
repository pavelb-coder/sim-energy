// Локальный сервер виртуальной лаборатории «Энерджиквантум».
//
//   node server.js                 → сайт из папки репозитория: http://localhost:8082
//   EMBED=1 node server.js         → встроенная сборка (как внутри портативного .exe)
//   sim-energy-lab.exe             → сервер и сайт в одном файле, Node.js не нужен
//
// Аргументы (работают и у node, и у .exe):
//   --port 9000     другой порт; если занят — берём следующий свободный (до +20)
//   --site DIR      отдавать сайт из указанной папки
//   --open          открыть браузер после запуска
//   --no-open       не открывать браузер (в .exe открывает по умолчанию)
//
// Внутри .exe можно положить папку site\ (или сам index.html рядом) — она подменит
// встроенный сайт: содержимое обновляется без пересборки.
// Без зависимостей: brotli/gzip, запрет выхода за пределы папки.

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { spawn } = require('child_process');

const PACKAGED = !!process.pkg; // true внутри .exe, собранного pkg
const argv = process.argv.slice(2);

function argValue(name) {
  const i = argv.indexOf(name);
  if (i !== -1 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const withEq = argv.find((a) => a.startsWith(`${name}=`));
  return withEq ? withEq.slice(name.length + 1) : null;
}

// Встроенный сайт: генерируется tools/build-exe.mjs (npm run build:exe).
let MANIFEST = null;
try {
  MANIFEST = require('./site-manifest.js');
} catch (_) {
  // сборки нет — отдаём файлы с диска
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.md': 'text/markdown; charset=utf-8'
};

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.md']);

// псевдонимы адресов: что открывать по «красивым» путям
const ALIAS = {
  '/': '/index.html',
  '/lab': '/index.html',
  '/lab.html': '/index.html',
  '/sim': '/index.html',
  '/dist': '/dist/lab.html',
  '/build': '/dist/lab.html'
};

// в собранном .exe dist/lab.html не существует — это тот же файл, что index.html
const EMBED_ALIAS = {
  '/dist/lab.html': '/index.html'
};

// ── Какой источник файлов используем ─────────────────────────────────
function resolveRoot() {
  const siteDir = argValue('--site') || process.env.SITE_DIR;
  if (siteDir) return path.resolve(siteDir);
  if (process.env.EMBED === '1' || argv.includes('--embed')) return null; // только манифест
  if (PACKAGED) {
    const exeDir = path.dirname(process.execPath);
    for (const dir of [path.join(exeDir, 'site'), exeDir]) {
      if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
    }
    return null; // всё встроено в .exe
  }
  return __dirname;
}

const ROOT = resolveRoot();

if (!ROOT && !MANIFEST) {
  console.error('Нет файлов для раздачи: не найден site-manifest.js и нет папки с сайтом.');
  console.error('Соберите портативную версию: npm run build:exe');
  process.exit(1);
}

function baseHeaders(ext) {
  return {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // стенд собирается в один файл — кэшировать нечего, всегда свежая сборка
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0'
  };
}

// отправка уже прочитанного буфера (встроенный файл) с brotli/gzip
function sendBuffer(req, res, buf, ext) {
  const headers = baseHeaders(ext);
  const accept = req.headers['accept-encoding'] || '';
  const useBr = COMPRESSIBLE.has(ext) && accept.includes('br');
  const useGz = !useBr && COMPRESSIBLE.has(ext) && accept.includes('gzip');
  const done = (out, enc) => {
    if (enc) {
      headers['Content-Encoding'] = enc;
      headers['Vary'] = 'Accept-Encoding';
    } else {
      headers['Content-Length'] = out.length;
    }
    res.writeHead(200, headers);
    res.end(out);
  };
  if (useBr) {
    zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }, (err, out) =>
      done(err ? buf : out, err ? null : 'br'));
  } else if (useGz) {
    zlib.gzip(buf, { level: 6 }, (err, out) => done(err ? buf : out, err ? null : 'gzip'));
  } else {
    done(buf, null);
  }
}

function notFound(res, key) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  let msg = `Файл не найден: ${key}`;
  if (!ROOT && MANIFEST) msg += `\nВстроенные файлы: ${Object.keys(MANIFEST.files).join(', ')}`;
  res.end(msg);
}

// отдача файла из манифеста (режим .exe / EMBED=1)
function serveEmbedded(req, res, relPath) {
  let key = path.posix.normalize(relPath);
  if (!key.startsWith('/')) key = `/${key}`;
  if (key.length > 1) key = key.replace(/\/+$/, '');
  if (EMBED_ALIAS[key]) key = EMBED_ALIAS[key];
  const entry = MANIFEST && MANIFEST.files[key];
  if (!entry) return notFound(res, key);
  sendBuffer(req, res, Buffer.from(entry.b64, 'base64'), path.posix.extname(key).toLowerCase());
}

const server = http.createServer((req, res) => {
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let relPath = decodeURIComponent(parsed.pathname);
    if (ALIAS[relPath]) relPath = ALIAS[relPath];

    // всё встроено — файлов на диске искать незачем
    if (!ROOT) return serveEmbedded(req, res, relPath);

    const safePath = path.normalize(path.join(ROOT, relPath));
    if (!safePath.startsWith(ROOT)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(safePath, (err, stat) => {
      if (err || !stat.isFile()) {
        // нет в папке — пробуем встроенную копию (например, обновлённый index.html рядом с .exe)
        if (MANIFEST) return serveEmbedded(req, res, relPath);
        return notFound(res, relPath);
      }

      const ext = path.extname(safePath).toLowerCase();
      const headers = baseHeaders(ext);
      const acceptEncoding = req.headers['accept-encoding'] || '';
      const rawStream = fs.createReadStream(safePath);

      if (COMPRESSIBLE.has(ext) && acceptEncoding.includes('br')) {
        headers['Content-Encoding'] = 'br';
        headers['Vary'] = 'Accept-Encoding';
        res.writeHead(200, headers);
        rawStream.pipe(zlib.createBrotliCompress({
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
        })).pipe(res);
      } else if (COMPRESSIBLE.has(ext) && acceptEncoding.includes('gzip')) {
        headers['Content-Encoding'] = 'gzip';
        headers['Vary'] = 'Accept-Encoding';
        res.writeHead(200, headers);
        rawStream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
      } else {
        headers['Content-Length'] = stat.size;
        res.writeHead(200, headers);
        rawStream.pipe(res);
      }
    });
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

// ── Запуск: порт, баннер, автоОткрытие браузера ─────────────────────
function lanIPv4() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if ((net.family === 'IPv4' || net.family === 4) && !net.internal) return net.address;
    }
  }
  return null;
}

function openBrowser(url) {
  try {
    const opts = { detached: true, stdio: 'ignore' };
    let child;
    if (process.platform === 'win32') child = spawn('cmd', ['/c', 'start', '', url], opts);
    else if (process.platform === 'darwin') child = spawn('open', [url], opts);
    else child = spawn('xdg-open', [url], opts);
    if (child) {
      child.on('error', () => {}); // браузера может не быть — адрес напечатан в консоли
      child.unref();
    }
  } catch (_) {
    // адрес напечатан в консоли — откроется вручную
  }
}

function describeSource() {
  if (ROOT) return `папка: ${ROOT}`;
  const keys = Object.keys(MANIFEST.files);
  const bytes = keys.reduce((n, k) => n + MANIFEST.files[k].size, 0);
  return `встроено: ${keys.join(', ')} (${(bytes / 1024).toFixed(0)} КБ)`;
}

const PREFERRED_PORT = Number(argValue('--port')) || Number(process.env.PORT) || 8082;
const HOST = process.env.HOST || '0.0.0.0'; // слушаем все интерфейсы: доступно и в локальной сети

function listen(port, attempt) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 20) {
      console.log(`Порт ${port} занят — пробую ${port + 1}...`);
      listen(port + 1, attempt + 1);
      return;
    }
    if (err.code === 'EADDRINUSE') {
      console.error(`Порты ${PREFERRED_PORT}…${port} заняты. Укажите свободный: --port 9100`);
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });

  server.listen(port, HOST, () => {
    const local = `http://localhost:${port}`;
    console.log('Виртуальная лаборатория «Энерджиквантум»' + (PACKAGED ? ' · портативная сборка' : ''));
    console.log(`  локально:  ${local}`);
    const lan = HOST === '0.0.0.0' ? lanIPv4() : null;
    if (lan) console.log(`  в сети:    http://${lan}:${port}`);
    console.log(`  ${describeSource()}`);
    console.log(`Остановить: Ctrl+C${PACKAGED ? ' или закрыть окно' : ''}`);
    const wantOpen = argv.includes('--open') ||
      (!argv.includes('--no-open') && process.env.NO_OPEN !== '1' && (PACKAGED || process.env.OPEN === '1'));
    if (wantOpen) {
      console.log(`Открываю ${local} в браузере...`);
      openBrowser(local);
    }
    server.on('error', (e) => console.error('Ошибка сервера:', e.message));
  });
}

listen(PREFERRED_PORT, 0);
