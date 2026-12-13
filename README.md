# Alclos AI

Chat AI lokal (Termux/PC) dengan web UI. `npm start` langsung buka web; model dipilih dan diunduh dari UI, mulai dari yang paling kecil (~100 MB) sampai yang paling besar.

## Jalanin

```bash
pkg install -y git nodejs
git clone https://github.com/Metasantridev/Alclos-AI.git
cd Alclos-AI
npm start
```

Browser terbuka otomatis ke `http://127.0.0.1:3000`. Di sana pilih model, tekan **Pasang & jalankan**. Mesin llama.cpp dipasang otomatis saat pertama kali dipakai. Model yang sudah terpasang dan terakhir dipakai dimuat otomatis di start berikutnya.

## Opsi (env var)

```bash
PORT=4000 npm start       # port web UI
CTX=1024 npm start        # context lebih kecil kalau RAM mepet
THREADS=4 npm start       # jumlah thread
EXTRA_ARGS="--reasoning off" npm start   # argumen tambahan llama-server
```

## Catatan

- Model disimpan di `models/` (tidak masuk git).
- Bisa tambah model lain dari Hugging Face lewat form "Tambah model dari Hugging Face" di UI.
- Kalau error "unknown model architecture": versi llama.cpp belum mendukung model itu, coba `pkg upgrade llama-cpp` atau pilih model lain.
- Jangan swipe-close Termux saat dipakai, server ikut mati.
