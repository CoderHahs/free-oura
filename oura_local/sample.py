"""Synthetic CSVs shaped like Oura's per-day export, for tests and demos only."""
import csv
import json
import math
import random
from datetime import date, datetime, timedelta
from pathlib import Path


def write_sample(dest: Path, days: int = 120, end: date = None, delimiter: str = ";") -> None:
    rnd = random.Random(7)
    end = end or date.today()
    dest.mkdir(parents=True, exist_ok=True)
    readiness, dsleep, activity, sleep = [], [], [], []
    for i in range(days):
        d = end - timedelta(days=days - 1 - i)
        wave = math.sin(i / 6)
        rs = int(76 + 9 * wave + rnd.uniform(-6, 6))
        ss = int(78 + 7 * math.sin(i / 5 + 1) + rnd.uniform(-6, 6))
        acs = int(80 + 8 * math.cos(i / 7) + rnd.uniform(-8, 6))
        temp = round(0.25 * math.sin(i / 9) + rnd.uniform(-0.2, 0.2), 2)
        readiness.append({
            "id": f"r{i}", "day": d.isoformat(), "score": rs,
            "temperature_deviation": temp, "temperature_trend_deviation": round(temp * 0.6, 2),
            "contributors": json.dumps({"hrv_balance": rs + 3, "resting_heart_rate": rs - 2,
                                        "sleep_balance": ss, "recovery_index": rs + 5}),
            "timestamp": f"{d.isoformat()}T00:00:00-05:00",
        })
        dsleep.append({"id": f"s{i}", "day": d.isoformat(), "score": ss,
                       "contributors": json.dumps({"deep_sleep": ss - 4, "rem_sleep": ss + 2,
                                                   "efficiency": ss + 6, "timing": ss - 1})})
        activity.append({"id": f"a{i}", "day": d.isoformat(), "score": acs,
                         "steps": int(8500 + 3200 * math.sin(i / 4) + rnd.uniform(-1500, 2500)),
                         "active_calories": int(420 + rnd.uniform(-120, 240)),
                         "total_calories": int(2350 + rnd.uniform(-200, 400))})
        total = int(7.1 * 3600 + rnd.uniform(-2400, 2400))
        deep, rem = int(total * rnd.uniform(.15, .22)), int(total * rnd.uniform(.18, .25))
        start = datetime.combine(d - timedelta(days=1), datetime.min.time()) + timedelta(
            hours=23, minutes=rnd.randint(-40, 50))
        awake = int(rnd.uniform(1800, 3600))
        stop = start + timedelta(seconds=total + awake)
        slots = (total + awake) // 300
        phases = "".join(rnd.choices("1234", weights=[4, 9, 18, 7], k=slots))
        sleep.append({
            "id": f"p{i}", "day": d.isoformat(), "type": "long_sleep",
            "bedtime_start": start.isoformat() + "-05:00", "bedtime_end": stop.isoformat() + "-05:00",
            "total_sleep_duration": total, "deep_sleep_duration": deep, "rem_sleep_duration": rem,
            "light_sleep_duration": total - deep - rem, "awake_time": awake,
            "efficiency": int(total / (total + awake) * 100), "latency": rnd.randint(300, 1200),
            "lowest_heart_rate": round(52 - 3 * wave + rnd.uniform(-2, 2)),
            "average_heart_rate": round(58 - 3 * wave + rnd.uniform(-2, 2), 1),
            "average_hrv": round(48 + 8 * wave + rnd.uniform(-5, 5)),
            "sleep_phase_5_min": phases,
        })
    for name, rows in (("dailyreadiness.csv", readiness), ("dailysleep.csv", dsleep),
                       ("dailyactivity.csv", activity), ("sleepmodel.csv", sleep)):
        with open(dest / name, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), delimiter=delimiter)
            w.writeheader()
            w.writerows(rows)
