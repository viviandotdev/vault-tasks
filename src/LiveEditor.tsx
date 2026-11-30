import { useEffect, useRef } from "react";
import { EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
  keymap,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { tags } from "@lezer/highlight";

/** Markup that is hidden when the cursor is not on its line (Obsidian-style live preview). */
const HIDDEN_MARKS = new Set([
  "HeaderMark",
  "EmphasisMark",
  "StrikethroughMark",
  "LinkMark",
  "URL",
  "QuoteMark",
]);

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.className = "cm-task-box";
    box.onmousedown = (e) => {
      e.preventDefault();
      // "[ ]" ↔ "[x]": the character after "[" is the state.
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" } });
    };
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-bullet";
    s.textContent = "•";
    return s;
  }
}

function activeLines(view: EditorView) {
  const { state } = view;
  const lines = new Set<number>();
  // Without focus every line is "preview": no raw markup shows.
  if (!view.hasFocus) return lines;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) lines.add(n);
  }
  return lines;
}

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(view);
  const onActive = (from: number, to: number) => {
    const a = state.doc.lineAt(from).number;
    const b = state.doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };
  const marks: { from: number; to: number; deco: Decoration }[] = [];

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        if (name === "FencedCode" || name === "CodeBlock") return false;

        if (name === "TaskMarker") {
          const checked = /x/i.test(state.sliceDoc(node.from, node.to));
          marks.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }),
          });
          return;
        }

        if (onActive(node.from, node.to)) return;

        if (name === "ListMark") {
          const text = state.sliceDoc(node.from, node.to);
          const next = node.node.nextSibling;
          // Bullets become "•"; numbers stay. A task line hides its bullet, the checkbox is enough.
          if (/^[-*+]$/.test(text)) {
            if (next?.name === "Task") {
              marks.push({ from: node.from, to: node.to + 1, deco: Decoration.replace({}) });
            } else {
              marks.push({ from: node.from, to: node.to, deco: Decoration.replace({ widget: new BulletWidget() }) });
            }
          }
          return;
        }

        if (name === "CodeMark" && node.node.parent?.name === "InlineCode") {
          marks.push({ from: node.from, to: node.to, deco: Decoration.replace({}) });
          return;
        }

        if (HIDDEN_MARKS.has(name)) {
          // A link's URL is hidden with its brackets; a bare autolink URL stays visible.
          if (name === "URL" && node.node.parent?.name !== "Link") return;
          let end = node.to;
          // Hide the space after "#" or ">" too.
          if ((name === "HeaderMark" || name === "QuoteMark") && state.sliceDoc(end, end + 1) === " ") end++;
          marks.push({ from: node.from, to: end, deco: Decoration.replace({}) });
        }
      },
    });
  }

  marks.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const m of marks) {
    if (m.from < last) continue; // skip overlaps
    builder.add(m.from, m.to, m.deco);
    last = m.to;
  }
  return builder.finish();
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.selectionSet ||
        u.focusChanged ||
        u.viewportChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      ) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.7em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.4em", fontWeight: "700" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "600" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.9em" },
  { tag: tags.quote, color: "var(--muted)" },
  { tag: [tags.processingInstruction, tags.meta], color: "var(--muted)" },
]);

const theme = EditorView.theme({
  "&": { color: "inherit", backgroundColor: "transparent", fontSize: "15px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65" },
  ".cm-content": { fontFamily: "inherit", lineHeight: "1.65", caretColor: "var(--accent)", padding: "0" },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--accent)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--active-bg) !important",
  },
});

type Props = {
  /** Initial text. The editor owns the text after mount; remount (with a React key) to load another note. */
  initial: string;
  onChange: (text: string) => void;
};

export default function LiveEditor({ initial, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          keymap.of([
            // Esc leaves the editor, so list shortcuts work again.
            { key: "Escape", run: (v) => (v.contentDOM.blur(), true) },
            // Ctrl+Z / Ctrl+Shift+Z. Mod-z (⌘Z) already comes from historyKeymap.
            { key: "Ctrl-z", run: undo, preventDefault: true },
            { key: "Ctrl-Shift-z", run: redo, preventDefault: true },
            // ⌘[ / ⌘] are the app's back / forward keys, not "indent less / more".
            ...defaultKeymap.filter((b) => b.key !== "Mod-[" && b.key !== "Mod-]"),
            ...historyKeymap,
            indentWithTab,
          ]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          livePreview,
          EditorView.lineWrapping,
          theme,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    return () => view.destroy();
    // Only on mount: the parent remounts this component for a different note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div className="live-editor" ref={host} />;
}
