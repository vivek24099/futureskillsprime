// Track tabs opened by auto-clicking "View Content" so we only close content tabs, not quizzes.
const fspPendingContentTabs = new Map(); // fspTabId -> Set<contentTabId>
const activeViewContentWindows = new Map(); // fspTabId -> expiresAt

function closeTrackedContentTabs(fspTabId) {
  const tabSet = fspPendingContentTabs.get(fspTabId);
  if (!tabSet || tabSet.size === 0) return;

  const ids = Array.from(tabSet);
  fspPendingContentTabs.delete(fspTabId);
  chrome.tabs.remove(ids, () => {
    void chrome.runtime.lastError;
  });
}

function switchBackToTab(fspTabId, fspWindowId, delayMs, shouldCloseContent, done) {
  setTimeout(() => {
    chrome.tabs.update(fspTabId, { active: true }, () => {
      if (chrome.runtime.lastError) {
        if (done) done({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }

      const finish = () => {
        if (shouldCloseContent) {
          // Slight delay after switching back so the main tab is cleanly active before closing content tab.
          setTimeout(() => closeTrackedContentTabs(fspTabId), 300);
        }
        if (done) done({ ok: true });
      };

      if (typeof fspWindowId === "number") {
        chrome.windows.update(fspWindowId, { focused: true }, () => {
          void chrome.runtime.lastError;
          finish();
        });
      } else {
        finish();
      }
    });
  }, delayMs);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "CLICK_IN_MAIN_WORLD" && sender.tab && sender.tab.id && msg.clickId) {
    chrome.scripting.executeScript(
      {
        target: { tabId: sender.tab.id },
        world: "MAIN",
        func: (clickId) => {
          const el = document.querySelector(`[data-fsp-click-id="${clickId}"]`);
          if (!el) return false;
          el.removeAttribute("data-fsp-click-id");
          el.click();
          return true;
        },
        args: [String(msg.clickId)]
      },
      (results) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: Boolean(results && results[0] && results[0].result) });
        }
      }
    );
    return true;
  }

  if (msg.type === "CONTENT_OPENED" && sender.tab && sender.tab.id) {
    const fspTabId = sender.tab.id;
    const fspWindowId = sender.tab.windowId;
    activeViewContentWindows.set(fspTabId, Date.now() + 4000);

    chrome.storage.local.get(
      { autoReturnToFsp: true, closeContentTabs: true },
      (res) => {
        if (!res.autoReturnToFsp) {
          sendResponse({ ok: false, skipped: true });
          return;
        }
        switchBackToTab(
          fspTabId,
          fspWindowId,
          1800,
          Boolean(res.closeContentTabs),
          sendResponse
        );
      }
    );
    return true;
  }
});

chrome.tabs.onCreated.addListener((newTab) => {
  if (!newTab.openerTabId || !newTab.id) return;
  const openerId = newTab.openerTabId;
  const contentTabId = newTab.id;
  const openerWinId = newTab.windowId;

  const armedUntil = activeViewContentWindows.get(openerId) || 0;
  const isFromViewContent = Date.now() <= armedUntil;

  if (isFromViewContent) {
    if (!fspPendingContentTabs.has(openerId)) {
      fspPendingContentTabs.set(openerId, new Set());
    }
    fspPendingContentTabs.get(openerId).add(contentTabId);
    return;
  }

  // Fallback only when autoViewContent is enabled and a content tab is opened directly from FSP.
  chrome.storage.local.get(
    { autoReturnToFsp: true, autoViewContent: false, closeContentTabs: true },
    (res) => {
      if (!res.autoReturnToFsp || !res.autoViewContent) return;
      chrome.tabs.get(openerId, (openerTab) => {
        if (chrome.runtime.lastError || !openerTab || !openerTab.url) return;
        if (!openerTab.url.includes("futureskillsprime.in")) return;

        // Do not auto-close or yank away if the user launched an assessment/quiz tab
        const pendingUrl = (newTab.pendingUrl || newTab.url || "").toLowerCase();
        if (pendingUrl.includes("assessment") || pendingUrl.includes("quiz")) return;

        if (!fspPendingContentTabs.has(openerId)) {
          fspPendingContentTabs.set(openerId, new Set());
        }
        fspPendingContentTabs.get(openerId).add(contentTabId);

        switchBackToTab(
          openerId,
          openerTab.windowId ?? openerWinId,
          2000,
          Boolean(res.closeContentTabs)
        );
      });
    }
  );
});
