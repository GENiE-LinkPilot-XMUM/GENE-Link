# KinePilot (geneLin)

AI agent for ACL rehabilitation adherence coaching. Runs a pose model in the browser, and an LLM planning agent behind deterministic safety guardrails.

> **Not medical advice.** Demo only, simulated records / volunteers only. Not a medical device.

## Author

- **Yeo Jin Hong** — first author, design and implementation
- Contributors: _to be added_

## How it works

- `server.py` — FastAPI backend, also serves `web/`. Phase limit table (`PHASES`), exercise whitelist, planning agent (Gemini tool-calling, rule-based fallback). Code clamps all numeric output; the LLM only writes `coaching_feedback`.
- `web/` — static ES modules. MediaPipe Pose Landmarker runs locally (wasm + model in `web/vendor/`), works offline, no video leaves the browser.
- `train.py`, `tests.py` — training script and guardrail tests.

## Run

```
pip install fastapi uvicorn
python server.py   # http://localhost:8000
python tests.py
```

Optional: set `GEMINI_API_KEY` as an environment variable. Without it the agent falls back to rule-based text.

## License

MIT
