(() => {
  if (typeof window.__fspHelperCleanup === "function") {
    try {
      window.__fspHelperCleanup();
    } catch (_) {}
  }

  const HIGHLIGHT_STYLE_ID = "fsp-helper-highlight-style";
  const ACTION_SELECTOR =
    "button.btn.getStarted, a.btn.getStarted, a.btn.launchBtn, button.btn.launchBtn, a.enrol_btn, button.enrol_btn";
  const EXCLUDED_CONTAINER_SELECTOR = "#my_wishlist, .wishlist_slider, .catalogStamp, #catalogue";
  const VIEW_CONTENT_SELECTOR = 'a.post_cont_view_content[id^="view_content_"]';

  function getScopedActionButtons(root = document, { onlyVisible = false, onlyEnabled = false } = {}) {
    return Array.from(root.querySelectorAll(ACTION_SELECTOR)).filter((btn) => {
      if (btn.closest(EXCLUDED_CONTAINER_SELECTOR)) return false;
      if (onlyVisible && btn.offsetParent === null) return false;
      if (onlyEnabled && (btn.classList.contains("disabled") || btn.disabled)) return false;
      return true;
    });
  }

  let autoViewContentEnabled = false;
  let autoNextAfterCompleteEnabled = true;
  let autoNextNodeEnabled = true;
  let autoLaunchQuizEnabled = false;
  let skipQuizzesEnabled = true;
  let observer = null;

  let lastUrl = window.location.href;
  let hadIncompleteOnPathway = false;
  let hadIncompleteNonQuizOnPathway = false;
  let nodeTransitionTriggered = false;

  let pendingAdvanceAfterComplete = false;
  let watchedMarkCompleteBtn = null;
  let advanceTimer = null;
  let pendingEnrolTarget = null;
  let enrolTimer = null;
  let autoStepTimer = null;

  function isContextValid() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function safeSendMessage(payload) {
    if (!isContextValid()) return;
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  }

  let clickSeq = 0;
  function clickElementInPage(el) {
    if (!el || !el.isConnected) return;
    if (!isContextValid()) {
      el.click();
      return;
    }
    const clickId = `fsp_${Date.now()}_${++clickSeq}`;
    el.setAttribute("data-fsp-click-id", clickId);
    try {
      chrome.runtime.sendMessage({ type: "CLICK_IN_MAIN_WORLD", clickId }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok) {
          if (el.isConnected) {
            el.removeAttribute("data-fsp-click-id");
            el.click();
          }
        }
      });
    } catch (_) {
      el.removeAttribute("data-fsp-click-id");
      el.click();
    }
  }

  function getPageContext() {
    const match = window.location.pathname.match(/^(.*\/Products_detail)\/([^/]+)(?:\/([^/]+))?/i);
    if (!match) {
      return { type: "other", basePath: "", currentId: "", parentId: "" };
    }
    const basePath = match[1];
    const currentId = match[2];
    const parentId = match[3] || "";
    return {
      type: parentId ? "pathway" : "journey",
      basePath,
      currentId,
      parentId,
      parentUrl: parentId ? `${window.location.origin}${basePath}/${parentId}` : ""
    };
  }

  function ensureHighlightStyle() {
    if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = HIGHLIGHT_STYLE_ID;
    style.textContent = `
      .fsp-helper-remaining {
        outline: 2px solid #2563eb !important;
        outline-offset: 2px;
        border-radius: 6px;
      }
      .fsp-helper-completed {
        opacity: 0.55 !important;
      }
    `;
    document.head.appendChild(style);
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.classList.contains("hidden")) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.offsetParent !== null;
  }

  function setPendingAutoStep(step, extra = {}) {
    if (!isContextValid() || !chrome.storage || !chrome.storage.local) return;
    try {
      if (!step) {
        chrome.storage.local.remove([
          "pendingAutoStep",
          "pendingAutoStepAt",
          "lastCompletedPathwayId"
        ]);
      } else {
        chrome.storage.local.set({
          pendingAutoStep: step,
          pendingAutoStepAt: Date.now(),
          ...extra
        });
      }
    } catch (_) {}
  }

  function processPendingAutoStep() {
    if (!isContextValid() || !chrome.storage || !chrome.storage.local) return;
    try {
      chrome.storage.local.get(
        ["pendingAutoStep", "pendingAutoStepAt", "lastCompletedPathwayId"],
        (res) => {
          if (!isContextValid() || chrome.runtime.lastError || !res) return;
          const step = res.pendingAutoStep;
          const at = res.pendingAutoStepAt || 0;
          const lastCompletedId = res.lastCompletedPathwayId || "";
          if (!step || Date.now() - at > 45000) {
            if (step) setPendingAutoStep(null);
            return;
          }

          const ctx = getPageContext();
          if (step === "PICK_NEXT_NODE" && ctx.type === "journey") {
            const panels = document.querySelectorAll('.custom-panel[id^="sec_custom_panel_"]');
            const btns = getScopedActionButtons(document, { onlyVisible: true });
            if (panels.length > 0 && btns.length > 0) {
              if (autoStepTimer) clearTimeout(autoStepTimer);
              autoStepTimer = setTimeout(() => {
                setPendingAutoStep("START_FIRST_ITEM");
                openNextIncomplete(lastCompletedId);
              }, 500);
            }
          } else if (step === "START_FIRST_ITEM" && ctx.type === "pathway") {
            const btns = getScopedActionButtons(document, { onlyVisible: true });
            if (btns.length > 0) {
              if (autoStepTimer) clearTimeout(autoStepTimer);
              autoStepTimer = setTimeout(() => {
                setPendingAutoStep(null);
                openNextIncomplete();
              }, 600);
            }
          }
        }
      );
    } catch (_) {}
  }

  function checkAndClickViewContent() {
    if (!autoViewContentEnabled) return false;

    const links = Array.from(document.querySelectorAll(VIEW_CONTENT_SELECTOR));
    for (const link of links) {
      if (link.dataset.fspAutoClicked === "1") continue;
      if (!isElementVisible(link)) continue;

      const href = (link.getAttribute("href") || "").trim();
      if (!href || href === "#" || href.toLowerCase().startsWith("javascript:void")) continue;

      link.dataset.fspAutoClicked = "1";
      clickElementInPage(link);
      safeSendMessage({ type: "CONTENT_OPENED" });
      return true;
    }
    return false;
  }

  function isQuizItem(btn, card) {
    if (!btn) return false;
    const label = btn.textContent.trim().toLowerCase();
    if (btn.classList.contains("launchBtn") || label === "launch") return true;

    const onclick = (btn.getAttribute("onclick") || "").toLowerCase();
    const routelink = (btn.getAttribute("data-routelink") || "").toLowerCase();
    if (
      onclick.includes("getsubdata") ||
      onclick.includes("launchhackthon") ||
      routelink.includes("course_detail")
    ) {
      return true;
    }

    if (card) {
      const lines = (card.innerText || "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (
        lines.some(
          (l) =>
            /^(quiz|assessment|assessments|online assessment)\b/i.test(l) ||
            /^other$/i.test(l)
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function checkAndClickQuizLaunch() {
    if (!autoLaunchQuizEnabled || skipQuizzesEnabled) return false;

    const launchSelectors = [
      '.engine a.btn.launchBtn',
      '.engine button.btn.launchBtn',
      '[id^="sub_"] a.btn.launchBtn',
      '[id^="sub_"] button.btn.launchBtn',
      '.all_products a[onclick*="launch"]',
      '.all_products button[onclick*="launch"]'
    ].join(", ");

    const btns = Array.from(document.querySelectorAll(launchSelectors));
    for (const btn of btns) {
      if (btn.dataset.fspAutoLaunched === "1") continue;
      if (btn.classList.contains("disabled") || btn.disabled) continue;
      if (!isElementVisible(btn)) continue;
      const text = btn.textContent.trim().toLowerCase();
      if (!text.includes("launch")) continue;

      btn.dataset.fspAutoLaunched = "1";
      btn.scrollIntoView({ behavior: "smooth", block: "center" });
      clickElementInPage(btn);
      return true;
    }
    return false;
  }

  function getCardIdentity(card) {
    if (!card) return null;
    const lsClass = Array.from(card.classList).find((c) => /^my_ls_prod_\d+/.test(c)) || "";
    const firstLine = (card.innerText || "")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !/^(pathway|video|article|quiz|assessment|course)$/i.test(l)) || "";
    const allCards = Array.from(document.querySelectorAll(".allActiveProd, .activeProd"));
    const index = allCards.indexOf(card);
    return { lsClass, firstLine, index };
  }

  function findMatchingCard(target) {
    if (!target) return null;
    const allCards = Array.from(document.querySelectorAll(".allActiveProd, .activeProd"));
    if (target.lsClass) {
      const byClass = allCards.find((c) => c.classList.contains(target.lsClass));
      if (byClass) return byClass;
    }
    if (target.firstLine) {
      const byTitle = allCards.find((c) => (c.innerText || "").includes(target.firstLine));
      if (byTitle) return byTitle;
    }
    if (target.index >= 0 && allCards[target.index]) {
      return allCards[target.index];
    }
    return null;
  }

  function armEnrolFollowUp(btn) {
    const card = btn.closest(".allActiveProd, .activeProd");
    const target = getCardIdentity(card);
    if (!target) return;
    ensureObserver();
    pendingEnrolTarget = target;
    if (enrolTimer) clearTimeout(enrolTimer);
    enrolTimer = setTimeout(() => {
      pendingEnrolTarget = null;
    }, 15000);
  }

  function checkPendingEnrolTransition() {
    if (!pendingEnrolTarget) return;
    const card = findMatchingCard(pendingEnrolTarget);
    if (!card) return;

    const getStartedBtn = Array.from(card.querySelectorAll(ACTION_SELECTOR)).find((btn) => {
      const text = btn.textContent.trim().toLowerCase();
      return (text === "get started" || text === "launch" || text === "continue") && isElementVisible(btn);
    });

    if (getStartedBtn) {
      pendingEnrolTarget = null;
      if (enrolTimer) {
        clearTimeout(enrolTimer);
        enrolTimer = null;
      }
      setTimeout(() => {
        if (getStartedBtn.isConnected && isElementVisible(getStartedBtn)) {
          getStartedBtn.scrollIntoView({ behavior: "smooth", block: "center" });
          clickElementInPage(getStartedBtn);
        }
      }, 250);
    }
  }

  function checkPendingAdvanceAfterComplete() {
    if (!pendingAdvanceAfterComplete) return;

    const stillPresentAndVisible =
      watchedMarkCompleteBtn &&
      watchedMarkCompleteBtn.isConnected &&
      isElementVisible(watchedMarkCompleteBtn);

    if (!stillPresentAndVisible) {
      if (advanceTimer) clearTimeout(advanceTimer);
      advanceTimer = setTimeout(() => {
        if (!pendingAdvanceAfterComplete) return;
        pendingAdvanceAfterComplete = false;
        watchedMarkCompleteBtn = null;
        openNextIncomplete();
      }, 800);
    }
  }

  function goToParentJourneyAndStartNext(ctx) {
    if (nodeTransitionTriggered) return;

    // Prefer clicking the pathway page's own "Next ->" button when available & enabled
    const nextPathwayBtn = document.querySelector(
      "#pathway_button_content button.next-button:not(.disabled):not([disabled])"
    );
    if (nextPathwayBtn && isElementVisible(nextPathwayBtn)) {
      nodeTransitionTriggered = true;
      setPendingAutoStep("START_FIRST_ITEM", { lastCompletedPathwayId: ctx.currentId || "" });
      nextPathwayBtn.scrollIntoView({ behavior: "smooth", block: "center" });
      clickElementInPage(nextPathwayBtn);
      return;
    }

    if (!ctx.parentUrl) return;
    nodeTransitionTriggered = true;
    setPendingAutoStep("PICK_NEXT_NODE", { lastCompletedPathwayId: ctx.currentId || "" });
    window.location.href = ctx.parentUrl;
  }

  function checkPathwayNodeCompletion() {
    if (!autoNextNodeEnabled || nodeTransitionTriggered) return;
    const ctx = getPageContext();
    if (ctx.type !== "pathway") return;

    const data = parseCourseData();
    if (data.totalPathways === 0) return;

    const buttons = getScopedActionButtons(document, { onlyVisible: true, onlyEnabled: true });
    const remainingNonQuiz = buttons.filter((btn) => {
      const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
      return !isButtonCompleted(btn, card) && !isQuizItem(btn, card);
    }).length;

    if (data.remainingPathways > 0) {
      hadIncompleteOnPathway = true;
    }
    if (remainingNonQuiz > 0) {
      hadIncompleteNonQuizOnPathway = true;
    }

    const doneAll = hadIncompleteOnPathway && data.remainingPathways === 0;
    const doneNonQuiz =
      skipQuizzesEnabled && hadIncompleteNonQuizOnPathway && remainingNonQuiz === 0;

    if (doneAll || doneNonQuiz) {
      setTimeout(() => {
        const currentCtx = getPageContext();
        if (currentCtx.type !== "pathway") return;
        const recheckBtns = getScopedActionButtons(document, { onlyVisible: true, onlyEnabled: true });
        const recheckRemaining = recheckBtns.filter((btn) => {
          const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
          if (isButtonCompleted(btn, card)) return false;
          if (skipQuizzesEnabled && isQuizItem(btn, card)) return false;
          return true;
        }).length;

        if (recheckRemaining === 0) {
          goToParentJourneyAndStartNext(currentCtx);
        }
      }, 1200);
    }
  }

  function handleUrlChangeIfNeeded() {
    if (window.location.href === lastUrl) return;
    lastUrl = window.location.href;
    hadIncompleteOnPathway = false;
    hadIncompleteNonQuizOnPathway = false;
    nodeTransitionTriggered = false;
    pendingAdvanceAfterComplete = false;
    watchedMarkCompleteBtn = null;
    pendingEnrolTarget = null;
    processPendingAutoStep();
  }

  function ensureObserver() {
    if (observer || !isContextValid()) return;
    observer = new MutationObserver(() => {
      if (!isContextValid()) {
        if (typeof window.__fspHelperCleanup === "function") {
          window.__fspHelperCleanup();
        }
        return;
      }
      handleUrlChangeIfNeeded();
      if (autoViewContentEnabled) {
        checkAndClickViewContent();
      }
      if (autoLaunchQuizEnabled) {
        checkAndClickQuizLaunch();
      }
      if (pendingAdvanceAfterComplete) {
        checkPendingAdvanceAfterComplete();
      }
      if (pendingEnrolTarget) {
        checkPendingEnrolTransition();
      }
      if (autoNextNodeEnabled) {
        checkPathwayNodeCompletion();
      }
      processPendingAutoStep();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "href"]
    });
  }

  function setAutoViewContent(enabled) {
    autoViewContentEnabled = Boolean(enabled);
    if (autoViewContentEnabled) {
      ensureObserver();
      checkAndClickViewContent();
    }
  }

  function setAutoNextAfterComplete(enabled) {
    autoNextAfterCompleteEnabled = Boolean(enabled);
    if (autoNextAfterCompleteEnabled) {
      ensureObserver();
    }
  }

  function setAutoNextNode(enabled) {
    autoNextNodeEnabled = Boolean(enabled);
    if (autoNextNodeEnabled) {
      ensureObserver();
      checkPathwayNodeCompletion();
    }
  }

  function setAutoLaunchQuiz(enabled) {
    autoLaunchQuizEnabled = Boolean(enabled);
    if (autoLaunchQuizEnabled && !skipQuizzesEnabled) {
      ensureObserver();
      checkAndClickQuizLaunch();
    }
  }

  function setSkipQuizzes(enabled) {
    skipQuizzesEnabled = Boolean(enabled);
    if (skipQuizzesEnabled) {
      ensureObserver();
    }
  }

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(
      {
        autoViewContent: false,
        autoNextAfterComplete: true,
        autoNextNode: true,
        autoLaunchQuiz: false,
        skipQuizzes: true
      },
      (res) => {
        setSkipQuizzes(res.skipQuizzes);
        setAutoViewContent(res.autoViewContent);
        setAutoNextAfterComplete(res.autoNextAfterComplete);
        setAutoNextNode(res.autoNextNode);
        setAutoLaunchQuiz(res.autoLaunchQuiz);
        ensureObserver();
        processPendingAutoStep();
      }
    );
  }

  const onDocumentClick = (e) => {
    const enrolBtn = e.target && e.target.closest ? e.target.closest(ACTION_SELECTOR) : null;
    if (enrolBtn && /^enrol(l)?$/i.test(enrolBtn.textContent.trim())) {
      armEnrolFollowUp(enrolBtn);
    }

    if (!autoNextAfterCompleteEnabled) return;
    const btn = e.target && e.target.closest ? e.target.closest("#markasComplete") : null;
    if (!btn) return;

    const onclickAttr = (btn.getAttribute("onclick") || "").trim();
    if (!onclickAttr || btn.style.cursor === "not-allowed") return;

    ensureObserver();
    watchedMarkCompleteBtn = btn;
    pendingAdvanceAfterComplete = true;

    if (advanceTimer) clearTimeout(advanceTimer);
    setTimeout(() => {
      if (watchedMarkCompleteBtn === btn) {
        pendingAdvanceAfterComplete = false;
        watchedMarkCompleteBtn = null;
      }
    }, 15000);
  };

  document.addEventListener("click", onDocumentClick, true);

  window.__fspHelperCleanup = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    document.removeEventListener("click", onDocumentClick, true);
  };

  function isButtonCompleted(btn, card) {
    const title = (btn.getAttribute("title") || "").trim().toLowerCase();
    const label = btn.textContent.trim().toLowerCase();
    if (title === "retake" || label === "retake") return true;
    if (card) {
      const compl = card.querySelector(".compltxt");
      if (compl && compl.offsetParent !== null) return true;
    }
    return false;
  }

  function extractItemInfo(btn, idx) {
    const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
    const isCompleted = isButtonCompleted(btn, card);
    const label = btn.textContent.trim();
    const text = card ? card.innerText : "";
    const compMatch = text.match(/(\d+)\s+of\s+(\d+)\s+Completed/i);
    const itemsDone = compMatch ? parseInt(compMatch[1], 10) : 0;
    const itemsTotal = compMatch ? parseInt(compMatch[2], 10) : 0;

    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    let name = `Item ${idx + 1}`;
    const typeIdx = lines.findIndex((l) =>
      /^(pathway|video|article|quiz|assessment|course)$/i.test(l)
    );
    if (typeIdx !== -1 && lines[typeIdx + 1]) {
      name = lines[typeIdx + 1];
    } else if (lines.length > 0) {
      name = lines[0];
    }

    return {
      name,
      label,
      isCompleted,
      itemsDone,
      itemsTotal
    };
  }

  function parseCourseData() {
    const panels = Array.from(
      document.querySelectorAll('.custom-panel[id^="sec_custom_panel_"]')
    );

    let modules = [];
    if (panels.length > 0) {
      modules = panels.map((panel, idx) => {
        const titleEl = panel.querySelector("h4.pl-title");
        const moduleTitle = titleEl ? titleEl.textContent.trim() : `Module ${idx + 1}`;
        const buttons = getScopedActionButtons(panel);
        const pathways = buttons.map((btn, pIdx) => extractItemInfo(btn, pIdx));
        const completedCount = pathways.filter((p) => p.isCompleted).length;
        return {
          id: panel.id,
          title: moduleTitle,
          total: pathways.length,
          completed: completedCount,
          remaining: pathways.length - completedCount,
          pathways
        };
      });
    } else {
      const buttons = getScopedActionButtons(document, { onlyVisible: true });
      if (buttons.length > 0) {
        const items = buttons.map((btn, idx) => extractItemInfo(btn, idx));
        const completedCount = items.filter((p) => p.isCompleted).length;
        const headingEl = document.querySelector("h1, h2, .product_title, .course-title");
        const title = headingEl ? headingEl.textContent.trim() : "Current Pathway";
        modules = [
          {
            id: "current-pathway",
            title,
            total: items.length,
            completed: completedCount,
            remaining: items.length - completedCount,
            pathways: items
          }
        ];
      }
    }

    const totalPathways = modules.reduce((sum, m) => sum + m.total, 0);
    const completedPathways = modules.reduce((sum, m) => sum + m.completed, 0);

    return {
      url: window.location.href,
      totalPathways,
      completedPathways,
      remainingPathways: totalPathways - completedPathways,
      modules
    };
  }

  function openNextIncomplete(skipPathwayId = "") {
    const ctx = getPageContext();
    const buttons = getScopedActionButtons(document, { onlyVisible: true, onlyEnabled: true });

    let startIdx = 0;
    let foundSkipped = false;
    if (skipPathwayId) {
      const skippedIdx = buttons.findIndex((btn) => {
        const onclick = btn.getAttribute("onclick") || "";
        const href = btn.getAttribute("data-routelink") || btn.getAttribute("href") || "";
        return onclick.includes(skipPathwayId) || href.includes(skipPathwayId);
      });
      if (skippedIdx !== -1) {
        startIdx = skippedIdx + 1;
        foundSkipped = true;
      }
    }

    const candidates = buttons.slice(startIdx);
    const nextBtn =
      candidates.find((btn) => {
        const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
        if (isButtonCompleted(btn, card)) return false;
        if (ctx.type === "pathway" && skipQuizzesEnabled && isQuizItem(btn, card)) return false;
        return true;
      }) ||
      (!foundSkipped
        ? buttons.find((btn) => {
            const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
            const onclick = btn.getAttribute("onclick") || "";
            if (skipPathwayId && onclick.includes(skipPathwayId)) return false;
            if (isButtonCompleted(btn, card)) return false;
            if (ctx.type === "pathway" && skipQuizzesEnabled && isQuizItem(btn, card)) return false;
            return true;
          })
        : null);

    if (!nextBtn) {
      if (autoNextNodeEnabled && ctx.type === "pathway") {
        goToParentJourneyAndStartNext(ctx);
        return { ok: true, message: "Only quizzes left — moving to next Pathway node..." };
      }
      return { ok: false, message: "No remaining items found." };
    }

    const label = nextBtn.textContent.trim();

    if (/^enrol(l)?$/i.test(label)) {
      armEnrolFollowUp(nextBtn);
    }

    nextBtn.scrollIntoView({ behavior: "smooth", block: "center" });
    clickElementInPage(nextBtn);
    return { ok: true, message: `Clicked "${label}" on the next incomplete item.` };
  }

  function toggleHighlight(enable) {
    ensureHighlightStyle();
    const buttons = getScopedActionButtons(document);
    buttons.forEach((btn) => {
      const card = btn.closest(".allActiveProd, .activeProd") || btn.parentElement;
      if (!card) return;
      const isCompleted = isButtonCompleted(btn, card);

      card.classList.remove("fsp-helper-remaining", "fsp-helper-completed");
      if (enable) {
        card.classList.add(isCompleted ? "fsp-helper-completed" : "fsp-helper-remaining");
      }
    });
    return { ok: true, highlighted: enable };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === "GET_STATUS") {
      sendResponse(parseCourseData());
    } else if (msg.type === "OPEN_NEXT") {
      sendResponse(openNextIncomplete());
    } else if (msg.type === "TOGGLE_HIGHLIGHT") {
      sendResponse(toggleHighlight(Boolean(msg.enable)));
    } else if (msg.type === "SET_AUTO_VIEW_CONTENT") {
      setAutoViewContent(Boolean(msg.enable));
      sendResponse({ ok: true, autoViewContent: autoViewContentEnabled });
    } else if (msg.type === "SET_AUTO_NEXT_AFTER_COMPLETE") {
      setAutoNextAfterComplete(Boolean(msg.enable));
      sendResponse({ ok: true, autoNextAfterComplete: autoNextAfterCompleteEnabled });
    } else if (msg.type === "SET_AUTO_NEXT_NODE") {
      setAutoNextNode(Boolean(msg.enable));
      sendResponse({ ok: true, autoNextNode: autoNextNodeEnabled });
    } else if (msg.type === "SET_AUTO_LAUNCH_QUIZ") {
      setAutoLaunchQuiz(Boolean(msg.enable));
      sendResponse({ ok: true, autoLaunchQuiz: autoLaunchQuizEnabled });
    } else if (msg.type === "SET_SKIP_QUIZZES") {
      setSkipQuizzes(Boolean(msg.enable));
      sendResponse({ ok: true, skipQuizzes: skipQuizzesEnabled });
    }
    return true;
  });
})();
