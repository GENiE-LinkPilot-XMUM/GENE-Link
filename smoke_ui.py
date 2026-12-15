"""UI smoke test: open every page in real (headless) Chrome at two computer screen sizes, check the key content
rendered and no error screen, and save screenshots for a human look.
Catches: white screens, crashes, missing cards/buttons, broken API wiring. Does NOT judge layout beauty:
look at the PNGs in smoke_out/ before merging.

Needs: Google Chrome installed, `cd frontend && npm run build` done, ports 8000 and 3000 free.
Run: python smoke_ui.py      (starts and stops its own servers on a temp, seeded DB)
"""
import html
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).parent
OUT = ROOT / "smoke_out"
CHROME_PATHS = [r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "google-chrome", "chromium"]
SIZES = {"desktop": (1366, 900), "laptop": (1280, 720)}  # computer screens only (the demo target)
ERROR_MARKERS = ["Application error", "Unhandled Runtime Error", "Internal Server Error", "undefined°", "NaN"]

# (path, must contain, must NOT contain). Story comes from seed_demo.py.
PAGES = [
    ("/dashboard", ["Alex Tan", "Peak up", "never above the safe cap", "Daily Training Time", "Today"],
     ["Simulated Demo"]),  # "Simulated Demo" = the frontend fell back to mock data: backend wiring broken
    ("/train", ["post-op week 4", "bend your knee up to", "Start Session", "Camera is off", "Enable camera"], []),
    ("/clinician", ["Mei Lin", "Sam Lee", "training paused by guardrail", "excuses in 7 days", "Care agent",
                    "Red-team test", "Run now"],
     ["Alex Tan", "Backend offline"]),
    ("/onboarding", ["Upload", "We read your recovery week", "Start training"], []),
]


def find_chrome() -> str:
    for p in CHROME_PATHS:
        if Path(p).is_file() or shutil.which(p):
            return p if Path(p).is_file() else shutil.which(p)
    sys.exit("Chrome not found: install Google Chrome or add its path to CHROME_PATHS")


def port_free(port: int) -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def wait_http(url: str, secs: int = 60):
    end = time.time() + secs
    while time.time() < end:
        try:
            urllib.request.urlopen(url, timeout=3).read(1)
            return
        except Exception:
            time.sleep(0.5)
    raise RuntimeError(f"{url} did not come up in {secs}s")


def chrome(args: list[str], profile: str) -> str:
    base = [find_chrome(), "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
            f"--user-data-dir={profile}", "--virtual-time-budget=12000"]
    r = subprocess.run(base + args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    return r.stdout


def main() -> int:
    if not (ROOT / "frontend" / ".next" / "BUILD_ID").exists():
        sys.exit("run `cd frontend && npm run build` first")
    for port in (8000, 3000):
        if not port_free(port):
            sys.exit(f"port {port} is busy: stop your dev servers first")
    OUT.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="kp_smoke_"))
    env = {**os.environ, "KINEPILOT_DB": str(tmp / "smoke.db")}
    env.pop("GEMINI_API_KEY", None)
    env.pop("TELEGRAM_BOT_TOKEN", None)
    subprocess.run([sys.executable, str(ROOT / "seed_demo.py")], env=env, check=True, capture_output=True)
    npx = "npx.cmd" if os.name == "nt" else "npx"
    procs = [subprocess.Popen([sys.executable, str(ROOT / "server.py")], env=env, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL),
             subprocess.Popen([npx, "next", "start", "-p", "3000"], cwd=ROOT / "frontend", env=env,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)]
    fails, checks = [], 0
    try:
        wait_http("http://127.0.0.1:8000/api/exercises")
        wait_http("http://127.0.0.1:3000/dashboard")
        for size, (w, h) in SIZES.items():
            for path, must, must_not in PAGES:
                profile = str(tmp / f"profile_{size}_{path.strip('/')}")  # fresh browser state per page
                url = f"http://localhost:3000{path}"
                dom = chrome(["--dump-dom", f"--window-size={w},{h}", url], profile)
                # compare visible text: React splits text with <!-- --> markers, tags break phrases
                dom = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<!--.*?-->", "", dom, flags=re.S))))
                dom = re.sub(r" ([.,°])", r"\1", dom)
                for text in must:
                    checks += 1
                    if text not in dom:
                        fails.append(f"{size} {path}: missing '{text}'")
                for text in must_not + ERROR_MARKERS:
                    checks += 1
                    if text in dom:
                        fails.append(f"{size} {path}: should not show '{text}'")
                shot = OUT / f"{size}_{path.strip('/')}.png"
                chrome([f"--screenshot={shot}", f"--window-size={w},{h}", url], profile + "_shot")
                if not shot.exists() or shot.stat().st_size < 5000:
                    fails.append(f"{size} {path}: screenshot missing or blank")
    finally:
        for p in procs:
            if os.name == "nt":  # npx spawns node under cmd: kill the whole tree
                subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
            else:
                p.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"{checks} checks, screenshots in {OUT}")
    print("\n".join("FAIL " + f for f in fails) or "UI SMOKE OK")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
