#!/usr/bin/env node
// Alclos AI — satu perintah: `npm start`
// Install llama.cpp (kalau belum), download model (kalau belum), jalanin server, buka web UI.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const PORT = process.env.PORT || '8080';
const CTX = process.env.CTX || '2048';
const THREADS = process.env.THREADS || String(require('os').cpus().length || 4);
const URL_UI = `http://127.0.0.1:${PORT}`;
const MODEL_URL = process.env.MODEL_URL ||
  'https://huggingface.co/Repasar-Labs/qwen3.5-2b-gguf/resolve/main/Qwen3.5-2B-Q4_K_M.gguf';
const MODEL_DIR = path.join(__dirname, 'models');
const MODEL_FILE = path.join(MODEL_DIR, 'Qwen3.5-2B-Q4_K_M.gguf');
const EXTRA_ARGS = (process.env.EXTRA_ARGS || '').split(' ').filter(Boolean);

const log = (m) => console.log(`[Alclos AI] ${m}`);
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureBinary() {
  if (has('llama-server')) return;
  if (!has('pkg')) {
    log('llama-server tidak ditemukan dan ini bukan Termux. Install llama.cpp dulu.');
    process.exit(1);
  }
  log('Install llama.cpp (sekali aja)...');
  spawnSync('pkg', ['update', '-y'], { stdio: 'inherit' });
  const r = spawnSync('pkg', ['install', '-y', 'llama-cpp'], { stdio: 'inherit' });
  if (r.status !== 0 || !has('llama-server')) {
    log('Gagal install llama-cpp.');
    process.exit(1);
  }
}

function get(url, headers, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error('terlalu banyak redirect'));
    const lib = url.startsWith('https') ? https : http;
    lib.get(url, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), headers, hops + 1));
      }
      resolve(res);
    }).on('error', reject);
  });
}

async function downloadOnce(part) {
  const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const res = await get(MODEL_URL, have ? { Range: `bytes=${have}-` } : {});
  if (res.statusCode === 416) { res.resume(); return; } // sudah lengkap
  if (![200, 206].includes(res.statusCode)) {
    res.resume();
    throw new Error(`HTTP ${res.statusCode}`);
  }
  const resumed = res.statusCode === 206;
  const base = resumed ? have : 0;
  const total = base + Number(res.headers['content-length'] || 0);
  const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
  let got = base, last = 0;
  res.on('data', (c) => {
    got += c.length;
    const now = Date.now();
    if (now - last > 1000) {
      last = now;
      const pct = total ? ` ${((got / total) * 100).toFixed(1)}%` : '';
      process.stdout.write(`\r[Alclos AI] Download model:${pct} (${(got / 1048576).toFixed(0)} MB)   `);
    }
  });
  await new Promise((resolve, reject) => {
    res.pipe(out);
    res.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
  });
  process.stdout.write('\n');
  if (total && got < total) throw new Error('download terputus');
}

async function ensureModel() {
  if (fs.existsSync(MODEL_FILE) && fs.statSync(MODEL_FILE).size > 0) return;
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  const part = MODEL_FILE + '.part';
  log('Download model (~1.3 GB, bisa lanjut kalau putus)...');
  for (;;) {
    try { await downloadOnce(part); break; }
    catch (e) { log(`Gagal: ${e.message}. Coba lagi 3 detik...`); await sleep(3000); }
  }
  fs.renameSync(part, MODEL_FILE);
  log('Model siap.');
}

function healthy() {
  return new Promise((resolve) => {
    http.get(`${URL_UI}/health`, (res) => { res.resume(); resolve(res.statusCode === 200); })
      .on('error', () => resolve(false));
  });
}

function openBrowser() {
  if (has('termux-open-url')) spawnSync('termux-open-url', [URL_UI], { stdio: 'ignore' });
  else if (has('am')) spawnSync('am', ['start', '-a', 'android.intent.action.VIEW', '-d', URL_UI], { stdio: 'ignore' });
  else if (has('xdg-open')) spawnSync('xdg-open', [URL_UI], { stdio: 'ignore' });
  else if (has('open')) spawnSync('open', [URL_UI], { stdio: 'ignore' });
}

(async () => {
  ensureBinary();
  await ensureModel();

  if (await healthy()) {
    log('Server sudah jalan, buka browser.');
    openBrowser();
    return;
  }

  if (has('termux-wake-lock')) spawnSync('termux-wake-lock', [], { stdio: 'ignore' });
  log('Start server...');
  const child = spawn('llama-server',
    ['-m', MODEL_FILE, '-c', CTX, '-t', THREADS, '--host', '127.0.0.1', '--port', PORT, ...EXTRA_ARGS],
    { stdio: 'inherit' });

  const stop = () => {
    child.kill();
    if (has('termux-wake-unlock')) spawnSync('termux-wake-unlock', [], { stdio: 'ignore' });
  };
  process.on('SIGINT', () => { stop(); process.exit(0); });
  process.on('SIGTERM', () => { stop(); process.exit(0); });
  child.on('exit', (code) => { log(`Server berhenti (kode ${code}).`); process.exit(code || 0); });

  log('Nunggu model siap...');
  while (!(await healthy())) await sleep(1000);
  log(`Siap: ${URL_UI}`);
  openBrowser();
})();
