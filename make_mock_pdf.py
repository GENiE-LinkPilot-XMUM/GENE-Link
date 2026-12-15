"""Generate a one-page, text-only PDF for demo/testing.

Why: the competition submission needs *synthetic* discharge summaries (no real PII/PNC), and the
onboarding endpoint must be testable without committing binary fixtures.

Usage:
    python make_mock_pdf.py                    # writes data/Simulated_ACL_Week4_Left.pdf
    python make_mock_pdf.py --week 7 --side R  # different phase / side
"""
import argparse
import pathlib

TEMPLATE = """PATIENT DISCHARGE SUMMARY (SIMULATED - NO REAL PATIENT DATA)
Orthopaedic Sports Clinic - ACL Reconstruction

Patient Name: {name}
Date of surgery: 2026-11-{day:02d}
Procedure: Left/Right ACL reconstruction, {graft} autograft
Post-operative week: {week}

REHABILITATION CONSTRAINTS
- Knee flexion limited to {flex} deg during this phase
- Full weight bearing with crutches as tolerated
- Avoid deep squatting, pivoting and open-chain high-load knee extension
- Stop progression if VAS pain >= 6/10 or acute effusion occurs

HOME PROGRAM
- Straight leg raise, 2 sets of 10, daily
- Mini squat to the flexion cap, 2 sets of 10, 5x per week
- Seated knee flexion, 2 sets of 10, daily
"""


def esc(s: str) -> str:
    return s.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")


def build_pdf(lines: list[str]) -> bytes:
    body = ["BT", "/F1 11 Tf", "14 TL", "56 752 Td"]
    for ln in lines:
        body.append(f"({esc(ln)}) Tj T*")
    body.append("ET")
    stream = "\n".join(body).encode("latin-1")

    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]"
        b"/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
        b"<</Length " + str(len(stream)).encode() + b">>\nstream\n" + stream + b"\nendstream",
    ]

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode()
    out += (f"trailer\n<</Size {len(objects) + 1}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n").encode()
    return bytes(out)


def make(week: int = 4, side: str = "L", flex: int = 60, name: str = "Alex Tan",
         graft: str = "hamstring") -> bytes:
    text = TEMPLATE.format(name=name, day=3 + week, graft=graft, week=week, flex=flex)
    lines = text.replace("Left/Right", "Left" if side == "L" else "Right").splitlines()
    return build_pdf(lines)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--week", type=int, default=4)
    ap.add_argument("--side", default="L", choices=["L", "R"])
    ap.add_argument("--flex", type=int, default=60)
    ap.add_argument("--name", default="Alex Tan")
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    out = pathlib.Path(a.out or f"data/Simulated_ACL_Week{a.week}_{'Left' if a.side == 'L' else 'Right'}.pdf")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(make(a.week, a.side, a.flex, a.name))
    print(f"wrote {out} ({out.stat().st_size} bytes)")
