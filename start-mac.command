#!/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

# Find Node.js (Homebrew Apple Silicon, Intel, or system PATH)
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/versions/node/$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"
NODE_BIN="$(command -v node)"

if [ -z "$NODE_BIN" ]; then
  echo "=========================================="
  echo "  Node.js не найден на этом Mac."
  echo "  Скачайте и установите Node.js (версия 22.5+ или 24 LTS):"
  echo "  https://nodejs.org"
  echo "=========================================="
  open "https://nodejs.org"
  read -p "Нажмите Enter, чтобы закрыть..."
  exit 1
fi

mkdir -p "$DIR/data"

# Start server in background if not already running
if ! curl -sf http://127.0.0.1:47321/api/status >/dev/null 2>&1; then
  nohup "$NODE_BIN" "$DIR/src/server.js" > "$DIR/data/tracker.log" 2>&1 &
  for i in $(seq 1 25); do
    sleep 0.3
    if curl -sf http://127.0.0.1:47321/api/status >/dev/null 2>&1; then
      break
    fi
  done
fi

# Open as standalone app window in Chrome if installed, otherwise default browser
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="http://127.0.0.1:47321"
else
  open "http://127.0.0.1:47321"
fi
