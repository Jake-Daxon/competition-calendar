"use strict";
// Short facts for scanning. The complete notes remain attached to each row.
const calendarBriefs = {
  "95-ai":["资格未核实","人数、导师未核实","报名与作品同日截止"],
  "95-media":["资格未核实","人数、导师未核实","是否随报名交作品未核实"],
  "95-office":["按赛项规程","人数、导师按规程","模拟赛与正式报名分开"],
  "95-code":["按赛项规程","人数、导师按规程","模拟赛与正式报名分开"],
  "102-software":["本科 A 组；CSP ≥150 或省级及以上获奖","个人赛 · 导师未核实","CSP 成绩或获奖记录"],
  "21-2027":["本科组；有研究生则归研究生组","1–4 人 · 0–2 导师","报名生成作品编号"],
  "21-2027:submit":["本科组；有研究生则归研究生组","1–4 人 · 0–2 导师","匿名作品全文 · 全员承诺书"],
  "21-2027:submit-open":["本科组；有研究生则归研究生组","1–4 人 · 0–2 导师","匿名作品全文 · 全员承诺书"],
  "110-autumn":["按命题及组别","可合创 · 全员注册","电子作品 · 使用 AI 须申报"],
  "10-2027":["云大全日制本科；≥1 人化学专业，大四不可任队长","3 人 / 数智化 3–5 人 · 导师 1–2 / 1–3","报名交回执 · 作品日期有冲突"],
  "69-innov":["在校生 · 同校组队","3 人 · 1 导师","注册 · 实名认证"],
  "69-code":["在校生 · 同校组队","3 人 · 1 导师","注册 · 实名认证 · 仓颉"],
  "69-elite":["本科及以上 · 主要面向 2028 届","先个人报名；通过后 4 人、1 导师","注册 · 实名认证"],
  "13-science:apply":["全日制本专科生 · 学校确认","≤5 人 · 1–2 导师","网上报名"],
  "104-2027":["在籍学生 · 可跨校","≤4 人 · ≤2 导师","完整软件 · 团队证明 · 参赛声明"],
  "30-2027":["在校生 · 学校审核","3–5 人 · 导师按赛道","队员注册 · 规则测试"],
  "80-*":["云大校内登记未核实","人数、导师未核实","线上投稿 · 按专题命题"]
};

const $ = id => document.getElementById(id);
const publicDataElement = $("public-calendar-data");
const publicData = publicDataElement ? JSON.parse(publicDataElement.textContent) : null;
const esc = value => String(value ?? "").replace(/[&<>"']/g, x => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[x]);
const safeUrl = url => {
  try { const u = new URL(url); return ["https:","http:"].includes(u.protocol) && !u.username && !u.password ? u.href : ""; }
  catch { return ""; }
};
function link(url, label) {
  const href = safeUrl(url);
  return href ? '<a href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+'</a>' : "";
}
const iso = d => d.toISOString().slice(0,10);
const date = day => new Date(day+"T00:00:00Z");
const md = day => Number(day.slice(5,7))+"/"+Number(day.slice(8,10));
const cn = day => Number(day.slice(5,7))+"月"+Number(day.slice(8,10))+"日";
function add(day,n) { const d = date(day); d.setUTCDate(d.getUTCDate()+n); return iso(d); }
function shift(day,n) {
  const d = date(day), wanted = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate();
  d.setUTCDate(Math.min(wanted,last)); return iso(d);
}
const weekday = day => (date(day).getUTCDay()+6)%7;
let data, anchor, selected = "", mode = "prep", view = "calendar", editId = "", messageTimer, loading = false, snapshot = "";
let checkingByRequest = false, selectedScanLog = null, scanDialogVersion = 0;
const personalStorageKey = "ynu-calendar-personal-v1";
let personalEntries = [], personalEditId = "";
const group = e => data.series[e.series];
const race = id => data.catalog.find(x => x.id === Number(id));
const eventBy = id => data.events.find(x => x.id === id);
const done = e => data.done.includes(e.id);
const reached = id => Math.max(data.advancement?.[id] || 0, Number(data.enrolled.includes(id)));
const stageOf = e => e.stage ?? Number(e.enrolled);
const unlocked = e => stageOf(e) <= reached(e.series);
const expired = e => e.date < data.today || (e.kind === "deadline" && e.date === data.today && !!e.time && e.time !== "24:00" && e.time <= data.time);
const isDeadline = e => e.kind === "deadline";
const isPersonal = e => e.kind === "personal";
const deadlineType = e => /报名|回执|注册/.test(e.label) ? "ticket" : "paper";
const art = name => '<svg class="mini-art" aria-hidden="true"><use href="#art-'+name+'"></use></svg>';
const active = e => isDeadline(e) && unlocked(e) && !expired(e) && !done(e);
const undated = item => !data.events.some(e => e.race === item.id && isDeadline(e));
const ordered = (a,b) => a.date.localeCompare(b.date) || (a.time || (a.kind==="open" ? "00:00" : "24:00")).localeCompare(b.time || (b.kind==="open" ? "00:00" : "24:00")) || (a.race ?? 0)-(b.race ?? 0);
const timelineEvents = () => {
  const [first,last] = bounds();
  const start = mode==="prep" ? add(first,-weekday(first)) : first;
  const deadlines = data.events.filter(e=>isDeadline(e) && unlocked(e));
  return [...deadlines,...personalEntries].filter(e=>e.date>=start && e.date<=last).sort(ordered);
};
function bounds() {
  if (mode === "month") {
    const first = anchor.slice(0,7)+"-01";
    return [first,add(shift(first,1),-1)];
  }
  return [anchor,shift(anchor,1)];
}
function text(id,value) { $(id).textContent = value; }
function feedback(message) {
  clearTimeout(messageTimer);
  text("feedback",message); $("feedback").hidden = false;
  messageTimer = setTimeout(() => { $("feedback").hidden = true; },3800);
}
function renderCoverage() {
  const coverage = data.coverage;
  const firstStage = new Set(data.events.filter(e=>isDeadline(e) && stageOf(e)===0 && !expired(e)).map(e=>e.race));
  const critical = coverage?.critical.filter(s=>s.error || s.stale) || [];
  const failed = coverage?.failed.length || 0;
  const unread = data.notices.filter(n=>!n.reviewed && (n.digest==="listing" || n.digest?.startsWith("official-news:"))).length;
  const unverified = data.catalog.length-firstStage.size;
  if (publicData) {
    $("coverage-banner").hidden = false;
    $("public-contact").hidden = false;
    $("public-actions").hidden = false;
    text("coverage-title","公开浏览版");
    text("coverage-summary","数据导出于 "+data.exported+"（北京时间） · "+unverified+" 项暂未录到未来的首阶段期限");
    return;
  }
  const interrupted = data.checks.scan_fault || (data.checks.scan_state==="running" && Date.now()-Date.parse(data.checks.scan_started)>=12*60*1000);
  const warning = !coverage || critical.length || failed || interrupted;
  $("coverage-banner").hidden = false;
  $("coverage-banner").toggleAttribute("data-attention",Boolean(warning));
  text("coverage-title",warning ? "来源检查有缺口" : "报名期限覆盖");
  const status = [];
  if (!coverage) status.push("缺少来源检查记录");
  if (critical.length) status.push("重点来源未核实 "+critical.length+" 个");
  if (failed) status.push("读取失败 "+failed+" 个");
  if (interrupted) status.push("检查中断");
  if (unread) status.push("公告待核对 "+unread+" 条");
  if (unverified) status.push(unverified+" 项目录赛事暂未录到未来的首阶段期限");
  if (data.checks.scan_finished) status.push("上次检查 "+data.checks.scan_finished.slice(0,16).replace("T"," "));
  else status.push("还未手动检查");
  text("coverage-summary",status.join(" · ") || "重点来源已检查，目录赛事均有未来的首阶段期限。");
}
function updateSelection() {
  if (selected && !timelineEvents().some(e=>e.id===selected)) selected = "";
}
function eventButton(e) {
  const personal = isPersonal(e);
  const s = personal ? null : group(e);
  const classes = ["event",e.kind,personal?"":deadlineType(e),expired(e) ? "past-event" : "",done(e) ? "done" : ""].join(" ");
  const name = personal ? e.title : s.short+" · "+e.label;
  const desc = personal ? "个人日程｜"+e.title+"｜"+e.date+(e.time ? " "+e.time : "")
    : name+"｜"+e.date+(e.time ? " "+e.time : "")+(s.track ? "｜"+s.track : "");
  return '<button class="'+classes+'" data-event="'+esc(e.id)+'" title="'+esc(desc)+'" aria-label="'+esc(desc)+'" aria-pressed="'+(e.id===selected)+'"><i class="dot '+e.kind+'"></i><span class="event-label">'+esc(name)+'</span></button>';
}
function renderCalendar() {
  const [first,last] = bounds();
  const start = add(first,-weekday(first)), end = add(last,6-weekday(last));
  const visible = timelineEvents();
  const dated = visible.filter(e => e.date>=first && isDeadline(e));
  const personalCount = visible.filter(e=>e.date>=first && isPersonal(e)).length;
  const activeRaces = new Set(dated.filter(active).map(e => e.race)).size;
  const estimates = data.catalog.filter(item=>{
    const f = data.forecast?.[item.id];
    return f && undated(item) && f.from>=data.today.slice(0,7) && f.from<=last.slice(0,7)
      && f.from>=first.slice(0,7);
  }).sort((a,b)=>data.forecast[a.id].from.localeCompare(data.forecast[b.id].from));
  $("forecast-strip").hidden = !estimates.length;
  $("forecast-strip").innerHTML = estimates.length ? '<div><strong>预计公布报名消息</strong></div><div>'+estimates.map(item=>{
    const f = data.forecast[item.id];
    return '<button class="month-chip" data-forecast="'+item.id+'"><span>'+esc(shortMonth(f.from))+'</span>'+esc(item.name)+'<small>'+ (f.official?"官方公布":"按往届估算")+'</small></button>';
  }).join("")+'</div>' : "";
  text("calendar-coverage","目录 "+data.catalog.length+" 项 · "+data.catalog.filter(undated).length+" 项未录入确切期限");
  text("eyebrow",mode === "prep" ? "备赛月 / 最后期限" : "自然月 / 最后期限");
  text("range-title", mode === "prep"
    ? first.slice(0,4)+" 年 "+cn(first)+" — "+(first.slice(0,4)!==last.slice(0,4)?last.slice(0,4)+" 年 ":"")+cn(last)
    : first.slice(0,4)+" 年 "+Number(first.slice(5,7))+" 月");
  const officialCount = mode === "prep"
    ? activeRaces+" 项赛事有待处理的期限 · "+dated.length+" 个最后期限"
    : new Set(dated.map(e => e.race)).size+" 项赛事 · "+dated.length+" 个最后期限";
  text("range-note",officialCount+(personalCount?" · "+personalCount+" 项个人日程":""));
  text("timeline-title",visible.some(isPersonal)?"按日期看日程与期限":"按日期看最后期限");
  document.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed",String(b.dataset.mode === mode)));
  $("empty-range").hidden = dated.length+personalCount > 0;
  const cells = [];
  for (let day = start; day <= end; day = add(day,1)) {
    if (day > last || (mode === "month" && day < first)) { cells.push('<div class="day blank" aria-hidden="true"></div>'); continue; }
    const events = visible.filter(e => e.date === day);
    const priority = [...events].sort((a,b) => Number(active(b))-Number(active(a)) || ordered(a,b));
    const isToday = day === data.today;
    const tag = isToday ? "今天" : (day===first || day.endsWith("-01") || day===start ? Number(day.slice(5,7))+"月" : "");
    const more = events.length > 2 ? '<button class="more" data-day="'+day+'" aria-label="查看'+cn(day)+'全部 '+events.length+' 项">另 '+(events.length-2)+' 项</button>' : "";
    cells.push('<div class="day'+(day < data.today ? " past":"")+(isToday ? " today":"")+'" aria-label="'+day+'"><span class="day-number"'+(isToday?' aria-current="date"':'')+'>'+Number(day.slice(8))+(tag ? "<small>"+tag+"</small>" : "")+(isToday?art("pin"):"")+'</span>'+priority.slice(0,2).map(eventButton).join("")+more+'</div>');
  }
  $("calendar").innerHTML = cells.join("");
}
function trackControls(id) {
  if (publicData) return "";
  const events = data.events.filter(x=>x.series===id);
  const stage = reached(id);
  const signed = data.enrolled.includes(id);
  const later = events.filter(x=>stageOf(x)>1);
  const promotion = later.length ? later.some(x=>stageOf(x)>stage) : stage < 2;
  const hasRegistration = events.some(x=>stageOf(x)===1) || !later.length;
  return (hasRegistration ? '<button class="btn" data-enroll="'+esc(id)+'">'+(signed?"✓ 已报名 · 撤销":"标记已报名")+'</button>' : "")
    +(promotion ? '<button class="btn" data-advance="'+esc(id)+'">标记已晋级</button>' : "")
    +(stage>1 && !later.length ? '<span class="badge">已晋级 · 下轮日期未确认</span>' : "")
    +(stage>1 ? '<button class="btn" data-revert="'+esc(id)+'">撤销最近一次晋级</button>' : "");
}
function deadlineStatus(e) {
  if (done(e)) return "你已标记完成";
  if (expired(e)) return "这项期限已过";
  if (e.date===data.today) return "今天到期";
  return "距最后期限还有 "+Math.round((date(e.date)-date(data.today))/86400000)+" 天";
}
function deadlineLine(e) {
  const when = cn(e.date)+(e.time ? " "+e.time : "");
  return e.label.includes("截止") ? when+" "+e.label : e.label.includes("报名并交作品") ? when+" 报名和作品提交同日截止" : when+" 是「"+e.label+"」的最后期限";
}
function detailBody(e, controls) {
  if (isPersonal(e)) {
    return '<div class="detail-head"><div class="deadline-heading">'+art("pin")+'<div><h4>'+esc(e.title)
      +'</h4><p class="timeline-action">'+(e.time?esc(e.time):"全天")+' · 个人日程</p></div></div>'
      +'<button class="btn" data-personal-edit="'+esc(e.id)+'">编辑</button></div>'
      +(e.notes?'<p class="personal-notes">'+esc(e.notes)+'</p>':"");
  }
  const s = group(e);
  const time = e.time || "";
  const fields = [["参赛资格",s.eligibility],["组队和导师",s.team],["材料与要求",s.stageMaterials?.[stageOf(e)] || s.materials]];
  const brief = calendarBriefs;
  const summary = brief[e.id] || brief[s.id] || (e.race===80 && brief["80-*"]);
  return '<div class="detail-head"><div class="deadline-heading">'+art(deadlineType(e))+'<div><h4 title="'+esc(race(e.race).name)+'">'+esc(s.short)+'</h4><p class="timeline-action">'+esc(deadlineLine(e))+(!time?' <small>公告未列具体时刻</small>':'')+'</p></div></div><span class="badge deadline-status'+(active(e)?' is-live':'')+'">'+esc(deadlineStatus(e))+'</span></div>'
    +'<dl class="detail-grid">'+fields.map(([k,v],i) => "<div><dt>"+k+"</dt><dd>"+esc(summary?.[i] || v || "尚未核实")+"</dd></div>").join("")+'</dl>'
    +'<details class="row-more"><summary>'+(publicData?"赛事详情":"详情与进度")+'</summary><p class="meta">'+esc([race(e.race).name,s.track,s.scope,e.manual?"本地记录":"",!time && e.kind==="deadline"?"时刻未公布":""].filter(Boolean).join(" · "))+'</p>'
    +(summary ? '<dl class="detail-grid">'+fields.map(([k,v])=>"<div><dt>"+k+"</dt><dd>"+esc(v || "尚未核实")+"</dd></div>").join("")+'</dl>' : "")
    +'<div class="detail-actions">'+link(s.url,"官方原文")+link(s.entry,"报名／提交入口")+(s.links || []).map(x => link(x.url,x.label)).join("")
    +(publicData ? "" : '<button class="btn" data-progress="'+esc(e.id)+'">'+(done(e)?"撤销完成":"标为完成")+'</button>'
      +(controls ? trackControls(e.series) : "")
      +'<button class="btn" data-edit="'+esc(e.id)+'">更正日期</button>')+'</div></details>';
}
function nodeButton(e) {
  return '<button class="btn" data-node="'+esc(e.id)+'" aria-pressed="'+(e.id===selected)+'">'+md(e.date)+" "+esc(e.label)+'</button>';
}
function renderTimeline() {
  const opened = new Set([...$("timeline").querySelectorAll("details[open]")].map(el=>el.closest("[data-timeline]").dataset.timeline));
  const rows = timelineEvents();
  const days = new Map(), controls = new Map();
  for (const e of rows) {
    if (!days.has(e.date)) days.set(e.date,[]);
    days.get(e.date).push(e);
    if (!isPersonal(e) && (!controls.has(e.series) || !active(controls.get(e.series)))) controls.set(e.series,e);
  }
  $("timeline").innerHTML = [...days].map(([day,events])=>
    '<section class="timeline-day'+(day<data.today?' is-past':'')+'" id="agenda-'+day+'"><h3 class="timeline-date"><time datetime="'+day+'">'+cn(day)+'</time><small>'+ (day===data.today?"今天":"星期"+"一二三四五六日"[weekday(day)])+'</small></h3><div class="timeline-items">'
    +events.map((e,index)=>'<article class="timeline-item'+(isPersonal(e)?' personal-timeline':'')+(expired(e)?' is-expired':'')+(e.id===selected?' is-selected':'')
      +'" data-tone="'+(index+Number(day.slice(8)))%6+'" data-timeline="'+esc(e.id)+'" tabindex="-1">'+detailBody(e,controls.get(e.series)===e)+'</article>').join("")
    +'</div></section>').join("");
  $("timeline").querySelectorAll("[data-timeline]").forEach(row=>{ if(opened.has(row.dataset.timeline)) row.querySelector("details").open=true; });
}
function requestArrival(kind,id) {
  return !window.dispatchEvent(new CustomEvent("calendar-arrival",{cancelable:true,detail:{kind,id}}));
}
function locate(id,day) {
  const articles = [...document.querySelectorAll("[data-timeline]")];
  const target = id ? articles.find(a=>a.dataset.timeline===id) : $("agenda-"+day)?.querySelector("article");
  if (target) selected=target.dataset.timeline;
  document.querySelectorAll("[data-event]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.event===selected)));
  articles.forEach(a=>a.classList.toggle("is-selected",a.dataset.timeline===selected));
  if (target && !requestArrival("schedule",target.dataset.timeline)) {
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
  }
}
const monthText = m => m.slice(0,4)+" 年 "+Number(m.slice(5))+" 月";
const shortMonth = m => Number(m.slice(5))+" 月";
function estimateText(f) { return monthText(f.from)+(f.official ? "启动" : "起关注"); }
function renderCatalog() {
  const opened = new Set([...$("catalog-list").querySelectorAll("details[open]")].map(el=>el.closest("[data-race]").dataset.race));
  const normalize = value => value.toLowerCase().replace(/\s+/g,"");
  const query = normalize($("search").value);
  const trackNames = new Map();
  for (const {race,track,short} of Object.values(data.series)) {
    const names = trackNames.get(race) || [];
    names.push(track,short);
    trackNames.set(race,names);
  }
  const matched = data.catalog.filter(item => {
    if ($("pending-only").checked && !undated(item)) return false;
    if (!query || Number(query)===item.id) return true;
    const names = [item.name,...(item.aliases || []),...(trackNames.get(item.id) || [])];
    return names.some(name=>name && normalize(name).includes(query));
  });
  const monthEnd = shift(data.today,1), presentMonth=data.today.slice(0,7);
  const sections = {
    soon:["备赛月 · 已确认","当前到下月同日，按最早事项排序。"],
    official:["已公布全国赛程","云大具体截止尚未确认。"],
    later:["稍后 · 已确认","日期已公布，尚未进入备赛月。"],
    forecast:["预计关注月份","按往届公告或赛历估算。"],
    closed:["本届无待办","有已过或已完成的记录；已报名或晋级后可更新状态。"],
    current:["本届有消息，日期未确认","已找到通知或当届线索；可能仅有全国信息、部分赛道或公告冲突。"],
    school:["有校内公告，新一轮未确认","已有校内来源，尚无可用于本轮的日期。"],
    public:["有公开入口，报名日期未确认","已定位公开来源，尚未核实本轮可用日期。"],
    noSource:["来源未核实","目前没有足够资料推断时间。"],
  };
  const buckets = Object.fromEntries(Object.keys(sections).map(k=>[k,[]]));
  for (const item of matched) {
    const all = data.events.filter(e=>e.race===item.id).sort(ordered);
    const visible = all.filter(e=>isDeadline(e) && unlocked(e));
    const next = new Map();
    visible.filter(e=>!expired(e)&&!done(e)).forEach(e=>{
      const prior = next.get(e.series);
      if (!prior || (prior.kind==="optional" && e.kind!=="optional")) next.set(e.series,e);
    });
    const upcoming = [...next.values()].sort(ordered);
    const head = upcoming[0], recent = visible.at(-1);
    const f = data.forecast?.[item.id];
    const bucket = head ? (head.date<=monthEnd ? "soon":"later") : recent ? "closed"
      : f && f.to>=presentMonth ? (f.official?"official":"forecast")
      : /^(本届|下届|校内报名)|冲突/.test(item.status) ? "current" : /有校内来源/.test(item.status) ? "school" : item.links.length ? "public" : "noSource";
    buckets[bucket].push({item,all,upcoming,head,recent,f});
  }
  buckets.soon.sort((a,b)=>ordered(a.head,b.head)); buckets.later.sort((a,b)=>ordered(a.head,b.head));
  buckets.forecast.sort((a,b)=>a.f.from.localeCompare(b.f.from) || a.f.to.localeCompare(b.f.to));
  buckets.official.sort((a,b)=>a.f.from.localeCompare(b.f.from) || a.f.to.localeCompare(b.f.to));
  buckets.closed.sort((a,b)=>(b.recent?.date || "").localeCompare(a.recent?.date || ""));
  text("catalog-count","显示 "+matched.length+" / "+data.catalog.length+" 项 · 先看已确认的当前事项，再看估算和无日期的赛事。");
  const catalogRow = ({item,all,upcoming,head,recent,f},bucket,index) => {
    const hasWindow = bucket==="forecast" || bucket==="official";
    const status = head ? head.date : hasWindow ? estimateText(f) : recent ? recent.date : "";
    const note = hasWindow ? f.basis : item.note;
    const groupIds = [...new Set(all.map(e=>e.series))];
    const history = !head && recent ? '<p class="meta">'+esc(recent.label)+(done(recent)?" · 已完成":" · 已过去")+'</p>' : "";
    return '<article class="catalog-row'+(recent && !head && expired(recent)?' is-expired':'')+'" data-tone="'+index%6+'" data-race="'+item.id+'"><div class="catalog-when">'+esc(status)+'<small>目录 '+String(item.id).padStart(3,"0")+'</small></div><div><h3>'+esc(item.name)+'</h3>'
      +(upcoming.length ? '<div class="node-strip">'+upcoming.map(nodeButton).join("")+'</div>' : history)
      +(!status ? '<p class="meta">'+esc(item.status)+'</p>' : "")
      +'<details class="row-more"><summary>'+(hasWindow?"时间依据":all.length && !publicData?"来源与进度":"来源与备注")+'</summary>'
      +(note?'<p class="meta">'+esc(note)+'</p>':"")
      +'<div class="catalog-links">'+(hasWindow ? link(f.url,f.official?"官方原文":"往届依据")+link(f.cycle,"赛事周期")+link(f.entry,"报名入口") : (item.links||[]).map(x=>link(x.url,x.label)).join(""))
      +(!all.length && !publicData?'<button class="plain-btn" data-add-race="'+item.id+'">记一个日期</button>':"")+'</div>'
      +(groupIds.length && !publicData ? '<div class="catalog-progress">'+groupIds.map(id=>{
        const controls = trackControls(id);
        return controls ? '<div>'+(groupIds.length>1?'<span>'+esc(data.series[id].track)+'</span>':"")+controls+'</div>' : "";
      }).join("")+'</div>' : "")+'</details></div></article>';
  };
  $("catalog-list").innerHTML = Object.entries(sections).filter(([key])=>buckets[key].length).map(([key,[title,description]])=>
    '<section class="catalog-section" data-section="'+key+'"><h2>'+title+' <small>'+buckets[key].length+' 项</small></h2><p class="meta">'+description+'</p><div class="catalog-list">'+buckets[key].map((row,index)=>catalogRow(row,key,index)).join("")+'</div></section>'
  ).join("") || '<p class="notice">没有符合条件的赛事。</p>';
  $("catalog-list").querySelectorAll("[data-race]").forEach(row=>{ if(opened.has(row.dataset.race)) row.querySelector("details").open=true; });
}
function scanInProgress() {
  const c = data.checks;
  return checkingByRequest || (c.scan_state === "running" && Date.now()-Date.parse(c.scan_started)<12*60*1000);
}
function renderUpdates() {
  const c = data.checks;
  text("scan-status",scanInProgress() ? "正在检查公告来源，完成后会显示结果。"
    : c.scan_fault || (c.scan_state==="running" ? "上次检查未完成，请重新检查。" : "")
    ||
    (!c.scan_finished ? "还没有完成手动检查。点击「现在查公告」获取更新。"
    : "最近检查 "+c.scan_finished.slice(0,16).replace("T"," ")+" · 读取成功 "+c.scan_ok+" 个来源 · 失败 "+c.scan_errors+" 个 · 更新日期 "+c.scan_changed+" 项"));
  const sources = data.coverage?.critical || [];
  $("critical-sources").innerHTML = sources.map(s=>{
    const status = s.error ? "检查失败" : !s.checked ? "还未检查" : s.stale ? "超过 24 小时未核对" : "已检查";
    return '<article class="notice"><h3>'+esc(s.name)+'</h3><p><span class="coverage-status">'+status+'</span>'
      +(s.checked?" · 最近尝试 "+esc(s.checked.slice(0,16).replace("T"," ")):"")+'</p>'
      +(s.error?'<p>'+esc(s.error)+'</p>':"")+link(s.url,"打开官方来源")+'</article>';
  }).join("");
  const failures = (data.coverage?.failed || []).filter(s=>!sources.some(x=>x.url===s.url));
  const failedList = failures.length ? '<details class="source-errors"><summary>其他读取失败的来源（'+failures.length+'）</summary><ul>'
    +failures.map(s=>'<li>'+link(s.url,s.url)+'<br>'+esc(s.error)+'</li>').join("")+'</ul></details>' : "";
  const notices = data.notices.map(n => '<article class="notice"><h3>'+esc(n.title)+'</h3><p>'+esc(n.found.slice(0,16).replace("T"," ")+" · "+(n.reviewed ? "已核对" : "待核对"))+'</p><p>'+esc(n.summary)+'</p>'+link(n.url,"打开公告")+(n.reviewed?"":'<button class="btn" data-review="'+n.id+'">标为已核对</button>')+'</article>');
  const changes = data.changes.filter(c=>eventBy(c.event) && isDeadline(eventBy(c.event)) && unlocked(eventBy(c.event))).map(c => '<article class="notice"><h3>'+esc(c.label)+'</h3><p>'+esc(c.old_date+" → "+c.new_date)+'</p>'+nodeButton(eventBy(c.event))+'</article>');
  const noDate = data.catalog.filter(undated).length;
  $("notices").innerHTML = failedList
    +'<div class="detail"><div class="detail-head"><div><h2>'+noDate+' 项赛事未录入确切期限</h2><p class="meta">月份线索和日期冲突说明可在全部赛事中查阅。</p></div><button class="btn" id="view-pending">查看待核实</button></div></div>'
    +'<h2 class="subheading">新公告和来源变动</h2><div class="notice-list">'+(notices.join("") || '<p class="notice">目前没有已检出的新公告。来源检查失败时，也可能暂时看不到更新。</p>')+'</div>'
    +(changes.length?'<h2 class="subheading">日期更正记录</h2><div class="notice-list">'+changes.join("")+'</div>':"");
}
function render() {
  if (!data) return;
  const scanning = scanInProgress();
  for (const id of ["calendar-check-now","check-now"]) {
    $(id).disabled = scanning;
    text(id,scanning ? "正在检查…" : "现在查公告");
  }
  ["calendar","catalog","updates"].forEach(v => { $(v+"-view").hidden = v !== view; });
  document.querySelectorAll("[data-view]").forEach(b => {
    b.classList.toggle("active",b.dataset.view === view);
    if (b.dataset.view === view) b.setAttribute("aria-current","page"); else b.removeAttribute("aria-current");
  });
  text("today-label",data.today);
  text("total",data.catalog.length);
  text("seed-date",publicData ? "赛事日期以各官方通知为准" : "初始资料核对："+data.checked);
  const unread = data.notices.filter(n=>!n.reviewed).length;
  $("unread").hidden = !unread;
  text("unread",unread || "");
  if (view==="calendar") { updateSelection(); renderCoverage(); renderCalendar(); renderTimeline(); }
  if (view==="catalog") renderCatalog();
  if (view==="updates") renderUpdates();
}
async function request(path,body) {
  const response = await fetch("/api/"+path,body ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)} : {});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "本地服务暂时无法完成操作");
  return result;
}
async function refresh(force=false) {
  if (loading && !force) return;
  loading = true;
  try {
    const next = await request("calendar");
    if (!anchor || (data && anchor===data.today && next.today!==data.today)) anchor = next.today;
    const key = JSON.stringify([next.today,next.time,next.events,next.done,next.enrolled,next.advancement,next.notices,next.changes,next.checks,next.coverage]);
    data = next;
    $("load-error").hidden = true;
    if (key!==snapshot || force) {
      snapshot = key;
      // Avoid replacing focused controls on background polls.
      if (force || !document.activeElement.closest("#calendar,#catalog-list,#timeline,#notices")) render();
      else snapshot = "";
    }
  } catch (error) {
    $("load-error").hidden = false;
    text("load-error","本地日历未运行。请双击 Start.cmd 重新打开。");
  } finally { loading = false; }
}
async function action(path,body,message) {
  try { await request(path,body); await refresh(true); if (message) feedback(message); }
  catch (error) { feedback(error.message); }
}
const scanSections = [
  ["notice","新增公告","notices"], ["source","来源内容有变化","sources"],
  ["track","新增赛项","tracks"], ["date","日期更正","dates"], ["failure","读取失败","failures"]
];
const scanTime = stamp => stamp.slice(0,19).replace("T"," ");
const scanStatus = log => log.status==="running" ? "检查中" : log.status==="finished"
  ? (log.failures?"检查完成，部分来源失败":"检查完成") : "检查中断";

function scanItem(item) {
  if (item.kind!=="failure" || !item.competitions?.length) {
    return '<li><strong>'+esc(item.title)+'</strong><p>'+esc(item.detail)+'</p>'+link(item.url,"打开来源")+'</li>';
  }
  const competitions = item.competitions.map(competition=>'<div class="source-competition">'
    +'<strong>'+esc(competition.name)+'</strong>'
    +(competition.summary?'<p>'+esc(competition.summary)+'</p>':"")
    +(competition.url && competition.url!==item.url?link(competition.url,"查看简介依据"):"")
    +'</div>').join("");
  return '<li>'+competitions
    +(publicData?"":'<p class="meta">'+esc(item.detail)+'</p>')
    +'<div class="source-links">'+link(item.url,"打开原来源")+'</div></li>';
}

function scanItemSections(items, expandedKinds) {
  return scanSections.map(([kind,label]) => {
    const rows = items.filter(item=>item.kind===kind);
    if (!rows.length) return "";
    return '<details class="scan-log-section"'+(expandedKinds.includes(kind)?" open":"")+'><summary>'+label+' '+rows.length+' 项</summary><ul>'
      +rows.map(scanItem).join("")
      +'</ul></details>';
  }).join("");
}

function openScanDialog(title) {
  selectedScanLog = null;
  text("scan-log-title",title);
  $("download-scan-log").hidden = true;
  $("scan-log-history").hidden = true;
  const dialog = $("scan-log-dialog");
  if (!dialog.open) dialog.showModal();
  return ++scanDialogVersion;
}

function showScanLog(log) {
  openScanDialog("本次更新结果");
  selectedScanLog = log;
  $("download-scan-log").hidden = false;
  $("scan-log-history").hidden = false;
  const changes = log.notices+log.sources+log.tracks+log.dates;
  $("scan-log-content").innerHTML = '<p class="meta">'+esc(scanTime(log.started)+(log.finished?" 至 "+scanTime(log.finished):"")+' · '+scanStatus(log))+'</p>'
    +(log.publish_message ? '<p'+(["published","unchanged"].includes(log.publish_status)?"":' class="warning"')+'>'
      +esc(log.publish_message)+'</p>' : "")
    +(log.public_release?'<details class="scan-log-section"'+(log.publish_status==="published"?" open":"")
      +'><summary>手机网页显示的更新</summary>'+publicReleaseMarkup(log.public_release)+'</details>':"")
    +(log.feedback_status?'<details class="scan-log-section" open><summary>新增意见反馈 '+log.feedback.length+' 条</summary>'
      +'<p>'+esc(log.feedback_status)+'</p><ul class="public-update-list">'+log.feedback.map(item=>'<li><p>'
      +esc(item.message)+'</p><small>'+esc(scanTime(item.received))+'</small></li>').join("")+'</ul></details>':"")
    +'<details class="scan-log-section" open><summary>本机公告检查记录</summary>'
    +'<p>读取成功 <strong>'+Math.max(0,log.checked-log.failures)+'</strong> 个来源</p>'
    +'<ul class="scan-log-stats">'+scanSections.map(([,label,field])=>'<li>'+label+' <strong>'+log[field]+'</strong></li>').join("")+'</ul>'
    +(log.problem?'<p class="warning">'+esc(log.problem)+'</p>':"")
    +(!changes && log.status==="finished"?'<p>'+(log.failures?"成功读取的来源暂无变化。":"本次没有发现新增或变更。")+'</p>':"")
    +scanItemSections(log.items,["track","date"])+'</details>';
}

async function showScanHistory() {
  const version = openScanDialog("更新日志");
  text("scan-log-content","正在读取日志…");
  try {
    const logs = await request("scans");
    if (version!==scanDialogVersion) return;
    $("scan-log-content").innerHTML = logs.map(log=>'<button class="btn scan-log-row" data-scan-id="'+log.id+'"'+(log.status==="running"?" disabled":"")+'>'
      +esc(scanTime(log.started)+' · '+scanStatus(log)+' · 公告 '+log.notices+' / 赛项 '+log.tracks+' / 改期 '+log.dates+' / 失败 '+log.failures)
      +'</button>').join("") || "<p>还没有更新记录。</p>";
  } catch (error) {
    if (version===scanDialogVersion) text("scan-log-content",error.message);
  }
}

function downloadScanLog() {
  const log = selectedScanLog;
  if (!log) return;
  const lines = ["云大竞赛日历更新日志",scanTime(log.started)+" · "+scanStatus(log),
    "读取成功 "+Math.max(0,log.checked-log.failures)+" 个来源"];
  if (log.problem) lines.push(log.problem);
  if (log.publish_message) lines.push(log.publish_message);
  if (log.feedback_status) {
    lines.push("", "新增意见反馈 "+log.feedback.length+" 条", log.feedback_status);
    for (const item of log.feedback) lines.push(scanTime(item.received),item.message);
  }
  for (const [kind,label,field] of scanSections) {
    lines.push("",label+" "+log[field]+" 项");
    for (const item of log.items.filter(item=>item.kind===kind)) {
      lines.push("- "+item.title,item.detail,item.url);
    }
  }
  const url = URL.createObjectURL(new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/plain;charset=utf-8"}));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "竞赛日历更新-"+log.started.slice(0,10)+"-"+log.id+".txt";
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function deadlineStillRelevant(value) {
  if (!value) return true;
  const [day,time=""] = value.split(" ");
  const current = new Date(Date.now()+8*60*60*1000).toISOString();
  return day>current.slice(0,10) || (day===current.slice(0,10) && (!time || time>current.slice(11,16)));
}

function publicReleaseMarkup(release) {
  const log = release?.scan;
  if (log) {
    const items = log.items.filter(item=>deadlineStillRelevant(item.deadline));
    const failed = items.filter(item=>item.kind==="failure").length;
    return '<p class="meta">最近检查 '+esc(scanTime(log.started))+' · 北京时间</p>'
      +'<p>读取成功 <strong>'+Math.max(0,log.checked-(log.failures ?? failed))+'</strong> 个来源</p>'
      +'<ul class="scan-log-stats">'+scanSections.map(([kind,label])=>'<li>'+label+' <strong>'
      +items.filter(item=>item.kind===kind).length+'</strong></li>').join("")+'</ul>'
      +(!items.some(item=>item.kind!=="failure")?'<p>本轮暂无需要关注的公告或有效期限变更。</p>':"")
      +scanItemSections(items,["notice","source","track","date"]);
  }
  const changes = release?.changes.filter(item=>deadlineStillRelevant(item.after)) || [];
  if (!changes.length) return "<p>暂无已发布的公告检查记录或有效期限变更。</p>";
  const added = changes.filter(item=>!item.before).length;
  return '<p class="meta">'+esc(scanTime(release.at))+' · 北京时间</p>'
    +'<ul class="scan-log-stats"><li>新增报名期限 <strong>'+added+'</strong></li><li>日期调整 <strong>'
    +(changes.length-added)+'</strong></li></ul>'
    +'<ul class="public-update-list">'+changes.map(item=>'<li><strong>'+esc(item.title)
      +'</strong><p>'+(item.before?esc(item.before)+" → ":"")+esc(item.after)+'</p>'
      +link(item.url,"查看官方来源")+'</li>').join("")+'</ul>';
}

function showPublicUpdate() {
  openScanDialog("最近公告检查记录");
  $("scan-log-content").innerHTML = publicReleaseMarkup({...publicData.publication,scan:publicData.public_scan});
}

function showPublicHistory() {
  openScanDialog("历史检查变化记录");
  const groups = publicData.public_history || [];
  $("scan-log-content").innerHTML = groups.map(run=>'<details class="history-run"><summary>'
    +'<span class="history-time">'+esc(scanTime(run.at))+'</span><span class="history-count">'+run.items.length+' 项来源有变化</span>'
    +'</summary><ul class="public-update-list">'+run.items.map(item=>'<li><strong>'+esc(item.title)
    +'</strong><p>'+esc(item.detail)+'</p>'+link(item.url,"打开来源")+'</li>').join("")+'</ul></details>').join("")
    || "<p>还没有检测到来源内容变化。</p>";
  $("scan-log-dialog").scrollTop = 0;
}

function feedbackStatus(message) {
  text("feedback-status",message);
  $("feedback-status").hidden = !message;
}

function openPublicFeedback() {
  const available = !!publicData?.feedback_url;
  $("feedback-fields").hidden = !available;
  $("submit-feedback").hidden = !available;
  $("feedback-copy-status").hidden = true;
  feedbackStatus(available?"":"也可以通过 QQ 2163680532 联系我。");
  $("feedback-dialog").showModal();
}

async function copyFeedbackAddress() {
  const address = $("feedback-address").textContent;
  try {
    await navigator.clipboard.writeText(address);
    text("feedback-copy-status","收件人已复制。");
  } catch {
    text("feedback-copy-status","请长按邮箱地址复制。");
  }
  $("feedback-copy-status").hidden = false;
}

let feedbackDraft;
$("feedback-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const field = $("feedback-message");
  const message = field.value.trim();
  if (!message || !publicData?.feedback_url) {
    feedbackStatus("请先填写反馈内容。");
    return;
  }
  const button = $("submit-feedback");
  if (button.disabled) return;
  if (feedbackDraft?.message!==message) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join("");
    feedbackDraft = {id,message};
  }
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),15000);
  button.disabled = true;
  feedbackStatus("正在发送…");
  try {
    const response = await fetch(publicData.feedback_url,{method:"POST",body:JSON.stringify(feedbackDraft),
      redirect:"error",signal:controller.signal});
    if (!response.ok || !(await response.json()).accepted) throw Error();
    field.value = "";
    feedbackDraft = null;
    feedbackStatus("已收到，谢谢你的反馈。");
  } catch {
    feedbackStatus("反馈未发送成功。内容已保留，可以再试一次。");
  } finally {
    clearTimeout(timeout);
    button.disabled = false;
  }
});

async function requestScan() {
  if (checkingByRequest) return;
  checkingByRequest = true;
  render();
  try {
    const started = await request("check",{});
    for (;;) {
      const log = await request("scans/"+started.id);
      if (log.status!=="running") {
        await refresh(true);
        showScanLog(log);
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
  } catch (error) {
    feedback(error.message);
  } finally {
    checkingByRequest = false;
    render();
  }
}
function jump(id) {
  const e = eventBy(id);
  if (!e || !isDeadline(e) || !unlocked(e)) return;
  const [first,last] = bounds();
  if (e.date < first || e.date > last) anchor = mode==="prep" && e.date>=data.today && e.date<=shift(data.today,1) ? data.today : e.date;
  selected = id; view = "calendar"; render(); locate(id);
}
function showEditor(id="",raceId=0) {
  const e = eventBy(id), f = $("edit-form"), input = f.elements;
  editId = id; f.reset(); $("edit-error").hidden = true;
  $("race-input").innerHTML = '<option value="">请选择赛事</option>'+data.catalog.map(x=>'<option value="'+x.id+'">'+esc(x.id+". "+x.name)+'</option>').join("");
  input.race.value = e?.race || raceId || "";
  input.date.value = e?.date || data.today;
  input.label.value = e?.label || "";
  input.kind.value = e?.kind || "deadline";
  input.time.value = e?.time || "";
  input.enrolled.checked = !!e?.enrolled;
  input.enrolled.disabled = !!e && stageOf(e)>1;
  f.querySelectorAll(".new-only").forEach(label => { label.hidden = !!e; label.querySelector("input,textarea,select").disabled = !!e; });
  text("edit-title",e ? "更正日历节点" : "记一个日期");
  $("editor").showModal();
}
$("edit-form").addEventListener("submit",async event => {
  event.preventDefault();
  const f = event.target, save = f.querySelector("[type=submit]");
  const body = Object.fromEntries(new FormData(f));
  if (editId) body.id = editId; else body.race = Number(body.race);
  body.enrolled = f.elements.enrolled.checked;
  save.disabled = true;
  try {
    const saved = await request("event",body);
    $("editor").close(); await refresh(true); jump(saved.id); feedback("已保存到本地日历");
  } catch (error) {
    $("edit-error").hidden = false; text("edit-error",error.message);
  } finally { save.disabled = false; }
});

function validPersonalFields(entry) {
  return typeof entry.title==="string" && !!entry.title.trim() && entry.title.length<=80
    && typeof entry.date==="string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
    && entry.date>="2020-01-01" && entry.date<="2100-12-31"
    && Number.isFinite(date(entry.date).getTime()) && iso(date(entry.date))===entry.date
    && typeof entry.time==="string" && (!entry.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time))
    && typeof entry.notes==="string" && entry.notes.length<=500;
}

function readPersonalEntries() {
  const stored = JSON.parse(localStorage.getItem(personalStorageKey) || "[]");
  return stored.filter(entry=>entry && /^personal-[0-9a-f]{32}$/.test(entry.id) && validPersonalFields(entry))
    .map(entry=>({...entry,kind:"personal"}));
}

function personalError(message) {
  text("personal-error",message);
  $("personal-error").hidden = !message;
}

function showPersonalEditor(id="", day=anchor) {
  const entry = personalEntries.find(item=>item.id===id);
  const input = $("personal-form").elements;
  personalEditId = entry?.id || "";
  input.title.value = entry?.title || "";
  input.date.value = entry?.date || day;
  input.time.value = entry?.time || "";
  input.notes.value = entry?.notes || "";
  $("delete-personal-entry").hidden = !entry;
  $("new-personal-entry").hidden = !entry;
  personalError("");
  const list = [...personalEntries].sort(ordered);
  $("personal-entries").hidden = !list.length;
  $("personal-entry-list").innerHTML = list.map(item=>'<li><button class="personal-entry" data-personal-edit="'
    +esc(item.id)+'"><strong>'+esc(item.title)+'</strong><span>'+esc(item.date+" · "+(item.time || "全天"))+'</span></button></li>').join("");
  if (!$("personal-editor").open) $("personal-editor").showModal();
}

function savePersonalChange(entry) {
  try {
    const records = readPersonalEntries();
    if (personalEditId && !records.some(item=>item.id===personalEditId)) {
      personalEntries = records;
      showPersonalEditor();
      personalError("这项日程已在另一个页面删除。");
      render();
      return false;
    }
    const next = records.filter(item=>item.id!==personalEditId);
    if (entry) next.push(entry);
    localStorage.setItem(personalStorageKey,JSON.stringify(next));
    personalEntries = next;
    return true;
  } catch {
    personalError("当前浏览器无法保存日程。请允许本站使用浏览器存储后再试。");
    return false;
  }
}

$("personal-form").addEventListener("submit",event=>{
  event.preventDefault();
  if (!publicData) return;
  const entry = Object.fromEntries(new FormData(event.target));
  entry.title = entry.title.trim();
  entry.notes = entry.notes.trim();
  if (!validPersonalFields(entry)) {
    personalError("请填写日程名称和有效日期。");
    return;
  }
  entry.id = personalEditId || "personal-"+Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte=>byte.toString(16).padStart(2,"0")).join("");
  entry.kind = "personal";
  if (!savePersonalChange(entry)) return;
  $("personal-editor").close();
  const [first,last] = bounds();
  if (entry.date<first || entry.date>last) anchor = entry.date;
  view = "calendar";
  selected = entry.id;
  render();
  locate(entry.id);
  feedback("个人日程已保存");
});

document.addEventListener("click",event => {
  const b = event.target.closest("button");
  if (!b || !data) return;
  const ds = b.dataset;
  if (ds.view) {
    if (ds.view==="catalog") { $("search").value = ""; $("pending-only").checked = false; }
    view = ds.view; render();
    window.scrollTo(0,0);
  }
  else if (ds.mode) { mode = ds.mode; render(); }
  else if (ds.event) locate(ds.event);
  else if (ds.day) locate("",ds.day);
  else if (ds.node) jump(ds.node);
  else if (ds.forecast) {
    $("search").value = ds.forecast; $("pending-only").checked = true;
    view="catalog"; render();
    if (!requestArrival("catalog",ds.forecast)) window.scrollTo(0,0);
  }
  else if (ds.progress) action("progress",{id:ds.progress,value:!data.done.includes(ds.progress)},"已保存进度");
  else if (ds.enroll) action("enroll",{id:ds.enroll,value:!data.enrolled.includes(ds.enroll)},"已保存报名状态");
  else if (ds.advance || ds.revert) {
    b.disabled = true;
    action("advance",{id:ds.advance || ds.revert,value:!!ds.advance},ds.advance ? "已记录晋级" : "已撤销最近一次晋级").finally(()=>{ b.disabled = false; });
  }
  else if (ds.review) action("review",{id:Number(ds.review)},"已标为核对");
  else if (ds.edit) showEditor(ds.edit);
  else if (ds.addRace) showEditor("",Number(ds.addRace));
  else if (b.id==="previous" || b.id==="next" || b.id==="go-today") {
    anchor = b.id==="go-today" ? data.today : shift(anchor,b.id==="previous" ? -1 : 1);
    selected = ""; render();
  }
  else if (b.id==="add-event" || b.id==="catalog-add") showEditor();
  else if (b.id==="close-editor") $("editor").close();
  else if (b.id==="check-now" || b.id==="calendar-check-now") requestScan();
  else if ("scanHistory" in ds) showScanHistory();
  else if (ds.scanId) request("scans/"+ds.scanId).then(log=>{
    if (log.status==="running") feedback("这次检查还在进行中。");
    else showScanLog(log);
  }).catch(error=>feedback(error.message));
  else if (b.id==="close-scan-log") $("scan-log-dialog").close();
  else if (b.id==="public-update") showPublicUpdate();
  else if (b.id==="public-history") showPublicHistory();
  else if (b.id==="edit-personal-calendar" || ds.personalEdit) showPersonalEditor(ds.personalEdit);
  else if (b.id==="new-personal-entry") showPersonalEditor("",$("personal-form").elements.date.value || anchor);
  else if (b.id==="close-personal-editor") $("personal-editor").close();
  else if (b.id==="delete-personal-entry" && personalEditId && confirm("删除这项个人日程？") && savePersonalChange(null)) {
    $("personal-editor").close();
    render();
    feedback("个人日程已删除");
  }
  else if (b.id==="open-feedback") openPublicFeedback();
  else if (b.id==="copy-feedback-address") copyFeedbackAddress();
  else if (b.id==="close-feedback") $("feedback-dialog").close();
  else if (b.id==="download-scan-log") downloadScanLog();
  else if (b.id==="review-coverage") { view="updates"; render(); $("check-now").focus(); window.scrollTo(0,0); }
  else if (b.id==="view-pending" || b.id==="calendar-pending") {
    $("search").value = ""; $("pending-only").checked = true;
    view="catalog"; render(); window.scrollTo(0,0);
  }
});
$("search").addEventListener("input",() => { if (data) renderCatalog(); });
$("pending-only").addEventListener("change",() => { if (data) renderCatalog(); });
if (publicData) {
  const beijing = new Date(Date.now()+8*60*60*1000).toISOString();
  data = {...publicData,today:beijing.slice(0,10),time:beijing.slice(11,16),
    done:[],enrolled:[],advancement:{},notices:[],changes:[],checks:{}};
  anchor = data.today;
  document.querySelectorAll("[data-local-only]").forEach(el=>{ el.hidden = true; });
  $("public-history").hidden = false;
  try { personalEntries = readPersonalEntries(); } catch { /* Browsing works with storage restricted. */ }
  window.addEventListener("storage",event=>{
    if (event.key!==personalStorageKey && event.key!==null) return;
    try { personalEntries = readPersonalEntries(); render(); } catch { /* Preserve displayed entries. */ }
  });
  render();
  const release = publicData.publication, log = publicData.public_scan;
  const worthShowing = log ? log.items.some(item=>item.kind!=="failure" && deadlineStillRelevant(item.deadline))
    : release?.changes.some(item=>deadlineStillRelevant(item.after));
  if (worthShowing) {
    try {
      const seenKey = log ? "ynu-calendar-seen-public-scan" : "ynu-calendar-seen-public-release";
      const id = log ? log.id : release.id || release.revision;
      if (localStorage.getItem(seenKey)!==id) {
        showPublicUpdate();
        localStorage.setItem(seenKey,id);
      }
    } catch {
      if (!$("scan-log-dialog").open) showPublicUpdate();
    }
  }
} else {
  refresh(true);
  setInterval(refresh,12000);
}

