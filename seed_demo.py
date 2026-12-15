"""Seed a believable 10-day demo story (SIMULATED patients) through the real agent + guardrails.
  alex (id mock_user_01) : week 4, steady progress, on time            -> healthy streak, rising ROM
  mei  : week 1, pain climbs to 7 on the last day    -> guardrail pause, flagged for the clinician
  sam  : week 6, skips with excuses                  -> low adherence, flagged
Run: python seed_demo.py   (writes kinepilot.db, or KINEPILOT_DB; existing rows for these 3 ids are replaced)
"""
import datetime as dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402

ALEX = "mock_user_01"  # the web app's default patient, so the dashboard opens on this story
IDS = (ALEX, "mei", "sam")
real_time = server.time.time


def at(day_offset: int, hh: int, mm: int) -> float:
    d = dt.datetime.combine(dt.date.today() - dt.timedelta(days=day_offset), dt.time(hh, mm))
    return d.timestamp()


def session(pid, when, **kw):
    server.time.time = lambda: when  # stamp rows with the simulated time
    try:
        r = server.Report(patient_id=pid, **kw)
        return server.analyze(r)
    finally:
        server.time.time = real_time


def main():
    # deterministic story: the rule agent seeds it. The key is hidden only while seeding, then restored,
    # so importing this module never silently turns a live LLM run into the rule fallback.
    key = os.environ.pop("GEMINI_API_KEY", None)
    try:
        _seed()
    finally:
        if key is not None:
            os.environ["GEMINI_API_KEY"] = key


def _seed():
    with server.db() as c:
        for t in ("sessions", "decisions", "profiles", "schedules", "excuses", "reminders"):
            c.executemany(f"delete from {t} where patient_id=?", [(i,) for i in IDS])

    week_of = {ALEX: 4, "mei": 1, "sam": 6}
    names = {ALEX: "Alex Tan (Simulated)", "mei": "Mei Lin (Simulated)", "sam": "Sam Lee (Simulated)"}
    for pid, wk in week_of.items():
        prof = server.parse_discharge(f"Patient Name: {names[pid]}\nPost-op Week: {wk}\nSurgical Side: Left\n"
                                      "Graft Type: Hamstring Autograft", pid, None, "seed")
        server.save_profile(prof)
    # Alex is the on-time patient: after 18:00 a 19:00 slot would already read "overdue" during an evening rehearsal,
    # so the slot moves to 23:59 and the story (not trained yet today, nothing late) holds at any hour.
    alex_slot = "19:00" if dt.datetime.now().hour < 18 else "23:59"
    server.save_schedule(server.Schedule(patient_id=ALEX, slot=alex_slot, anchor="after dinner"))
    server.save_schedule(server.Schedule(patient_id="mei", slot="09:00", anchor="after breakfast"))
    server.save_schedule(server.Schedule(patient_id="sam", slot="20:30", anchor="after work"))

    # alex: 10 days, every day near 19:00, flexion creeping up under the week-4 cap (45)
    for i, d in enumerate(range(10, 0, -1)):
        session(ALEX, at(d, 19, 10), exercise="mini_squat" if i % 3 else "slr", week=4, target_reps=10,
                completed_reps=10, max_flexion_deg=min(44, 34 + i), cap_flexion_deg=45, over_limit_events=0,
                knee_valgus_events=1 if i == 2 else 0, avg_hold_sec=2.0, pain_score=2 if i < 4 else 1)

    # mei: week 1 (cap 30), pain trending up, last session pain 7 -> pause
    for d, pain, over in ((5, 2, 0), (4, 3, 0), (3, 4, 1), (2, 5, 2), (1, 7, 3)):
        session("mei", at(d, 9, 15), exercise="slr", week=1, target_reps=8, completed_reps=6, max_flexion_deg=29,
                cap_flexion_deg=30, over_limit_events=over, knee_valgus_events=0, avg_hold_sec=1.5, pain_score=pain)

    # sam: trains 3 of 10 days, late, with excuses on the others
    for d in (9, 6, 2):
        session("sam", at(d, 22, 40), exercise="mini_squat", week=6, target_reps=10, completed_reps=7,
                max_flexion_deg=52, cap_flexion_deg=60, over_limit_events=0, knee_valgus_events=3,
                avg_hold_sec=1.0, pain_score=1)
    for d, kind in ((8, "no_time"), (7, "tired"), (5, "no_time"), (4, "forgot"), (3, "no_time"), (1, "tired")):
        when = at(d, 21, 0)  # compute first: date.today() itself calls time.time
        server.time.time = lambda when=when: when
        try:
            server.handle_excuse("sam", kind)
        finally:
            server.time.time = real_time

    for pid in IDS:
        print(pid, server.today_status(pid)["status"], f"adherence {server.adherence(pid)['adherence_pct']}%")
    print("flagged:", [p["patient_id"] for p in server.at_risk()])


if __name__ == "__main__":
    main()
