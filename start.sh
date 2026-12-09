#!/usr/bin/env bash
set -e

ROOT="$(cd "$(dirname "$0")" && pwd)"

# Free ports 8000 and 3000 if anything is already running on them
for PORT in 8000 3000; do
  PIDS=$(lsof -ti :"$PORT" 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    echo "Stopping existing process on port $PORT..."
    kill -9 $PIDS 2>/dev/null || true
  fi
done

cleanup() {
  echo ""
  echo "Stopping RoktoDoot servers..."
  [ -n "${BACK_PID:-}" ] && kill "$BACK_PID" 2>/dev/null || true
  [ -n "${FRONT_PID:-}" ] && kill "$FRONT_PID" 2>/dev/null || true
  exit 0
}
trap cleanup INT TERM

echo "Starting Backend (http://localhost:8000)..."
(cd "$ROOT/backend" && .venv/bin/uvicorn app.main:app --reload --port 8000) &
BACK_PID=$!

echo "Starting Frontend (http://localhost:3000)..."
(cd "$ROOT/frontend" && npm run dev) &
FRONT_PID=$!

echo ""
echo "RoktoDoot is starting!"
echo "  Frontend : http://localhost:3000"
echo "  Backend  : http://localhost:8000"
echo "  API Docs : http://localhost:8000/docs"
echo ""
echo "Press Ctrl+C to stop both servers."

wait

