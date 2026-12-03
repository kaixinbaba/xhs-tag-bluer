/**
 * content/page-bridge.js (runs in MAIN world on https://creator.xiaohongshu.com/*)
 * Safely bridges ProseMirror/TipTap selection & minimal transaction triggers without
 * exposing any global API to third-party scripts or touching network/publish controls.
 */
(function () {
  "use strict";

  if (window.__xhsTagBluerBridgeInstalled) return;
  window.__xhsTagBluerBridgeInstalled = true;

  const REQ_EVENT = "xhs-tag-bluer:bridge-req";
  const RES_EVENT = "xhs-tag-bluer:bridge-res";

  function getTipTapEditor() {
    if (window._tiptap_editor && window._tiptap_editor.view && window._tiptap_editor.commands) {
      return window._tiptap_editor;
    }
    const pmEl = document.querySelector(".tiptap-container .ProseMirror, .ProseMirror[contenteditable='true']");
    if (pmEl && pmEl.pmViewDesc && pmEl.pmViewDesc.view) {
      return { view: pmEl.pmViewDesc.view, commands: null };
    }
    return null;
  }

  function respond(requestId, payload) {
    document.dispatchEvent(
      new CustomEvent(RES_EVENT, {
        detail: Object.assign({ requestId }, payload),
      })
    );
  }

  /**
   * Given an active DOM Selection covering the target plain-text hashtag `[start, end]`,
   * trigger TipTap/ProseMirror's Suggestion plugin (`#query`) at the end of that hashtag.
   */
  function activateCurrentSelectionTag(detail) {
    const { name, serializedSuffix } = detail || {};
    if (!name) return { ok: false, usedTipTap: false, reason: "missing_name" };

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      return { ok: false, usedTipTap: false, reason: "no_selection" };
    }

    const range = sel.getRangeAt(0);
    const tiptap = getTipTapEditor();

    if (tiptap && tiptap.view) {
      try {
        const view = tiptap.view;
        const from = view.posAtDOM(range.startContainer, range.startOffset);
        const to = view.posAtDOM(range.endContainer, range.endOffset);

        if (typeof from === "number" && typeof to === "number" && to > from) {
          view.focus();
          if (serializedSuffix) {
            const replacement = "#" + name;
            if (tiptap.commands && window._tiptap_editor && window._tiptap_editor.chain) {
              window._tiptap_editor
                .chain()
                .focus()
                .insertContentAt({ from, to }, replacement)
                .run();
            } else {
              const tr = view.state.tr.insertText(replacement, from, to);
              view.dispatch(tr);
            }
            return { ok: true, usedTipTap: true };
          }

          const chars = Array.from(name);
          const lastChar = chars[chars.length - 1];
          const replaceFrom = Math.max(from, to - lastChar.length);

          if (tiptap.commands && window._tiptap_editor && window._tiptap_editor.chain) {
            window._tiptap_editor
              .chain()
              .focus()
              .insertContentAt({ from: replaceFrom, to }, lastChar)
              .run();
          } else {
            const tr = view.state.tr.insertText(lastChar, replaceFrom, to);
            view.dispatch(tr);
          }
          return { ok: true, usedTipTap: true };
        }
      } catch (err) {
        return { ok: false, usedTipTap: false, reason: String(err && err.message ? err.message : err) };
      }
    }

    return { ok: false, usedTipTap: false, reason: "tiptap_unavailable" };
  }

  /**
   * Collapse duplicate space (`\u00a0 `) immediately following `a[data-topic]`
   * because TipTap's `insertTopic` appends `\u00a0` while original text already had `" "`.
   */
  function collapseDuplicateTopicSpaces() {
    const editorRoot = document.querySelector(
      ".tiptap-container .ProseMirror, .ProseMirror[contenteditable='true'], div.ql-editor"
    );
    if (!editorRoot) return { cleaned: 0 };

    const tiptap = getTipTapEditor();
    let cleaned = 0;

    if (tiptap && tiptap.view) {
      try {
        const view = tiptap.view;
        const { state } = view;
        const edits = [];
        state.doc.descendants((node, pos) => {
          if (node.isText && typeof node.text === "string" && /^\u00a0 +/.test(node.text)) {
            const $pos = state.doc.resolve(pos);
            const before = $pos.nodeBefore;
            if (before && (before.type.name === "topic" || (before.attrs && before.attrs.data))) {
              const match = node.text.match(/^\u00a0( +)/);
              if (match) {
                edits.push({ from: pos + 1, to: pos + 1 + match[1].length });
              }
            }
          }
        });
        if (edits.length > 0) {
          let tr = view.state.tr;
          for (let i = edits.length - 1; i >= 0; i--) {
            tr = tr.delete(edits[i].from, edits[i].to);
            cleaned++;
          }
          view.dispatch(tr);
          return { cleaned };
        }
      } catch {
        // Fall through to safe DOM text cleanup
      }
    }

    const topicLinks = editorRoot.querySelectorAll("a[data-topic], a.tiptap-topic");
    topicLinks.forEach((link) => {
      const next = link.nextSibling;
      if (next && next.nodeType === Node.TEXT_NODE && /^\u00a0 +/.test(next.nodeValue)) {
        next.nodeValue = next.nodeValue.replace(/^\u00a0 +/, "\u00a0");
        cleaned++;
      }
    });
    return { cleaned };
  }

  document.addEventListener(REQ_EVENT, (ev) => {
    const detail = (ev && ev.detail) || {};
    const { requestId, action } = detail;
    if (!requestId) return;

    if (action === "activate-tag") {
      respond(requestId, activateCurrentSelectionTag(detail));
    } else if (action === "cleanup-spaces") {
      respond(requestId, collapseDuplicateTopicSpaces());
    } else {
      respond(requestId, { ok: false, reason: "unknown_action" });
    }
  });
})();
