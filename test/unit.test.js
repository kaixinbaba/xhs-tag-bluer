"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Core = require("../lib/tag-core.js");

const ROOT = path.resolve(__dirname, "..");

test("manifest.json adheres to strict least-privilege MV3 boundaries", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://creator.xiaohongshu.com/*"]);
  assert.equal(manifest.optional_host_permissions, undefined);

  for (const relPath of Object.values(manifest.icons)) {
    const abs = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(abs), `Missing icon: ${relPath}`);
    const buf = fs.readFileSync(abs);
    assert.deepEqual(buf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]), `${relPath} is not PNG`);
  }

  assert.ok(fs.existsSync(path.join(ROOT, manifest.action.default_popup)));
  for (const cs of manifest.content_scripts) {
    assert.deepEqual(cs.matches, ["https://creator.xiaohongshu.com/*"]);
    for (const js of cs.js || []) {
      assert.ok(fs.existsSync(path.join(ROOT, js)), `Missing script: ${js}`);
    }
    for (const css of cs.css || []) {
      assert.ok(fs.existsSync(path.join(ROOT, css)), `Missing stylesheet: ${css}`);
    }
  }
});

test("source files never reference or click publish / draft-save controls", () => {
  const sourceFiles = [
    "lib/tag-core.js",
    "content/page-bridge.js",
    "content/content.js",
    "popup/popup.js",
  ];
  for (const rel of sourceFiles) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(/xhs-publish-btn|publish-page-publish-btn/.test(code), false, `${rel} must not touch publish button`);
  }
});

test("extractPlainHashtags parses real multi-paragraph Xiaohongshu copy accurately", () => {
  const sample = [
    "很多孩子写英语总忘加 s、漏变 ed、少写 be 动词。",
    "1. 拼出 16 种时态（4 个时间 × 4 种状态）",
    "2. 参考链接 https://www.xiaohongshu.com/explore/123#anchor 与颜色 #133667 不应误判",
    "# 一级标题不应识别",
    "## 二级标题也不应识别",
    "问题 #1 与 #99 序号不应识别",
    "",
    "#小学英语 #英语语法 #小学英语语法 #中英文思维差异 #英语启蒙 #迪迦奥特曼 #英语学习方法 #三年级英语 #奶爸带娃",
  ].join("\n");

  const tags = Core.extractPlainHashtags(sample);
  assert.deepEqual(
    tags.map((t) => t.name),
    [
      "小学英语",
      "英语语法",
      "小学英语语法",
      "中英文思维差异",
      "英语启蒙",
      "迪迦奥特曼",
      "英语学习方法",
      "三年级英语",
      "奶爸带娃",
    ]
  );
});

test("extractPlainHashtags supports serialized #词[话题]# plain text and enforces 30-byte limit", () => {
  const text = "#测试话题A[话题]# #一二三四五六七八九十壹贰叁肆伍 #一二三四五六七八九十壹贰叁肆伍陆 #2026高考";
  const tags = Core.extractPlainHashtags(text);

  assert.equal(tags.length, 3);
  assert.equal(tags[0].name, "测试话题A");
  assert.equal(tags[0].serializedSuffix, true);
  assert.equal(tags[0].raw, "#测试话题A[话题]#");

  // 15 Chinese chars = 30 bytes (allowed); 16 Chinese chars = 32 bytes (rejected)
  assert.equal(tags[1].name, "一二三四五六七八九十壹贰叁肆伍");
  assert.equal(tags[2].name, "2026高考");
});

test("computeBatchQuota caps total topics at 10", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => ({ name: `话题${i + 1}` }));
  const q1 = Core.computeBatchQuota(0, twelve, 10);
  assert.equal(q1.accepted.length, 10);
  assert.equal(q1.overflowCount, 2);

  const q2 = Core.computeBatchQuota(8, twelve, 10);
  assert.equal(q2.accepted.length, 2);
  assert.equal(q2.overflowCount, 10);

  const q3 = Core.computeBatchQuota(10, twelve, 10);
  assert.equal(q3.accepted.length, 0);
  assert.equal(q3.remaining, 0);
});

test("pickBestTopicItem prioritizes exact official topic over longer prefix or newTopic", () => {
  const candidates = [
    { name: "#英语学习方法", metaText: "#英语学习方法 5000万浏览" },
    { name: "#英语", metaText: "#英语 新建话题", isNewTopic: true },
    { name: "#英语", metaText: "#英语 2.1亿浏览" },
  ];
  assert.equal(Core.pickBestTopicItem(candidates, "英语"), 2);

  const newOnly = [
    { name: "#中英文思维差异", metaText: "#中英文思维差异 新建话题", isNewTopic: true },
    { name: "#中英文思维", metaText: "#中英文思维 120万浏览" },
  ];
  assert.equal(Core.pickBestTopicItem(newOnly, "中英文思维差异"), 0);

  const unrelated = [{ name: "#完全无关", metaText: "#完全无关 10万浏览" }];
  assert.equal(Core.pickBestTopicItem(unrelated, "英语", { allowFuzzyFallback: false }), -1);
  assert.equal(Core.pickBestTopicItem(unrelated, "英语", { allowFuzzyFallback: true }), 0);
});
