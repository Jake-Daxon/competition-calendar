(() => {
  "use strict";

  const gsap = window.gsap;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const compact = window.matchMedia("(max-width: 660px)");
  const dragThreshold = 62;
  const timeline = document.getElementById("timeline");
  const calendar = document.getElementById("calendar");
  const disclosureAnimations = new WeakMap();
  const dialog = document.createElement("dialog");
  dialog.className = "preview-peek";
  dialog.setAttribute("aria-labelledby","preview-peek-title");
  dialog.innerHTML = `
    <div class="preview-peek-handle" aria-hidden="true"><span>上拉定位</span></div>
    <div class="preview-peek-head">
      <div class="preview-peek-date"><span></span><strong></strong></div>
      <div class="preview-peek-heading"><h2 id="preview-peek-title"></h2><p></p><span class="preview-mark" data-preview-mark hidden></span></div>
      <button class="icon-btn preview-peek-close" type="button" aria-label="关闭快览">×</button>
    </div>
    <div class="preview-peek-facts"></div>
    <div class="preview-peek-footer"><span class="preview-peek-links"></span>
      <button class="btn primary preview-peek-jump" type="button">定位到赛程 <span aria-hidden="true">↘</span></button>
    </div>`;
  document.body.append(dialog);
  const title = dialog.querySelector("h2");
  const head = dialog.querySelector(".preview-peek-head");
  const facts = dialog.querySelector(".preview-peek-facts");
  const footer = dialog.querySelector(".preview-peek-footer");
  const links = dialog.querySelector(".preview-peek-links");
  const handle = dialog.querySelector(".preview-peek-handle");
  const closeButton = dialog.querySelector(".preview-peek-close");
  const jumpButton = dialog.querySelector(".preview-peek-jump");
  const handleHint = handle.firstElementChild;
  let originButton, eventId, destination, originRect, closing = false, drag;

  function originTransform(rect, destination) {
    if (compact.matches) return {x:0,y:Math.min(150,destination.height*.36),scale:1};
    const difference = (start,size,target,extent,max) =>
      Math.max(-max,Math.min(max,start+size/2-target-extent/2));
    return {
      x:difference(rect.left,rect.width,destination.left,destination.width,175),
      y:difference(rect.top,rect.height,destination.top,destination.height,110),
      scale:.88,
    };
  }

  function showPeek(id, trigger) {
    if (dialog.open) return false;
    const row = timeline.querySelector('[data-timeline="'+CSS.escape(id)+'"]');
    if (!row) return false;
    const personal = row.classList.contains("personal-timeline");
    title.textContent = row.querySelector(".preview-card-peek")?.textContent.trim() || row.querySelector("h4").textContent.trim();
    const action = row.querySelector(".timeline-action").cloneNode(true);
    const notice = action.querySelector("small");
    if (notice) notice.remove();
    head.querySelector(".preview-peek-heading p").replaceChildren(action.textContent.trim() || "", ...(notice ? [notice] : []));
    const day = row.closest(".timeline-day").querySelector("time").dateTime;
    head.querySelector(".preview-peek-date span").textContent = Number(day.slice(5,7))+" 月";
    head.querySelector(".preview-peek-date strong").textContent = day.slice(8);
    facts.replaceChildren();
    const grid = row.querySelector(".detail-grid");
    if (grid) facts.append(grid.cloneNode(true));
    const notes = row.querySelector(".personal-notes");
    if (notes) {
      const note = document.createElement("p");
      note.className = "preview-peek-note preview-personal-note";
      note.textContent = notes.textContent;
      facts.append(note);
    }
    const source = row.querySelector(".detail-actions a");
    links.replaceChildren();
    if (source) links.append(source.cloneNode(true));
    if (personal) addPeekAction(links,"编辑日程",()=>window.showPersonalEditor(id));
    dialog.dataset.tone = row.dataset.tone;
    dialog.dataset.previewRace = row.closest("[data-preview-race]")?.dataset.previewRace || "";
    dialog.classList.toggle("is-expired",row.classList.contains("is-expired"));
    openPeek(trigger,id,personal ? "personal" : "schedule");
    return true;
  }

  function showCatalogPeek(trigger) {
    if (dialog.open) return false;
    const row = trigger.closest("[data-race]");
    const date = row.querySelector(".preview-catalog-date");
    title.textContent = trigger.textContent;
    head.querySelector(".preview-peek-date span").textContent = date.querySelector("span").textContent;
    head.querySelector(".preview-peek-date strong").textContent = date.querySelector("strong").textContent;
    head.querySelector(".preview-peek-heading p").textContent = date.querySelector("small").textContent;
    const description = row.querySelector(".preview-catalog-body > .meta");
    const upcoming = row.querySelectorAll(".node-strip [data-node]");
    facts.replaceChildren();
    if (description) {
      const note = document.createElement("p");
      note.className = "preview-peek-note";
      note.textContent = description.textContent;
      facts.append(note);
    }
    if (upcoming.length) {
      const list = document.createElement("ul");
      list.className = "preview-peek-upcoming";
      for (const deadline of upcoming) {
        const item = document.createElement("li");
        item.textContent = deadline.textContent;
        list.append(item);
      }
      facts.append(list);
    }
    const source = row.querySelector(".catalog-links a");
    links.replaceChildren();
    if (source) links.append(source.cloneNode(true));
    const node = date.dataset.node;
    if (node) addPeekAction(links,"查看日历赛程",()=>window.jump(node));
    dialog.dataset.tone = row.dataset.tone;
    dialog.dataset.previewRace = row.dataset.race;
    dialog.classList.toggle("is-expired",row.classList.contains("is-expired"));
    openPeek(trigger,row.dataset.race,"catalog");
    return true;
  }

  function addPeekAction(container,label,action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preview-peek-secondary";
    button.textContent = label;
    button.addEventListener("click",()=>closePeek(action));
    container.append(button);
  }

  function openPeek(trigger,id,target) {
    originButton = trigger;
    originRect = trigger.getBoundingClientRect();
    eventId = id;
    destination = target;
    dialog.dataset.peekDestination = target;
    trigger.setAttribute("data-peek-active","");
    jumpButton.firstChild.textContent = (target === "catalog" ? "定位到全部赛事" : target === "personal" ? "定位到日程" : "定位到赛程") + " ";
    dialog.showModal();
    dialog.dispatchEvent(new Event("preview-peek-open",{bubbles:true}));
    dialog.scrollTop = 0;
    if (gsap && !motion.matches) {
      const position = originTransform(originRect,dialog.getBoundingClientRect());
      gsap.fromTo(dialog,{...position,opacity:.64},{
        x:0,y:0,scale:1,opacity:1,duration:.34,ease:"back.out(1.16)",clearProps:"transform,opacity",
      });
      gsap.fromTo([facts,footer],{y:5,opacity:.36},{
        y:0,opacity:1,duration:.21,delay:.065,stagger:.035,ease:"power2.out",clearProps:"transform,opacity",
      });
    }
  }

  function setDragHint(ready) {
    handle.toggleAttribute("data-ready", ready);
    handleHint.textContent = ready ? "松手定位" : "上拉定位";
  }

  function locateFromPeek(id) {
    if (destination === "catalog") window.dispatchEvent(new CustomEvent("preview-locate-catalog",{detail:id}));
    else window.locate(id);
  }

  function finishClose(afterClose) {
    const trigger = originButton;
    const id = eventId;
    originButton = null;
    dialog.classList.remove("preview-peek-closing");
    dialog.close();
    if (gsap) gsap.set([dialog,facts,footer],{clearProps:"transform,opacity"});
    trigger?.removeAttribute("data-peek-active");
    closing = false;
    drag = null;
    setDragHint(false);
    if (afterClose) afterClose(id);
    else if (trigger?.isConnected) trigger.focus({preventScroll:true});
    else {
      const safeId = CSS.escape(id);
      if (destination === "catalog") {
        document.querySelector('[data-catalog-peek="'+safeId+'"]')?.focus({preventScroll:true});
        return;
      }
      document.querySelector(`[data-preview-peek="${safeId}"],[data-event="${safeId}"]`)?.focus({preventScroll:true});
    }
  }

  function closePeek(afterClose, upward = false) {
    if (!dialog.open || closing) return;
    closing = true;
    if (!gsap || motion.matches) {
      finishClose(afterClose);
      return;
    }
    gsap.killTweensOf([dialog,facts,footer]);
    dialog.classList.add("preview-peek-closing");
    const position = originTransform(originButton?.isConnected ? originButton.getBoundingClientRect() : originRect,
      dialog.getBoundingClientRect());
    if (upward) position.y = -122;
    gsap.to(dialog,{...position,opacity:0,duration:.18,ease:"power2.in",onComplete:()=>finishClose(afterClose)});
  }

  function animateDisclosure(summary) {
    const details = summary.parentElement;
    const current = disclosureAnimations.get(details);
    const shouldOpen = !(current?.opens ?? details.open);
    current?.tween.kill();
    const start = details.getBoundingClientRect().height;
    if (!details.querySelector(":scope > .preview-reveal-body")) {
      const body = document.createElement("div");
      body.className = "preview-reveal-body";
      body.append(...Array.from(details.childNodes).slice(Array.from(details.childNodes).indexOf(summary)+1));
      details.append(body);
    }
    const body = details.lastElementChild;
    details.open = true;
    details.style.height = "auto";
    const end = shouldOpen ? details.getBoundingClientRect().height : summary.getBoundingClientRect().height;
    gsap.killTweensOf(body);
    if (shouldOpen) gsap.fromTo(body,{opacity:.45,y:-5},
      {opacity:1,y:0,duration:.2,ease:"power2.out",clearProps:"transform,opacity"});
    const tween = gsap.fromTo(details,{height:start,overflow:"hidden"},{
      height:end,duration:shouldOpen ? .28 : .2,ease:shouldOpen?"power2.out":"power2.inOut",
      onComplete:()=>{
        details.open = shouldOpen;
        gsap.set(details,{clearProps:"height,overflow"});
        disclosureAnimations.delete(details);
      },
    });
    disclosureAnimations.set(details,{opens:shouldOpen,tween});
  }

  function addPreviewButtons() {
    for (const heading of timeline.querySelectorAll(".timeline-item .deadline-heading h4")) {
      if (heading.querySelector(".preview-card-peek")) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preview-card-peek";
      button.dataset.previewPeek = heading.closest("[data-timeline]").dataset.timeline;
      button.setAttribute("aria-haspopup","dialog");
      const text = Array.from(heading.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
      button.textContent = text.map(node => node.textContent).join("");
      text.forEach(node => node.remove());
      heading.append(button);
    }
    for (const chip of calendar.querySelectorAll("button:is(.deadline,.personal)[data-event]")) {
      chip.setAttribute("aria-haspopup","dialog");
    }
  }

  new MutationObserver(addPreviewButtons).observe(timeline,{childList:true});
  new MutationObserver(addPreviewButtons).observe(calendar,{childList:true});
  document.addEventListener("click",event=>{
    const catalogOpener = event.target.closest("[data-catalog-peek]");
    if (catalogOpener && showCatalogPeek(catalogOpener)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const opener = event.target.closest("[data-preview-peek], #calendar button:is(.deadline,.personal)[data-event]");
    if (opener && showPeek(opener.dataset.previewPeek || opener.dataset.event,opener)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const summary = event.target.closest(".row-more > summary");
    if (summary && gsap && !motion.matches) {
      event.preventDefault();
      animateDisclosure(summary);
    }
  },true);
  closeButton.addEventListener("click",()=>closePeek());
  jumpButton.addEventListener("click",()=>closePeek(locateFromPeek));
  dialog.addEventListener("cancel",event=>{event.preventDefault();closePeek();});
  dialog.addEventListener("click",event=>{
    const rect = dialog.getBoundingClientRect();
    if (event.target===dialog && (event.clientX<rect.left || event.clientX>rect.right ||
        event.clientY<rect.top || event.clientY>rect.bottom)) closePeek();
  });
  handle.addEventListener("pointerdown",event=>{
    if (!compact.matches || closing || !event.isPrimary || event.button !== 0) return;
    if (gsap && !motion.matches) {
      gsap.killTweensOf(dialog);
      gsap.set(dialog,{y:0,scale:1,opacity:1});
    }
    drag = {id:event.pointerId,y:event.clientY};
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove",event=>{
    if (drag?.id!==event.pointerId) return;
    const distance = event.clientY-drag.y;
    const ready = distance <= -dragThreshold;
    if (handle.hasAttribute("data-ready") !== ready) setDragHint(ready);
    if (gsap && !motion.matches) gsap.set(dialog,{y:Math.max(-100,Math.min(160,distance))});
  });
  function endDrag(event) {
    if (drag?.id!==event.pointerId) return;
    const distance = event.clientY-drag.y;
    drag = null;
    if (event.type==="pointerup" && distance <= -dragThreshold) closePeek(locateFromPeek,true);
    else if (event.type==="pointerup" && distance >= dragThreshold) closePeek();
    else {
      setDragHint(false);
      if (gsap) gsap.to(dialog,{y:0,duration:motion.matches ? 0 : .18,ease:"power2.out",clearProps:"transform,opacity"});
    }
  }
  handle.addEventListener("pointerup",endDrag);
  handle.addEventListener("pointercancel",endDrag);
  handle.addEventListener("lostpointercapture",endDrag);
})();
