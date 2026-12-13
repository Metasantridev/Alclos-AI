#!/usr/bin/env node
'use strict';
// Alclos AI — `npm start` langsung buka web UI chat.
// Model dipilih & diunduh dari UI; mesin llama.cpp dipasang otomatis saat pertama dipakai.
// Tanpa dependency npm.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

const PORT = Number(process.env.PORT || 3000);
const LLAMA_PORT = Number(process.env.LLAMA_PORT || 8081);
const HF = (process.env.HF_BASE || 'https://huggingface.co').replace(/\/$/, '');
const ROOT = __dirname;
const MODEL_DIR = path.join(ROOT, 'models');
const INDEX_HTML = path.join(ROOT, 'public', 'index.html');
const CUSTOM_FILE = path.join(MODEL_DIR, 'custom.json');
const STATE_FILE = path.join(MODEL_DIR, 'state.json');
const EXTRA_ARGS = (process.env.EXTRA_ARGS || '').split(' ').filter(Boolean);
const IS_TERMUX = String(process.env.PREFIX || '').includes('com.termux');

const MB = 1048576;
const log = (...a) => console.log('[Alclos AI]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;

// ─── Katalog model (urut kecil → besar di UI) ───────────────────────────────
// File GGUF di-resolve lewat API Hugging Face saat dipasang (cari yang cocok dengan `quant`).
const BASE_CATALOG = [
  { id: 'smollm2-135m', name: 'SmolLM2 135M', repo: 'bartowski/SmolLM2-135M-Instruct-GGUF', quant: 'Q4_K_M', approxMB: 105,
    desc: 'Paling ringan. Buat coba-coba saja, jawabannya sering kurang nyambung. Lebih paham bahasa Inggris.' },
  { id: 'qwen3.5-0.8b', name: 'Qwen3.5 0.8B', repo: 'unsloth/Qwen3.5-0.8B-GGUF', quant: 'Q4_K_M', approxMB: 530,
    desc: 'Kecil dan cepat, multibahasa. Cocok untuk HP RAM 2–3 GB.' },
  { id: 'llama3.2-1b', name: 'Llama 3.2 1B', repo: 'bartowski/Llama-3.2-1B-Instruct-GGUF', quant: 'Q4_K_M', approxMB: 810,
    desc: 'Ringan dan stabil buat chat singkat.' },
  { id: 'qwen3.5-2b', name: 'Qwen3.5 2B', repo: 'unsloth/Qwen3.5-2B-GGUF', quant: 'Q4_K_M', approxMB: 1280,
    desc: 'Seimbang untuk chat harian, bahasa Indonesia cukup lancar.' },
  { id: 'llama3.2-3b', name: 'Llama 3.2 3B', repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF', quant: 'Q4_K_M', approxMB: 2020,
    desc: 'Lebih pintar mengikuti instruksi. Butuh RAM 6 GB ke atas.' },
  { id: 'qwen3.5-4b', name: 'Qwen3.5 4B', repo: 'unsloth/Qwen3.5-4B-GGUF', quant: 'Q4_K_M', approxMB: 2740,
    desc: 'Kualitas jauh lebih baik. Disarankan RAM 8 GB ke atas.' },
  { id: 'qwen3.5-9b', name: 'Qwen3.5 9B', repo: 'bartowski/Qwen_Qwen3.5-9B-GGUF', quant: 'Q4_K_M', approxMB: 6170,
    desc: 'Besar dan pintar. Untuk PC atau HP dengan RAM 12 GB ke atas.' },
  { id: 'gpt-oss-20b', name: 'gpt-oss 20B', repo: 'ggml-org/gpt-oss-20b-GGUF', quant: 'mxfp4', approxMB: 12100,
    desc: 'Paling besar di daftar. Untuk PC dengan RAM 16 GB ke atas.' },
];

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonFile(file, data) {
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
const loadCustom = () => readJsonFile(CUSTOM_FILE, []);
const catalog = () => [...BASE_CATALOG, ...loadCustom().map((c) => ({ ...c, custom: true }))];
const findModel = (id) => catalog().find((m) => m.id === id);
const modelPath = (id) => path.join(MODEL_DIR, `${id}.gguf`);
const partPath = (id) => `${modelPath(id)}.part`;
const fileSize = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };

// ─── HTTP client (ikut redirect, dukung Range) ─────────────────────────────
function request(url, headers = {}, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error('Terlalu banyak redirect'));
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'AlclosAI/1.0', ...headers } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve(request(new URL(res.headers.location, url).toString(), headers, hops + 1));
      }
      res.req = req;
      resolve(res);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Koneksi timeout')));
  });
}
async function fetchJson(url) {
  const res = await request(url);
  const chunks = [];
  for await (const c of res) chunks.push(c);
  const body = Buffer.concat(chunks).toString();
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode} dari Hugging Face`);
  return JSON.parse(body);
}

// ─── Resolve nama file GGUF di repo HF ──────────────────────────────────────
const resolved = {}; // id -> {path,size}
async function resolveFile(m) {
  if (resolved[m.id]) return resolved[m.id];
  let tree;
  try { tree = await fetchJson(`${HF}/api/models/${m.repo}/tree/main?recursive=true`); }
  catch (e) { throw new Error(`Gagal baca repo ${m.repo}: ${e.message}`); }
  const files = tree.filter((f) => f.type === 'file' && /\.gguf$/i.test(f.path) && !/mmproj/i.test(f.path) && !/-\d{5}-of-\d{5}/.test(f.path));
  const re = new RegExp(`(^|[-_.])${m.quant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([-_.]|$)`, 'i');
  const hit = files.filter((f) => re.test(path.basename(f.path).replace(/\.gguf$/i, '')))
    .sort((a, b) => a.path.length - b.path.length)[0];
  if (!hit) {
    const avail = files.map((f) => path.basename(f.path)).slice(0, 12).join(', ') || 'tidak ada file .gguf';
    throw new Error(`Kuantisasi ${m.quant} tidak ada di ${m.repo}. Tersedia: ${avail}`);
  }
  return (resolved[m.id] = { path: hit.path, size: (hit.lfs && hit.lfs.size) || hit.size });
}

// ─── Unduh model (resume + retry) ───────────────────────────────────────────
const dl = {}; // id -> {status, received, total, speed, error, autoload, res}

function freeDiskBytes() {
  try { const s = fs.statfsSync(fs.existsSync(MODEL_DIR) ? MODEL_DIR : ROOT); return Number(s.bavail) * Number(s.bsize); }
  catch { return null; }
}

async function downloadOnce(m, r, d) {
  const part = partPath(m.id);
  let have = fileSize(part);
  if (have > r.size) { fs.rmSync(part, { force: true }); have = 0; }
  if (have === r.size) return;
  const url = `${HF}/${m.repo}/resolve/main/${r.path.split('/').map(encodeURIComponent).join('/')}`;
  const res = await request(url, have ? { Range: `bytes=${have}-` } : {});
  d.res = res;
  if (res.statusCode === 416) { res.resume(); fs.rmSync(part, { force: true }); throw new Error('Mengulang dari awal'); }
  if (![200, 206].includes(res.statusCode)) { res.resume(); throw new Error(`HTTP ${res.statusCode}`); }
  const resumed = res.statusCode === 206;
  let got = resumed ? have : 0;
  const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
  res.on('data', (c) => { got += c.length; d.received = got; });
  await new Promise((resolve, reject) => {
    res.on('error', reject);
    res.on('aborted', () => reject(new Error('Koneksi terputus')));
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });
  if (d.status === 'canceled') return;
  if (fileSize(part) < r.size) throw new Error('Koneksi terputus');
}

async function startDownload(m, autoload) {
  const cur = dl[m.id];
  if (cur && (cur.status === 'resolving' || cur.status === 'downloading')) { cur.autoload = cur.autoload || autoload; return; }
  const d = (dl[m.id] = { status: 'resolving', received: fileSize(partPath(m.id)), total: 0, speed: 0, error: null, autoload });
  let last = d.received;
  const timer = setInterval(() => { d.speed = Math.max(0, d.received - last); last = d.received; }, 1000);
  try {
    const r = await resolveFile(m);
    d.total = r.size;
    const free = freeDiskBytes();
    if (free !== null && r.size - fileSize(partPath(m.id)) > free - 50 * MB) {
      throw new Error(`Penyimpanan tidak cukup (butuh ${(r.size / MB / 1024).toFixed(1)} GB, kosong ${(free / MB / 1024).toFixed(1)} GB)`);
    }
    fs.mkdirSync(MODEL_DIR, { recursive: true });
    d.status = 'downloading';
    for (let attempt = 0; ; attempt++) {
      try { await downloadOnce(m, r, d); break; }
      catch (e) {
        if (d.status === 'canceled') break;
        if (attempt >= 20) throw e;
        log(`Unduh ${m.id} putus (${e.message}), ulang 3 dtk...`);
        await sleep(3000);
        if (d.status === 'canceled') break;
      }
    }
    if (d.status === 'canceled') return;
    fs.renameSync(partPath(m.id), modelPath(m.id));
    d.status = 'done';
    log(`Model ${m.name} terpasang.`);
    if (d.autoload) loadModel(m.id).catch((e) => log('Gagal load:', e.message));
  } catch (e) {
    if (d.status !== 'canceled') { d.status = 'error'; d.error = e.message; log(`Gagal pasang ${m.id}: ${e.message}`); }
  } finally { clearInterval(timer); d.speed = 0; d.res = null; }
}

function cancelDownload(id) {
  const d = dl[id];
  if (!d || !['resolving', 'downloading'].includes(d.status)) return;
  d.status = 'canceled';
  if (d.res) { d.res.destroy(); if (d.res.req) d.res.req.destroy(); }
}

// ─── Mesin llama.cpp ────────────────────────────────────────────────────────
const binary = { status: has('llama-server') ? 'ok' : 'missing', log: [] };
const engine = { status: 'stopped', modelId: null, message: '', ctx: 0 };
let child = null;
let engineBusy = false;
const setEngine = (status, modelId, message = '') => Object.assign(engine, { status, modelId, message });

function pickCtx() {
  if (process.env.CTX) return String(process.env.CTX);
  const gb = os.totalmem() / 2 ** 30;
  return gb <= 5 ? '2048' : gb <= 10 ? '4096' : '8192';
}
function pickThreads() {
  if (process.env.THREADS) return String(process.env.THREADS);
  const n = os.cpus().length || 4;
  return String(IS_TERMUX ? Math.min(4, n) : Math.max(2, Math.floor(n * 0.75)));
}

async function ensureBinary() {
  if (has('llama-server')) { binary.status = 'ok'; return; }
  if (!has('pkg')) {
    binary.status = 'error';
    throw new Error('llama-server tidak ditemukan. Install llama.cpp dulu (Linux/Mac: brew install llama.cpp), lalu jalankan ulang.');
  }
  binary.status = 'installing';
  binary.log = [];
  const push = (b) => String(b).split(/\r?\n/).filter(Boolean).forEach((l) => { binary.log.push(l); if (binary.log.length > 8) binary.log.shift(); });
  const run = (args) => new Promise((resolve) => {
    const p = spawn('pkg', args, { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
    p.stdout.on('data', push); p.stderr.on('data', push);
    p.on('error', () => resolve(1));
    p.on('exit', (c) => resolve(c));
  });
  await run(['update', '-y']);
  await run(['install', '-y', 'llama-cpp']);
  if (!has('llama-server')) { binary.status = 'error'; throw new Error('Gagal memasang llama-cpp lewat pkg. Cek koneksi internet.'); }
  binary.status = 'ok';
}

function stopEngine() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    const c = child; child = null;
    c.once('exit', () => resolve());
    c.kill('SIGTERM');
    setTimeout(() => { try { c.kill('SIGKILL'); } catch {} resolve(); }, 3000);
  });
}

function friendlyEngineError(tail, code, signal) {
  const t = tail.join('\n');
  if (/unknown model architecture/i.test(t)) return 'Versi llama.cpp kamu belum mendukung model ini. Coba model lain, atau update: pkg upgrade llama-cpp.';
  if (/out of memory|failed to allocate|bad_alloc|cannot allocate/i.test(t) || signal === 'SIGKILL') return 'RAM tidak cukup untuk model ini (proses dimatikan sistem). Pilih model yang lebih kecil.';
  if (/address already in use/i.test(t)) return `Port ${LLAMA_PORT} sedang dipakai. Jalankan ulang dengan LLAMA_PORT=8082 npm start.`;
  return `Mesin berhenti (kode ${code ?? signal}). ${tail.slice(-2).join(' ')}`.trim();
}

function healthy(port) {
  return new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    r.on('error', () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
  });
}

async function loadModel(id) {
  const m = findModel(id);
  if (!m) throw new Error('Model tidak dikenal');
  if (!fileSize(modelPath(id))) throw new Error('Model belum terpasang');
  if (engineBusy) throw new Error('Mesin sedang sibuk, tunggu sebentar');
  engineBusy = true;
  try {
    setEngine('preparing', id, 'Menyiapkan mesin…');
    await stopEngine();
    await ensureBinary();
    const ctx = pickCtx();
    setEngine('loading', id, 'Memuat model ke memori…');
    engine.ctx = Number(ctx);
    const tail = [];
    const c = spawn('llama-server',
      ['-m', modelPath(id), '-c', ctx, '-t', pickThreads(), '--host', '127.0.0.1', '--port', String(LLAMA_PORT), ...EXTRA_ARGS],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    child = c;
    let exited = null;
    const grab = (b) => String(b).split(/\r?\n/).filter(Boolean).forEach((l) => { tail.push(l); if (tail.length > 30) tail.shift(); });
    c.stdout.on('data', grab); c.stderr.on('data', grab);
    c.on('error', (e) => { exited = { code: -1, signal: null }; tail.push(e.message); });
    c.on('exit', (code, signal) => {
      exited = { code, signal };
      if (child === c) {
        child = null;
        if (engine.status === 'loading' || engine.status === 'preparing') setEngine('error', id, friendlyEngineError(tail, code, signal));
        else if (engine.status === 'ready') setEngine('stopped', null, 'Mesin berhenti tiba-tiba (kemungkinan RAM habis).');
      }
    });
    const deadline = Date.now() + 10 * 60 * 1000;
    while (!exited && Date.now() < deadline) {
      if (await healthy(LLAMA_PORT)) {
        setEngine('ready', id, '');
        writeJsonFile(STATE_FILE, { last: id });
        log(`Model aktif: ${m.name}`);
        return;
      }
      await sleep(700);
    }
    if (!exited) { await stopEngine(); setEngine('error', id, 'Memuat model terlalu lama. Coba model yang lebih kecil.'); }
  } catch (e) {
    setEngine('error', id, e.message);
    throw e;
  } finally { engineBusy = false; }
}

async function unloadEngine() {
  await stopEngine();
  setEngine('stopped', null, '');
}

// ─── State untuk UI ─────────────────────────────────────────────────────────
function fitOf(sizeBytes) {
  const total = os.totalmem();
  const need = sizeBytes * 1.15 + 500 * MB;
  return need <= total * 0.6 ? 'ok' : need <= total * 0.9 ? 'tight' : 'no';
}
function publicState() {
  const models = catalog().map((m) => {
    const installedSize = fileSize(modelPath(m.id));
    const size = installedSize || (resolved[m.id] && resolved[m.id].size) || m.approxMB * MB;
    const d = dl[m.id];
    return {
      id: m.id, name: m.name, repo: m.repo, quant: m.quant, desc: m.desc, custom: !!m.custom,
      size, installed: installedSize > 0, fit: fitOf(size),
      download: d && d.status !== 'done' ? { status: d.status, received: d.received, total: d.total, speed: d.speed, error: d.error } : null,
    };
  }).sort((a, b) => a.size - b.size);
  const rec = [...models].reverse().find((m) => !m.custom && m.fit === 'ok');
  const free = freeDiskBytes();
  return {
    device: { ramMB: Math.round(os.totalmem() / MB), freeDiskMB: free === null ? null : Math.round(free / MB), ctx: Number(pickCtx()), termux: IS_TERMUX },
    binary: { status: binary.status, log: binary.log },
    engine: { status: engine.status, modelId: engine.modelId, message: engine.message, ctx: engine.ctx },
    recommended: rec ? rec.id : null,
    models,
  };
}

// ─── HTTP server ────────────────────────────────────────────────────────────
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 2e6) { reject(new Error('Body terlalu besar')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new Error('JSON tidak valid')); } });
    req.on('error', reject);
  });
}
function allowed(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return false;
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.headers.host) return false; } catch { return false; }
  }
  return true;
}

function proxyChat(req, res) {
  if (engine.status !== 'ready') return json(res, 503, { error: { message: 'Belum ada model yang aktif. Pilih model dulu.' } });
  const up = http.request({ host: '127.0.0.1', port: LLAMA_PORT, path: '/v1/chat/completions', method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(req.headers['content-length'] ? { 'Content-Length': req.headers['content-length'] } : {}) } },
  (ur) => {
    const h = { ...ur.headers }; delete h.connection; delete h['transfer-encoding'];
    res.writeHead(ur.statusCode, { ...h, 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    ur.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) json(res, 502, { error: { message: 'Mesin tidak merespons.' } }); else res.end(); });
  res.on('close', () => up.destroy()); // klien stop → hentikan generate
  req.pipe(up);
}

const server = http.createServer(async (req, res) => {
  if (!allowed(req)) return json(res, 403, { error: 'forbidden' });
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(INDEX_HTML));
    }
    if (req.method === 'GET' && p === '/api/state') return json(res, 200, publicState());
    if (req.method === 'GET') return json(res, 404, { error: 'tidak ditemukan' });
    if (!/application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Content-Type harus application/json' });

    if (req.method === 'POST' && p === '/v1/chat/completions') return proxyChat(req, res);

    let m;
    if (req.method === 'POST' && (m = p.match(/^\/api\/models\/([\w.-]+)\/(download|cancel|load)$/))) {
      const model = findModel(m[1]);
      if (!model) return json(res, 404, { error: 'Model tidak dikenal' });
      if (m[2] === 'download') {
        const body = await readJson(req);
        if (fileSize(modelPath(model.id))) { if (body.autoload) loadModel(model.id).catch(() => {}); return json(res, 202, { ok: true }); }
        startDownload(model, body.autoload !== false);
        return json(res, 202, { ok: true });
      }
      if (m[2] === 'cancel') { cancelDownload(model.id); return json(res, 200, { ok: true }); }
      if (engineBusy) return json(res, 409, { error: 'Mesin sedang sibuk, tunggu sebentar' });
      loadModel(model.id).catch((e) => log('Gagal load:', e.message));
      return json(res, 202, { ok: true });
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/models\/([\w.-]+)$/))) {
      const model = findModel(m[1]);
      if (!model) return json(res, 404, { error: 'Model tidak dikenal' });
      cancelDownload(model.id);
      if (engine.modelId === model.id) await unloadEngine();
      fs.rmSync(modelPath(model.id), { force: true });
      fs.rmSync(partPath(model.id), { force: true });
      delete dl[model.id];
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/engine/stop') { await unloadEngine(); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/custom') {
      const body = await readJson(req);
      const repo = String(body.repo || '').trim().replace(/^https?:\/\/huggingface\.co\//, '').replace(/\/$/, '');
      const quant = String(body.quant || 'Q4_K_M').trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return json(res, 400, { error: 'Format repo harus user/nama-repo' });
      if (!/^[\w.-]+$/.test(quant)) return json(res, 400, { error: 'Format kuantisasi tidak valid (contoh: Q4_K_M)' });
      const id = 'c-' + `${repo}-${quant}`.toLowerCase().replace(/[^\w.-]+/g, '-');
      if (findModel(id)) return json(res, 409, { error: 'Model itu sudah ada di daftar' });
      const entry = { id, name: repo.split('/')[1].replace(/-?GGUF$/i, '') || repo, repo, quant, approxMB: 0, desc: `Model kustom dari ${repo} (${quant}).` };
      const r = await resolveFile(entry).catch((e) => { throw Object.assign(e, { status: 400 }); });
      entry.approxMB = Math.round(r.size / MB);
      writeJsonFile(CUSTOM_FILE, [...loadCustom(), entry]);
      return json(res, 200, { ok: true, id });
    }
    if (req.method === 'DELETE' && (m = p.match(/^\/api\/custom\/([\w.-]+)$/))) {
      const id = m[1];
      cancelDownload(id);
      if (engine.modelId === id) await unloadEngine();
      fs.rmSync(modelPath(id), { force: true });
      fs.rmSync(partPath(id), { force: true });
      writeJsonFile(CUSTOM_FILE, loadCustom().filter((c) => c.id !== id));
      delete dl[id];
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: 'tidak ditemukan' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.message });
  }
});

function openBrowser(url) {
  if (process.env.NO_OPEN) return;
  const tries = [['termux-open-url', [url]], ['am', ['start', '-a', 'android.intent.action.VIEW', '-d', url]], ['xdg-open', [url]], ['open', [url]]];
  for (const [cmd, args] of tries) if (has(cmd)) { spawnSync(cmd, args, { stdio: 'ignore' }); return; }
  log(`Buka manual di browser: ${url}`);
}

function listen(port, tries = 0) {
  server.once('error', async (e) => {
    if (e.code !== 'EADDRINUSE' || tries > 10) { log('Gagal start server:', e.message); process.exit(1); }
    // sudah jalan? cukup buka browser
    const ours = await new Promise((r) => {
      http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 1500 }, (res) => {
        let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => r(/"recommended"/.test(b)));
      }).on('error', () => r(false));
    });
    if (ours) { log(`Sudah jalan di http://127.0.0.1:${port}`); openBrowser(`http://127.0.0.1:${port}`); process.exit(0); }
    listen(port + 1, tries + 1);
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}`;
    log(`Siap: ${url}  (Ctrl+C untuk berhenti)`);
    if (has('termux-wake-lock')) spawnSync('termux-wake-lock', [], { stdio: 'ignore' });
    openBrowser(url);
    // muat model terakhir yang dipakai (kalau masih ada)
    const last = readJsonFile(STATE_FILE, {}).last;
    if (last && findModel(last) && fileSize(modelPath(last)) && has('llama-server')) loadModel(last).catch(() => {});
  });
}

const shutdown = () => {
  if (child) { try { child.kill('SIGTERM'); } catch {} }
  if (has('termux-wake-unlock')) spawnSync('termux-wake-unlock', [], { stdio: 'ignore' });
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log('Error:', e && e.message ? e.message : e));

listen(PORT);
