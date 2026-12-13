# Alclos AI

AI chat lokal di HP (Termux) — Qwen3.5 2B Q4_K_M + web UI bawaan llama.cpp. Offline setelah download pertama.

## Jalanin

```bash
pkg install -y git nodejs
git clone https://github.com/Metasantridev/Alclos-AI.git
cd Alclos-AI
npm start
```

`npm start` ngurus semuanya: install llama.cpp, download model (~1.3 GB, lanjut otomatis kalau putus), start server, lalu buka web UI di `http://127.0.0.1:8080`. Berikutnya cukup `npm start`. Stop dengan `Ctrl+C`.

## Opsi (env var)

```bash
CTX=1024 npm start                          # context lebih kecil kalau RAM mepet
PORT=9000 npm start                         # ganti port
EXTRA_ARGS="--reasoning off" npm start      # matikan mode thinking (kalau versi llama.cpp mendukung)
MODEL_URL=<link .gguf> npm start            # ganti model
```

## Catatan

- Model tidak disimpan di git; di-download ke `models/` saat start pertama.
- Kalau `llama-server` error "unknown model architecture", paket llama-cpp di Termux belum support Qwen3.5 — build llama.cpp dari source.
- Jangan swipe-close Termux saat dipakai, server ikut mati.
