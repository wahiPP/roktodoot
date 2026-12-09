#!/usr/bin/env bash

for PORT in 8000 3000; do
  PIDS=$(lsof -ti :"$PORT" 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    echo "Stopping server on port $PORT (PID: $PIDS)..."
    kill $PIDS 2>/dev/null || true
  else
    echo "No server running on port $PORT."
  fi
done

echo "Done."

