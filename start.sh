#!/data/data/com.termux/files/usr/bin/bash
# Alclos AI — jalanin model lokal + buka web UI otomatis (Termux)
# Pakai:  ./start.sh
set -u
cd "$(dirname "$0")"

MODEL_FILE="models/Qwen3.5-2B-Q4_K_M.gguf"
MODEL_URL="https://huggingface.co/Repasar-Labs/qwen3.5-2b-gguf/resolve/main/Qwen3.5-2B-Q4_K_M.gguf"
PORT="${PORT:-8080}"
CTX="${CTX:-2048}"
THREADS="${THREADS:-$(nproc 2>/dev/null || echo 4)}"
URL="http://127.0.0.1:${PORT}"

# 1) Dependensi (otomatis, cuma sekali)
need=""
for c in llama-server wget curl; do command -v "$c" >/dev/null 2>&1 || need="$need $c"; done
if [ -n "$need" ]; then
  echo "[*] Install paket yang kurang..."
  pkg update -y && pkg install -y llama-cpp wget curl || { echo "[!] Gagal install paket"; exit 1; }
fi
command -v termux-open-url >/dev/null 2>&1 || pkg install -y termux-api >/dev/null 2>&1

# 2) Download model (sekali, bisa dilanjut kalau putus)
mkdir -p models
if [ ! -s "$MODEL_FILE" ]; then
  echo "[*] Download model (~1.3 GB), sabar..."
  until wget -c -O "$MODEL_FILE.part" "$MODEL_URL"; do
    echo "[!] Putus, coba lagi 3 detik..."; sleep 3
  done
  mv "$MODEL_FILE.part" "$MODEL_FILE"
fi

# 3) Jangan dobel server
if curl -s "$URL/health" >/dev/null 2>&1; then
  echo "[*] Server sudah jalan, buka browser."
else
  command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock
  echo "[*] Start server..."
  # shellcheck disable=SC2086
  llama-server -m "$MODEL_FILE" -c "$CTX" -t "$THREADS" \
    --host 127.0.0.1 --port "$PORT" ${EXTRA_ARGS:-} &
  PID=$!
  trap 'kill $PID 2>/dev/null; command -v termux-wake-unlock >/dev/null 2>&1 && termux-wake-unlock' EXIT INT TERM

  echo "[*] Nunggu model siap..."
  until curl -s "$URL/health" | grep -q '"ok"'; do
    kill -0 $PID 2>/dev/null || { echo "[!] Server mati. Cek error di atas."; exit 1; }
    sleep 1
  done
fi

# 4) Buka web
echo "[✓] Siap: $URL"
if command -v termux-open-url >/dev/null 2>&1; then
  termux-open-url "$URL"
else
  am start -a android.intent.action.VIEW -d "$URL" >/dev/null 2>&1
fi

[ -n "${PID:-}" ] && wait $PID
