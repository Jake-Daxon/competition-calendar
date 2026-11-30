(() => {
  "use strict";

  const find = selector => document.querySelector(selector);
  const publicMode = !!find("#public-calendar-data");
  const released = document.body.hasAttribute("data-public-release");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const nav = find(".main-nav");
  const main = find("main");
  const timeline = find("#timeline");
  const calendar = find("#calendar-view");
  const grid = find("#calendar");
  const catalog = find("#catalog-list");
  const preferenceKey = "ynu-calendar-preview-preferences-v1";
  const star = "★";
  const swipeCard = ".preview-swipe";
  const choices = ["removed", "ignored", "favorite"];
  const choiceText = {favorite:"收藏",ignored:"不感兴趣",removed:"删除"};
  let preferences = readPreferences();
  let showRemoved = false;
  let openSwipe, swipe, suppressClick;
  const personalEditor = find("#personal-editor");
  const personalForm = find("#personal-form");
  let personalDraftRace = "";
  const hero = find(".calendar-intro");
  const rangeTitle = find("#range-title");
  const toolbarPeriod = document.createElement("span");
  toolbarPeriod.className = "preview-toolbar-period";
  toolbarPeriod.setAttribute("role", "status");
  find(".calendar-surface .toolbar").append(toolbarPeriod);

  document.documentElement.classList.add("design-preview");
  if (!released) {
    document.title = "云大竞赛日历 · 前端试验版";
    find(".brand small").textContent = publicMode ? "公开版预览" : "本机前端试验版";
  }
  const brandImage = find(".brand img");
  const signaturePlate = document.createElement("span");
  signaturePlate.className = "preview-signature-plate";
  brandImage.before(signaturePlate);
  if (!released) {
    brandImage.src = "/signature.png";
    find(".hero-art img").src = "/preview-art.webp";
  }
  signaturePlate.append(brandImage);

  const topbar = document.createElement("div");
  topbar.className = "preview-topbar";
  topbar.innerHTML = '<span class="preview-view-label">竞赛总览</span><div class="preview-topbar-actions"></div>';
  topbar.lastElementChild.append(find(".local-time"));
  if (!released && !document.body.hasAttribute("data-phone-preview")) {
    const modeLink = document.createElement("a");
    modeLink.className = "preview-mode-link";
    modeLink.href = publicMode ? "/" : "/public";
    modeLink.textContent = publicMode ? "本机版 ↗" : "公开版预览 ↗";
    topbar.lastElementChild.append(modeLink);
  }
  main.prepend(topbar);

  const overview = document.createElement("div");
  overview.className = "preview-overview";
  const quick = document.createElement("section");
  quick.className = "preview-quick";
  quick.setAttribute("aria-labelledby", "preview-quick-title");
  quick.innerHTML = '<header><h2 id="preview-quick-title">近期截止</h2><a class="preview-quick-count" href="#timeline-title" hidden></a></header><ol class="preview-quick-list"></ol>';
  hero.before(overview);
  overview.append(hero, quick);
  const quickList = quick.lastElementChild;
  const quickCount = quick.querySelector(".preview-quick-count");
  const removedFilter = document.createElement("button");
  removedFilter.className = "btn preview-removed-filter";
  removedFilter.type = "button";
  removedFilter.hidden = true;
  removedFilter.setAttribute("aria-pressed", "false");
  find(".catalog-controls").append(removedFilter);
  const preferenceStatus = document.createElement("p");
  preferenceStatus.className = "preview-preference-status";
  preferenceStatus.setAttribute("role","status");
  document.body.append(preferenceStatus);
  const arrivalStatus = document.createElement("p");
  arrivalStatus.className = "preview-arrival-status";
  arrivalStatus.setAttribute("role","status");
  document.body.append(arrivalStatus);

  const indicator = document.createElement("span");
  indicator.className = "preview-nav-indicator";
  indicator.setAttribute("aria-hidden", "true");
  nav.prepend(indicator);
  let currentView = "";
  let quickSignature = "";
  let statusTimer;
  let arrivalFrame;
  let arrivalCard;

  function highlightArrival(target) {
    arrivalCard?.classList.remove("preview-arrival");
    arrivalCard = target;
    target.classList.add("preview-arrival");
    const heading = target.querySelector(".preview-catalog-peek,.preview-card-peek,h3,h4");
    const name = heading?.querySelector("button")?.textContent || heading?.textContent || "";
    arrivalStatus.textContent = "已定位至 " + name.trim();
    const header = find(".masthead").getBoundingClientRect();
    const card = target.getBoundingClientRect();
    const overlapsHeader = card.left < header.right && header.left < card.right;
    target.style.scrollMarginBlockStart = (overlapsHeader ? header.height+15 : 22)+"px";
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"start",behavior:motion.matches ? "auto" : "smooth"});
  }

  window.addEventListener("calendar-arrival", event => {
    event.preventDefault();
    const {kind,id} = event.detail;
    cancelAnimationFrame(arrivalFrame);
    // The base render is synchronous. Wait for the preview wrappers and card ordering.
    arrivalFrame = requestAnimationFrame(() => {
      const safeId = CSS.escape(id);
      const target = kind === "catalog"
        ? catalog.querySelector('[data-race="'+safeId+'"]')
        : timeline.querySelector('[data-timeline="'+safeId+'"]');
      if (target && !target.closest("[hidden]")) highlightArrival(target);
    });
  });

  function readPreferences() {
    try {
      const stored = JSON.parse(localStorage.getItem(preferenceKey) || "{}");
      return new Map(Object.entries(stored).filter(([id, value]) => /^\d+$/.test(id) && choices.includes(value)));
    } catch {
      return new Map();
    }
  }

  function reflectPreference(element, id) {
    const choice = preferences.get(String(id)) || "";
    element.dataset.previewPreference = choice;
    const slot = element.querySelector("[data-preview-mark]");
    if (slot) {
      slot.textContent = choice === "favorite" ? star : choice === "ignored" ? "不感兴趣" : choice === "removed" ? "已删除" : "";
      if (choice === "favorite") {
        slot.setAttribute("role","img");
        slot.setAttribute("aria-label","已收藏");
      } else {
        slot.removeAttribute("role");
        slot.removeAttribute("aria-label");
      }
      slot.hidden = !choice;
    }
    return choice;
  }

  function addMark(container) {
    const mark = document.createElement("span");
    mark.className = "preview-mark";
    mark.dataset.previewMark = "";
    container.prepend(mark);
  }

  function makeSwipeCard(row, id, toolsTarget) {
    const shell = document.createElement("div");
    shell.className = "preview-swipe";
    shell.dataset.previewRace = id;
    row.before(shell);
    const rail = document.createElement("div");
    rail.className = "preview-swipe-actions";
    rail.inert = true;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "preview-swipe-toggle";
    toggle.textContent = "⋯";
    toggle.setAttribute("aria-label","赛事操作");
    toggle.setAttribute("aria-expanded","false");
    const choice = reflectPreference(row, id);
    shell.dataset.previewPreference = choice;
    for (const action of choices) {
      if (choice === "removed" && action !== "removed") continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.previewChoice = action;
      button.textContent = choice === action
        ? {favorite:"取消收藏",ignored:"恢复关注",removed:"恢复赛事"}[action] : choiceText[action];
      rail.append(button);
    }
    shell.append(rail, row);
    toolsTarget.append(toggle);
    return shell;
  }

  function decorateCatalog() {
    if (typeof data === "undefined" || !data) return;
    const ignored = [];
    const removed = [];
    let visibleCount = 0;
    for (const section of catalog.querySelectorAll(".catalog-section:not([data-preview-catalog])")) {
      section.dataset.previewCatalog = "";
      const rows = Array.from(section.querySelectorAll(".catalog-row"));
      let visible = 0;
      for (const row of rows) {
        const id = row.dataset.race;
        const legacy = row.firstElementChild;
        const title = row.querySelector("h3");
        const body = title.parentElement;
        body.classList.add("preview-catalog-body");
        const peek = document.createElement("button");
        peek.className = "preview-catalog-peek";
        peek.type = "button";
        peek.dataset.catalogPeek = id;
        peek.textContent = title.textContent;
        peek.setAttribute("aria-haspopup","dialog");
        title.replaceChildren(peek);
        addMark(title);
        const node = row.querySelector("[data-node]");
        const entry = node ? eventBy(node.dataset.node) : null;
        const heading = legacy.firstChild.textContent.trim();
        const found = heading.match(/^(\d{4})(?:-(\d\d)-(\d\d)| 年 (\d{1,2}) 月(.*))$/);
        const pending = !found?.[3];
        const personal = pending && publicMode ? personalEntries.find(item => String(item.race) === id) : null;
        const dateBlock = node || document.createElement("div");
        dateBlock.classList.remove("btn");
        dateBlock.classList.add("preview-catalog-date");
        const caption = document.createElement("span");
        const digits = document.createElement("strong");
        const context = document.createElement("small");
        const otherDates = row.querySelector(".node-strip");
        if (personal) {
          caption.textContent = personal.date.slice(0,4)+" 年 "+Number(personal.date.slice(5,7))+" 月";
          digits.textContent = String(Number(personal.date.slice(8)));
          context.textContent = personal.time ? "个人记录 · "+personal.time : "个人记录";
          dateBlock.dataset.precision = "day";
        } else if (found) {
          const [, year, month, day, expectedMonth, expectedLabel] = found;
          caption.textContent = day ? year+" 年 "+Number(month)+" 月" : year+" 年";
          digits.textContent = day ? String(Number(day)) : expectedMonth+" 月";
          context.textContent = entry?.label || (day ? "最近记录" : expectedLabel === "启动" ? "全国赛程启动" : "预计关注");
          dateBlock.dataset.precision = day ? "day" : "month";
        } else {
          digits.textContent = "待定";
          context.textContent = "日期待核实";
        }
        dateBlock.replaceChildren(caption,digits,context);
        if (node) {
          const description = heading + " " + context.textContent + "，定位到赛程";
          node.setAttribute("aria-label",description);
          node.title = description;
        }
        const tools = document.createElement("div");
        tools.className = "preview-catalog-companion";
        tools.append(dateBlock);
        if (pending && preferences.get(id) !== "removed") {
          const addTime = document.createElement("button");
          addTime.className = "btn preview-add-time";
          addTime.type = "button";
          addTime.dataset.addPreviewTime = id;
          addTime.textContent = personal ? "修改时间" : "添加时间";
          tools.append(addTime);
        }
        row.append(tools);
        const summary = row.querySelector("summary");
        const number = document.createElement("p");
        number.className = "meta";
        number.textContent = legacy.querySelector("small").textContent;
        summary.after(number);
        legacy.remove();
        const remaining = otherDates?.childElementCount || 0;
        if (remaining) {
          summary.textContent = "另有 " + remaining + " 项期限 · " + summary.textContent;
          summary.after(otherDates);
        } else otherDates?.remove();
        const shell = makeSwipeCard(row, id, tools);
        if (row.dataset.previewPreference === "ignored") {
          shell.remove();
          ignored.push(shell);
        } else if (row.dataset.previewPreference === "removed") {
          shell.remove();
          removed.push(shell);
        } else visible++;
      }
      section.hidden = showRemoved || !visible;
      section.querySelector("h2 small").textContent = visible + " 项";
      visibleCount += visible;
    }
    const count = [...preferences.values()].filter(value => value === "removed").length;
    removedFilter.hidden = !count;
    removedFilter.textContent = showRemoved ? "返回全部赛事" : "已删除 " + count;
    removedFilter.setAttribute("aria-pressed", String(showRemoved));
    if (showRemoved) {
      appendPreferenceSection(catalog, "已删除", removed, true, "当前筛选没有已删除的赛事。");
    } else if (ignored.length) {
      appendPreferenceSection(catalog, "不感兴趣", ignored, true);
    }
    catalog.querySelector(".notice")?.toggleAttribute("hidden", showRemoved);
    const countLabel = find("#catalog-count");
    if (showRemoved) countLabel.textContent = "已删除赛事 · 显示 " + removed.length + " 项";
    else if (count) countLabel.textContent = "显示 " + (visibleCount+ignored.length) + " / " + (data.catalog.length-count) + " 项";
    if (!showRemoved && removed.length && !visibleCount && !ignored.length) {
      const notice = document.createElement("p");
      notice.className = "notice";
      notice.textContent = "当前筛选没有可显示的赛事。";
      notice.dataset.previewCatalog = "";
      catalog.append(notice);
    }
  }

  function appendPreferenceSection(parent, label, entries, isCatalog, emptyText) {
    const section = document.createElement("section");
    section.className = isCatalog ? "catalog-section preview-alternate" : "preview-alternate preview-timeline-alternate";
    if (isCatalog) section.dataset.previewCatalog = "";
    const heading = document.createElement(isCatalog ? "h2" : "h3");
    heading.textContent = label;
    const content = document.createElement("div");
    if (isCatalog) content.className = "catalog-list";
    if (entries.length) content.append(...entries);
    else content.textContent = emptyText;
    section.append(heading, content);
    parent.append(section);
  }

  function decorateTimeline() {
    if (typeof data === "undefined" || !data) return;
    const byEvent = new Map(data.events.map(entry => [entry.id, entry]));
    const ignored = [];
    for (const day of timeline.querySelectorAll(".timeline-day:not([data-preview-timeline])")) {
      day.dataset.previewTimeline = "";
      const faded = [];
      const items = day.querySelector(".timeline-items");
      for (const row of items.querySelectorAll("[data-timeline]:not(.personal-timeline)")) {
        const entry = byEvent.get(row.dataset.timeline);
        if (!entry) continue;
        if (preferences.get(String(entry.race)) === "removed") {
          row.remove();
          continue;
        }
        const head = row.querySelector(".detail-head");
        const title = head.querySelector("h4");
        addMark(title);
        const shell = makeSwipeCard(row, entry.race, head);
        if (row.dataset.previewPreference === "ignored") faded.push(shell);
      }
      if (faded.length) {
        const moved = day.cloneNode(false);
        moved.removeAttribute("id");
        if (items.childElementCount === faded.length) moved.id = day.id;
        const list = items.cloneNode(false);
        list.append(...faded);
        moved.append(day.firstElementChild.cloneNode(true), list);
        ignored.push(moved);
      }
      if (!items.childElementCount) day.remove();
    }
    if (ignored.length) appendPreferenceSection(timeline,"不感兴趣",ignored,false);
    refreshDeadlines();
  }

  function decorateGrid() {
    if (typeof data === "undefined" || !data) return;
    const cells = grid.querySelectorAll(".day[aria-label]:not([data-preview-grid])");
    if (!cells.length) return;
    const calendarDays = new Map();
    for (const entry of timelineEvents()) {
      if (!isPersonal(entry) && preferences.get(String(entry.race)) === "removed") continue;
      if (!calendarDays.has(entry.date)) calendarDays.set(entry.date,[]);
      calendarDays.get(entry.date).push(entry);
    }
    for (const cell of cells) {
      cell.dataset.previewGrid = "";
      const entries = calendarDays.get(cell.getAttribute("aria-label")) || [];
      entries.sort((a,b) => Number(preferences.get(String(a.race)) === "ignored")
        - Number(preferences.get(String(b.race)) === "ignored") || Number(active(b))-Number(active(a)) || ordered(a,b));
      cell.querySelectorAll("[data-event],.more").forEach(element => element.remove());
      cell.insertAdjacentHTML("beforeend", entries.slice(0,2).map(eventButton).join(""));
      if (entries.length > 2) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "more";
        more.dataset.day = cell.getAttribute("aria-label");
        more.textContent = "另 " + (entries.length-2) + " 项";
        more.setAttribute("aria-label","查看"+cn(more.dataset.day)+"全部 "+entries.length+" 项");
        cell.append(more);
      }
      cell.querySelectorAll("[data-event]:not(.personal)").forEach(button => {
        const id = eventBy(button.dataset.event).race;
        if (preferences.has(String(id))) addMark(button);
        const choice = reflectPreference(button,id);
        if (choice) button.setAttribute("aria-label",button.getAttribute("aria-label")+"，"+(choice === "favorite" ? "已收藏" : "不感兴趣"));
      });
    }
    for (const button of document.querySelectorAll(".month-chip[data-forecast]")) {
      button.hidden = preferences.get(button.dataset.forecast) === "removed";
      if (!button.querySelector("[data-preview-mark]")) addMark(button);
      reflectPreference(button,button.dataset.forecast);
    }
    const forecast = find("#forecast-strip");
    if (!forecast.querySelector(".month-chip:not([hidden])")) forecast.hidden = true;
    const [first] = bounds();
    const shown = [...calendarDays.values()].flat().filter(entry => entry.date >= first);
    const personal = shown.filter(isPersonal).length;
    const deadlines = shown.filter(isDeadline);
    const races = new Set((mode === "prep" ? deadlines.filter(active) : deadlines).map(entry => entry.race));
    find("#empty-range").hidden = deadlines.length + personal > 0;
    find("#range-note").textContent = races.size + (mode === "prep" ? " 项赛事有待处理的期限 · " : " 项赛事 · ") +
      deadlines.length + " 个最后期限" + (personal ? " · "+personal+" 项个人日程" : "");
  }

  function syncPreferences() {
    setSwipe(null);
    if (view === "catalog" || catalog.childElementCount) {
      renderCatalog();
      decorateCatalog();
    }
    if (view === "calendar" || timeline.childElementCount) {
      renderCalendar();
      renderTimeline();
      decorateTimeline();
      decorateGrid();
    }
    const sheet = find(".preview-peek[open][data-preview-race]");
    if (sheet) reflectPreference(sheet,sheet.dataset.previewRace);
  }

  function setSwipe(card) {
    if (openSwipe) {
      openSwipe.removeAttribute("data-open");
      openSwipe.firstElementChild.inert = true;
      openSwipe.querySelector(".preview-swipe-toggle").setAttribute("aria-expanded","false");
    }
    openSwipe = card;
    if (!card) return;
    card.dataset.open = "";
    card.firstElementChild.inert = false;
    card.querySelector(".preview-swipe-toggle").setAttribute("aria-expanded","true");
  }

  function choose(card, action) {
    const id = card.dataset.previewRace;
    const current = preferences.get(id);
    if (current === action) preferences.delete(id);
    else preferences.set(id, action);
    let persisted = true;
    try { localStorage.setItem(preferenceKey, JSON.stringify(Object.fromEntries(preferences))); }
    catch { persisted = false; }
    if (showRemoved && ![...preferences.values()].includes("removed")) showRemoved = false;
    const status = current === action
      ? {favorite:"已取消收藏", ignored:"已恢复关注", removed:"赛事已恢复"}[action]
      : {favorite:"已收藏", ignored:"已移到不感兴趣", removed:"已删除，可在全部赛事的「已删除」找回"}[action];
    syncPreferences();
    const visibleCard = document.querySelector((view === "catalog" ? "#catalog-list" : "#timeline")+
      ' .preview-swipe[data-preview-race="'+id+'"]:not([hidden])');
    if (visibleCard && action === "favorite") visibleCard.querySelector(".preview-swipe-toggle").focus({preventScroll:true});
    clearTimeout(statusTimer);
    preferenceStatus.textContent = status + (persisted ? "" : "。浏览器存储不可用，状态只在本页有效。");
    preferenceStatus.classList.add("is-visible");
    statusTimer = window.setTimeout(() => preferenceStatus.classList.remove("is-visible"), 2800);
  }

  function formatRangeHeading() {
    if (rangeTitle.childElementCount) return;
    const [from, until] = rangeTitle.textContent.split(" — ");
    if (!until) return;
    const start = document.createElement("span");
    const end = document.createElement("span");
    start.className = "preview-range-start";
    end.className = "preview-range-end";
    start.textContent = from;
    end.textContent = "— " + until;
    rangeTitle.replaceChildren(start, " ", end);
  }

  function syncCalendarPeriod() {
    if (typeof window.bounds !== "function" || !find("#calendar .day")) return;
    const [from, until] = window.bounds();
    const year = iso => iso.slice(0, 4);
    const month = iso => Number(iso.slice(5, 7)) + " 月";
    const firstMonth = month(from);
    const lastMonth = month(until);
    const label = year(from) !== year(until)
      ? firstMonth + " → " + year(until) + " 年 " + lastMonth
      : firstMonth !== lastMonth
        ? firstMonth + " → " + lastMonth
        : year(from) + " 年 " + firstMonth;
    if (toolbarPeriod.textContent !== label) toolbarPeriod.textContent = label;
  }

  function followNavigation(animate = false) {
    const button = nav.querySelector(".nav.active");
    if (!button) return;
    const offset = { x: button.offsetLeft, y: button.offsetTop, width: button.offsetWidth, height: button.offsetHeight };
    const indicators = window.gsap;
    if (indicators) {
      const properties = { ...offset, opacity: 1 };
      if (animate && !motion.matches) indicators.to(indicator, { ...properties, duration: .28, ease: "power2.out", overwrite: true });
      else indicators.set(indicator, properties);
    } else {
      indicator.style.transform = `translate(${offset.x}px,${offset.y}px)`;
      indicator.style.width = `${offset.width}px`;
      indicator.style.height = `${offset.height}px`;
      indicator.style.opacity = "1";
    }
    const view = button.dataset.view;
    if (currentView !== view) {
      find(".preview-view-label").textContent = view === "calendar" ? "竞赛总览" : button.firstChild.textContent.trim();
      const panel = document.getElementById(view + "-view");
      if (currentView && !motion.matches && indicators) {
        indicators.fromTo(panel, { opacity: .52, y: 7 }, {
          opacity: 1, y: 0, duration: .29, ease: "power2.out", overwrite: true, clearProps: "opacity,transform",
        });
      }
      currentView = view;
    }
  }

  function refreshDeadlines() {
    const live = Array.from(timeline.querySelectorAll('[data-timeline]:not([data-preview-preference="ignored"]) .deadline-status.is-live'));
    const entries = live.slice(0, 3).map(badge => {
      const row = badge.closest("[data-timeline]");
      const iso = row.closest(".timeline-day").querySelector("time").dateTime;
      const heading = row.querySelector("h4");
      return { id: row.dataset.timeline, race: row.closest(swipeCard)?.dataset.previewRace,
        favorite: row.dataset.previewPreference === "favorite",
        title: heading.querySelector(".preview-card-peek")?.textContent ||
          Array.from(heading.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(""),
        day: iso.slice(-2), month: String(Number(iso.slice(5, 7))), status: badge.textContent };
    });
    const signature = JSON.stringify([live.length, entries]);
    if (signature === quickSignature) return;
    quickSignature = signature;
    quickCount.hidden = live.length<=entries.length;
    quickCount.textContent = "查看全部 " + live.length + " 项";
    quickList.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("li");
      empty.className = "preview-quick-empty";
      empty.textContent = "当前日期范围没有待处理的期限。";
      quickList.append(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preview-quick-row";
      button.dataset.previewPeek = entry.id;
      button.setAttribute("aria-haspopup","dialog");
      button.innerHTML = '<span class="preview-date-tile"><span></span><strong></strong></span><span class="preview-quick-copy"><strong></strong><small></small></span><span class="preview-chevron" aria-hidden="true">›</span>';
      button.querySelector(".preview-date-tile span").textContent = entry.month + " 月";
      button.querySelector(".preview-date-tile strong").textContent = entry.day;
      button.querySelector(".preview-quick-copy strong").textContent = entry.title;
      button.querySelector("small").textContent = entry.status;
      addMark(button.querySelector(".preview-quick-copy"));
      reflectPreference(button,entry.race);
      row.append(button);
      quickList.append(row);
    }
  }

  new MutationObserver(() => followNavigation(true)).observe(nav, { subtree: true, attributes: true, attributeFilter: ["aria-current"] });
  new MutationObserver(() => {
    formatRangeHeading();
    syncCalendarPeriod();
  }).observe(rangeTitle, { childList: true });
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node.matches?.(".timeline-day:not([data-preview-timeline])")))) decorateTimeline();
    else refreshDeadlines();
  }).observe(timeline, { childList: true });
  new MutationObserver(decorateGrid).observe(grid, { childList: true });
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node.matches?.(":is([data-section],.notice):not([data-preview-catalog])")))) decorateCatalog();
  }).observe(catalog, { childList: true });
  window.addEventListener("storage", event => {
    if (event.key !== preferenceKey && event.key !== null) return;
    preferences = readPreferences();
    if (showRemoved && ![...preferences.values()].includes("removed")) showRemoved = false;
    if (typeof data !== "undefined" && data) syncPreferences();
  });
  window.addEventListener("resize", () => followNavigation());
  window.addEventListener("load", () => {
    followNavigation();
    formatRangeHeading();
    syncCalendarPeriod();
    decorateGrid();
    if (!motion.matches && window.gsap) {
      window.gsap.from([hero, quick, find(".calendar-surface")], {
        y: 11, opacity: .8, duration: .44, stagger: .055, ease: "power2.out", clearProps: "opacity,transform",
      });
    }
  });
  calendar.addEventListener("click", event => {
    if (!motion.matches && window.gsap && event.target.closest("[data-mode]")) {
      window.gsap.fromTo("#calendar", { opacity: .56, y: 4 }, {
        opacity: 1, y: 0, duration: .25, ease: "power2.out", overwrite: true, clearProps: "opacity,transform",
      });
    }
  });
  removedFilter.addEventListener("click", () => {
    showRemoved = !showRemoved;
    setSwipe(null);
    renderCatalog();
    decorateCatalog();
  });
  window.addEventListener("preview-locate-catalog", event => {
    const id = event.detail;
    find("#search").value = "";
    find("#pending-only").checked = false;
    showRemoved = preferences.get(id) === "removed";
    setSwipe(null);
    renderCatalog();
    decorateCatalog();
    requestArrival("catalog",id);
  });
  personalForm.addEventListener("formdata", event => {
    const id = personalEditId
      ? personalEntries.find(item => item.id === personalEditId)?.race : personalDraftRace;
    if (id) event.formData.set("race", id);
  });
  personalEditor.addEventListener("close", () => {
    if (!personalEditor.open) personalDraftRace = "";
  });
  function editPendingDate(id) {
    if (!publicMode) {
      showEditor("",Number(id));
      return;
    }
    const item = race(id);
    if (!item) return;
    const entry = personalEntries.find(record => String(record.race) === id);
    personalDraftRace = id;
    showPersonalEditor(entry?.id || "",data.today);
    if (!entry) personalForm.elements.title.value = Array.from(item.name).slice(0,80).join("");
    personalForm.elements.date.focus();
  }
  document.addEventListener("click", event => {
    if (event.target.closest("#edit-personal-calendar,#new-personal-entry,[data-personal-edit]")) personalDraftRace = "";
    const card = event.target.closest(swipeCard);
    if (event.detail && card && suppressClick?.card === card && suppressClick.until > performance.now() &&
        !event.target.closest(".preview-swipe-actions,.preview-swipe-toggle")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = null;
      return;
    }
    const action = event.target.closest("[data-preview-choice]");
    if (card && action) {
      choose(card, action.dataset.previewChoice);
      return;
    }
    const toggle = event.target.closest(".preview-swipe-toggle");
    if (card && toggle) {
      setSwipe(openSwipe === card ? null : card);
      if (openSwipe) {
        const preferred = card.querySelector('[data-preview-choice="favorite"]') || card.firstElementChild.firstElementChild;
        preferred.focus({preventScroll:true});
      }
    } else if (openSwipe && !event.target.closest(".preview-swipe-actions")) {
      const inside = openSwipe === card;
      setSwipe(null);
      if (inside) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }
    const addTime = event.target.closest("[data-add-preview-time]");
    if (addTime) editPendingDate(addTime.dataset.addPreviewTime);
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !openSwipe) return;
    const toggle = openSwipe.querySelector(".preview-swipe-toggle");
    setSwipe(null);
    toggle.focus({preventScroll:true});
  });
  document.addEventListener("touchstart", event => {
    const card = event.target.closest(swipeCard);
    if (openSwipe && openSwipe !== card) setSwipe(null);
    if (!card || event.touches.length !== 1 || event.target.closest(".preview-swipe-toggle")) return;
    const point = event.touches[0];
    swipe = {card,id:point.identifier,x:point.clientX,y:point.clientY,started:false,wasOpen:openSwipe === card,time:performance.now()};
  }, {passive:true});
  function moveSwipe(event) {
    if (!swipe || event.touches.length !== 1) return;
    const point = event.touches[0];
    if (point.identifier !== swipe.id) return;
    const dx = point.clientX - swipe.x;
    const dy = point.clientY - swipe.y;
    const {card} = swipe;
    if (!swipe.started) {
      if (Math.abs(dy) >= 7 && Math.abs(dy) > Math.abs(dx)*1.45) {
        if (swipe.wasOpen) setSwipe(null);
        swipe = null;
        return;
      }
      if (Math.abs(dx) < 5 || Math.abs(dx)*1.4 < Math.abs(dy) || (dx > 0 && !swipe.wasOpen) || !event.cancelable) return;
      swipe.started = true;
      card.dataset.dragging = "";
    }
    if (event.cancelable) event.preventDefault();
    const travel = card.firstElementChild.offsetWidth;
    const offset = (swipe.wasOpen ? -travel : 0) + dx*2;
    card.style.setProperty("--swipe-offset", Math.max(-travel, Math.min(0, offset))+"px");
  }
  for (const list of [catalog,timeline]) list.addEventListener("touchmove",moveSwipe,{passive:false});
  function finishSwipe(event) {
    if (!swipe) return;
    const point = Array.from(event.changedTouches).find(touch => touch.identifier === swipe.id);
    if (!point) return;
    const {card,started,wasOpen,x,time} = swipe;
    swipe = null;
    if (!started) return;
    suppressClick = {card,until:performance.now()+180};
    card.removeAttribute("data-dragging");
    card.style.removeProperty("--swipe-offset");
    const dx = point.clientX - x;
    const threshold = performance.now()-time < 190 ? 11 : 18;
    const shouldOpen = event.type === "touchend" ? (wasOpen ? dx < threshold : dx <= -threshold) : wasOpen;
    setSwipe(shouldOpen ? card : null);
  }
  document.addEventListener("touchend", finishSwipe, {passive:true});
  document.addEventListener("touchcancel", finishSwipe, {passive:true});
  window.addEventListener("preview-peek-open", event => {
    const sheet = event.target;
    reflectPreference(sheet,sheet.dataset.previewRace);
  });
})();
