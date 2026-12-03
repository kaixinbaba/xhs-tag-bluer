(function () {
  "use strict";

  const DEFAULTS = {
    autoConvertOnPaste: true,
    speedPreset: "turbo",
    allowFuzzyFallback: false,
  };

  const autoEl = document.getElementById("autoConvertOnPaste");
  const speedEl = document.getElementById("speedPreset");
  const fuzzyEl = document.getElementById("allowFuzzyFallback");
  const savedTip = document.getElementById("savedTip");

  let tipTimer = null;
  function flashSaved() {
    if (!savedTip) return;
    savedTip.textContent = "已保存";
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      savedTip.textContent = "";
    }, 1200);
  }

  function init() {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.get(DEFAULTS, (items) => {
      autoEl.checked = Boolean(items.autoConvertOnPaste);
      const sp = items.speedPreset;
      speedEl.value = !sp || sp === "normal" ? "turbo" : sp;
      fuzzyEl.checked = Boolean(items.allowFuzzyFallback);
    });

    autoEl.addEventListener("change", () => {
      chrome.storage.local.set({ autoConvertOnPaste: autoEl.checked }, flashSaved);
    });
    speedEl.addEventListener("change", () => {
      chrome.storage.local.set({ speedPreset: speedEl.value }, flashSaved);
    });
    fuzzyEl.addEventListener("change", () => {
      chrome.storage.local.set({ allowFuzzyFallback: fuzzyEl.checked }, flashSaved);
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
