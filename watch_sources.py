"""Public announcement monitoring. Uncertain dates stay in the review inbox."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from datetime import date, datetime
from hashlib import sha256
from http.client import HTTPException
from html.parser import HTMLParser
import json
import re
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

from calendar_app import (
    CATALOG, CHUANZHI_LIST, CRITICAL_SOURCES, SANCHUANG_HOME, SCAN_LOCK_TTL, SERIES, SOFTWARE_TEST_HOME,
    apply_verified_date, database, effective, now, record_scan_item, save_official_track,
)

LISTS = {
    "https://www.jwc.ynu.edu.cn/sjjxk.htm",
    "https://xkjs.ynu.edu.cn/XKJS/YNU/NoticeBulletin",
}
ALIASES = {
    4: ["职业规划大赛"], 10: ["化学实验创新设计"], 12: ["ICPC"], 13: ["生命科学竞赛"],
    14: ["市场调查与分析大赛"], 17: ["大学生物理实验竞赛"], 19: ["数学建模竞赛"],
    21: ["能源经济学术创意大赛"], 24: ["材料热处理创新创业赛"], 30: ["三创赛"],
    42: ["工行杯"], 45: ["中国软件杯"], 59: ["跨文化能力大赛"], 69: ["华为ICT大赛"],
    79: ["华灿奖"], 80: ["米兰设计周"], 94: ["大学生软件测试大赛"], 95: ["全国高校计算机能力挑战赛"],
    102: ["蓝桥杯"], 103: ["传智杯","计算机应用能力与信息素养","计算机应用能力与数字素养"],
    104: ["全国大学生软件创新大赛"], 105: ["新华三杯"], 110: ["广告艺术节学院奖"],
}
ACTION = re.compile(r"报名|截止|时间|选拔|提交|缴费|延期|延长|更正|调整|补充|公告|赛程|通知|组织参")
DATE_TEXT = re.compile(r"(?:(?:20\s*\d\s*\d)\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日号](?:\s*\d{1,2}\s*[:：]\s*\d{2})?|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}")
FULL_DATE = r"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日"
CHUANZHI_FEED = "https://gateway.boxuegu.com/portal-marketing/competition/track/list?userId="
SANCHUANG_FEED = "https://www.3chuang.net/api/config/getConfigValue?configKey=system_notification"
SOFTWARE_NEWS_FEED = "https://www.mooctest.org/api/news/list?current=1&size=10&newsCategoryId=1"
REGISTRATION = re.compile(r"报名|征集|征稿|延长|延期|截止|选拔|组织参")


def norm(s):
    return "".join(ch for ch in s.casefold() if ch.isalnum())


def match_races(title):
    clean = norm(title)
    matches = []
    for r in CATALOG:
        if any(norm(word) in clean for word in [r["name"],*ALIASES.get(r["id"],[])]):
            matches.append(r["id"])
    return matches


class Page(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text = []
        self.links = []
        self.anchor = None
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script","style","noscript"):
            self.skip += 1
        if self.skip:
            return
        attrs = dict(attrs)
        if tag == "a":
            href = attrs.get("href")
            self.anchor = (href, [attrs.get("title") or ""]) if href else None
        if tag in ("p","li","tr","br","div","h1","h2","h3","h4"):
            self.text.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script","style","noscript") and self.skip:
            self.skip -= 1
        if not self.skip and tag == "a" and self.anchor:
            href, pieces = self.anchor
            self.links.append((href," ".join(" ".join(pieces).split())))
            self.anchor = None
        if not self.skip and tag in ("p","li","tr","div","h1","h2","h3","h4"):
            self.text.append("\n")

    def handle_data(self, data):
        if self.skip:
            return
        self.text.append(data)
        if self.anchor:
            self.anchor[1].append(data)


def parse_page(html):
    p = Page()
    p.feed(html)
    plain = "\n".join(line for raw in "".join(p.text).splitlines()
                      if (line := " ".join(raw.split())))
    return p, plain


def fetch(url):
    request = Request(url,headers={"User-Agent":"Mozilla/5.0 (YNU Calendar, local personal notice reader)",
                                  "Accept":"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.2"})
    with urlopen(request,timeout=7) as response:
        raw = response.read(1_750_001)
        if len(raw) > 1_750_000:
            raise ValueError("页面过大，需手动核实")
        if response.headers.get_content_type() not in {"text/html","text/plain","application/xhtml+xml"}:
            raise ValueError("该来源为附件或非网页，请查看原文")
        head = raw[:4096].decode("ascii","ignore")
        declared = re.search(r"charset\s*=\s*['\"]?([\w-]+)",head,re.I)
        encodings = [response.headers.get_content_charset(),declared[1] if declared else None,"utf-8","gb18030"]
        for encoding in encodings:
            if encoding:
                try:
                    return raw.decode(encoding)
                except (UnicodeDecodeError,LookupError):
                    pass
    raise ValueError("无法读取网页编码")


def official_json(url, method="GET"):
    request = Request(url,method=method,headers={"Accept":"application/json","User-Agent":"Mozilla/5.0"})
    with urlopen(request,timeout=7) as response:
        raw = response.read(500_001)
    if len(raw) > 500_000:
        raise ValueError("官方数据超过读取上限")
    payload = json.loads(raw)
    if not isinstance(payload,dict) or payload.get("code") != 200:
        raise ValueError("官方数据未返回有效结果")
    return payload.get("data")


def sanchuang_deadline(message):
    pattern = r"团队注册报名时间为2026年11月0?1日\s*[—–－至-]\s*2027年(\d{1,2})月(\d{1,2})日"
    matches = re.findall(pattern,message) if isinstance(message,str) else []
    if len(matches) != 1:
        raise ValueError("三创赛报名时间或届次无法核实，请查看官网")
    month, day = map(int,matches[0])
    return date(2027,month,day).isoformat()


def software_news(data):
    rows = data.get("records") if isinstance(data,dict) else None
    if not isinstance(rows,list) or not rows:
        raise ValueError("软件测试大赛未返回公告列表，请查看官网")
    articles = []
    for row in rows:
        if (not isinstance(row,dict) or type(row.get("id")) is not int or row["id"] < 1
                or not isinstance(row.get("title"),str) or not row["title"].strip()
                or not isinstance(row.get("releaseTime"),str)):
            raise ValueError("软件测试大赛公告格式有变，请查看官网")
        released = date.fromisoformat(row["releaseTime"])
        articles.append((row["id"],row["title"].strip()[:200],released.isoformat()))
    return articles


def read_source(url):
    try:
        if url == CHUANZHI_LIST:
            tracks = chuanzhi_tracks({"code":200,"data":official_json(CHUANZHI_FEED)})
            return url, tracks, "", ""
        if url == SANCHUANG_HOME:
            return url, sanchuang_deadline(official_json(SANCHUANG_FEED)), "", ""
        if url == SOFTWARE_TEST_HOME:
            return url, software_news(official_json(SOFTWARE_NEWS_FEED,"POST")), "", ""
        html = fetch(url)
        page, plain = parse_page(html)
        if len(plain) < 90:
            raise ValueError("页面未提供可读正文")
        if re.search(r"抱歉.{0,8}在处理您的请求时|访问验证|enable javascript to continue",plain[:700],re.I):
            raise ValueError("页面需要访问验证或登录")
        if url in LISTS and not any(school_notice_url(url,href) for href,_ in page.links):
            raise ValueError("网页未返回可读取的公告列表，请打开学校原页核对")
        return url,page,plain,""
    except (OSError,ValueError,HTTPException) as exc:
        return url,None,"",str(exc)[:160]


def chuanzhi_tracks(payload):
    listing = payload.get("data") if isinstance(payload, dict) and payload.get("code") == 200 else None
    if not isinstance(listing, dict) or listing.get("id") != 10003:
        raise ValueError("传智杯赛道列表届次无法确认，请核对官网")
    rows = listing.get("competitionTracks")
    if not isinstance(rows, list):
        raise ValueError("传智杯官网未返回赛道列表")
    tracks = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("传智杯赛道格式有变，请核对官网")
        track_id, name, day, category = (row.get(k) for k in ("id","name","registEndTime","formType"))
        if (type(track_id) is not int or track_id < 1 or track_id in tracks or row.get("competitionId") != 10003
                or not isinstance(name,str) or not name.strip() or len(name) > 120
                or not isinstance(day,str) or not re.fullmatch(r"2026-\d{2}-\d{2}",day) or category not in (1,2)):
            raise ValueError("传智杯赛道或报名日期无法确认，请核对官网")
        date.fromisoformat(day)
        tracks[track_id] = (name.strip(), day, category)
    if not set(range(10035,10051)).issubset(tracks):
        raise ValueError("传智杯官网赛道列表不完整，已保留上次确认的期限")
    return tracks


def sync_chuanzhi_tracks(db, tracks, scan_id=None):
    events, _ = effective(db)
    added = changed = 0
    for track_id, (name, day, category) in tracks.items():
        group = "103-aigc-heritage" if track_id == 10043 else f"103-boxuegu-{track_id}"
        key = group + ":apply"
        url = f"{CHUANZHI_LIST}detail/?id={track_id}"
        if key in events:
            changed += int(apply_verified_date(db,key,day,scan_id=scan_id,source=url))
            continue
        details = dict(id=group,race=103,short="传智杯 · "+name,edition="2026 · 第九届传智杯",track=name,
                       scope="赛道官网 · 云大校内期限待核",eligibility="赛项资格和云大选拔要求待核。",
                       team="个人赛。" if category == 1 else "团队赛。人数和导师要求待核。",
                       materials="报名和作品材料要求待核。",url=url,entry=url)
        save_official_track(db,key,day,details)
        record_scan_item(db,scan_id,"track",details["short"],f"官网报名截止 {day}，云大校内期限待核。",url)
        added += notice(db,url,"official-track",details["short"],[103],f"官网报名截止 {day}，云大校内期限待核。")
    return added, changed


def digest(text):
    return sha256(text.encode()).hexdigest()


def clean_text(plain):
    return re.sub(r"(浏览次数|点击次数|已下载)\s*[:：]?\s*\d+|\d+\s*次下载","",plain)


def page_fingerprint(page, body):
    attachments = sorted({href for href,title in page.links
                          if "附件" in title or re.search(r"\.(pdf|docx?|xlsx?)(?:$|\?)",href,re.I)})
    return digest(body + "\n".join(attachments))


def summary(plain):
    lines = []
    for line in clean_text(plain).splitlines():
        if DATE_TEXT.search(line) and ACTION.search(line) and line not in lines:
            lines.append(line[:215])
        if len(lines) >= 8:
            break
    return "\n".join(lines) or "此网页有更新。未提取到可直接使用的日期，请核对原文及附件。"


def school_notice_url(base, href):
    try:
        dest = urljoin(base,href)
        parsed = urlparse(dest)
    except ValueError:
        return None
    if (parsed.scheme in ("http","https") and parsed.hostname in {"www.jwc.ynu.edu.cn","jwc.ynu.edu.cn","xkjs.ynu.edu.cn"}
            and (re.search(r"/info/\d+/\d+\.htm$",parsed.path) or "/NoticeBulletin/Detail/" in parsed.path)):
        return dest


def related_links(page, base):
    for href, title in page.links:
        if not title or not ACTION.search(title) or re.search(r"获奖名单|获奖公示|获奖结果|赛事报道|成绩公示",title):
            continue
        dest = school_notice_url(base,href)
        if not dest:
            continue
        ids = match_races(title)
        if ids or (REGISTRATION.search(title) and re.search(r"竞赛|大赛|挑战赛|杯",title)):
            yield dest,title,ids


def notice(db,url,signature,title,races,text,*,scan_id=None):
    cur = db.execute("INSERT OR IGNORE INTO notices(url,digest,title,races,summary,found) VALUES(?,?,?,?,?,?)",
                     (url,signature,title,json.dumps(sorted(races)),text,now().isoformat(timespec="minutes")))
    if cur.rowcount:
        record_scan_item(db,scan_id,"notice",title,text,url)
    return cur.rowcount


def update_checks(db, **values):
    db.executemany("INSERT OR REPLACE INTO settings VALUES(?,?)",[(k,str(v)) for k,v in values.items()])


def record_failure(db, url, stamp, error, scan_id=None):
    previous = db.execute("SELECT error FROM sources WHERE url=?",(url,)).fetchone()
    db.execute("INSERT INTO sources VALUES(?,NULL,?,?) ON CONFLICT(url) DO UPDATE SET checked=excluded.checked,error=excluded.error",
               (url,stamp,error))
    record_scan_item(db,scan_id,"failure",CRITICAL_SOURCES.get(url,urlparse(url).hostname or url),error,url)
    if url in CRITICAL_SOURCES and (not previous or not previous["error"]):
        races = {CHUANZHI_LIST:[103],SANCHUANG_HOME:[30],SOFTWARE_TEST_HOME:[94]}
        return notice(db,url,"source-failure:"+stamp,CRITICAL_SOURCES[url]+"暂无法核对",races.get(url,[]),error)
    return 0


def targets():
    mapping = {}
    for item in CATALOG:
        for link in item["links"]:
            mapping.setdefault(link["url"],set()).add(item["id"])
    for group in SERIES.values():
        for url in [group.get("watch",group["url"]),*[link["url"] for link in group.get("links",[])]]:
            mapping.setdefault(url,set()).add(group["race"])
    return mapping


def verified_candidates(url, plain):
    """Narrow rules only for dated statements in the original edition notices."""
    compact = re.sub(r"\s+","",plain)
    rules = []
    if url == "https://www.jwc.ynu.edu.cn/info/1009/4382.htm" and "第六届" in compact and "参赛回执" in compact:
        rules = [("10-2027:apply",r"参赛队伍需在"+FULL_DATE+r"前.{0,42}参赛回执提交",2026)]
    if url == "https://xkjs.ynu.edu.cn/XKJS/YNU/NoticeBulletin/Detail/ea0b0211-122f-43bd-86f1-d4087b1f4441" and "第十三届" in compact:
        rules = [("21-2027:apply",r"时间：2026年\d{1,2}月\d{1,2}日[—–-]()(\d{1,2})月(\d{1,2})日。报名系统",2026)]
    for key, pattern, expected_year in rules:
        matches = re.findall(pattern,compact)
        if len(matches) != 1:
            continue
        year, month, day = matches[0]
        try:
            if int(year or expected_year) == expected_year:
                yield key,date(expected_year,int(month),int(day)).isoformat()
        except ValueError:
            continue


def begin_scan():
    start = now()
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        running = db.execute("SELECT id,started FROM scan_runs WHERE status='running' ORDER BY id DESC LIMIT 1").fetchone()
        if running:
            if start-datetime.fromisoformat(running["started"]) < SCAN_LOCK_TTL:
                return running["id"],False
            db.execute("UPDATE scan_runs SET status='interrupted',problem=? WHERE id=?",
                       ("检查未完成。以下是中断前已记录的结果。",running["id"]))
        update_checks(db,scan_state="running",scan_started=start.isoformat(),scan_fault="")
        scan_id = db.execute("INSERT INTO scan_runs(started,status) VALUES(?,'running')",
                             (start.isoformat(),)).lastrowid
        return scan_id,True


@contextmanager
def checked_source(scan_id):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.execute("UPDATE scan_runs SET checked=checked+1 WHERE id=?",(scan_id,))


def run_scan(scan_id=None, *, publish_after=False):
    if scan_id is None:
        scan_id, started = begin_scan()
        if not started:
            return {"status":"running","id":scan_id}
    good = errors = new = changed = 0
    discovered = {}
    try:
        mapping = targets()
        critical = CRITICAL_SOURCES.keys() & (LISTS | mapping.keys())
        with database() as db:
            queued = {r[0]:set(json.loads(r[1])) for r in db.execute(
                "SELECT url,races FROM notices WHERE digest='listing' ORDER BY id DESC LIMIT 80")}
        for url,races in queued.items():
            if urlparse(url).hostname in {"www.jwc.ynu.edu.cn","jwc.ynu.edu.cn","xkjs.ynu.edu.cn"}:
                mapping.setdefault(url,set()).update(races)
        urls = sorted(critical) + sorted((LISTS | mapping.keys())-critical)
        with ThreadPoolExecutor(max_workers=7) as pool:
            for future in as_completed([pool.submit(read_source,url) for url in urls]):
                url,page,plain,error = future.result()
                stamp = now().isoformat()
                with checked_source(scan_id) as db:
                    old = db.execute("SELECT digest FROM sources WHERE url=?",(url,)).fetchone()
                    if error:
                        errors += 1
                        new += record_failure(db,url,stamp,error,scan_id)
                        continue
                    good += 1
                    if url == SANCHUANG_HOME:
                        changed += int(apply_verified_date(db,"30-2027:apply",page,scan_id=scan_id,source=url))
                        db.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,'')",(url,digest(page),stamp))
                        continue
                    if url == SOFTWARE_TEST_HOME:
                        for article, title, released in page:
                            if "软件测试大赛" not in title or not ACTION.search(title):
                                continue
                            source = f"https://www.mooctest.org/news_detail?new_id={article}"
                            new += notice(db,source,"official-news:"+digest(title+released),title,[94],
                                          f"官方发布于 {released}。报名、分组和截止时间请核对公告原文。",scan_id=scan_id)
                        db.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,'')",(url,digest(json.dumps(page)),stamp))
                        continue
                    if url == CHUANZHI_LIST:
                        existing_tracks = {int(d["url"].rsplit("=",1)[1]) for d in effective(db)[1].values()
                                           if d["id"].startswith("103-boxuegu-")}
                        if not existing_tracks.issubset(page):
                            good -= 1
                            errors += 1
                            new += record_failure(db,url,stamp,"传智杯赛道列表缺少已收录赛项，保留原日期，请核对官网",scan_id)
                            continue
                        added, updated = sync_chuanzhi_tracks(db,page,scan_id)
                        new += added
                        changed += updated
                        db.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,'')",
                                   (url,digest(json.dumps(page,sort_keys=True)),stamp))
                        continue
                    body = clean_text(plain)
                    fingerprint = page_fingerprint(page,body)
                    db.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,'')",(url,fingerprint,stamp))
                    if url in LISTS:
                        for dest,title,ids in related_links(page,url):
                            if dest in mapping:
                                continue
                            added = notice(db,dest,"listing",title,ids,
                                           "日期、资格和材料请核对公告正文及附件。" if ids else
                                           "云大公告发现报名线索，尚未匹配学校目录条目。请核对赛事身份和截止日期。",scan_id=scan_id)
                            new += added
                            if added:
                                discovered[dest] = ids
                    elif old and old[0] and old[0] != fingerprint:
                        ids = mapping[url]
                        title = "、".join(r["name"] for r in CATALOG if r["id"] in ids) or urlparse(url).hostname or url
                        description = summary(body)
                        record_scan_item(db,scan_id,"source",title,description,url)
                        new += notice(db,url,fingerprint,title+"：来源有更新",ids,description)
                    if url not in LISTS:
                        if url in queued:
                            db.execute("UPDATE notices SET summary=? WHERE url=? AND digest='listing'",(summary(body),url))
                        for key,day in verified_candidates(url,body):
                            changed += int(apply_verified_date(db,key,day,scan_id=scan_id,source=url))
            details = list(discovered)[:30]
            urls.extend(details)
            for future in as_completed([pool.submit(read_source,url) for url in details]):
                url,page,plain,error = future.result()
                with checked_source(scan_id) as db:
                    stamp = now().isoformat()
                    if error:
                        errors += 1
                        new += record_failure(db,url,stamp,error,scan_id)
                        continue
                    good += 1
                    body = clean_text(plain)
                    db.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,'')",(url,page_fingerprint(page,body),stamp))
                    db.execute("UPDATE notices SET summary=? WHERE url=? AND digest='listing'",(summary(body),url))
    except Exception:
        with database() as db:
            problem = "检查意外中断。以下是中断前已记录的结果。"
            db.execute("UPDATE scan_runs SET finished=?,status='failed',problem=? WHERE id=?",
                       (now().isoformat(),problem,scan_id))
            update_checks(db,scan_state="failed",scan_fault=problem)
        raise
    else:
        if publish_after:
            from receive_feedback import pull
            with database() as db:
                saved_cursor = db.execute("SELECT value FROM settings WHERE key='feedback_cursor'").fetchone()
            feedback_status, feedback_items, cursor = pull(saved_cursor[0] if saved_cursor else "")
            if good:
                from publish_web import publish
                publish_status, publish_message, public_release = publish(scan_id)
            else:
                publish_status = "skipped"
                publish_message = "没有成功读取公告来源，这次未向手机网页发布。"
                public_release = None
        with database() as db:
            if publish_after:
                db.execute("INSERT INTO scan_publications VALUES(?,?,?)", (scan_id,publish_status,publish_message))
                db.execute("INSERT INTO scan_delivery VALUES(?,?,?)",
                           (scan_id,json.dumps(public_release,ensure_ascii=False),feedback_status))
                db.executemany("INSERT OR IGNORE INTO feedback_messages VALUES(?,?,?,?)",
                               [(item["id"],scan_id,item["received"],item["message"]) for item in feedback_items])
                update_checks(db,feedback_cursor=cursor)
            finished = now().isoformat()
            db.execute("UPDATE scan_runs SET finished=?,status='finished' WHERE id=?",(finished,scan_id))
            update_checks(db,scan_state="finished",scan_finished=finished,scan_ok=good,
                          scan_errors=errors,scan_total=len(urls),scan_new=new,scan_changed=changed)
    result = {"status":"finished","checked":good,"errors":errors,"new":new,"changed":changed}
    if publish_after:
        result.update(publish_status=publish_status,publish_message=publish_message)
    return result
