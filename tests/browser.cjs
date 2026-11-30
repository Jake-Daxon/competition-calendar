// Optional browser smoke test. Uses a separate database and an ephemeral port.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { chromium } = require("playwright");

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ynu-calendar-ui-"));
  const root = path.resolve(__dirname, "..");
  const scannerFixture = `
import shutil
import calendar_app as app
import publish_web as public
import receive_feedback as inbox
from export_web import build_public_data
import watch_sources as watch

landing = app.STATE.with_name("index.html")
baseline = build_public_data()
public.CONFIG = app.STATE.with_name("oss-config")
public.CONFIG.touch()
public.shutil.which = lambda _tool: "mock-ossutil"
def fixture_website():
    if not landing.exists():
        return baseline
    import json
    return json.loads(public.SNAPSHOT_ELEMENT.search(landing.read_text(encoding="utf-8"))[1])
public.read_website = fixture_website
public.upload = lambda tool, path: shutil.copyfile(path, landing)
inbox.pull = lambda cursor: ("已检查意见反馈。", [{"id":"b"*32,"message":"反馈测试：日历很好找","received":"2026-11-27T13:42:00+08:00"}], "")
public.feedback_settings = lambda: {"url":"https://fixture.cn-hongkong.fcapp.run/"}

blocked = "https://unavailable.example/"
watch.LISTS = set()
watch.targets = lambda: {watch.SANCHUANG_HOME:{30}, watch.SOFTWARE_TEST_HOME:{94}, blocked:{35}}
def fixture_read(url):
    if url == watch.SANCHUANG_HOME:
        return url, "2027-01-22", "", ""
    if url == watch.SOFTWARE_TEST_HOME:
        return url, [(185,"全国大学生软件测试大赛报名通知","2026-11-13")], "", ""
    return url, None, "", "测试来源暂时无法访问"

watch.read_source = fixture_read
record = watch.record_scan_item
def record_fixture(db, scan_id, kind, title, detail, url):
    record(db,scan_id,kind,title,detail,url)
    if kind == "notice":
        record(db,scan_id,"track","旧赛项不应出现在手机","官网报名截止 2026-11-23","https://www.ynu.edu.cn/")
        record(db,scan_id,"source","测试：竞赛官网有新内容","历史回查文字","https://www.ynu.edu.cn/")
watch.record_scan_item = record_fixture
app.main()
`;
  const proc = spawn(process.env.YNU_CALENDAR_PYTHON || "python", [
    "-B", "-c", scannerFixture, "--port", "0"
  ], {cwd:root,env:{...process.env,YNU_CALENDAR_DB:path.join(temp,"browser.sqlite3")},windowsHide:true});
  let browser;
  try {
    proc.stderr.pipe(process.stderr);
    const [line] = await Promise.race([once(proc.stdout,"data"),
      once(proc,"exit").then(([code]) => { throw Error("Calendar exited: "+code); })]);
    const url = line.toString().trim();
    browser = await chromium.launch({channel:"msedge",headless:true,chromiumSandbox:true,args:["--no-proxy-server"]});
    const page = await browser.newPage({viewport:{width:1440,height:1000},locale:"zh-CN"});
    await page.route("**/api/calendar",async route => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({response,json:{...json,today:"2026-11-13",time:"10:00"}});
    });
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector("#calendar .day.today");
    assert.match(await page.locator("#coverage-summary").textContent(),/重点来源未核实 5 个/);
    await page.locator("#review-coverage").click();
    assert.equal(await page.locator("#critical-sources article").count(),5);
    assert.match(await page.locator("#critical-sources").textContent(),/传智杯官方赛道.*还未检查/);
    await page.locator('[data-view="calendar"]').click();
    assert.equal(await page.locator("#total").textContent(),"111");
    assert.equal(await page.locator('[data-mode="prep"]').getAttribute("aria-pressed"),"true");
    assert.match(await page.locator("#timeline").textContent(),/参赛资格.*组队和导师.*材料与要求/s);
    const dates = await page.locator(".timeline-date time").evaluateAll(nodes=>nodes.map(n=>n.dateTime));
    assert.ok(dates.length > 4);
    assert.deepEqual(dates,[...dates].sort());
    const totalRows = await page.locator("[data-timeline]").count();
    assert.equal(await page.locator(".hero-art img").evaluate(img=>img.complete && img.naturalWidth>0),true);
    const huawei=page.locator('[data-timeline="69-innov:apply"]');
    const heritage=page.locator('[data-timeline="103-aigc-heritage:apply"]');
    assert.match(await heritage.locator(".timeline-action").textContent(),/11月18日 赛道官网报名截止/);
    assert.equal(await page.locator('#agenda-2026-11-18 [data-timeline^="103-"]').count(),15);
    assert.equal(await page.locator('#agenda-2026-11-23 [data-timeline^="103-"]').count(),1);
    assert.match(await page.locator('[data-day="2026-11-18"]').textContent(),/另 13 项/);
    assert.match(await huawei.locator(".timeline-action").textContent(),/11月30日 报名截止.*公告未列具体时刻/);
    assert.equal(await huawei.locator(".deadline-status").textContent(),"距最后期限还有 17 天");
    assert.equal(await page.locator('[data-timeline="21-2027:open"]').count(),0);
    assert.equal(await page.locator('[data-timeline="94-ai:final"]').count(),0);
    await page.locator('[data-event="95-ai:apply"]').click();
    assert.equal(await page.locator("[data-timeline].is-selected").getAttribute("data-timeline"),"95-ai:apply");
    assert.equal(await page.locator("[data-timeline]").count(),totalRows);
    await page.locator('[data-event="95-media:apply"]').click();
    assert.equal(await page.locator("[data-timeline].is-selected").getAttribute("data-timeline"),"95-media:apply");
    if (process.env.YNU_CALENDAR_SCREENSHOT) {
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:process.env.YNU_CALENDAR_SCREENSHOT,animations:"disabled"});
    }
    await page.locator('[data-mode="month"]').click();
    assert.equal(await page.locator('[data-mode="month"]').getAttribute("aria-pressed"),"true");
    assert.equal((await page.locator("#calendar .day").count())%7,0);
    await page.locator("#calendar-pending").click();
    assert.equal(await page.locator(".catalog-row").count(),94);
    const forecast = page.locator('[data-section="forecast"] [data-race="19"]');
    assert.match(await forecast.locator(".catalog-when").textContent(),/2027 年 5 月起关注/);
    assert.match(await page.locator('[data-section="official"] [data-race="4"] .catalog-when').textContent(),/2026 年 10 月启动/);
    assert.equal(await forecast.locator("details").getAttribute("open"),null);
    await page.locator('[data-view="catalog"]').click();
    assert.equal(await page.locator(".catalog-row").count(),111);
    const upcoming = await page.locator('[data-section="soon"] .catalog-when').allTextContents();
    const datesInCatalog = upcoming.map(t=>t.slice(0,10));
    assert.deepEqual(datesInCatalog,[...datesInCatalog].sort());
    for (const query of ["传智杯","AIGC传统非遗创新设计挑战赛"]) {
      await page.locator("#search").fill(query);
      assert.equal(await page.locator(".catalog-row").count(),1);
      assert.equal(await page.locator('[data-race="103"] [data-node^="103-"]').count(),16);
    }
    await page.locator("#search").fill("94");
    await page.locator('#catalog-view [data-race="94"] summary').click();
    await page.locator('[data-enroll="94-ai"]').click();
    await page.getByRole("button",{name:"✓ 已报名 · 撤销",exact:true}).waitFor();
    assert.equal(await page.locator('[data-node="94-ai:prelim"]').count(),0);
    assert.equal(await page.locator('[data-node="94-ai:final"]').count(),0);
    await page.locator('[data-advance="94-ai"]').click();
    await page.locator('#catalog-view [data-revert="94-ai"]').waitFor();
    assert.equal(await page.locator('[data-node="94-ai:final"]').count(),0);
    await page.locator('#catalog-view [data-revert="94-ai"]').click();
    await page.locator('[data-view="catalog"]').click();
    await page.locator("#search").fill("95");
    assert.equal(await page.locator(".catalog-row").count(),1);
    assert.match(await page.locator('[data-race="95"]').textContent(),/报名/);
    await page.locator('[data-node="95-ai:apply"]').click();
    assert.match(await page.locator(".timeline-item.is-selected").textContent(),/报名和作品提交同日截止/);
    await page.locator(".timeline-item.is-selected summary").click();
    await page.locator('[data-progress="95-ai:apply"]').click();
    await page.getByRole("button",{name:"撤销完成"}).waitFor();
    await page.reload();
    await page.locator('[data-timeline="95-ai:apply"] summary').click();
    await page.locator('[data-timeline="95-ai:apply"]').getByRole("button",{name:"撤销完成"}).waitFor();
    await page.locator("#add-event").click();
    await page.locator("#race-input").selectOption("2");
    await page.locator('[name="label"]').fill("浏览器测试 · 校内截止");
    await page.locator('[name="url"]').fill("https://www.ynu.edu.cn/");
    await page.getByRole("button",{name:"保存到日历"}).click();
    await page.locator(".timeline-item.is-selected").getByText(/浏览器测试 · 校内截止/).waitFor();
    await page.locator('[data-view="updates"]').click();
    assert.match(await page.locator("#scan-status").textContent(),/还没有完成手动检查/);
    await page.setViewportSize({width:390,height:844});
    await page.locator('[data-view="calendar"]').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
    assert.equal(await page.locator('[data-timeline="95-ai:apply"] > .detail-grid').isVisible(),true);
    await page.locator("#calendar-check-now").click();
    const logDialog = page.getByRole("dialog",{name:"本次更新结果"});
    await logDialog.waitFor();
    assert.match(await logDialog.textContent(),/新增公告 1/);
    assert.match(await logDialog.textContent(),/日期更正 1/);
    assert.match(await logDialog.textContent(),/读取失败 1/);
    assert.match(await logDialog.textContent(),/2027-01-20 → 2027-01-22/);
    assert.match(await logDialog.textContent(),/已同步最新公告检查记录/);
    assert.match(await logDialog.textContent(),/手机网页显示的更新/);
    const sharedSummary = await logDialog.locator('#scan-log-content > details').first().textContent();
    await fs.copyFile(path.join(temp,"index.html"),path.join(temp,"first-public.html"));
    await logDialog.getByText("反馈测试：日历很好找").waitFor();
    const [download] = await Promise.all([page.waitForEvent("download"),page.locator("#download-scan-log").click()]);
    assert.match(await fs.readFile(await download.path(),"utf8"),/测试来源暂时无法访问/);
    await page.locator("#close-scan-log").click();
    await page.locator("#calendar-check-now").click();
    await logDialog.getByText("成功读取的来源暂无变化。").waitFor();
    await logDialog.getByText(/已同步最新公告检查记录/).waitFor();
    await logDialog.getByText("新增意见反馈 0 条").waitFor();
    await page.reload();
    await page.locator('#calendar-view [data-scan-history]').click();
    await page.locator('[data-scan-id="1"]').waitFor();
    assert.equal(await page.locator("[data-scan-id]").count(),2);
    await page.locator('[data-scan-id="1"]').click();
    await logDialog.waitFor();
    assert.match(await logDialog.textContent(),/2027-01-20 → 2027-01-22/);
    const phone = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    phone.on("pageerror",e=>errors.push(e.message));
    await phone.clock.setFixedTime(new Date("2026-11-27T05:00:00Z"));
    await phone.route("**/published",route=>route.fulfill({path:path.join(temp,"first-public.html"),contentType:"text/html; charset=utf-8"}));
    await phone.route("https://fixture.cn-hongkong.fcapp.run/",route=>{
      assert.equal(JSON.parse(route.request().postData()).message,"手机测试反馈");
      return route.fulfill({json:{accepted:true},headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await phone.goto(url+"/published");
    const update = phone.getByRole("dialog",{name:"最近公告检查记录"});
    await update.waitFor();
    assert.equal(await update.getByText("2027-01-20 → 2027-01-22").count(),1);
    assert.match(await update.textContent(),/新增公告 1/);
    assert.match(sharedSummary,/全国大学生软件测试大赛报名通知/);
    assert.equal(await update.getByText("旧赛项不应出现在手机").count(),0);
    assert.ok(await update.getByRole("link",{name:"打开来源"}).count()>0);
    await update.getByText("读取失败 1 项",{exact:true}).click();
    await update.getByText("面向外国中文学习者",{exact:false}).waitFor();
    assert.equal(await update.getByRole("link",{name:"打开原来源"}).getAttribute("href"),"https://unavailable.example/");
    assert.equal(await update.getByRole("link",{name:"查看简介依据"}).getAttribute("href"),"https://bridge.chinese.cn/wap/index/pc/gushi_huigu.html");
    assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
    assert.doesNotMatch(await phone.content(),/浏览器测试 · 校内截止|测试来源暂时无法访问/);
    await phone.locator("#close-scan-log").click();
    await phone.reload();
    assert.equal(await update.isVisible(),false);
    await phone.locator("#coverage-banner").getByRole("button",{name:"查看更新",exact:true}).click();
    await update.waitFor();
    assert.doesNotMatch(await phone.content(),/反馈测试：日历很好找/);
    await phone.locator("#close-scan-log").click();
    await phone.getByText("若有新的创意请联系qq2163680532，可邮箱，采纳有偿！").waitFor();
    assert.equal(await phone.locator("#public-contact").evaluate(node=>getComputedStyle(node).fontWeight),"800");
    assert.doesNotMatch(await phone.locator("#forecast-strip").textContent(),/职业规划大赛/);
    assert.match(await phone.locator("#forecast-strip").textContent(),/预计公布报名消息/);
    const past = phone.locator('[data-timeline="95-code:apply"]');
    assert.match(await past.getAttribute("class"),/is-expired/);
    assert.equal(await past.evaluate(node=>getComputedStyle(node).filter),"grayscale(1)");
    const newColors = await phone.locator('#agenda-2026-11-30 .timeline-item').evaluateAll(nodes=>
      nodes.map(node=>getComputedStyle(node).backgroundColor));
    assert.ok(newColors.length>1);
    assert.equal(new Set(newColors).size,newColors.length);
    await phone.getByRole("button",{name:"意见反馈",exact:true}).click();
    assert.equal(await phone.getByRole("link",{name:"打开 QQ 邮箱"}).getAttribute("href"),"https://mail.qq.com/");
    assert.equal(await phone.getByRole("link",{name:"用邮件应用写信"}).getAttribute("href"),"mailto:2163680532@qq.com");
    await phone.evaluate(()=>{
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async address=>{window.copiedAddress=address;}}});
    });
    await phone.getByRole("button",{name:"复制收件人"}).click();
    await phone.getByText("收件人已复制。").waitFor();
    assert.equal(await phone.evaluate(()=>window.copiedAddress),"2163680532@qq.com");
    await phone.getByLabel("你想告诉我们什么？").fill("手机测试反馈");
    await phone.getByRole("button",{name:"发送反馈"}).click();
    await phone.getByText("已收到，谢谢你的反馈。").waitFor();
    await phone.getByRole("button",{name:"关闭意见反馈"}).click();
    await phone.setViewportSize({width:320,height:780});
    assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const historyButton = phone.getByRole("button",{name:"历史检查变化记录",exact:true});
    assert.ok((await historyButton.boundingBox()).x < (await phone.locator('[data-view="catalog"]').boundingBox()).x);
    await historyButton.click();
    const history = phone.getByRole("dialog",{name:"历史检查变化记录"});
    const batch = history.locator(".history-run").first();
    assert.equal(await batch.getByText("历史回查文字").isVisible(),false);
    await batch.locator("summary").click();
    await batch.getByText("历史回查文字").waitFor();
    assert.equal(await batch.getByRole("link",{name:"打开来源"}).getAttribute("href"),"https://www.ynu.edu.cn/");
    await phone.locator("#close-scan-log").click();
    const personalEditor = phone.getByRole("dialog",{name:"编辑日历"});
    await phone.getByRole("button",{name:"编辑日历",exact:true}).click();
    await personalEditor.getByLabel("日程名称").fill("练习演讲");
    await personalEditor.getByLabel("日期").fill("2026-12-06");
    await personalEditor.getByLabel("时间（北京时间）").fill("14:30");
    await personalEditor.getByLabel("备注（选填）").fill("带笔记本");
    await personalEditor.getByRole("button",{name:"保存日程"}).click();
    await phone.locator(".personal-timeline").getByText("带笔记本").waitFor();
    assert.ok(await phone.locator('[aria-label="2026-12-06"] .event.personal').isVisible());
    await phone.reload();
    await phone.locator(".personal-timeline").getByRole("button",{name:"编辑",exact:true}).click();
    assert.equal(await personalEditor.getByLabel("日程名称").inputValue(),"练习演讲");
    await personalEditor.getByLabel("日程名称").fill("赛前彩排");
    await personalEditor.getByRole("button",{name:"保存日程"}).click();
    await phone.locator(".personal-timeline").getByText("赛前彩排").waitFor();
    const visitor = await browser.newPage();
    await visitor.route("**/published",route=>route.fulfill({path:path.join(temp,"first-public.html"),contentType:"text/html; charset=utf-8"}));
    await visitor.goto(url+"/published");
    assert.equal(await visitor.locator(".personal-timeline").count(),0);
    await visitor.close();
    await phone.locator(".personal-timeline").getByRole("button",{name:"编辑",exact:true}).click();
    phone.once("dialog",prompt=>prompt.accept());
    await personalEditor.getByRole("button",{name:"删除日程"}).click();
    assert.equal(await phone.locator(".personal-timeline").count(),0);
    assert.deepEqual(errors,[]);
    console.log("Browser smoke test passed: calendar, progress, manual update summaries, persisted histories, and TXT download.");
  } finally {
    if (browser) await browser.close();
    if (proc.exitCode === null) {
      const exited = once(proc,"exit");
      proc.kill();
      await exited;
    }
    await fs.rm(temp,{recursive:true,force:true});
  }
})().catch(e=>{ console.error(e); process.exitCode=1; });

