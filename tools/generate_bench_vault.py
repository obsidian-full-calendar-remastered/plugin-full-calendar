"""
Generate a deterministic, isolated Obsidian benchmark vault for Full Calendar Remastered.

Every run produces identical event content, counts, categories, and durations using a
fixed PRNG seed. Only dates shift relative to today (or --anchor-date), so Stage 1's
critical window (+/- 3 months) always benchmarks the exact same workload.

Only `full-calendar-remastered` is enabled with two local providers (Full Note + Daily Note)
and zero remote calendars to eliminate network jitter and cross-plugin noise.

Usage (PowerShell):
  python tools/generate_bench_vault.py
  python tools/generate_bench_vault.py --output obsidian-bench-vault --fullnote-count 150 --daily-days 120
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
from datetime import date, timedelta
from pathlib import Path

PLUGIN_ID = "full-calendar-remastered"

CATEGORIES = {
    "Work": ["Project Alpha", "Project Beta", "Team", "Clients"],
    "Personal": ["Health", "Family", "Finance", "Hobby"],
    "Fitness": ["Running", "Gym", "Yoga"],
    "Learning": ["Course", "Reading", "Practice"],
    "Errands": ["Shopping", "Home", "Car"],
}

TITLE_TAILS = [
    "Sprint Planning",
    "Daily Standup",
    "1-on-1",
    "Client Call",
    "Design Session",
    "Code Review",
    "Deep Work",
    "Workshop",
    "Brainstorm",
    "Morning Run",
    "Gym Session",
    "Yoga Flow",
    "Study Block",
    "Reading",
    "Grocery Run",
]

TZ_CHOICES = [
    "Europe/Budapest",
    "America/New_York",
    "Europe/London",
    "Asia/Tokyo",
]

DOW = ["U", "M", "T", "W", "R", "F", "S"]


def fmt_hhmm(total_minutes: int) -> str:
    h = max(0, total_minutes) // 60
    m = max(0, total_minutes) % 60
    return f"{h:02d}:{m:02d}"


def build_title(rng: random.Random) -> str:
    cat = rng.choice(list(CATEGORIES.keys()))
    sub = rng.choice(CATEGORIES[cat])
    tail = rng.choice(TITLE_TAILS)
    return f"{cat} - {sub} - {tail}"


def generate_fullnote_events(out_dir: Path, anchor: date, count: int, seed: int) -> int:
    rng = random.Random(seed)
    target = out_dir / "calendar-fullnote"
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)

    # 85% single events across [-120, +120] days, 15% weekly recurring events.
    recurring_count = max(1, round(count * 0.15))
    single_count = count - recurring_count

    for idx in range(single_count):
        offset_days = rng.randint(-120, 120)
        event_date = anchor + timedelta(days=offset_days)
        title = build_title(rng)
        all_day = rng.random() < 0.15
        tz = rng.choice(TZ_CHOICES)

        lines = [
            "---",
            f'title: "{title}"',
            "type: single",
            f"date: {event_date.isoformat()}",
        ]
        if all_day:
            lines.append("allDay: true")
        else:
            start_min = rng.randrange(7 * 60, 19 * 60, 30)
            duration = rng.choice([30, 45, 60, 90, 120])
            lines.append("allDay: false")
            lines.append(f'startTime: "{fmt_hhmm(start_min)}"')
            lines.append(f'endTime: "{fmt_hhmm(start_min + duration)}"')
        lines.append(f'timezone: "{tz}"')
        lines.append("---")
        lines.append("")
        lines.append(f"Benchmark event #{idx + 1} (fixed seed {seed}).")

        filename = f"{event_date.isoformat()} {title} ({idx + 1:03d}).md"
        (target / filename).write_text("\n".join(lines) + "\n", encoding="utf-8")

    for idx in range(recurring_count):
        title = build_title(rng)
        days = sorted(rng.sample(DOW, k=rng.randint(1, 3)), key=lambda d: DOW.index(d))
        start_min = rng.randrange(8 * 60, 18 * 60, 30)
        duration = rng.choice([30, 60, 90])
        tz = rng.choice(TZ_CHOICES)
        days_str = ", ".join(f'"{d}"' for d in days)

        lines = [
            "---",
            f'title: "{title}"',
            "type: recurring",
            f"daysOfWeek: [{days_str}]",
            "allDay: false",
            f'startTime: "{fmt_hhmm(start_min)}"',
            f'endTime: "{fmt_hhmm(start_min + duration)}"',
            f'timezone: "{tz}"',
            "---",
            "",
            f"Benchmark recurring event #{idx + 1} (fixed seed {seed}).",
        ]

        day_label = ",".join(days)
        filename = f"(Every {day_label}) {title} (R{idx + 1:02d}).md"
        (target / filename).write_text("\n".join(lines) + "\n", encoding="utf-8")

    return count


def generate_daily_notes(out_dir: Path, anchor: date, total_days: int, events_per_day: int, seed: int) -> int:
    rng = random.Random(seed + 1000)
    target = out_dir / "daily-notes"
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)

    half = total_days // 2
    total_events = 0

    for day_offset in range(-half, total_days - half):
        d = anchor + timedelta(days=day_offset)
        lines = [
            f"# {d.isoformat()}",
            "",
            "## Events",
            "",
        ]
        for idx in range(events_per_day):
            title = build_title(rng)
            start_min = 8 * 60 + idx * 120 + rng.choice([0, 15, 30])
            duration = rng.choice([30, 45, 60, 90])
            tz = rng.choice(TZ_CHOICES)
            is_task = (idx % 2 == 0)
            prefix = "- [ ]" if is_task else "-"
            lines.append(
                f"{prefix} {title}  [startTime:: {fmt_hhmm(start_min)}]  "
                f"[endTime:: {fmt_hhmm(start_min + duration)}]  [timezone:: {tz}]"
            )
            total_events += 1

        (target / f"{d.isoformat()}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    return total_events


def write_obsidian_config(out_dir: Path) -> None:
    obsidian_dir = out_dir / ".obsidian"
    plugin_dir = obsidian_dir / "plugins" / PLUGIN_ID
    plugin_dir.mkdir(parents=True, exist_ok=True)

    (obsidian_dir / "app.json").write_text("{}\n", encoding="utf-8")
    (obsidian_dir / "daily-notes.json").write_text(
        json.dumps({"folder": "daily-notes", "format": "YYYY-MM-DD"}, indent=2) + "\n",
        encoding="utf-8",
    )
    (obsidian_dir / "community-plugins.json").write_text(
        json.dumps([PLUGIN_ID], indent=2) + "\n",
        encoding="utf-8",
    )

    category_palette = {
        "Work": "#3b82f6",
        "Personal": "#10b981",
        "Fitness": "#f97316",
        "Learning": "#8b5cf6",
        "Errands": "#ec4899",
    }
    category_settings = [
        {
            "name": cat,
            "color": category_palette[cat],
            "subCategories": [{"name": sub, "color": category_palette[cat]} for sub in subs],
        }
        for cat, subs in CATEGORIES.items()
    ]

    plugin_data = {
        "calendarSources": [
            {
                "type": "local",
                "id": "bench-fullnote",
                "name": "Bench Full Note",
                "directory": "calendar-fullnote",
                "color": "#4f8cff",
            },
            {
                "type": "dailynote",
                "id": "bench-dailynote",
                "name": "Bench Daily Note",
                "heading": "Events",
                "format": "dataview",
                "provider": "core",
                "color": "#2cb67d",
            },
        ],
        "firstDay": 1,
        "initialView": {
            "desktop": "timeGridWeek",
            "mobile": "timeGrid3Days",
        },
        "timeFormat24h": True,
        "enableAdvancedCategorization": True,
        "categorySettings": category_settings,
        "sidebarConfig": {
            "enabled": True,
            "width": 290,
            "isCollapsed": False,
            "collapsedModules": {
                "mini-month": False,
                "up-next": False,
                "task-backlog": False,
                "agent": False,
            },
            "moduleOrder": ["mini-month", "up-next", "task-backlog", "agent"],
        },
        "businessHours": {
            "enabled": True,
            "daysOfWeek": [1, 2, 3, 4, 5],
            "startTime": "09:00",
            "endTime": "17:00",
        },
        "enableBackgroundEvents": True,
        "enableReminders": True,
        "enableDefaultReminder": True,
        "defaultReminderMinutes": 10,
        "showEventInStatusBar": True,
        "highlightCurrentOrNextEvent": True,
        "enableLivePreview": True,
        "enableMonthlyStatsReport": True,
        "enableLinkedNoteTemplatesPreset": True,
        "breakTimer": {
            "enabled": True,
            "intervalMins": 60,
            "idleThresholdMins": 30,
            "breakDurationSecs": 30,
        },
        "agent": {
            "enabled": True,
            "mode": "managed",
        },
    }
    (plugin_dir / "data.json").write_text(json.dumps(plugin_data, indent=2) + "\n", encoding="utf-8")


def copy_built_plugin(repo_root: Path, out_dir: Path) -> list[str]:
    plugin_dir = out_dir / ".obsidian" / "plugins" / PLUGIN_ID
    plugin_dir.mkdir(parents=True, exist_ok=True)
    copied: list[str] = []

    for src_name, dst_name in [
        ("main.js", "main.js"),
        ("styles.css", "styles.css"),
        ("manifest-beta.json", "manifest.json"),
    ]:
        src = repo_root / src_name
        if src.exists():
            shutil.copy2(src, plugin_dir / dst_name)
            copied.append(dst_name)

    return copied


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate deterministic FCR benchmark vault.")
    parser.add_argument("--output", default="obsidian-bench-vault", help="Target vault directory.")
    parser.add_argument("--seed", type=int, default=42, help="Fixed PRNG seed.")
    parser.add_argument("--anchor-date", default=None, help="ISO date YYYY-MM-DD (defaults to today).")
    parser.add_argument("--fullnote-count", type=int, default=150, help="Number of Full Note events.")
    parser.add_argument("--daily-days", type=int, default=120, help="Number of Daily Note files.")
    parser.add_argument("--daily-events", type=int, default=4, help="Events per Daily Note.")
    parser.add_argument("--skip-plugin-copy", action="store_true", help="Do not copy main.js/styles.css/manifest.")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    out_dir = Path(args.output)
    if not out_dir.is_absolute():
        out_dir = repo_root / out_dir

    anchor = date.fromisoformat(args.anchor_date) if args.anchor_date else date.today()
    out_dir.mkdir(parents=True, exist_ok=True)

    fullnote_total = generate_fullnote_events(out_dir, anchor, args.fullnote_count, args.seed)
    daily_total = generate_daily_notes(out_dir, anchor, args.daily_days, args.daily_events, args.seed)
    write_obsidian_config(out_dir)

    copied = [] if args.skip_plugin_copy else copy_built_plugin(repo_root, out_dir)

    print(f"Benchmark vault ready: {out_dir}")
    print(f"  Anchor date : {anchor.isoformat()} (seed={args.seed})")
    print(f"  Full Note   : {fullnote_total} events in calendar-fullnote/")
    print(f"  Daily Note  : {args.daily_days} files / {daily_total} events in daily-notes/")
    if copied:
        print(f"  Plugin files: {', '.join(copied)}")
    elif not args.skip_plugin_copy:
        print("  Plugin files: none found in repo root (run pnpm prod or pnpm prod:lean first)")


if __name__ == "__main__":
    main()
