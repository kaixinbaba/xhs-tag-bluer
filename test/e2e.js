#!/usr/bin/env node
/**
 * test/e2e.js
 * Loads the real unpacked MV3 Chrome extension into Chromium via Playwright and verifies
 * end-to-end hashtag conversion against a faithful HTTPS replica of `creator.xiaohongshu.com`.
 */
"use strict";

const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

const EXT_DIR = path.resolve(__dirname, "..");
let failed = 0;

function check(label, cond, detail = "") {
  console.log(`${cond ? "  ✓" : "  ✕"} ${label}${detail ? " — " + detail : ""}`);
  if (!cond) failed++;
}

function makeSelfSignedCert(dir) {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=creator.xiaohongshu.com",
      "-keyout",
      path.join(dir, "key.pem"),
      "-out",
      path.join(dir, "cert.pem"),
    ],
    { stdio: "ignore" }
  );
  return {
    key: fs.readFileSync(path.join(dir, "key.pem")),
    cert: fs.readFileSync(path.join(dir, "cert.pem")),
  };
}

/**
 * Mock `creator.xiaohongshu.com/publish/publish` page reproducing Xiaohongshu's
 * `.tiptap-container .ProseMirror`, 200ms debounced `#creator-editor-topic-container`,
 * `a.tiptap-topic[data-topic]` replacement + `\u00a0`, `.btns` toolbar, and publish button trap.
 */
const MOCK_CREATOR_HTML = `<!doctype html>
<html lang="zh-CN" data-xhs-tag-bluer-speed="test">
<head>
  <meta charset="utf-8" />
  <title>小红书创作服务平台 (E2E Replica)</title>
  <style>
    body { font-family: sans-serif; padding: 24px; }
    .edit-container { border: 1px solid #ddd; border-radius: 12px; padding: 16px; max-width: 720px; }
    .tiptap-container .ProseMirror { min-height: 160px; outline: none; white-space: pre-wrap; font-size: 15px; line-height: 1.6; }
    .tiptap-topic { color: #133667; text-decoration: none; cursor: pointer; }
    .content-hide { display: none; }
    .btns { display: flex; align-items: center; gap: 8px; margin-top: 12px; padding-top: 10px; border-top: 1px solid #f2f2f2; }
    .native-pill { padding: 4px 10px; border-radius: 999px; background: #f5f5f5; font-size: 13px; }
    #popover-mount { position: relative; margin-top: 6px; }
    #creator-editor-topic-container { border: 1px solid #eee; border-radius: 8px; background: #fff; box-shadow: 0 4px 12px rgba(0,0,0,0.08); padding: 4px 0; }
    #creator-editor-topic-container .item { display: flex; justify-content: space-between; padding: 6px 12px; cursor: pointer; }
    #creator-editor-topic-container .item:hover { background: #f8fafc; }
    .publish-footer { margin-top: 20px; }
  </style>
</head>
<body>
  <div class="edit-container">
    <div class="tiptap-container">
      <div class="ProseMirror" contenteditable="true" role="textbox"><p><br></p></div>
    </div>
    <div id="popover-mount"></div>
    <div class="btns">
      <div class="left-btns" style="display:inline-flex;align-items:center;gap:8px;">
        <span class="native-pill"># 话题</span>
        <span class="native-pill">@ 用户</span>
        <span class="native-pill">表情</span>
      </div>
    </div>
  </div>

  <div class="publish-footer">
    <xhs-publish-btn is-publish="true"><button id="pub-btn" class="bg-red" type="button">发布</button></xhs-publish-btn>
  </div>

  <script>
    window.__publishClicks = 0;
    window.__topicStore = [];
    document.getElementById("pub-btn").addEventListener("click", () => { window.__publishClicks++; });
    document.querySelector("xhs-publish-btn").addEventListener("click", () => { window.__publishClicks++; });

    // Topic catalog mimicking Xiaohongshu MentionList search behavior
    const OFFICIAL_TOPICS = {
      "小学英语": [{ id: "id_xxyy", name: "小学英语", viewNum: "8.2亿人浏览" }],
      "英语语法": [{ id: "id_yyyf", name: "英语语法", viewNum: "5.1亿人浏览" }],
      "小学英语语法": [{ id: "id_xxyyyf", name: "小学英语语法", viewNum: "9200万人浏览" }],
      "英语启蒙": [{ id: "id_yyqm", name: "英语启蒙", viewNum: "12亿人浏览" }],
      "迪迦奥特曼": [{ id: "id_tiga", name: "迪迦奥特曼", viewNum: "30亿人浏览" }],
      "英语学习方法": [{ id: "id_method", name: "英语学习方法", viewNum: "3.4亿人浏览" }],
      "三年级英语": [{ id: "id_g3", name: "三年级英语", viewNum: "6800万人浏览" }],
      "奶爸带娃": [{ id: "id_dad", name: "奶爸带娃", viewNum: "4.5亿人浏览" }],
      // Prefix-collision trap: longer topic appears FIRST, exact topic SECOND!
      "英语": [
        { id: "id_method_wrong", name: "英语学习方法", viewNum: "3.4亿人浏览" },
        { id: "id_eng_exact", name: "英语", viewNum: "25亿人浏览" }
      ]
    };

    const editor = document.querySelector(".ProseMirror");
    const mount = document.getElementById("popover-mount");
    let debounceTimer = null;
    let activeMatch = null;

    function detectHashtagBeforeCaret() {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
      const node = sel.anchorNode;
      const offset = sel.anchorOffset;
      if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
      if (node.parentElement && node.parentElement.closest("a[data-topic]")) return null;

      const before = node.nodeValue.slice(0, offset);
      const m = before.match(/(?:^|[\\s\\u00a0])(#([^\\s#\\[\\]]+))$/);
      if (!m) return null;
      const rawHash = m[1];
      const query = m[2];
      const startOffset = offset - rawHash.length;
      return { textNode: node, startOffset, endOffset: offset, query };
    }

    function renderSuggestionPopup(match) {
      mount.innerHTML = "";
      if (!match) return;

      if (match.query === "死胡同禁词") {
        mount.innerHTML = '<div id="creator-editor-topic-container" class="items"><div class="empty">无结果</div></div>';
        return;
      }

      let list = (OFFICIAL_TOPICS[match.query] || []).slice();
      if (!list.some((x) => x.name === match.query)) {
        // Same as Xiaohongshu MentionList: prepend newTopic_Id when no exact match exists
        list.unshift({ id: "newTopic_Id", name: match.query, viewNum: "新建话题" });
        list.push({ id: "id_noise", name: match.query + "合集", viewNum: "10万人浏览" });
      }

      const container = document.createElement("div");
      container.id = "creator-editor-topic-container";
      container.className = "items";

      list.forEach((item) => {
        const row = document.createElement("div");
        row.className = "item";
        row.setAttribute("data-impression", item.id);
        row.innerHTML = '<span class="name">#' + item.name + '</span><span class="meta">' + item.viewNum + '</span>';
        row.addEventListener("click", () => {
          if (!match.textNode.isConnected) return;
          const resolvedId = item.id === "newTopic_Id" ? "created_" + item.name : item.id;
          window.__topicStore.push({ id: resolvedId, name: item.name });

          const r = document.createRange();
          r.setStart(match.textNode, match.startOffset);
          r.setEnd(match.textNode, match.endOffset);
          r.deleteContents();

          const a = document.createElement("a");
          a.className = "tiptap-topic";
          a.setAttribute("contenteditable", "false");
          a.setAttribute("data-topic", JSON.stringify({ id: resolvedId, name: item.name }));
          a.innerHTML = "#" + item.name + '<span class="content-hide">[话题]#</span>';

          const nbsp = document.createTextNode("\\u00a0");
          r.insertNode(nbsp);
          r.insertNode(a);

          const sel = window.getSelection();
          const after = document.createRange();
          after.setStart(nbsp, 1);
          after.collapse(true);
          sel.removeAllRanges();
          sel.addRange(after);

          mount.innerHTML = "";
          activeMatch = null;
        });
        container.appendChild(row);
      });

      mount.appendChild(container);
    }

    function scheduleCheck() {
      if (debounceTimer) clearTimeout(debounceTimer);
      const match = detectHashtagBeforeCaret();
      activeMatch = match;
      if (!match) {
        mount.innerHTML = "";
        return;
      }
      // Reproduce Xiaohongshu's exact transient pre-debounce .empty ("无结果") for first 120ms,
      // followed by .loading-container, followed by real candidate items at 240ms!
      mount.innerHTML = '<div id="creator-editor-topic-container" class="items" style="position:fixed;bottom:20px;left:24px;"><div class="empty">无结果</div></div>';
      debounceTimer = setTimeout(() => {
        mount.innerHTML = '<div class="loading-container">加载中...</div>';
        debounceTimer = setTimeout(() => {
          renderSuggestionPopup(activeMatch);
        }, 120);
      }, 120);
    }

    editor.addEventListener("input", scheduleCheck);

    // Helper for E2E paste simulation (mirrors browser native plain-text paste + paste event)
    window.__simulatePaste = function (plainText) {
      editor.focus();
      editor.innerHTML = "";
      const lines = plainText.split("\\n");
      lines.forEach((line) => {
        const p = document.createElement("p");
        if (line) p.textContent = line;
        else p.innerHTML = "<br>";
        editor.appendChild(p);
      });
      const dt = new DataTransfer();
      dt.setData("text/plain", plainText);
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
      editor.dispatchEvent(ev);
    };
  </script>
</body>
</html>`;

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhs-tag-bluer-e2e-"));
  const tls = makeSelfSignedCert(tmpDir);

  const server = https.createServer(tls, (req, res) => {
    const host = String(req.headers.host || "").split(":")[0];
    if (host === "creator.xiaohongshu.com") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(MOCK_CREATOR_HTML);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>Other Site</title><div contenteditable='true'>#小学英语</div>");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const userDataDir = path.join(tmpDir, "profile");
  fs.mkdirSync(path.join(userDataDir, "Default"), { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "Default", "Preferences"),
    JSON.stringify({ extensions: { ui: { developer_mode: true } } })
  );

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: true,
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      "--ignore-certificate-errors",
      "--no-proxy-server",
      `--host-resolver-rules=MAP creator.xiaohongshu.com 127.0.0.1:${port}, MAP other.example 127.0.0.1:${port}`,
    ],
  });

  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.goto("https://creator.xiaohongshu.com/publish/publish?source=official");
    await page.waitForSelector("#xhs-tag-bluer-trigger", { timeout: 5000 });
    check("工具栏成功挂载「# 话题转蓝」胶囊按钮", true);

    // Scenario 1: Real Episode 19 copy + 9 mixed official & new topics on paste
    const ep19Copy = [
      "很多孩子写英语总忘加 s、漏变 ed、少写 be 动词，根源往往出在还在拿中文习惯套英文。",
      "",
      "1. 拼出 16 种时态（4 个时间 × 4 种状态）",
      "2. 整套语法底层逻辑我都画进了 110 页《小学英语语法知识树》全手册。",
      "",
      "#小学英语 #英语语法 #小学英语语法 #中英文思维差异 #英语启蒙 #迪迦奥特曼 #英语学习方法 #三年级英语 #奶爸带娃",
    ].join("\n");

    await page.evaluate((txt) => window.__simulatePaste(txt), ep19Copy);
    await page.waitForFunction(
      () => document.querySelectorAll(".ProseMirror a.tiptap-topic[data-topic]").length === 9,
      null,
      { timeout: 15000 }
    );
    await page.waitForFunction(
      () => !document.getElementById("xhs-tag-bluer-trigger").classList.contains("is-running"),
      null,
      { timeout: 5000 }
    );

    const s1 = await page.evaluate(() => {
      const links = [...document.querySelectorAll(".ProseMirror a.tiptap-topic[data-topic]")].map((a) =>
        JSON.parse(a.getAttribute("data-topic"))
      );
      const bodyText = document.querySelector(".ProseMirror").innerText;
      const hasDoubleSpaces = [...document.querySelectorAll(".ProseMirror a.tiptap-topic")].some(
        (a) => a.nextSibling && a.nextSibling.nodeType === 3 && /^\u00a0 /.test(a.nextSibling.nodeValue)
      );
      return { links, storeCount: window.__topicStore.length, bodyText, hasDoubleSpaces };
    });

    check(
      "粘贴整段正文后 9 个黑色 #标签 全部自动转为蓝色 a.tiptap-topic 节点（含新建话题）",
      s1.links.length === 9 &&
        s1.storeCount === 9 &&
        s1.links[3].id === "created_中英文思维差异" &&
        s1.bodyText.includes("110 页《小学英语语法知识树》"),
      JSON.stringify(s1.links.map((x) => x.name))
    );
    check("自动清理话题间多余重复空格", s1.hasDoubleSpaces === false);

    // Scenario 2: Prefix collision (`#英语` vs `#英语学习方法`)
    await page.evaluate(() => {
      window.__topicStore = [];
      window.__simulatePaste("测试精确匹配\n#英语 #英语学习方法");
    });
    await page.waitForFunction(
      () => document.querySelectorAll(".ProseMirror a.tiptap-topic[data-topic]").length === 2,
      null,
      { timeout: 10000 }
    );
    const s2 = await page.evaluate(() =>
      [...document.querySelectorAll(".ProseMirror a.tiptap-topic[data-topic]")].map((a) =>
        JSON.parse(a.getAttribute("data-topic"))
      )
    );
    check(
      "存在长词干扰时精确选中同名官方话题（#英语 不误选 #英语学习方法）",
      s2.length === 2 && s2[0].id === "id_eng_exact" && s2[1].id === "id_method",
      JSON.stringify(s2)
    );

    // Scenario 3: Dead-end empty result does not hang; manual button & 10-topic cap work
    await page.evaluate(() => {
      window.__topicStore = [];
      const editor = document.querySelector(".ProseMirror");
      const twelveTags = [
        "#死胡同禁词",
        ...Array.from({ length: 12 }, (_, i) => `#测试标签${i + 1}`),
      ].join(" ");
      editor.innerHTML = `<p>草稿箱历史黑字</p><p>${twelveTags}</p>`;
    });
    await page.click("#xhs-tag-bluer-trigger");
    await page.waitForFunction(
      () => !document.getElementById("xhs-tag-bluer-trigger").classList.contains("is-running"),
      null,
      { timeout: 18000 }
    );

    const s3 = await page.evaluate(() => ({
      blueCount: document.querySelectorAll(".ProseMirror a.tiptap-topic[data-topic]").length,
      statusText: document.getElementById("xhs-tag-bluer-status").textContent,
      publishClicks: window.__publishClicks,
    }));
    check(
      "手动点击「# 话题转蓝」跳过无结果词并严格遵守单篇 10 个话题上限",
      s3.blueCount === 10 && /10/.test(s3.statusText),
      `${s3.blueCount} blue | status="${s3.statusText}"`
    );
    check("全程绝不触碰「发布」按钮", s3.publishClicks === 0, `publishClicks=${s3.publishClicks}`);

    // Scenario 4: Non-XHS origin receives zero injection
    const otherPage = await context.newPage();
    await otherPage.goto("https://other.example/");
    await otherPage.waitForTimeout(400);
    const leaked = await otherPage.evaluate(() => Boolean(document.getElementById("xhs-tag-bluer-trigger")));
    check("非 creator.xiaohongshu.com 域名零脚本注入", leaked === false);

    check("页面零未捕获 JS 异常", pageErrors.length === 0, pageErrors.join("; "));
  } finally {
    await context.close();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (failed > 0) {
    console.error(`\nE2E failed with ${failed} broken assertion(s).`);
    process.exit(1);
  }
  console.log("\nAll E2E checks passed.");
})();
