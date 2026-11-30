"""Build a standalone HTML snapshot for sharing the public calendar."""

import argparse
import base64
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
from urllib.parse import parse_qsl, urlsplit

import calendar_app as app


SNAPSHOT_SLOT = "<!-- public-calendar-snapshot -->"


def is_public_source(url):
    try:
        target = urlsplit(url)
        return (target.scheme in ("http", "https") and target.hostname
                and not (target.username or target.password)
                and not any(re.search(r"token|secret|pass(word)?|signature|access.?key", key, re.I)
                            for key, _ in parse_qsl(target.query)))
    except ValueError:
        return False


def public_scan(db, scan_id=None):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='scan_runs'").fetchone():
        return None
    if scan_id is None:
        row = db.execute("SELECT id,started,checked FROM scan_runs WHERE status='finished' ORDER BY id DESC LIMIT 1").fetchone()
    else:
        row = db.execute("SELECT id,started,checked FROM scan_runs WHERE id=?", (scan_id,)).fetchone()
    if not row:
        return None

    scan_id, started, checked = row
    items = []
    failures = 0
    for kind, title, detail, url in db.execute(
            "SELECT kind,title,detail,url FROM scan_items WHERE run_id=? ORDER BY id", (scan_id,)):
        failures += kind == "failure"
        if not is_public_source(url):
            continue
        days = re.findall(r"\b\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?", detail) if kind in {"track", "date"} else []
        items.append(dict(kind=kind, title=title, url=url, deadline=days[-1] if days else "",
                          detail="本轮未能读取此来源。" if kind=="failure" else detail))
    app.add_failure_competitions(db, items)
    return dict(id=started, started=started, checked=checked, failures=failures, items=items)


def public_history(db, scan_id=None):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='scan_runs'").fetchone():
        return []
    groups = {}
    for started, title, detail, url in db.execute("""
        SELECT r.started,i.title,i.detail,i.url
        FROM scan_runs r JOIN scan_items i ON i.run_id=r.id
        WHERE (r.status='finished' OR r.id=?) AND i.kind='source'
        ORDER BY r.started DESC,i.id
    """, (scan_id,)):
        if is_public_source(url):
            groups.setdefault(started, []).append(dict(title=title,detail=detail,url=url))
    return [dict(at=stamp,items=items) for stamp,items in groups.items()]


def build_public_data(scan_id=None):
    scan = None
    history = []
    if app.STATE.is_file():
        uri = app.STATE.resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            events, series = app.effective(db, include_manual=False)
            scan = public_scan(db, scan_id)
            history = public_history(db, scan_id)
    else:
        events, series = app.SEED, app.SERIES

    snapshot = {
        "exported": app.now().strftime("%Y-%m-%d %H:%M"),
        "catalog": app.CATALOG,
        "forecast": app.FORECAST,
        "events": sorted(events.values(), key=lambda event: (event["date"], event["time"], event["id"])),
        "series": series,
        "public_history": history,
    }
    if scan:
        snapshot["public_scan"] = scan
    # Site visitors receive the public schedule without personal activity or group numbers.
    payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
    payload = re.sub(r"(?:QQ\s*群(?:号)?|群号)\s*[：:]?\s*\d{5,12}[。；;，,]?", "", payload, flags=re.I)
    return json.loads(payload)


def public_snapshot(snapshot=None):
    snapshot = build_public_data() if snapshot is None else snapshot
    return json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def public_frontend():
    web = app.ROOT / "web"
    frontend = app.ROOT / "preview"
    html = (web / "index.html").read_text(encoding="utf-8")
    css = "\n".join(path.read_text(encoding="utf-8") for path in (web/"style.css", frontend/"preview.css"))
    scripts = [path.read_text(encoding="utf-8") for path in (
        frontend/"vendor"/"gsap.min.js", frontend/"preview.js", frontend/"preview-interactions.js", web/"app.js",
    )]
    if "</style" in css.lower() or any("</script" in script.lower() for script in scripts):
        raise ValueError("Unexpected closing tag in inline assets")

    html = html.replace('<link rel="stylesheet" href="/style.css">', f"<style>\n{css}\n</style>")
    html = html.replace('  <script src="/app.js" defer></script>\n', "")
    html = html.replace('href="/"', 'href="./index.html"')
    html = html.replace("云南大学 · 本地竞赛计划", "云南大学 · 竞赛日历公开版")
    html = html.replace("<body>", "<body data-public-release>")
    for attribute, filename, path, mime in (
        ("href", "icon.svg", web/"icon.svg", "image/svg+xml"),
        ("src", "icon.svg", frontend/"signature.png", "image/png"),
        ("src", "deadline-art.webp", frontend/"preview-art.webp", "image/webp"),
    ):
        encoded = base64.b64encode(path.read_bytes()).decode("ascii")
        html = html.replace(f'{attribute}="/{filename}"', f'{attribute}="data:{mime};base64,{encoded}"')
    inline_scripts = "".join(f"<script>\n{script}\n</script>\n" for script in scripts)
    return html.replace("</body>", f"{SNAPSHOT_SLOT}\n{inline_scripts}</body>")


def export_html(destination, snapshot=None, *, frontend=None):
    html = public_frontend() if frontend is None else frontend
    payload = f'<script type="application/json" id="public-calendar-data">{public_snapshot(snapshot)}</script>'
    html = html.replace(SNAPSHOT_SLOT, payload, 1)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?",
                        default=app.ROOT.parent / "competition-calendar-public" / "index.html")
    args = parser.parse_args()
    export_html(args.output)
    print(args.output.resolve())
