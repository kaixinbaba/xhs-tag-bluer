/**
 * content/content.js (ISOLATED world on https://creator.xiaohongshu.com/*)
 * Detects pasted or existing black plain-text #hashtags in Xiaohongshu's publish editor,
 * opens the official `#creator-editor-topic-container` suggestion menu for each tag,
 * and clicks the exact matching topic item so it turns into an official blue topic node.
 *
 * Hard safety boundary: NEVER clicks publish or draft-save buttons, NEVER calls private APIs.
 */
(function () {
  "use strict";

  if (window.__xhsTagBluerLoaded) return;
  window.__xhsTagBluerLoaded = true;

  const Core = window.XHSTagCore;
  if (!Core) return;

  const EDITOR_SELECTORS = [
    ".tiptap-container .ProseMirror[contenteditable='true']",
    ".tiptap-container .ProseMirror",
    ".ProseMirror[contenteditable='true']",
    "div.ql-editor[contenteditable='true']",
    "div.ql-editor",
    "[role='textbox'][contenteditable='true']",
  ];

  const BLUE_TOPIC_SELECTOR = "a[data-topic], a.tiptap-topic, .mention[data-topic]";
  const SKIP_ANCESTOR_SELECTOR =
    "a[data-topic], a.tiptap-topic, .mention, .tiptap-at, .tiptap-travel, [contenteditable='false']";
  const POPUP_CONTAINER_SELECTORS = ["#creator-editor-topic-container", "#tributeContainer ul"];

  const DEFAULT_SETTINGS = {
    autoConvertOnPaste: true,
    speedPreset: "turbo", // turbo: 80-120ms (~0.1s), fast: 200-300ms, careful: 450-750ms
    allowFuzzyFallback: false,
  };

  const SPEED_RANGES = {
    turbo: [80, 120],
    fast: [200, 300],
    careful: [450, 750],
    test: [30, 50],
  };

  function normalizeSpeedPreset(preset) {
    if (!preset || preset === "normal") return "turbo";
    return SPEED_RANGES[preset] ? preset : "turbo";
  }

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let runningState = {
    running: false,
    abort: false,
  };
  let boundEditors = new WeakSet();
  let statusTimer = null;

  function loadSettings() {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(DEFAULT_SETTINGS, (items) => {
          if (!chrome.runtime?.lastError && items) {
            settings = Object.assign({}, DEFAULT_SETTINGS, items, {
              speedPreset: normalizeSpeedPreset(items.speedPreset),
            });
          }
        });
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== "local") return;
          for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (changes[key]) {
              settings[key] =
                key === "speedPreset"
                  ? normalizeSpeedPreset(changes[key].newValue)
                  : changes[key].newValue;
            }
          }
        });
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getStepDelayMs() {
    const testOverride = document.documentElement.getAttribute("data-xhs-tag-bluer-speed");
    const preset = testOverride || normalizeSpeedPreset(settings.speedPreset);
    const range = SPEED_RANGES[preset] || SPEED_RANGES.turbo;
    const [min, max] = range;
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  function isElementVisible(el) {
    return Boolean(el && el.isConnected && el.getClientRects().length > 0);
  }

  function findEditor() {
    for (const sel of EDITOR_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (isElementVisible(node)) {
          return node;
        }
      }
    }
    return null;
  }

  function countExistingBlueTopics(editorEl) {
    if (!editorEl) return 0;
    return editorEl.querySelectorAll(BLUE_TOPIC_SELECTOR).length;
  }

  /**
   * Scan live DOM TextNodes inside the editor (skipping already-blue topic nodes)
   * and return ordered plain-text hashtag occurrences.
   * `skippedByName` maps `tagName -> count of leading unconverted occurrences to skip`.
   */
  function scanPlainTagsInEditor(editorEl, skippedByName) {
    if (!editorEl) return [];
    const found = [];
    const seenByName = new Map();
    const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.includes("#")) {
          return NodeFilter.FILTER_SKIP;
        }
        const parent = node.parentElement;
        if (parent && parent.closest(SKIP_ANCESTOR_SELECTOR)) {
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let textNode;
    while ((textNode = walker.nextNode())) {
      const tags = Core.extractPlainHashtags(textNode.nodeValue);
      for (const tag of tags) {
        const seen = seenByName.get(tag.name) || 0;
        seenByName.set(tag.name, seen + 1);
        const skipCount = (skippedByName && skippedByName.get(tag.name)) || 0;
        if (seen < skipCount) {
          continue;
        }
        found.push(
          Object.assign({}, tag, {
            textNode,
          })
        );
      }
    }
    return found;
  }

  /**
   * Call MAIN-world bridge synchronously via CustomEvent, with timeout guard.
   */
  function callMainBridge(action, payload = {}) {
    return new Promise((resolve) => {
      const requestId = "req_" + Math.random().toString(36).slice(2) + "_" + Date.now();
      let settled = false;

      const onResponse = (ev) => {
        const detail = (ev && ev.detail) || {};
        if (detail.requestId !== requestId) return;
        settled = true;
        document.removeEventListener("xhs-tag-bluer:bridge-res", onResponse);
        resolve(detail);
      };

      document.addEventListener("xhs-tag-bluer:bridge-res", onResponse);
      document.dispatchEvent(
        new CustomEvent("xhs-tag-bluer:bridge-req", {
          detail: Object.assign({ requestId, action }, payload),
        })
      );

      setTimeout(() => {
        if (!settled) {
          document.removeEventListener("xhs-tag-bluer:bridge-res", onResponse);
          resolve({ ok: false, usedTipTap: false, reason: "bridge_timeout" });
        }
      }, 150);
    });
  }

  /**
   * Fallback activation when MAIN-world TipTap instance isn't present:
   * select the last character (or full serialized `#tag[话题]#`) in DOM Selection
   * and invoke `execCommand("insertText")` + `InputEvent` to trigger Suggestion.
   */
  function fallbackDomActivate(editorEl, target) {
    const { textNode, start, end, name, serializedSuffix } = target;
    if (!textNode || !textNode.isConnected) return false;

    editorEl.focus();
    const sel = window.getSelection();
    if (!sel) return false;

    const range = document.createRange();
    let insertStr;

    if (serializedSuffix) {
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      insertStr = "#" + name;
    } else {
      const chars = Array.from(name);
      const lastChar = chars[chars.length - 1];
      const replaceStart = Math.max(start + 1, end - lastChar.length);
      range.setStart(textNode, replaceStart);
      range.setEnd(textNode, end);
      insertStr = lastChar;
    }

    sel.removeAllRanges();
    sel.addRange(range);

    let executed = false;
    try {
      executed = document.execCommand("insertText", false, insertStr);
    } catch {
      executed = false;
    }

    if (!executed) {
      range.deleteContents();
      const inserted = document.createTextNode(insertStr);
      range.insertNode(inserted);
      const after = document.createRange();
      after.setStart(inserted, inserted.nodeValue.length);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
      editorEl.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertText",
          data: insertStr,
        })
      );
    }
    return true;
  }

  /**
   * Read currently visible items inside `#creator-editor-topic-container`.
   */
  function readVisibleTopicPopup() {
    for (const containerSel of POPUP_CONTAINER_SELECTORS) {
      const container = document.querySelector(containerSel);
      if (!isElementVisible(container)) {
        continue;
      }

      let rawEls = Array.from(
        container.querySelectorAll(".item, .publish-topic-item, [data-impression]")
      );
      if (rawEls.length === 0) {
        rawEls = Array.from(container.children).filter(
          (el) =>
            !el.classList.contains("empty") &&
            !el.classList.contains("loading-container") &&
            !el.classList.contains("noMatchTemplate")
        );
      }

      if (rawEls.length === 0) {
        if (container.querySelector(".empty, .noMatchTemplate")) {
          return { state: "empty", items: [] };
        }
        continue;
      }

      const items = rawEls.map((el) => {
        const nameNode = el.querySelector(".name, .menu-item-string");
        const nameText = nameNode
          ? nameNode.textContent
          : el.firstElementChild
            ? el.firstElementChild.textContent
            : el.textContent;
        const fullText = el.textContent || "";
        return {
          el,
          name: Core.normalizeTopicLabel(nameText || ""),
          metaText: fullText,
          isNewTopic: fullText.includes("新建话题"),
        };
      });

      return { state: "ready", items };
    }

    return { state: "closed", items: [] };
  }

  /**
   * Wait for `#creator-editor-topic-container` using a live MutationObserver (0ms click latency)
   * plus a 25ms timer for timeout / post-debounce `.empty` detection.
   * Note: Xiaohongshu briefly renders `.empty` ("无结果") during the first ~200ms BEFORE
   * its debounced search starts, so `.empty` is only authoritative after 650ms.
   */
  function waitForMatchingPopupItem(targetName, timeoutMs = 2800) {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const wantLower = Core.normalizeTopicLabel(targetName).toLowerCase();
      let settled = false;
      let observer = null;
      let timer = null;

      function finish(res) {
        if (settled) return;
        settled = true;
        if (observer) observer.disconnect();
        if (timer) clearInterval(timer);
        resolve(res);
      }

      function checkNow() {
        if (settled) return;
        if (runningState.abort) {
          finish({ outcome: "aborted" });
          return;
        }

        const elapsed = Date.now() - startedAt;
        const popup = readVisibleTopicPopup();

        if (popup.state === "ready" && popup.items.length > 0) {
          const bestIdx = Core.pickBestTopicItem(popup.items, targetName, {
            allowFuzzyFallback: false,
          });
          if (bestIdx !== -1) {
            finish({ outcome: "matched", item: popup.items[bestIdx] });
            return;
          }
          if (settings.allowFuzzyFallback && elapsed >= 550) {
            const anyMentioned = popup.items.some((it) => it.name.toLowerCase().includes(wantLower));
            if (anyMentioned) {
              finish({ outcome: "matched", item: popup.items[0] });
              return;
            }
          }
        } else if (popup.state === "empty" && elapsed >= 680) {
          finish({ outcome: "empty" });
          return;
        }

        if (elapsed >= timeoutMs) {
          if (popup.state === "ready" && popup.items.length > 0 && settings.allowFuzzyFallback) {
            finish({ outcome: "matched", item: popup.items[0] });
          } else {
            finish({ outcome: "timeout" });
          }
        }
      }

      observer = new MutationObserver(checkNow);
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
      timer = setInterval(checkNow, 25);
      checkNow();
    });
  }

  /**
   * Dismiss open suggestion popover cleanly if a tag had no match.
   */
  function dismissPopupIfOpen(editorEl) {
    try {
      const sel = window.getSelection();
      if (sel && editorEl) {
        sel.collapseToEnd();
      }
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
      );
    } catch {
      // Ignore
    }
  }

  /**
   * Convert one plain-text hashtag target into a blue topic node.
   */
  async function convertSingleTag(editorEl, target) {
    const { textNode, start, end, name, serializedSuffix } = target;
    if (!textNode || !textNode.isConnected) return false;

    const beforeBlueCount = countExistingBlueTopics(editorEl);

    // Ensure any lingering popup from prior manual cursor position is closed before activating next tag
    if (readVisibleTopicPopup().state === "ready") {
      dismissPopupIfOpen(editorEl);
      const closeDeadline = Date.now() + 80;
      while (Date.now() < closeDeadline && readVisibleTopicPopup().state === "ready") {
        await sleep(15);
      }
    }

    // Set DOM selection to `[start, end]` first so MAIN bridge can resolve exact ProseMirror positions
    const sel = window.getSelection();
    if (!sel) return false;
    const fullRange = document.createRange();
    fullRange.setStart(textNode, start);
    fullRange.setEnd(textNode, end);
    sel.removeAllRanges();
    sel.addRange(fullRange);

    const bridgeRes = await callMainBridge("activate-tag", { name, serializedSuffix });
    if (!bridgeRes || !bridgeRes.ok) {
      fallbackDomActivate(editorEl, target);
    }

    let waitRes = await waitForMatchingPopupItem(name, 2600);

    // Retry once via DOM re-insert if first cursor/transaction didn't wake up MentionList
    if (waitRes.outcome === "timeout" && !runningState.abort) {
      const retryScan = scanPlainTagsInEditor(editorEl, null).find((t) => t.name === name);
      if (retryScan) {
        fallbackDomActivate(editorEl, retryScan);
        waitRes = await waitForMatchingPopupItem(name, 2200);
      }
    }

    if (waitRes.outcome !== "matched" || !waitRes.item || !waitRes.item.el) {
      dismissPopupIfOpen(editorEl);
      return false;
    }

    waitRes.item.el.click();

    if (countExistingBlueTopics(editorEl) > beforeBlueCount) {
      return true;
    }

    // Wait up to 800ms for async newTopic creation to insert `a[data-topic]`
    const confirmDeadline = Date.now() + 800;
    while (Date.now() < confirmDeadline) {
      await sleep(15);
      if (countExistingBlueTopics(editorEl) > beforeBlueCount) {
        return true;
      }
    }

    return countExistingBlueTopics(editorEl) > beforeBlueCount;
  }

  /**
   * Run batch conversion of all plain-text `#标签` currently in the editor.
   */
  async function runConversionBatch(triggerSource) {
    if (runningState.running) {
      return;
    }

    const editorEl = findEditor();
    if (!editorEl) {
      if (triggerSource === "button") {
        setToolbarStatus("未检测到正文编辑框", "warn", 2500);
      }
      return;
    }

    const initialCandidates = scanPlainTagsInEditor(editorEl, null);
    if (initialCandidates.length === 0) {
      if (triggerSource === "button") {
        const blueCount = countExistingBlueTopics(editorEl);
        setToolbarStatus(
          blueCount > 0 ? `当前 ${blueCount} 个话题已全部是蓝色` : "正文中没有待转换的黑色 #话题",
          "ok",
          2600
        );
      }
      return;
    }

    const existingBlue = countExistingBlueTopics(editorEl);
    const quota = Core.computeBatchQuota(existingBlue, initialCandidates, Core.MAX_TOPICS_PER_NOTE);

    if (quota.accepted.length === 0) {
      setToolbarStatus(`已达平台 ${Core.MAX_TOPICS_PER_NOTE} 个话题上限，停止转换`, "warn", 3500);
      return;
    }

    runningState.running = true;
    runningState.abort = false;
    updateTriggerButtonUI();

    const skippedByName = new Map();
    let convertedCount = 0;
    const failedNames = [];
    let overflowCount = 0;

    try {
      while (!runningState.abort) {
        const currentBlue = countExistingBlueTopics(editorEl);
        const liveCandidates = scanPlainTagsInEditor(editorEl, skippedByName);

        if (liveCandidates.length === 0) {
          break;
        }
        if (currentBlue >= Core.MAX_TOPICS_PER_NOTE) {
          overflowCount = liveCandidates.length;
          break;
        }

        const target = liveCandidates[0];
        const remainingQuota = Core.MAX_TOPICS_PER_NOTE - currentBlue;
        const totalExpected = convertedCount + Math.min(remainingQuota, liveCandidates.length);

        setToolbarStatus(
          `正在转蓝 (${convertedCount + 1}/${totalExpected})：#${target.name}`,
          "running",
          0
        );

        const ok = await convertSingleTag(editorEl, target);
        if (ok) {
          convertedCount++;
        } else {
          skippedByName.set(target.name, (skippedByName.get(target.name) || 0) + 1);
          failedNames.push("#" + target.name);
        }

        const afterBlue = countExistingBlueTopics(editorEl);
        const nextCandidates = scanPlainTagsInEditor(editorEl, skippedByName);
        if (!runningState.abort && afterBlue < Core.MAX_TOPICS_PER_NOTE && nextCandidates.length > 0) {
          await sleep(getStepDelayMs());
        }
      }

      await callMainBridge("cleanup-spaces");

      if (runningState.abort) {
        setToolbarStatus(`已手动停止（已转蓝 ${convertedCount} 个）`, "warn", 3200);
      } else {
        const parts = [`已转蓝 ${convertedCount} 个话题`];
        if (overflowCount > 0) {
          parts.push(`超出 10 个上限跳过 ${overflowCount} 个`);
        }
        if (failedNames.length > 0) {
          parts.push(`未匹配 ${failedNames.length} 个`);
        }
        setToolbarStatus(
          parts.join(" · "),
          failedNames.length > 0 || overflowCount > 0 ? "warn" : "ok",
          4200
        );
      }
    } finally {
      runningState.running = false;
      runningState.abort = false;
      updateTriggerButtonUI();
    }
  }

  /**
   * UI: Inject `# 话题转蓝` capsule button next to Xiaohongshu's `# 话题` / `@ 用户` / `表情` toolbar.
   */
  function findToolbarRow(editorEl) {
    const scope =
      editorEl.closest(".edit-container, .post-content, .c-input, .rich-editor-wrapper") ||
      (editorEl.parentElement && editorEl.parentElement.parentElement) ||
      document;

    const btns = scope.querySelector(".btns");
    if (btns) {
      return btns;
    }

    // Fallback: look for sibling container containing `# 话题` or `@ 用户`
    const candidates = scope.querySelectorAll("button, div, span");
    for (const node of candidates) {
      const txt = (node.textContent || "").trim();
      if ((txt === "话题" || txt === "# 话题" || txt === "@ 用户") && node.parentElement) {
        return node.parentElement;
      }
    }
    return null;
  }

  function ensureToolbarUI() {
    const editorEl = findEditor();
    if (!editorEl) return;

    bindPasteListener(editorEl);

    if (document.getElementById("xhs-tag-bluer-wrap")) return;

    const wrap = document.createElement("span");
    wrap.id = "xhs-tag-bluer-wrap";
    wrap.className = "xhs-tag-bluer-wrap";
    // Prevent mousedown from stealing focus/selection from ProseMirror
    wrap.addEventListener("mousedown", (e) => e.preventDefault());

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "xhs-tag-bluer-trigger";
    btn.className = "xhs-tag-bluer-btn";
    btn.textContent = "# 话题转蓝";
    btn.title = "将正文中粘贴的黑色 #话题 逐个唤起官方联想并转为蓝色有效话题";
    btn.addEventListener("click", () => {
      if (runningState.running) {
        runningState.abort = true;
        updateTriggerButtonUI();
      } else {
        runConversionBatch("button");
      }
    });

    const status = document.createElement("span");
    status.id = "xhs-tag-bluer-status";
    status.className = "xhs-tag-bluer-status";

    wrap.appendChild(btn);
    wrap.appendChild(status);

    const toolbarRow = findToolbarRow(editorEl);
    if (toolbarRow) {
      toolbarRow.appendChild(wrap);
    } else if (editorEl.parentElement) {
      editorEl.parentElement.insertAdjacentElement("afterend", wrap);
    }
  }

  function updateTriggerButtonUI() {
    const btn = document.getElementById("xhs-tag-bluer-trigger");
    if (!btn) return;
    if (runningState.running) {
      btn.textContent = runningState.abort ? "正在停止…" : "■ 停止转蓝";
      btn.classList.add("is-running");
    } else {
      btn.textContent = "# 话题转蓝";
      btn.classList.remove("is-running");
    }
  }

  function setToolbarStatus(message, tone = "ok", autoClearMs = 3000) {
    const statusEl = document.getElementById("xhs-tag-bluer-status");
    if (!statusEl) return;

    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }

    statusEl.textContent = message || "";
    statusEl.setAttribute("data-tone", tone);

    if (message && autoClearMs > 0) {
      statusTimer = setTimeout(() => {
        if (!runningState.running && statusEl.textContent === message) {
          statusEl.textContent = "";
          statusEl.removeAttribute("data-tone");
        }
      }, autoClearMs);
    }
  }

  /**
   * Listen to native paste on the editor; let ProseMirror handle formatting natively,
   * then automatically convert newly pasted plain-text `#标签`.
   */
  function bindPasteListener(editorEl) {
    if (!editorEl || boundEditors.has(editorEl)) return;
    boundEditors.add(editorEl);

    editorEl.addEventListener("paste", (ev) => {
      if (!settings.autoConvertOnPaste || runningState.running) return;
      const clipText = ev.clipboardData ? ev.clipboardData.getData("text/plain") : "";
      if (!clipText || Core.extractPlainHashtags(clipText).length === 0) {
        return;
      }
      // Allow native paste to finish committing paragraphs into ProseMirror first
      setTimeout(() => {
        ensureToolbarUI();
        runConversionBatch("paste");
      }, 50);
    });
  }

  function boot() {
    loadSettings();
    ensureToolbarUI();

    const observer = new MutationObserver(() => {
      ensureToolbarUI();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
