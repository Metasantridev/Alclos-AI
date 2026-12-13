# Alclos AI

AI chat lokal di HP (Termux) — model Qwen3.5 2B Q4_K_M, web UI bawaan llama.cpp. Offline setelah download pertama.

## Pasang & jalanin (Termux)

```bash
pkg install -y git nodejs
git clone https://github.com/Metasantridev/Alclos-AI.git
cd Alclos-AI
npm start
```

Pertama kali: otomatis install llama.cpp dan download model (~1.3 GB, bisa lanjut kalau putus). Setelah server siap, browser kebuka sendiri ke `http://127.0.0.1:8080`.

Berikutnya cukup `npm start` (atau `./start.sh`). Stop dengan `Ctrl+C`.

## Sekali tap dari homescreen

Install **Termux:Widget**, lalu:

```bash
mkdir -p ~/.shortcuts && cp .shortcuts/Alclos-AI.sh ~/.shortcuts/
```

Tambah widget Termux:Widget di homescreen, tombol "Alclos-AI" muncul.

## Opsi (env var)

```bash
CTX=1024 ./start.sh                 # context lebih kecil kalau RAM mepet
PORT=9000 ./start.sh                # ganti port
EXTRA_ARGS="--reasoning off" ./start.sh   # matikan mode thinking (kalau versi llama.cpp mendukung)
```

## Catatan

- Model tidak disimpan di git (`models/` di-ignore); di-download saat start pertama.
- Kalau `llama-server` error "unknown model architecture", paket llama-cpp di Termux belum support Qwen3.5 — build llama.cpp dari source.
- Jangan swipe-close Termux saat dipakai, server ikut mati.
