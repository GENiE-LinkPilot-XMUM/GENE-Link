"""Train the rep-quality classifier from data/samples.jsonl (recorded in the web page, keypoints only).
Run: py -3.13 train.py      Needs: pip install scikit-learn numpy
Honest evaluation = leave-one-subject-out: train on everyone except one person, test on that person.
"""
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import confusion_matrix
from sklearn.model_selection import LeaveOneGroupOut, cross_val_predict

DATA = Path(__file__).parent / "data" / "samples.jsonl"
FEATURES = ["max_flex", "duration_s", "down_frac", "peak_speed", "max_valgus", "mean_valgus", "jitter"]


def features(frames: list[list[float]]) -> list[float]:
    """One rep (list of [t_ms, flex, valgus_ratio, ...]) -> 7 numbers a human can explain."""
    a = np.array(frames)
    t, flex, vr = a[:, 0] / 1000, a[:, 1], a[:, 2]
    peak = int(flex.argmax())
    dt = np.maximum(np.diff(t), 1e-3)
    speed = np.abs(np.diff(flex)) / dt  # deg/s
    bent = flex > 15  # only count valgus while the knee is actually bent
    return [
        flex.max(),                                   # too_shallow: small
        t[-1] - t[0],                                 # too_fast: short
        (t[peak] - t[0]) / max(t[-1] - t[0], 1e-3),   # share of time spent going down
        speed.max(),                                  # too_fast: large
        vr.max(),                                     # valgus: large
        vr[bent].mean() if bent.any() else 0.0,
        np.diff(flex, 2).std() if len(flex) > 3 else 0.0,  # shakiness
    ]


def load():
    X, y, who = [], [], []
    for line in DATA.read_text(encoding="utf-8").splitlines():
        d = json.loads(line)
        X.append(features(d["frames"])); y.append(d["label"]); who.append(d["subject"])
    return np.array(X), np.array(y), np.array(who)


def main():
    if not DATA.exists():
        sys.exit(f"no data yet: {DATA}")
    X, y, who = load()
    labels = sorted(set(y))
    print(f"{len(y)} reps, {len(set(who))} subjects, classes: " + ", ".join(f"{l}={(y == l).sum()}" for l in labels))
    if len(set(who)) < 2:
        sys.exit("need >=2 subjects for leave-one-subject-out")
    model = RandomForestClassifier(n_estimators=200, random_state=0, class_weight="balanced")
    pred = cross_val_predict(model, X, y, groups=who, cv=LeaveOneGroupOut())
    print(f"leave-one-subject-out accuracy: {(pred == y).mean():.2%} (chance ~{1 / len(labels):.0%})")
    print("rows = truth, cols = predicted, order:", labels)
    print(confusion_matrix(y, pred, labels=labels))
    model.fit(X, y)
    for name, imp in sorted(zip(FEATURES, model.feature_importances_), key=lambda p: -p[1]):
        print(f"  {name:12s} {imp:.2f}")


if __name__ == "__main__":
    main()
