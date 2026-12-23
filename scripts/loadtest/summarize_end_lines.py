"""Reads the API's "Request end" lines (from the local stack's output or `fly logs`) and prints, per path, how many
requests ended, their median and p95 duration, and the median database round trips and database time per request.

    python scripts/loadtest/summarize_end_lines.py < stack.log
"""
import re
import statistics
import sys
from collections import defaultdict

END = re.compile(r"Request end .*?method=(?P<method>\S+) path=(?P<path>\S+) status=(?P<status>\d+) duration_ms=(?P<duration>\d+)"
                 r".*?db_calls=(?P<calls>\d+) db_ms=(?P<db>\d+)")
ID = re.compile(r"/[0-9a-f]{8}-[0-9a-f-]{27}|/\d+(?=/|$)")


def p95(values):
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * 0.95))]


def main() -> None:
    rows = defaultdict(list)
    for line in sys.stdin:
        match = END.search(line)
        if match:
            key = f"{match['method']} {ID.sub('/:id', match['path'])}"
            rows[key].append((int(match["status"]), int(match["duration"]), int(match["calls"]), int(match["db"])))
    print(f"{'path':32} {'n':>6} {'errors':>6} {'p50 ms':>8} {'p95 ms':>8} {'db calls':>8} {'db ms':>7}")
    for key, items in sorted(rows.items(), key=lambda kv: -len(kv[1])):
        durations = [d for _, d, _, _ in items]
        print(f"{key:32} {len(items):6} {sum(s >= 500 for s, *_ in items):6} {statistics.median(durations):8.0f} "
              f"{p95(durations):8.0f} {statistics.median(c for *_, c, _ in items):8.0f} "
              f"{statistics.median(d for *_, d in items):7.0f}")


if __name__ == "__main__":
    main()
