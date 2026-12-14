"""Generate SIMULATED ACL discharge summaries for the onboarding demo. Fictional patients, no real data.
Run: python samples/make_discharge_pdfs.py
"""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

PATIENTS = [
    ("Simulated_ACL_Week4_Discharge.pdf", "Alex Tan (Simulated)", 4, "Hamstring Autograft", "Left",
     ["No deep squats beyond 45 deg for Weeks 3-4", "No pivoting or running", "Ice 15 min after exercise"]),
    ("Simulated_ACL_Week1_Discharge.pdf", "Mei Lin (Simulated)", 1, "Patellar Tendon Autograft", "Right",
     ["Brace locked in extension when walking", "Crutches, partial weight bearing", "Report calf pain or fever"]),
]

out = Path(__file__).parent
for fname, name, week, graft, side, precautions in PATIENTS:
    c = canvas.Canvas(str(out / fname), pagesize=A4)
    y = 800
    for line in ["SIMULATED DISCHARGE SUMMARY - DEMO ONLY, NOT A MEDICAL RECORD", "",
                 f"Patient Name: {name}", "Procedure: ACL reconstruction", f"Graft Type: {graft}",
                 f"Surgical Side: {side}", f"Post-op Week: {week}", "", "Precautions:"] + \
                [f"- {p}" for p in precautions] + ["", "Follow-up: physiotherapy review in 2 weeks."]:
        c.drawString(60, y, line)
        y -= 20
    c.save()
    print("wrote", fname)
