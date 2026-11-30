import json
import sys
import tempfile
import threading
import unittest
from datetime import date, datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import calendar_app as app
import export_web
import publish_web
import watch_sources as watch


class CalendarTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        state = patch.object(app, "STATE", Path(self.temp.name) / "test.sqlite3")
        state.start()
        self.addCleanup(state.stop)
        app.init_db()

    def at(self, value):
        return datetime.fromisoformat(value).replace(tzinfo=app.BEIJING)

    def test_directory_complete_and_seed_qualified(self):
        self.assertEqual({x["id"] for x in app.CATALOG}, set(range(1, 112)))
        self.assertTrue(all("tier" not in x and "organizer" not in x for x in app.CATALOG))
        self.assertTrue(all(e["race"] in app.CATALOG_IDS for e in app.SEED.values()))
        self.assertEqual({e["date"] for e in app.SEED.values() if e["race"] == 10}, {"2026-11-30"})
        self.assertEqual(app.SEED["95-ai:apply"]["date"], "2026-11-13")
        self.assertEqual(app.shift_month(date(2027, 3, 31), -1), date(2027, 2, 28))

    def test_reminders_follow_time_and_enrollment(self):
        with app.database() as db:
            def due(stamp):
                return {x["event"]:x["slot"] for x in app.due_items(db, self.at(stamp))}
            self.assertEqual(due("2026-11-12T10:00")["95-ai:apply"], "week")
            self.assertEqual(due("2026-11-12T10:00")["110-autumn:apply"], "month")
            self.assertNotIn("14-undergrad:quiz",due("2026-11-12T10:00"))
            db.execute("INSERT INTO enrollment VALUES(?,1)", ("14-undergrad",))
            self.assertIn("14-undergrad:quiz",due("2026-11-12T10:00"))
            self.assertIn("110-autumn:apply",due("2026-11-20T16:59"))
            self.assertNotIn("110-autumn:apply",due("2026-11-20T17:00"))
            self.assertIn("13-science:apply",due("2027-01-15T23:59"))
            self.assertNotIn("13-science:apply",due("2027-01-16T00:00"))
            db.execute("INSERT INTO progress VALUES(?,1)", ("14-undergrad:quiz",))
            self.assertNotIn("14-undergrad:quiz",due("2026-11-12T10:00"))

    def test_advancement_unlocks_one_round_at_a_time(self):
        with app.database() as db:
            events, _ = app.effective(db)
            self.assertEqual(events["29-keyun:region"]["stage"],2)
            self.assertEqual(events["29-keyun:final"]["stage"],3)
            def ids(day):
                return {x["event"] for x in app.due_items(db,self.at(day+"T10:00"))}
            db.execute("INSERT INTO enrollment VALUES('29-keyun',1)")
            self.assertNotIn("29-keyun:region",ids("2026-11-20"))
            app.set_advancement(db,events,"29-keyun",True)
            self.assertNotIn("29-keyun:region",ids("2026-11-20"))
            self.assertNotIn("29-keyun:final",ids("2026-11-20"))
            app.set_advancement(db,events,"29-keyun",True)
            self.assertEqual(app.to_public(db)["advancement"]["29-keyun"],3)
            self.assertNotIn("29-keyun:final",ids("2026-11-20"))
            app.set_advancement(db,events,"29-keyun",False)
            self.assertNotIn("29-keyun:final",ids("2026-11-20"))
            self.assertEqual(app.to_public(db)["advancement"]["29-keyun"],2)
            self.assertNotIn("21-2027:open",ids("2026-11-17"))

    def test_reminders_send_each_slot_once_and_dont_mark_failed_delivery(self):
        with patch.object(app,"now",return_value=self.at("2026-11-12T10:00")), patch.object(app,"show_notice",return_value=False):
            self.assertEqual(app.dispatch_reminders(),0)
        with patch.object(app,"now",return_value=self.at("2026-11-12T10:00")), patch.object(app,"show_notice",return_value=True):
            self.assertGreater(app.dispatch_reminders(),0)
            self.assertEqual(app.dispatch_reminders(),0)
        with patch.object(app,"now",return_value=self.at("2026-11-16T10:00")), patch.object(app,"show_notice",return_value=True):
            app.dispatch_reminders()
        with app.database() as db:
            self.assertEqual({r[0] for r in db.execute("SELECT slot FROM reminders WHERE event='110-autumn:apply'")}, {"month","week"})
            watch.notice(db,"https://example.test","new","Test",[10],"Example.")
        with patch.object(app,"now",return_value=self.at("2026-11-16T10:00")), patch.object(app,"show_notice",return_value=True) as sent:
            self.assertEqual(app.dispatch_reminders(),1)
            self.assertIn("新公告",sent.call_args.args[1])

    def test_change_history_and_manual_override(self):
        with app.database() as db:
            key = "10-2027:apply"
            self.assertTrue(app.apply_verified_date(db,key,"2026-12-02"))
            app.save_event(db,dict(id=key,date="2026-12-03",time="17:00",label="校内回执截止",kind="deadline"))
            self.assertFalse(app.apply_verified_date(db,key,"2026-12-04"))
            snapshot = app.to_public(db)
            self.assertEqual(snapshot["changes"][0]["new_date"],"2026-12-03 17:00")
            self.assertEqual(len(snapshot["changes"]),2)
            self.assertEqual(app.effective(db)[0][key]["date"],"2026-12-03")

    def test_public_export_includes_official_updates_without_personal_edits(self):
        with app.database() as db:
            app.apply_verified_date(db,"30-2027:apply","2027-01-22")
            app.save_event(db,dict(id="30-2027:apply",date="2027-01-25",time="",label="私人测试记录",kind="deadline"))
            app.save_event(db,dict(id="10-2027:apply",date="2026-12-03",time="",label="私人测试记录",kind="deadline"))
            db.execute("INSERT INTO enrollment VALUES('30-2027',1)")
        encoded = export_web.public_snapshot()
        snapshot = json.loads(encoded)
        events = {e["id"]:e for e in snapshot["events"]}
        self.assertEqual(events["30-2027:apply"]["date"],"2027-01-22")
        self.assertEqual(events["10-2027:apply"]["date"],app.SEED["10-2027:apply"]["date"])
        self.assertNotIn("enrolled",snapshot)
        self.assertNotIn("私人测试记录",encoded)

    def test_public_diff_compares_against_last_published_dates(self):
        previous = export_web.build_public_data()
        self.assertEqual(publish_web.release_changes(previous,previous),[])
        with app.database() as db:
            app.apply_verified_date(db,"30-2027:apply","2027-01-22")
            app.apply_verified_date(db,"30-2027:apply","2027-01-24")
        current = export_web.build_public_data()
        change, = publish_web.release_changes(previous,current)
        self.assertEqual((change["before"],change["after"]),("2027-01-20","2027-01-24"))
        with self.assertRaises(publish_web.PublicationError):
            publish_web.release_changes(current,previous)

    def test_failed_shared_source_names_each_contest_in_public_log(self):
        scan_id, _ = watch.begin_scan()
        with app.database() as db:
            app.record_scan_item(db,scan_id,"failure","ssyth.cubec.org.cn","mock private error",
                                 "https://ssyth.cubec.org.cn/")
        issue, = export_web.build_public_data(scan_id)["public_scan"]["items"]
        self.assertEqual([row["name"] for row in issue["competitions"]],
                         [app.CATALOG_BY_ID[key]["name"] for key in (86,87,92)])
        self.assertTrue(all(row["summary"] and row["url"] for row in issue["competitions"]))
        self.assertNotIn("mock private error",issue["detail"])
        del issue["competitions"]
        with app.database() as db:
            db.execute("UPDATE scan_runs SET status='finished' WHERE id=?", (scan_id,))
            db.execute("INSERT INTO scan_delivery VALUES(?,?,?)",
                       (scan_id,json.dumps({"scan":{"items":[issue]}}),""))
            legacy = app.scan_logs(db,scan_id)["public_release"]["scan"]["items"][0]
        self.assertEqual(len(legacy["competitions"]),3)
        self.assertTrue(all(contest["summary"] for contest in legacy["competitions"]))

    def test_public_history_contains_only_reviewable_source_changes(self):
        with app.database() as db:
            db.executemany("INSERT INTO scan_runs(id,started,status) VALUES(?,?,?)",
                           [(1,"2026-11-25T09:00:00+08:00","finished"),
                            (2,"2026-11-27T09:00:00+08:00","running")])
            app.record_scan_item(db,1,"source","Earlier", "First change", "https://example.org/")
            app.record_scan_item(db,2,"source","Latest", "New change", "https://example.org/news")
            app.record_scan_item(db,2,"source","Secret", "Never public", "https://example.org/?token=private")
            app.record_scan_item(db,2,"failure","Failure", "Never in history", "https://example.org/")
            history = export_web.public_history(db,2)
        self.assertEqual([entry["items"][0]["title"] for entry in history],["Latest","Earlier"])
        self.assertEqual([len(entry["items"]) for entry in history],[1,1])

    def test_watch_only_updates_exact_rule_and_reports_access_failures(self):
        url = "https://www.jwc.ynu.edu.cn/info/1009/4382.htm"
        self.assertEqual(list(watch.verified_candidates(url,"第六届。参赛队伍需在2025年11月30日前完成参赛回执提交。")),[])
        self.assertEqual(list(watch.verified_candidates(url,"第六届。参赛队伍需在2026年12月2日前完成参赛回执提交。")),[("10-2027:apply","2026-12-02")])
        base = "https://www.jwc.ynu.edu.cn/sjjxk.htm"
        blocked = "https://example.test/"
        fixture = ('<a href="/info/1009/9999.htm" title>关于组织参加蓝桥杯的通知</a>'
                   '<a href="/info/1009/9998.htm">蓝桥杯获奖名单</a><a href>占位链接</a>'
                   '<a href="http://[oops">蓝桥杯报名通知</a>')
        def read(target):
            if target == base:
                return target,*watch.parse_page(fixture),""
            if target == blocked:
                return target,None,"","offline"
            return target,*watch.parse_page("<p>蓝桥杯报名延期到2026年12月20日，资格以通知为准。</p>"),""
        with patch.object(watch,"LISTS",{base}), patch.object(watch,"targets",return_value={blocked:{1}}), patch.object(watch,"read_source",side_effect=read):
            self.assertEqual(watch.run_scan(),dict(status="finished",checked=2,errors=1,new=1,changed=0))
            self.assertEqual(watch.run_scan()["new"],0)
        with app.database() as db:
            snapshot=app.to_public(db)
            self.assertEqual(snapshot["notices"][0]["races"],[102])
            self.assertIn("12月20日",snapshot["notices"][0]["summary"])
            self.assertEqual(snapshot["checks"]["scan_errors"],"1")
            self.assertEqual(app.effective(db)[0]["102-software:apply"]["date"],"2026-12-18")

    def test_chuanzhi_feed_adds_tracks_and_preserves_manual_deadlines(self):
        rows = [dict(id=i,competitionId=10003,name=f"赛项 {i}",registEndTime="2026-11-18",formType=2)
                for i in range(10035,10052)]
        payload = dict(code=200,data=dict(id=10003,competitionTracks=rows))
        rows[10044-10035]["registEndTime"] = "2026-11-23"
        tracks = watch.chuanzhi_tracks(payload)
        new_key = "103-boxuegu-10051:apply"
        with app.database() as db:
            self.assertEqual(watch.sync_chuanzhi_tracks(db,tracks),(1,0))
            tracks[10051] = ("新赛项","2026-11-19",2)
            self.assertEqual(watch.sync_chuanzhi_tracks(db,tracks),(0,1))
            events, groups = app.effective(db)
            self.assertEqual(events[new_key]["date"],"2026-11-19")
            self.assertEqual(groups["103-boxuegu-10051"]["team"],"团队赛。人数和导师要求待核。")
            app.save_event(db,dict(id=new_key,date="2026-11-20",time="",label="校内报名截止",kind="deadline"))
            self.assertEqual(watch.sync_chuanzhi_tracks(db,tracks),(0,0))
            self.assertEqual(app.effective(db)[0][new_key]["date"],"2026-11-20")
        payload["data"]["competitionTracks"] = rows[1:]
        with self.assertRaises(ValueError):
            watch.chuanzhi_tracks(payload)

    def test_manual_refresh_can_retry_a_source_immediately(self):
        url = watch.CHUANZHI_LIST
        at = self.at("2026-11-19T10:00")
        full_check = self.at("2026-11-19T09:00").isoformat()
        with app.database() as db:
            watch.update_checks(db,scan_finished=full_check,scan_ok=5)
        with patch.object(watch,"LISTS",set()), patch.object(watch,"targets",return_value={url:{103}}), \
                patch.object(watch,"now",return_value=at), patch.object(watch,"read_source",return_value=(url,None,"","来源结构有变")) as read:
            self.assertEqual(watch.run_scan()["errors"],1)
            self.assertEqual(watch.run_scan()["new"],0)
            self.assertEqual(read.call_count,2)
        with app.database() as db, patch.object(app,"now",return_value=at):
            public = app.to_public(db)
            self.assertEqual(public["checks"]["scan_finished"],at.isoformat())
            self.assertEqual(public["coverage"]["failed"][0]["url"],url)
            self.assertEqual(public["notices"][0]["title"],"传智杯官方赛道暂无法核对")
            self.assertEqual(len(public["notices"]),1)
        tracks = {i:("赛项", "2026-11-23" if i==10044 else "2026-11-18", 2) for i in range(10035,10051)}
        with patch.object(watch,"LISTS",set()), patch.object(watch,"targets",return_value={url:{103}}), \
                patch.object(watch,"now",return_value=at), \
                patch.object(watch,"read_source",return_value=(url,tracks,"","")):
            self.assertEqual(watch.run_scan()["checked"],1)
        with app.database() as db:
            self.assertEqual(app.to_public(db)["coverage"]["failed"],[])

    def test_unmatched_registration_notice_is_kept_and_shell_is_flagged(self):
        base = "https://www.jwc.ynu.edu.cn/sjjxk.htm"
        href = "/info/1009/9999.htm"
        fixture = '<a href="'+href+'">全国大学生创新体验竞赛报名通知</a>'
        page, plain = watch.parse_page(fixture)
        self.assertEqual(list(watch.related_links(page,base)),[("https://www.jwc.ynu.edu.cn"+href,plain,[])])
        with patch.object(watch,"LISTS",{base}), patch.object(watch,"targets",return_value={}), \
                patch.object(watch,"read_source",side_effect=[(base,page,plain,""),
                    ("https://www.jwc.ynu.edu.cn"+href,page,"报名截止2026年12月20日","")]):
            self.assertEqual(watch.run_scan()["new"],1)
        with app.database() as db:
            self.assertEqual(app.to_public(db)["notices"][0]["races"],[])
        with patch.object(watch,"fetch",return_value="<p>"+"教务处栏目导航"*20+"</p>"):
            self.assertIn("未返回可读取的公告列表",watch.read_source(base)[3])

    def test_local_http_rejects_cross_origin_and_keeps_progress(self):
        server = app.ThreadingHTTPServer(("127.0.0.1",0),app.Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = "http://127.0.0.1:"+str(server.server_port)
        open_local = build_opener(ProxyHandler({})).open
        def get(path):
            with open_local(base+path,timeout=4) as response:
                return json.load(response)
        def post(origin):
            req=Request(base+"/api/progress",data=b'{"id":"95-ai:apply","value":true}',
                        headers={"Origin":origin,"Content-Type":"application/json"})
            with open_local(req,timeout=4) as response:
                return json.load(response)
        with self.assertRaises(HTTPError) as exc:
            post("https://example.test")
        self.assertEqual(exc.exception.code,403)
        self.assertTrue(post(base)["ok"])
        self.assertIn("95-ai:apply",get("/api/calendar")["done"])
        with open_local(base+"/app.js",timeout=4) as response:
            self.assertIn("javascript",response.headers.get("Content-Type"))

    def test_structured_sources_validate_deadlines_and_keep_news_for_review(self):
        self.assertEqual(watch.sanchuang_deadline("团队注册报名时间为2026年11月01日-2027年1月20日。"),"2027-01-20")
        with self.assertRaises(ValueError):
            watch.sanchuang_deadline("团队注册报名时间为2027年11月01日-2028年1月20日。")
        with self.assertRaises(ValueError):
            watch.software_news({"records":[]})
        articles = watch.software_news({"records":[{"id":185,"title":"全国大学生软件测试大赛报名通知","releaseTime":"2026-10-16"}]})
        with patch.object(watch,"LISTS",set()), \
                patch.object(watch,"targets",return_value={watch.SANCHUANG_HOME:{30},watch.SOFTWARE_TEST_HOME:{94}}), \
                patch.object(watch,"read_source",side_effect=lambda url: (url,"2027-01-22" if url==watch.SANCHUANG_HOME else articles,"","")):
            self.assertEqual(watch.run_scan(),dict(status="finished",checked=2,errors=0,new=1,changed=1))
            self.assertEqual(watch.run_scan()["new"],0)
        with app.database() as db:
            public = app.to_public(db)
            self.assertEqual(app.effective(db)[0]["30-2027:apply"]["date"],"2027-01-22")
            self.assertEqual(public["notices"][0]["races"],[94])
            self.assertTrue(public["notices"][0]["url"].endswith("new_id=185"))
            second, first = app.scan_logs(db)
            self.assertEqual((second["notices"],second["dates"],second["checked"]),(0,0,2))
            self.assertEqual((first["notices"],first["dates"],first["checked"]),(1,1,2))
            details = app.scan_logs(db,first["id"])["items"]
            self.assertIn("2027-01-20 → 2027-01-22",[row["detail"] for row in details])


if __name__ == "__main__":
    unittest.main()
