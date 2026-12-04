"""Write the term's class meetings as compact JSON for the route checker (docs/planner.html).

Usage: python3 network/export_classes.py FA26 [out.json]

Reads data/<TERM>_meetings_filtered.csv (undergraduate, in person, main campus) and writes
{"term", "buildings": [name, ...], "meetings": [[codes, title, component, section, days,
start_min, end_min, building index, room], ...]}, where codes lists the course's own code
first, then its cross-listings, so a search for either finds it.
"""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def export(term, out):
    rows = list(csv.DictReader(open(ROOT / "data" / f"{term}_meetings_filtered.csv", newline="")))
    buildings = sorted({r["building"] for r in rows})
    index = {b: i for i, b in enumerate(buildings)}
    meetings = []
    for r in rows:
        own = f'{r["subject"]} {r["catalog_nbr"]}'
        cross = [c.strip() for c in r["cross_listed"].split(",") if c.strip() and c.strip() != own]
        room = r["room"].removeprefix(r["building"]).strip()
        meetings.append([[own, *cross], r["title"], r["component"], r["section"], r["days"],
                         int(r["start_min"]), int(r["end_min"]), index[r["building"]], room])
    meetings.sort(key=lambda m: (m[0][0], m[2], m[3]))
    Path(out).write_text(json.dumps({"term": term, "buildings": buildings, "meetings": meetings},
                                    separators=(",", ":"), ensure_ascii=False))
    print(f"wrote {len(meetings)} meetings in {len(buildings)} buildings to {out}")


if __name__ == "__main__":
    term = sys.argv[1].upper()
    export(term, sys.argv[2] if len(sys.argv) > 2 else ROOT / "docs" / "classes.json")
