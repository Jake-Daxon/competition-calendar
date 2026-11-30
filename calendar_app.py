from __future__ import annotations

import argparse
import calendar
import json
import mimetypes
import os
import sqlite3
import subprocess
import threading
import time
import uuid
import webbrowser
from contextlib import contextmanager
from datetime import date, datetime, time as clock_time, timedelta, timezone
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
STATE = Path(os.environ.get("YNU_CALENDAR_DB", ROOT / "data" / "local.sqlite3"))
BEIJING = timezone(timedelta(hours=8))
KINDS = {"deadline", "open", "competition", "optional"}
CHUANZHI_LIST = "https://www.boxuegu.com/matchTrack/"
SANCHUANG_HOME = "https://www.3chuang.net/?appinstall=0"
SOFTWARE_TEST_HOME = "https://www.mooctest.org/"
CRITICAL_SOURCES = {
    "https://www.jwc.ynu.edu.cn/sjjxk.htm": "云大本科生院竞赛公告",
    "https://xkjs.ynu.edu.cn/XKJS/YNU/NoticeBulletin": "云大学科竞赛平台",
    CHUANZHI_LIST: "传智杯官方赛道",
    SANCHUANG_HOME: "三创赛官方报名",
    SOFTWARE_TEST_HOME: "全国大学生软件测试大赛官方公告",
}
SOURCE_FRESHNESS = timedelta(days=1)
SERVER_IDLE_SECONDS = 150
SCAN_LOCK_TTL = timedelta(minutes=12)


def now():
    return datetime.now(BEIJING)


def shift_month(day, amount):
    index = day.year * 12 + day.month - 1 + amount
    year, month = divmod(index, 12)
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def load_seed(filename):
    return json.loads((ROOT / "data" / filename).read_text(encoding="utf-8-sig"))


CATALOG = load_seed("catalog.json")
FORECAST = load_seed("forecast.json")
CONTEST_BRIEFS = load_seed("contest-briefs.json")
CATALOG_BY_ID = {item["id"]: item for item in CATALOG}
CATALOG_IDS = set(CATALOG_BY_ID)
SCHEDULE = load_seed("schedule.json")
STARTUP_FILES = {
    path.relative_to(ROOT).as_posix(): sha256(path.read_bytes()).hexdigest()
    for path in [ROOT/"calendar_app.py",ROOT/"watch_sources.py",ROOT/"export_web.py",
                 ROOT/"publish_web.py",ROOT/"receive_feedback.py",*(ROOT/"data").glob("*.json")]
}
SERIES = {}
SEED = {}
for row in SCHEDULE["series"]:
    SERIES[row["id"]] = {k: v for k, v in row.items() if k != "nodes"}
    for item in row["nodes"]:
        key, day, label, kind, hhmm, enrolled, stage = (item + [None]*7)[:7]
        key = f'{row["id"]}:{key}'
        SEED[key] = dict(id=key, series=row["id"], race=row["race"], date=day, label=label,
                         kind=kind, time=hhmm or "", enrolled=bool(enrolled), stage=stage or int(bool(enrolled)))

SCHEMA = """
CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS progress(id TEXT PRIMARY KEY, done INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS enrollment(id TEXT PRIMARY KEY, enrolled INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS advancement(id TEXT PRIMARY KEY, stage INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS change_log(
  id INTEGER PRIMARY KEY, event TEXT NOT NULL, old_date TEXT NOT NULL, new_date TEXT NOT NULL,
  label TEXT NOT NULL, recorded TEXT NOT NULL, announced INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reminders(
  event TEXT NOT NULL, signature TEXT NOT NULL, slot TEXT NOT NULL, sent TEXT NOT NULL,
  PRIMARY KEY(event, signature, slot)
);
CREATE TABLE IF NOT EXISTS sources(
  url TEXT PRIMARY KEY, digest TEXT, checked TEXT NOT NULL, error TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS notices(
  id INTEGER PRIMARY KEY, url TEXT NOT NULL, digest TEXT NOT NULL, title TEXT NOT NULL,
  races TEXT NOT NULL, summary TEXT NOT NULL, found TEXT NOT NULL, reviewed INTEGER NOT NULL DEFAULT 0,
  UNIQUE(url,digest)
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scan_runs(
  id INTEGER PRIMARY KEY, started TEXT NOT NULL, finished TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0, problem TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS scan_items(
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES scan_runs(id),
  kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, url TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scan_items_by_run ON scan_items(run_id);
CREATE TABLE IF NOT EXISTS scan_publications(
  run_id INTEGER PRIMARY KEY REFERENCES scan_runs(id), status TEXT NOT NULL, message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scan_delivery(
  run_id INTEGER PRIMARY KEY REFERENCES scan_runs(id), public_release TEXT NOT NULL, feedback_status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feedback_messages(
  id TEXT PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES scan_runs(id), received TEXT NOT NULL, message TEXT NOT NULL
);
"""


def init_db():
    STATE.parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)


@contextmanager
def database():
    db = sqlite3.connect(STATE, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def record_scan_item(db, scan_id, kind, title, detail, url):
    if scan_id is not None:
        db.execute("INSERT INTO scan_items(run_id,kind,title,detail,url) VALUES(?,?,?,?,?)",
                   (scan_id,kind,title,detail,url))


def add_failure_competitions(db, items):
    failures = [item for item in items if item["kind"] == "failure"]
    if not failures:
        return
    from watch_sources import targets

    mapping = targets()
    critical = {CHUANZHI_LIST:{103}, SANCHUANG_HOME:{30}, SOFTWARE_TEST_HOME:{94}}
    for item in failures:
        url = item["url"]
        race_ids = mapping.get(url, set()) | critical.get(url, set())
        for row in db.execute("SELECT races FROM notices WHERE url=?", (url,)):
            race_ids.update(json.loads(row[0]))
        item["competitions"] = [dict(name=CATALOG_BY_ID[race_id]["name"], **CONTEST_BRIEFS.get(str(race_id), {}))
                                for race_id in sorted(race_ids) if race_id in CATALOG_BY_ID]


def scan_logs(db, scan_id=None):
    query = """
        SELECT r.*, p.status AS publish_status, p.message AS publish_message,
               COUNT(CASE WHEN i.kind='notice' THEN 1 END) AS notices,
               COUNT(CASE WHEN i.kind='source' THEN 1 END) AS sources,
               COUNT(CASE WHEN i.kind='track' THEN 1 END) AS tracks,
               COUNT(CASE WHEN i.kind='date' THEN 1 END) AS dates,
               COUNT(CASE WHEN i.kind='failure' THEN 1 END) AS failures
        FROM scan_runs r LEFT JOIN scan_items i ON i.run_id=r.id
        LEFT JOIN scan_publications p ON p.run_id=r.id
    """
    where, params = ("WHERE r.id=?", (scan_id,)) if scan_id is not None else ("", ())
    rows = [dict(row) for row in db.execute(query+where+" GROUP BY r.id ORDER BY r.id DESC",params)]
    for row in rows:
        if row["status"] == "running" and now()-datetime.fromisoformat(row["started"]) >= SCAN_LOCK_TTL:
            row.update(status="interrupted",problem="检查未完成。以下是中断前已记录的结果。")
    if scan_id is None:
        return rows
    if not rows:
        return None
    result = rows[0]
    if result["status"] != "running":
        result["items"] = [dict(row) for row in db.execute(
            "SELECT kind,title,detail,url FROM scan_items WHERE run_id=? ORDER BY id",(scan_id,))]
        add_failure_competitions(db, result["items"])
        delivery = db.execute("SELECT public_release,feedback_status FROM scan_delivery WHERE run_id=?",(scan_id,)).fetchone()
        if delivery:
            release = json.loads(delivery["public_release"])
            if release and release.get("scan"):
                add_failure_competitions(db, release["scan"]["items"])
            result["public_release"] = release
            result["feedback_status"] = delivery["feedback_status"]
            result["feedback"] = [dict(row) for row in db.execute(
                "SELECT received,message FROM feedback_messages WHERE run_id=? ORDER BY received DESC,id",(scan_id,))]
    return result


def effective(db, *, include_manual=True):
    events = {k: dict(v) for k, v in SEED.items()}
    groups = {k: dict(v) for k, v in SERIES.items()}
    for row in db.execute("SELECT payload FROM edits"):
        data = json.loads(row[0])
        official = data.pop("official", None)
        if not include_manual and (data.get("manual") or data["series"].startswith("manual-")):
            if not official:
                continue
            data = official
        if "details" in data:
            details = data.pop("details")
            groups[details["id"]] = details
        seed = SEED.get(data["id"], {})
        data["stage"] = max(seed.get("stage",0) if seed.get("stage",0)>1 else 0,
                            data.get("stage",int(data["enrolled"])))
        events[data["id"]] = data
    return events, groups


def to_public(db):
    events, groups = effective(db)
    done = [r[0] for r in db.execute("SELECT id FROM progress WHERE done=1")]
    enrolled = [r[0] for r in db.execute("SELECT id FROM enrollment WHERE enrolled=1")]
    advancement = dict(db.execute("SELECT id,stage FROM advancement"))
    notices = [dict(r) for r in db.execute(
        "SELECT id,url,digest,title,races,summary,found,reviewed FROM notices ORDER BY found DESC,id DESC LIMIT 500")]
    for note in notices:
        note["races"] = json.loads(note["races"])
    changes = [dict(r) for r in db.execute("SELECT * FROM change_log ORDER BY id DESC LIMIT 50")]
    checks = dict(db.execute("SELECT key,value FROM settings").fetchall())
    current = now()
    sources = {row["url"]:row for row in db.execute("SELECT url,checked,error FROM sources")}
    critical = []
    for url, name in CRITICAL_SOURCES.items():
        row = sources.get(url)
        checked = row["checked"] if row else ""
        error = row["error"] if row else ""
        stale = not checked or current-datetime.fromisoformat(checked) >= SOURCE_FRESHNESS
        critical.append(dict(url=url,name=name,checked=checked,error=error,stale=stale))
    coverage = dict(critical=critical, failed=[dict(row) for row in sources.values() if row["error"]])
    return dict(today=current.date().isoformat(), time=current.strftime("%H:%M"), checked=SCHEDULE["checked"], coverage=coverage,
                catalog=CATALOG, forecast=FORECAST, events=sorted(events.values(), key=lambda e: (e["date"],e["time"],e["id"])),
                series=groups, done=done, enrolled=enrolled, advancement=advancement, notices=notices, changes=changes, checks=checks)


def validate_date(raw):
    if not isinstance(raw, str):
        raise ValueError("请输入有效日期")
    try:
        day = date.fromisoformat(raw)
    except ValueError as exc:
        raise ValueError("请输入有效日期") from exc
    if day.isoformat() != raw or not (2020 <= day.year <= 2100):
        raise ValueError("请输入有效日期")
    return raw


def validate_time(raw):
    if raw in ("", "24:00"):
        return raw
    if not isinstance(raw, str) or len(raw) != 5:
        raise ValueError("时间请用 HH:MM")
    try:
        parsed = datetime.strptime(raw, "%H:%M")
    except ValueError as exc:
        raise ValueError("时间请用 HH:MM") from exc
    if parsed.strftime("%H:%M") != raw:
        raise ValueError("时间请用 HH:MM")
    return raw


def string_field(data, field, limit, required=False):
    value = data.get(field, "")
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError("请检查必填字段和文字长度")
    return value.strip()


def source_url(raw):
    p = urlparse(raw)
    if p.scheme not in ("http", "https") or not p.hostname or p.username or p.password:
        raise ValueError("请填写 http 或 https 来源链接")
    return raw


def save_event(db, data):
    events, groups = effective(db)
    event_id = data.get("id")
    if event_id and event_id not in events:
        raise ValueError("找不到该日历节点")
    old = events.get(event_id)
    kind = data.get("kind")
    if kind not in KINDS:
        raise ValueError("请选择有效的节点类型")
    day = validate_date(data.get("date"))
    hhmm = validate_time(data.get("time", ""))
    label = string_field(data, "label", 60, True)
    details = None
    official = None
    if old:
        race, group = old["race"], old["series"]
        found = db.execute("SELECT payload FROM edits WHERE id=?", (event_id,)).fetchone()
        if found:
            prior = json.loads(found[0])
            details = prior.get("details")
            official = prior.get("official") if prior.get("manual") else prior
    else:
        race = data.get("race")
        if type(race) is not int or race not in CATALOG_IDS:
            raise ValueError("请先选一项赛事")
        group = "manual-" + uuid.uuid4().hex
        event_id = group + ":node"
        title = next(c["name"] for c in CATALOG if c["id"] == race)
        details = dict(id=group, race=race, short=string_field(data,"short",32) or title,
                       edition=string_field(data,"edition",60) or "手动记录", track=string_field(data,"track",60),
                       scope="本人核实", eligibility=string_field(data,"eligibility",500),
                       team=string_field(data,"team",500), materials=string_field(data,"materials",1000),
                       url=source_url(string_field(data,"url",1400,True)))
    payload = dict(id=event_id, race=race, series=group, date=day, time=hhmm, label=label,
                   kind=kind, enrolled=bool(data.get("enrolled", old and old["enrolled"])), manual=True)
    payload["stage"] = old["stage"] if old and old["stage"] > 1 else int(payload["enrolled"])
    if details:
        payload["details"] = details
    if official:
        payload["official"] = official
    db.execute("INSERT OR REPLACE INTO edits VALUES(?,?)", (event_id, json.dumps(payload, ensure_ascii=False)))
    if old and (old["date"],old["time"]) != (day,hhmm):
        db.execute("INSERT INTO change_log(event,old_date,new_date,label,recorded) VALUES(?,?,?,?,?)",
                   (event_id, display_date(old),display_date(payload),label,now().isoformat()))
    return event_id


def display_date(e):
    return e["date"] + (" " + e["time"] if e["time"] else "")


def save_official_track(db, event_id, day, details):
    payload = dict(id=event_id,race=details["race"],series=details["id"],date=validate_date(day),time="",
                   label="赛道官网报名截止",kind="deadline",enrolled=False,stage=0,details=details)
    db.execute("INSERT OR IGNORE INTO edits VALUES(?,?)",(event_id,json.dumps(payload,ensure_ascii=False)))


def apply_verified_date(db, event_id, day, *, scan_id=None, source=""):
    """Apply only a source rule that can identify the exact current event."""
    validate_date(day)
    events, groups = effective(db)
    old = events.get(event_id)
    if not old or old["date"] == day or old.get("manual"):
        return False
    updated = dict(old, date=day, updated=now().isoformat())
    stored = db.execute("SELECT payload FROM edits WHERE id=?",(event_id,)).fetchone()
    if stored and (details := json.loads(stored[0]).get("details")):
        updated["details"] = details
    db.execute("INSERT OR REPLACE INTO edits VALUES(?,?)", (event_id,json.dumps(updated,ensure_ascii=False)))
    before, after = display_date(old), display_date(updated)
    db.execute("INSERT INTO change_log(event,old_date,new_date,label,recorded) VALUES(?,?,?,?,?)",
               (event_id,before,after,old["label"],now().isoformat()))
    title = groups[old["series"]]["short"]+" · "+old["label"]
    record_scan_item(db,scan_id,"date",title,f"{before} → {after}",source)
    return True


def deadline_at(e):
    day = date.fromisoformat(e["date"])
    if e["time"] in ("", "24:00"):
        return datetime.combine(day + timedelta(days=1), clock_time(), BEIJING)
    return datetime.combine(day, clock_time.fromisoformat(e["time"]), BEIJING)


def set_advancement(db, events, group, advance):
    later = {e["stage"] for e in events.values() if e["series"]==group and e["stage"]>1}
    stages = [0] + sorted(later or {2})
    row = db.execute("SELECT stage FROM advancement WHERE id=?", (group,)).fetchone()
    position = sum(stage <= (row[0] if row else 0) for stage in stages) - 1
    destination = position + (1 if advance else -1)
    if not 0 <= destination < len(stages):
        raise ValueError("没有可更新的晋级轮次")
    db.execute("INSERT OR REPLACE INTO advancement VALUES(?,?)",(group,stages[destination]))


def due_items(db, at=None):
    at = at or now()
    today = at.date()
    events, series = effective(db)
    done = {r[0] for r in db.execute("SELECT id FROM progress WHERE done=1")}
    enrolled = {r[0] for r in db.execute("SELECT id FROM enrollment WHERE enrolled=1")}
    advancement = dict(db.execute("SELECT id,stage FROM advancement"))
    sent = {(r[0],r[1],r[2]) for r in db.execute("SELECT event,signature,slot FROM reminders")}
    result = []
    for e in events.values():
        reached = max(advancement.get(e["series"],0),int(e["series"] in enrolled))
        if e["id"] in done or e["stage"] > reached:
            continue
        day = date.fromisoformat(e["date"])
        if e["kind"] == "deadline":
            if at >= deadline_at(e) or today < shift_month(day,-1):
                continue
            slot = "week" if today >= day-timedelta(days=7) else "month"
        else:
            continue
        signature = display_date(e)
        if (e["id"],signature,slot) not in sent:
            details = series[e["series"]]
            result.append(dict(event=e["id"],signature=signature,slot=slot,short=details["short"],
                               label=e["label"],date=e["date"],time=e["time"],scope=details["scope"],
                               team=details.get("team","")))
    return sorted(result,key=lambda n:(n["date"],n["time"],n["event"]))


def show_notice(title, body):
    if os.name != "nt":
        return False
    cmd = [str(Path(os.environ.get("SystemRoot",r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"),
           "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",str(ROOT / "windows/Notify.ps1")]
    try:
        proc = subprocess.run(cmd,input=json.dumps({"title":title,"body":body},ensure_ascii=True),
                              encoding="ascii",capture_output=True,timeout=14,creationflags=0x08000000)
        return proc.returncode == 0
    except (OSError,subprocess.TimeoutExpired):
        return False


def dispatch_reminders():
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        hold = db.execute("SELECT value FROM settings WHERE key='notification_lock'").fetchone()
        if hold and now()-datetime.fromisoformat(hold[0]) < timedelta(seconds=25):
            return 0
        pending = due_items(db)
        events, _ = effective(db)
        enrollment = {r[0] for r in db.execute("SELECT id FROM enrollment WHERE enrolled=1")}
        advancement = dict(db.execute("SELECT id,stage FROM advancement"))
        changes = [c for c in db.execute("SELECT * FROM change_log WHERE announced=0 ORDER BY id DESC")
                   if (e := events.get(c["event"])) and e["kind"]=="deadline" and e["stage"] <= max(advancement.get(e["series"],0),int(e["series"] in enrollment))]
        new_notices = list(db.execute(
            "SELECT id,digest FROM notices WHERE reviewed=0 AND id > COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key='notice_notification_id'),0) ORDER BY id"))
        if not (pending or changes or new_notices):
            return 0
        db.execute("INSERT OR REPLACE INTO settings VALUES('notification_lock',?)",(now().isoformat(),))
    failures = sum(n["digest"].startswith("source-failure:") for n in new_notices)
    lines = [f"有 {failures} 个重点来源读取失败，请打开日历核对。"] if failures else []
    lines += [f'{x["old_date"][5:]} → {x["new_date"][5:]}  {x["label"]}' for x in changes]
    lines += [f'{x["date"][5:]} {x["time"]} {x["short"]} · {x["label"]}'+
              ("（云大待核）" if "待核" in x["scope"] else "") for x in pending]
    if len(new_notices) > failures:
        lines.append(f"发现 {len(new_notices)-failures} 条新公告或来源变动，请打开日历核对。")
    suffix = f"\n另有 {len(lines)-3} 项，见日历。" if len(lines) > 3 else ""
    sent = show_notice("云大竞赛日历", "\n".join(lines[:3]) + suffix)
    with database() as db:
        db.execute("DELETE FROM settings WHERE key='notification_lock'")
        if not sent:
            return 0
        stamp = now().isoformat()
        db.executemany("INSERT OR IGNORE INTO reminders VALUES(?,?,?,?)",
                       [(x["event"],x["signature"],x["slot"],stamp) for x in pending])
        db.executemany("UPDATE change_log SET announced=1 WHERE id=?",[(x["id"],) for x in changes])
        if new_notices:
            db.execute("INSERT OR REPLACE INTO settings VALUES('notice_notification_id',?)",(str(new_notices[-1]["id"]),))
    return len(lines)


UPDATE_THREAD = None
UPDATE_SCAN_ID = None
START_LOCK = threading.Lock()


def start_scan():
    global UPDATE_THREAD, UPDATE_SCAN_ID
    from watch_sources import begin_scan, run_scan
    with START_LOCK:
        if UPDATE_THREAD and UPDATE_THREAD.is_alive():
            return {"status":"running","id":UPDATE_SCAN_ID}
        scan_id, started = begin_scan()
        if not started:
            return {"status":"running","id":scan_id}
        UPDATE_SCAN_ID = scan_id
        UPDATE_THREAD = threading.Thread(target=run_scan,args=(scan_id,),kwargs={"publish_after":True},daemon=True)
        UPDATE_THREAD.start()
        return {"status":"started","id":scan_id}


class Handler(BaseHTTPRequestHandler):
    def safe_host(self):
        port = self.server.server_port
        return self.headers.get("Host") in {f"127.0.0.1:{port}",f"localhost:{port}"}

    def send_bytes(self, code, payload, content_type):
        self.send_response(code)
        self.send_header("Content-Type",content_type)
        self.send_header("Content-Length",str(len(payload)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Content-Security-Policy","default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(payload)

    def json_response(self, code, payload):
        self.send_bytes(code,json.dumps(payload,ensure_ascii=False).encode(),"application/json; charset=utf-8")

    def do_GET(self):
        if not self.safe_host():
            self.send_error(403)
            return
        path = urlparse(self.path).path
        if path == "/api/runtime":
            self.json_response(200,{"files":STARTUP_FILES})
            return
        if path == "/api/calendar":
            self.server.last_activity = time.monotonic()
            with database() as db:
                self.json_response(200,to_public(db))
            return
        if path == "/api/scans" or path.startswith("/api/scans/"):
            self.server.last_activity = time.monotonic()
            run = path.removeprefix("/api/scans/")
            with database() as db:
                if path == "/api/scans":
                    self.json_response(200,scan_logs(db))
                elif 1 <= len(run) <= 18 and run.isascii() and run.isdigit() and (result := scan_logs(db,int(run))):
                    self.json_response(200,result)
                else:
                    self.json_response(404,{"error":"找不到这份更新日志"})
            return
        assets = {"/":"index.html","/app.js":"app.js","/style.css":"style.css","/icon.svg":"icon.svg","/deadline-art.webp":"deadline-art.webp"}
        if path not in assets:
            self.send_error(404)
            return
        file = ROOT / "web" / assets[path]
        mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.send_bytes(200,file.read_bytes(),mime+"; charset=utf-8")

    def do_POST(self):
        host = self.headers.get("Host")
        if (not self.safe_host() or self.headers.get("Origin") != "http://"+host
                or self.headers.get_content_type() != "application/json"):
            self.json_response(403,{"error":"只接受本地日历页面的操作。"})
            return
        try:
            n = int(self.headers.get("Content-Length","0"))
            if not 0 < n <= 16000:
                raise ValueError("数据大小无效")
            data = json.loads(self.rfile.read(n))
            if not isinstance(data,dict):
                raise ValueError("数据格式无效")
            self.server.last_activity = time.monotonic()
            with database() as db:
                path = urlparse(self.path).path
                if path in ("/api/progress","/api/enroll","/api/advance"):
                    events, groups = effective(db)
                    table, valid = ("progress",events) if path.endswith("progress") else ("enrollment",groups)
                    if data.get("id") not in valid or type(data.get("value")) is not bool:
                        raise ValueError("无效的赛事或进度")
                    if path.endswith("advance"):
                        set_advancement(db,events,data["id"],data["value"])
                    else:
                        db.execute(f"INSERT OR REPLACE INTO {table} VALUES(?,?)",(data["id"],data["value"]))
                    result = {"ok":True}
                elif path == "/api/event":
                    result = {"id":save_event(db,data)}
                elif path == "/api/review":
                    if type(data.get("id")) is not int:
                        raise ValueError("无效的公告编号")
                    db.execute("UPDATE notices SET reviewed=1 WHERE id=?",(data["id"],))
                    result = {"ok":True}
                elif path == "/api/check":
                    result = start_scan()
                else:
                    self.json_response(404,{"error":"找不到该操作"})
                    return
            self.json_response(200,result)
        except (ValueError,TypeError,OverflowError) as exc:
            self.json_response(400,{"error":str(exc)})

    def log_message(self, fmt, *args):
        if os.environ.get("YNU_VERBOSE"):
            super().log_message(fmt,*args)


def main():
    parser = argparse.ArgumentParser(description="YNU Competition Calendar")
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--open",action="store_true")
    parser.add_argument("--daily",action="store_true",help=argparse.SUPPRESS)
    parser.add_argument("--check-only",action="store_true")
    parser.add_argument("--reminders-only",action="store_true")
    parser.add_argument("--no-check",action="store_true",help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.daily:
        return
    init_db()
    if args.check_only:
        from watch_sources import run_scan
        print(json.dumps(run_scan(publish_after=True),ensure_ascii=True))
        return
    if args.reminders_only:
        print(dispatch_reminders())
        return
    server = ThreadingHTTPServer(("127.0.0.1",args.port),Handler)
    url = f"http://127.0.0.1:{server.server_port}"
    print(url,flush=True)
    if args.open:
        threading.Timer(.25,lambda:webbrowser.open(url)).start()
    server.timeout = 1
    server.last_activity = time.monotonic()
    try:
        while True:
            server.handle_request()
            if UPDATE_THREAD and UPDATE_THREAD.is_alive():
                server.last_activity = time.monotonic()
            elif time.monotonic()-server.last_activity >= SERVER_IDLE_SECONDS:
                break
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    # Keep the watcher and this entry point on the same module instance.
    import sys
    sys.modules["calendar_app"] = sys.modules[__name__]
    main()
