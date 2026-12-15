#!/usr/bin/env sh
# KinePilot one-click start (macOS/Linux). Needs Python 3.10+ and Node.js 20+.
set -e
cd "$(dirname "$0")"
python3 -m pip install -q -r requirements.txt
python3 seed_demo.py
python3 server.py & API=$!
trap 'kill $API' EXIT
cd frontend && npm ci && npm run build && npm start
