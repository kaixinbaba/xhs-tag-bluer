/**
 * lib/tag-core.js
 * Pure hashtag parsing, validation, quota calculation, and topic item matching
 * aligned with Xiaohongshu Creator Center (TipTap MentionList) rules.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.XHSTagCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_TOPICS_PER_NOTE = 10;
  const MAX_TOPIC_BYTES = 30;

  // Exact forbidden character set from Xiaohongshu creator MentionList validator
  const FORBIDDEN_TOPIC_CHARS =
    /[`~!@#$%^&*()+=|{}':;\[\]<>/?~！@#￥%……&*——+|{}【】‘’；：“”'。，、？（）.,\-\s]/;

  // Characters right before '#' that indicate URL anchors, CSS colors, or code tokens rather than hashtags
  const INVALID_PREFIX_CHAR = /[A-Za-z0-9_/:.=&#-]/;

  /**
   * Compute Xiaohongshu topic byte length (ASCII except '^' = 1, others = 2).
   * @param {string} str
   * @returns {number}
   */
  function getTopicByteLength(str) {
    if (!str) return 0;
    let total = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      total += code > 127 || code === 94 ? 2 : 1;
    }
    return total;
  }

  /**
   * Validate whether a topic name (without leading '#') is legal in Xiaohongshu.
   * @param {string} name
   * @returns {{ valid: boolean, reason?: string }}
   */
  function validateTopicName(name) {
    if (typeof name !== "string" || !name) {
      return { valid: false, reason: "empty" };
    }
    if (FORBIDDEN_TOPIC_CHARS.test(name)) {
      return { valid: false, reason: "forbidden_char" };
    }
    if (getTopicByteLength(name) > MAX_TOPIC_BYTES) {
      return { valid: false, reason: "too_long" };
    }
    // Avoid treating pure numbers (#1, #99, #133667) or 6-char hex colors (#ff2442) as hashtags
    if (/^\d+$/.test(name) || /^(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{6}$/.test(name)) {
      return { valid: false, reason: "number_or_hex" };
    }
    return { valid: true };
  }

  /**
   * Extract plain-text hashtags from a string (e.g. clipboard text or a single DOM TextNode).
   * Supports both `#小学英语` and serialized plain text `#小学英语[话题]#`.
   *
   * @param {string} text
   * @returns {Array<{ raw: string, name: string, start: number, end: number, serializedSuffix: boolean }>}
   */
  function extractPlainHashtags(text) {
    if (typeof text !== "string" || !text.includes("#")) {
      return [];
    }

    const results = [];
    let cursor = 0;

    while (cursor < text.length) {
      const hashIdx = text.indexOf("#", cursor);
      if (hashIdx === -1) break;

      // Markdown heading `##` or `# Title`
      const nextChar = text[hashIdx + 1];
      if (!nextChar || nextChar === "#" || /\s/.test(nextChar)) {
        // Advance past consecutive '#' characters
        let skip = hashIdx + 1;
        while (skip < text.length && text[skip] === "#") skip++;
        cursor = skip;
        continue;
      }

      // Check preceding character for URL hashes / CSS hex / query params
      if (hashIdx > 0 && INVALID_PREFIX_CHAR.test(text[hashIdx - 1])) {
        cursor = hashIdx + 1;
        continue;
      }

      // Read candidate characters until whitespace, '#', or Xiaohongshu forbidden punctuation
      let endIdx = hashIdx + 1;
      while (endIdx < text.length) {
        const ch = text[endIdx];
        if (FORBIDDEN_TOPIC_CHARS.test(ch)) break;
        endIdx++;
      }

      const candidateName = text.slice(hashIdx + 1, endIdx);
      let fullEnd = endIdx;
      let serializedSuffix = false;

      // Handle pasted `#小学英语[话题]#` plain text gracefully
      if (text.slice(endIdx, endIdx + 5) === "[话题]#") {
        fullEnd = endIdx + 5;
        serializedSuffix = true;
      } else if (endIdx < text.length) {
        // If stopped directly at another '#' or ASCII word glue like `#foo@bar` or `#foo.bar`, reject glued tokens
        const stopChar = text[endIdx];
        if (stopChar === "@" || stopChar === "/" || stopChar === ":") {
          cursor = endIdx + 1;
          continue;
        }
      }

      const check = validateTopicName(candidateName);
      if (check.valid) {
        results.push({
          raw: text.slice(hashIdx, fullEnd),
          name: candidateName,
          start: hashIdx,
          end: fullEnd,
          serializedSuffix,
        });
        cursor = fullEnd;
      } else {
        cursor = Math.max(hashIdx + 1, endIdx);
      }
    }

    return results;
  }

  /**
   * Calculate how many plain hashtags can be converted without exceeding the 10-topic cap.
   *
   * @param {number} existingBlueCount
   * @param {Array<{ name: string }>} candidates
   * @param {number} [maxLimit=10]
   * @returns {{ remaining: number, accepted: Array<any>, overflowCount: number }}
   */
  function computeBatchQuota(existingBlueCount, candidates, maxLimit = MAX_TOPICS_PER_NOTE) {
    const safeExisting = Math.max(0, Number(existingBlueCount) || 0);
    const safeLimit = Math.max(0, Number(maxLimit) || MAX_TOPICS_PER_NOTE);
    const list = Array.isArray(candidates) ? candidates : [];
    const remaining = Math.max(0, safeLimit - safeExisting);
    const accepted = list.slice(0, remaining);
    return {
      remaining,
      accepted,
      overflowCount: Math.max(0, list.length - accepted.length),
    };
  }

  /**
   * Normalize topic text displayed in dropdown items (strips leading '#' and trims).
   * @param {string} raw
   * @returns {string}
   */
  function normalizeTopicLabel(raw) {
    if (typeof raw !== "string") return "";
    return raw.replace(/^#+/, "").trim();
  }

  /**
   * Pick the best candidate index from `#creator-editor-topic-container` items.
   * Priority:
   *   1. Official topic (not "新建话题") with exact case-sensitive name match
   *   2. Official topic with case-insensitive name match
   *   3. "新建话题" item with exact/case-insensitive name match
   *   4. Index 0 only when `allowFuzzyFallback === true`
   *
   * @param {Array<{ name: string, metaText?: string, isNewTopic?: boolean }>} items
   * @param {string} targetName
   * @param {{ allowFuzzyFallback?: boolean }} [options]
   * @returns {number} Matched index, or -1 if no safe match
   */
  function pickBestTopicItem(items, targetName, options = {}) {
    if (!Array.isArray(items) || items.length === 0) return -1;
    const want = normalizeTopicLabel(targetName);
    if (!want) return -1;
    const wantLower = want.toLowerCase();

    const parsed = items.map((item, index) => {
      const cleanName = normalizeTopicLabel(item && item.name ? item.name : "");
      const isNew = Boolean(
        (item && item.isNewTopic) ||
          (item && typeof item.metaText === "string" && item.metaText.includes("新建话题"))
      );
      return { index, cleanName, cleanLower: cleanName.toLowerCase(), isNew };
    });

    const exactOfficial = parsed.find((p) => !p.isNew && p.cleanName === want);
    if (exactOfficial) return exactOfficial.index;

    const ciOfficial = parsed.find((p) => !p.isNew && p.cleanLower === wantLower);
    if (ciOfficial) return ciOfficial.index;

    const exactNew = parsed.find((p) => p.isNew && p.cleanLower === wantLower);
    if (exactNew) return exactNew.index;

    if (options && options.allowFuzzyFallback) {
      return 0;
    }

    return -1;
  }

  return {
    MAX_TOPICS_PER_NOTE,
    MAX_TOPIC_BYTES,
    getTopicByteLength,
    validateTopicName,
    extractPlainHashtags,
    computeBatchQuota,
    normalizeTopicLabel,
    pickBestTopicItem,
  };
});
