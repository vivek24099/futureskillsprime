let highlighted = false;

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, async (response) => {
      if (!chrome.runtime.lastError) {
        resolve(response);
        return;
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ["content.js"]
        });
        chrome.tabs.sendMessage(tabId, message, (retryResponse) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(retryResponse);
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function renderStatus(data) {
  const subtitle = document.getElementById("subtitle");
  const summary = document.getElementById("summary");
  const modulesList = document.getElementById("modulesList");
  const openNextBtn = document.getElementById("openNextBtn");
  const highlightBtn = document.getElementById("highlightBtn");

  if (!data || data.totalPathways === 0) {
    subtitle.textContent = "No modules or items detected yet. Wait for page load or open a Journey/Pathway page.";
    summary.classList.add("hidden");
    openNextBtn.disabled = true;
    highlightBtn.disabled = true;
    return;
  }

  subtitle.textContent = `${data.completedPathways} of ${data.totalPathways} completed`;
  document.getElementById("completedCount").textContent = data.completedPathways;
  document.getElementById("remainingCount").textContent = data.remainingPathways;
  document.getElementById("totalCount").textContent = data.totalPathways;
  summary.classList.remove("hidden");

  openNextBtn.disabled = data.remainingPathways === 0;
  highlightBtn.disabled = false;

  modulesList.innerHTML = "";
  data.modules.forEach((mod) => {
    const card = document.createElement("div");
    card.className = "module-card";
    card.innerHTML = `
      <div class="module-header">
        <span>${mod.title}</span>
        <span>${mod.completed}/${mod.total} done</span>
      </div>
    `;
    modulesList.appendChild(card);
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  const tab = await getActiveTab();
  const statusMsg = document.getElementById("statusMsg");
  const subtitle = document.getElementById("subtitle");
  const autoViewToggle = document.getElementById("autoViewContentToggle");
  const autoReturnToggle = document.getElementById("autoReturnToggle");
  const closeContentTabsToggle = document.getElementById("closeContentTabsToggle");
  const skipQuizzesToggle = document.getElementById("skipQuizzesToggle");
  const autoNextCompleteToggle = document.getElementById("autoNextCompleteToggle");
  const autoNextNodeToggle = document.getElementById("autoNextNodeToggle");

  chrome.storage.local.get(
    {
      autoViewContent: false,
      autoReturnToFsp: true,
      closeContentTabs: true,
      skipQuizzes: true,
      autoNextAfterComplete: true,
      autoNextNode: true
    },
    (res) => {
      autoViewToggle.checked = Boolean(res.autoViewContent);
      autoReturnToggle.checked = Boolean(res.autoReturnToFsp);
      closeContentTabsToggle.checked = Boolean(res.closeContentTabs);
      skipQuizzesToggle.checked = Boolean(res.skipQuizzes);
      autoNextCompleteToggle.checked = Boolean(res.autoNextAfterComplete);
      autoNextNodeToggle.checked = Boolean(res.autoNextNode);
    }
  );

  autoReturnToggle.addEventListener("change", () => {
    const enable = autoReturnToggle.checked;
    chrome.storage.local.set({ autoReturnToFsp: enable });
    statusMsg.textContent = enable
      ? "Auto-return to FutureSkills tab enabled."
      : "Auto-return to FutureSkills tab disabled.";
  });

  closeContentTabsToggle.addEventListener("change", () => {
    const enable = closeContentTabsToggle.checked;
    chrome.storage.local.set({ closeContentTabs: enable });
    statusMsg.textContent = enable
      ? "Content tabs will close after returning."
      : "Content tabs will stay open.";
  });

  skipQuizzesToggle.addEventListener("change", async () => {
    const enable = skipQuizzesToggle.checked;
    chrome.storage.local.set({ skipQuizzes: enable });
    try {
      await sendToTab(tab.id, { type: "SET_SKIP_QUIZZES", enable });
      statusMsg.textContent = enable
        ? "Quizzes will be skipped; moving to next node."
        : "Quizzes will not be skipped.";
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });

  autoNextCompleteToggle.addEventListener("change", async () => {
    const enable = autoNextCompleteToggle.checked;
    chrome.storage.local.set({ autoNextAfterComplete: enable });
    try {
      await sendToTab(tab.id, { type: "SET_AUTO_NEXT_AFTER_COMPLETE", enable });
      statusMsg.textContent = enable
        ? 'Auto-next after "Mark as Complete" enabled.'
        : 'Auto-next after "Mark as Complete" disabled.';
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });

  autoNextNodeToggle.addEventListener("change", async () => {
    const enable = autoNextNodeToggle.checked;
    chrome.storage.local.set({ autoNextNode: enable });
    try {
      await sendToTab(tab.id, { type: "SET_AUTO_NEXT_NODE", enable });
      statusMsg.textContent = enable
        ? "Auto-next Pathway node enabled."
        : "Auto-next Pathway node disabled.";
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });

  if (!tab || !tab.id || !tab.url || !tab.url.includes("futureskillsprime.in")) {
    subtitle.textContent = "Navigate to futureskillsprime.in to use this extension.";
    return;
  }

  autoViewToggle.addEventListener("change", async () => {
    const enable = autoViewToggle.checked;
    chrome.storage.local.set({ autoViewContent: enable });
    try {
      await sendToTab(tab.id, { type: "SET_AUTO_VIEW_CONTENT", enable });
      statusMsg.textContent = enable
        ? 'Auto-click "View Content" enabled.'
        : 'Auto-click "View Content" disabled.';
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });

  try {
    const response = await sendToTab(tab.id, { type: "GET_STATUS" });
    renderStatus(response);
  } catch (err) {
    subtitle.textContent = "Could not connect to page. Try reloading the tab.";
    statusMsg.textContent = err.message;
  }

  document.getElementById("openNextBtn").addEventListener("click", async () => {
    try {
      const res = await sendToTab(tab.id, { type: "OPEN_NEXT" });
      if (res && res.message) {
        statusMsg.textContent = res.message;
      }
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });

  document.getElementById("highlightBtn").addEventListener("click", async () => {
    highlighted = !highlighted;
    try {
      await sendToTab(tab.id, { type: "TOGGLE_HIGHLIGHT", enable: highlighted });
      document.getElementById("highlightBtn").textContent = highlighted
        ? "Clear Highlights"
        : "Highlight Remaining";
    } catch (err) {
      statusMsg.textContent = err.message;
    }
  });
});
