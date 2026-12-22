import { useEffect, useRef, useState } from "react";
import { Compartment, EditorState, Facet, Prec, type Range } from "@codemirror/state";
import { getCM, vim } from "@replit/codemirror-vim";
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
import type { SyntaxNode } from "@lezer/common";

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
    if (view.state.readOnly) {
      box.disabled = true;
      return box;
    }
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

const COPY_ICON =
  '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 3.5v-.25A1.75 1.75 0 0 0 8.75 1.5h-5.5A1.75 1.75 0 0 0 1.5 3.25v5.5c0 .97.78 1.75 1.75 1.75h.25" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
const COPIED_ICON =
  '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.4 6.6 11.5 12.5 4.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** The copy button in a code block's top-right corner. */
class CopyCodeWidget extends WidgetType {
  constructor(readonly code: string) {
    super();
  }
  eq(other: CopyCodeWidget) {
    return other.code === this.code;
  }
  toDOM() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-code-copy";
    button.title = "Copy code";
    button.setAttribute("aria-label", "Copy code");
    button.innerHTML = COPY_ICON;
    let reset = 0;
    button.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigator.clipboard.writeText(this.code).then(() => {
        button.innerHTML = COPIED_ICON;
        button.classList.add("copied");
        window.clearTimeout(reset);
        reset = window.setTimeout(() => {
          button.innerHTML = COPY_ICON;
          button.classList.remove("copied");
        }, 1500);
      });
    };
    return button;
  }
  ignoreEvent() {
    return true;
  }
}

type ImageLoader = (target: string) => Promise<string>;
type ImageCopier = (target: string) => Promise<void>;
type ImageSaver = (name: string, bytes: Uint8Array) => Promise<string>;

/** Turns an embedded image's target into a URL an <img> can show. */
const imageLoader = Facet.define<ImageLoader, ImageLoader | undefined>({ combine: (values) => values[0] });
/** Copies an embedded image's pixels to the system clipboard. */
const imageCopier = Facet.define<ImageCopier, ImageCopier | undefined>({ combine: (values) => values[0] });

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;
const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

function pastedImageName(file: File): string {
  const existing = file.name?.trim();
  if (existing && !/^image\.[a-z0-9]+$/i.test(existing) && IMAGE_FILE.test(existing)) return existing;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const ext = MIME_EXT[file.type.toLowerCase()] ?? "png";
  return `Pasted image ${stamp}.${ext}`;
}

class ImageWidget extends WidgetType {
  constructor(readonly target: string, readonly alt: string, readonly width: number | null) {
    super();
  }
  eq(other: ImageWidget) {
    return other.target === this.target && other.alt === this.alt && other.width === this.width;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-image";
    const fail = () => {
      wrap.textContent = this.alt || this.target;
      wrap.classList.add("broken");
    };
    const load = view.state.facet(imageLoader);
    if (!load) {
      fail();
      return wrap;
    }
    const frame = document.createElement("span");
    frame.className = "cm-image-frame";
    const img = document.createElement("img");
    img.alt = this.alt;
    if (this.width) img.style.width = `${this.width}px`;
    img.onload = () => view.requestMeasure();
    img.onerror = fail;
    frame.append(img);

    const copy = view.state.facet(imageCopier);
    if (copy) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-image-copy";
      button.title = "Copy image";
      button.setAttribute("aria-label", "Copy image");
      button.innerHTML = COPY_ICON;
      let reset = 0;
      button.onmousedown = (e) => {
        e.preventDefault();
        e.stopPropagation();
        copy(this.target).then(() => {
          button.innerHTML = COPIED_ICON;
          button.classList.add("copied");
          window.clearTimeout(reset);
          reset = window.setTimeout(() => {
            button.innerHTML = COPY_ICON;
            button.classList.remove("copied");
          }, 1500);
        });
      };
      frame.append(button);
    }

    wrap.append(frame);
    load(this.target).then((src) => (img.src = src), fail);
    return wrap;
  }
  ignoreEvent(event: Event) {
    return event.target instanceof Element && Boolean(event.target.closest(".cm-image-copy"));
  }
}

type WikiLink = { from: number; to: number; textFrom: number; textTo: number; target: string; image: ImageWidget | null };

/** The `[[note]]`, `[[note|text]]` and `![[note]]` links in a range, except those in code. */
function wikiLinks(view: EditorView, from: number, to: number): WikiLink[] {
  const { state } = view;
  const start = state.doc.lineAt(from).from;
  const text = state.sliceDoc(start, state.doc.lineAt(to).to);
  const links: WikiLink[] = [];
  for (const m of text.matchAll(/!?\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/g)) {
    const at = start + m.index;
    const end = at + m[0].length;
    let inCode = false;
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); n; n = n.parent) {
      if (/Code/.test(n.name)) inCode = true;
    }
    if (inCode) continue;
    const textTo = end - 2;
    const target = m[1].trim();
    // "![[photo.png|300]]" shows the image 300px wide.
    const image =
      m[0].startsWith("!") && IMAGE_FILE.test(target)
        ? new ImageWidget(target, "", /^\d+$/.test(m[2]?.trim() ?? "") ? Number(m[2].trim()) : null)
        : null;
    links.push({ from: at, to: end, textFrom: textTo - (m[2] ?? m[1]).length, textTo, target, image });
  }
  return links;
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

/** Whether the cursor or selection touches `from`–`to`. Without focus nothing does. */
function touched(view: EditorView, from: number, to: number) {
  return view.hasFocus && view.state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** Inline markup (link, emphasis, code) shows only while the cursor is inside that element. */
const INLINE_PARENTS = new Set(["Link", "Image", "Emphasis", "StrongEmphasis", "Strikethrough", "InlineCode"]);

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const active = activeLines(view);
  const onActive = (from: number, to: number) => {
    const a = state.doc.lineAt(from).number;
    const b = state.doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };
  const revealed = (node: SyntaxNode) => {
    const parent = node.parent;
    return parent && INLINE_PARENTS.has(parent.name) ? touched(view, parent.from, parent.to) : onActive(node.from, node.to);
  };
  const marks: { from: number; to: number; deco: Decoration }[] = [];
  // An image replaces its markup; with the cursor inside, the markup shows and the image follows it.
  const image = (from: number, to: number, widget: ImageWidget) => {
    if (touched(view, from, to)) marks.push({ from: to, to, deco: Decoration.widget({ widget, side: 1 }) });
    else marks.push({ from, to, deco: Decoration.replace({ widget }) });
  };

  for (const { from, to } of view.visibleRanges) {
    const wikis = wikiLinks(view, from, to);
    for (const w of wikis) {
      if (w.image) image(w.from, w.to, w.image);
      else if (!touched(view, w.from, w.to)) {
        marks.push({ from: w.from, to: w.textFrom, deco: Decoration.replace({}) });
        marks.push({ from: w.textTo, to: w.to, deco: Decoration.replace({}) });
      }
    }
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        if (name === "CodeBlock") return false;
        if (name === "FencedCode") {
          // The editor keeps the fences, so they stay easy to edit. A read-only note hides them.
          if (!state.readOnly) return false;
          for (let n = node.node.firstChild; n; n = n.nextSibling) {
            if (n.name === "CodeMark" || n.name === "CodeInfo") {
              marks.push({ from: n.from, to: n.to, deco: Decoration.replace({}) });
            }
          }
          return false;
        }
        // Brackets and emphasis characters in a wikilink are part of the note's name.
        if (wikis.some((w) => node.from >= w.from && node.to <= w.to)) return false;

        if (name === "Image") {
          const url = node.node.getChild("URL");
          if (!url) return;
          const raw = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "");
          let target = raw;
          try {
            target = decodeURI(raw);
          } catch {
            // A stray "%" in the path: use it as written.
          }
          const alt = state.sliceDoc(node.from, node.to).match(/^!\[([^\]]*)\]/)?.[1] ?? "";
          image(node.from, node.to, new ImageWidget(target, alt, null));
          return false;
        }

        if (name === "TaskMarker") {
          const checked = /x/i.test(state.sliceDoc(node.from, node.to));
          marks.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }),
          });
          return;
        }

        if (revealed(node.node)) return;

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
  const ranges: Range<Decoration>[] = [];
  let last = -1;
  for (const m of marks) {
    if (m.from < last) continue; // skip overlaps
    ranges.push(m.deco.range(m.from, m.to));
    last = Math.max(last, m.to);
  }
  return Decoration.set(ranges, true);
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

/** Makes links clickable and gives code blocks a background. */
function buildLinks(view: EditorView): DecorationSet {
  const { state } = view;
  const ranges: Range<Decoration>[] = [];
  const link = (from: number, to: number, attributes: Record<string, string>) => {
    if (from < to) ranges.push(Decoration.mark({ tagName: "a", class: "cm-link", attributes: { href: "#", ...attributes } }).range(from, to));
  };
  for (const { from, to } of view.visibleRanges) {
    const wikis = wikiLinks(view, from, to);
    for (const w of wikis) if (!w.image) link(w.textFrom, w.textTo, { "data-note": w.target });
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name === "FencedCode") {
          const first = state.doc.lineAt(node.from).number;
          const last = state.doc.lineAt(node.to).number;
          for (let n = first; n <= last; n++) {
            const cls = n === first ? "cm-code-line cm-code-first" : "cm-code-line";
            ranges.push(Decoration.line({ class: cls }).range(state.doc.line(n).from));
          }
          const body = node.node.getChild("CodeText");
          const code = body ? state.sliceDoc(body.from, body.to) : "";
          const at = state.doc.line(first).from;
          ranges.push(Decoration.widget({ widget: new CopyCodeWidget(code), side: -1 }).range(at));
          return false;
        }
        if (wikis.some((w) => node.from >= w.from && node.to <= w.to)) return false;
        if (node.name === "Image") return false;
        if (node.name === "Link") {
          const url = node.node.getChild("URL");
          if (url) link(node.from, node.to, { "data-url": state.sliceDoc(url.from, url.to) });
          return false;
        }
        if (node.name === "URL") link(node.from, node.to, { "data-url": state.sliceDoc(node.from, node.to) });
      },
    });
  }
  return Decoration.set(ranges, true);
}

const linkMarks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildLinks(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = buildLinks(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

type LinkHandlers = {
  /** Gets the target of a clicked wikilink, for example "ui dump.canvas". */
  onOpenNote: (target: string) => void;
  onOpenUrl: (url: string) => void;
  /** An embedded image's URL; without it images show their name. */
  loadImage?: ImageLoader;
  /** Save a pasted/dropped image into the vault and return its filename. */
  saveImage?: ImageSaver;
  /** Copy an embedded image to the system clipboard. */
  copyImage?: ImageCopier;
};

/** Gives the editor the current `loadImage` and `copyImage`, which may change between renders. */
const imagesFrom = (open: { current: LinkHandlers }) => [
  imageLoader.of((target) => open.current.loadImage?.(target) ?? Promise.reject(new Error("No images"))),
  imageCopier.of((target) => open.current.copyImage?.(target) ?? Promise.reject(new Error("No image copy"))),
];

function extractImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length > 0) return files;
  return Array.from(data.files ?? []).filter((f) => f.type.startsWith("image/") || IMAGE_FILE.test(f.name));
}

function insertImages(view: EditorView, save: ImageSaver, files: File[], at?: number) {
  void (async () => {
    const embeds: string[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await save(pastedImageName(file), bytes);
      embeds.push(`![[${saved}]]`);
    }
    if (embeds.length === 0) return;
    const insert = embeds.join("\n");
    if (at !== undefined) {
      const pos = Math.max(0, Math.min(at, view.state.doc.length));
      view.dispatch({ changes: { from: pos, to: pos, insert }, selection: { anchor: pos + insert.length } });
    } else {
      view.dispatch(view.state.replaceSelection(insert));
    }
  })();
}

/** Handles pasting and dropping image files into the editor. */
function imagePasteDrop(open: { current: LinkHandlers }) {
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      const save = open.current.saveImage;
      if (!save || view.state.readOnly) return false;
      const files = extractImageFiles(event.clipboardData);
      if (files.length === 0) return false;
      event.preventDefault();
      insertImages(view, save, files);
      return true;
    },
    drop: (event, view) => {
      const save = open.current.saveImage;
      if (!save || view.state.readOnly) return false;
      const files = extractImageFiles(event.dataTransfer);
      if (files.length === 0) return false;
      event.preventDefault();
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined;
      insertImages(view, save, files, pos);
      return true;
    },
  });
}

/**
 * Opens a clicked link. In the editor a plain click opens a rendered link and edits a revealed one
 * (cursor inside it); ⌘-click always opens.
 */
function linkClicks(open: { current: LinkHandlers }) {
  return EditorView.domEventHandlers({
    mousedown: (event, view) => {
      if (event.button !== 0) return false;
      const a = event.target instanceof Element ? event.target.closest<HTMLElement>("a.cm-link") : null;
      if (!a) return false;
      if (!view.state.readOnly && !event.metaKey) {
        const from = view.posAtDOM(a, 0);
        if (touched(view, from, from + (a.textContent?.length ?? 0))) return false;
      }
      event.preventDefault();
      if (a.dataset.note) open.current.onOpenNote(a.dataset.note);
      else if (a.dataset.url) open.current.onOpenUrl(a.dataset.url);
      return true;
    },
    click: (event) => {
      if (event.target instanceof Element && event.target.closest("a.cm-link")) event.preventDefault();
      return false;
    },
  });
}

const highlightWith = (h1: string, h2: string, h3: string) => HighlightStyle.define([
  { tag: tags.heading1, fontSize: h1, fontWeight: "700" },
  { tag: tags.heading2, fontSize: h2, fontWeight: "700" },
  { tag: tags.heading3, fontSize: h3, fontWeight: "600" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: [tags.link, tags.url], color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.9em" },
  { tag: tags.quote, color: "var(--muted)" },
  { tag: [tags.processingInstruction, tags.meta], color: "var(--muted)" },
]);
const highlight = highlightWith("1.7em", "1.4em", "1.2em");
/** For a note below a page heading: its own headings stay smaller than that heading. */
const viewHighlight = highlightWith("1.25em", "1.12em", "1em");

const theme = EditorView.theme({
  "&": { color: "inherit", backgroundColor: "transparent", fontSize: "15px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65" },
  ".cm-content": { fontFamily: "inherit", lineHeight: "1.65", caretColor: "var(--accent)", padding: "0" },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--accent)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection-bg) !important",
  },
});

export type VaultFile = {
  name: string;
  folder: string;
  mtime: number;
};

type Props = LinkHandlers & {
  /** Initial text. The editor owns the text after mount; remount (with a React key) to load another note. */
  initial: string;
  /** Put the cursor at the end of the note on mount, for a note the user just created. */
  autoFocus?: boolean;
  /** Linkable vault files for the `[[` file-link picker (also reachable from `/` -> File link). */
  vaultFiles?: VaultFile[];
  /** Enable Vim keybindings in the editor. */
  vimMode?: boolean;
  onChange: (text: string) => void;
};

type SlashItem = {
  id: string;
  group: "Basic blocks" | "Advanced";
  label: string;
  hint?: string;
  keywords: string;
  icon: string;
  apply: (view: EditorView, from: number, to: number) => void;
};

type PopupState = {
  kind: "slash" | "wiki";
  from: number;
  to: number;
  hasClosing?: boolean;
  query: string;
  left: number;
  top: number;
  above: boolean;
};

function todayIso() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function replaceWith(text: string, cursorOffset = text.length) {
  return (view: EditorView, from: number, to: number) => {
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + cursorOffset },
    });
    view.focus();
  };
}

const SLASH_ITEMS: SlashItem[] = [
  { id: "h1", group: "Basic blocks", label: "Heading 1", hint: "#", keywords: "h1 title header heading", icon: "H1", apply: replaceWith("# ") },
  { id: "h2", group: "Basic blocks", label: "Heading 2", hint: "##", keywords: "h2 subtitle header heading", icon: "H2", apply: replaceWith("## ") },
  { id: "h3", group: "Basic blocks", label: "Heading 3", hint: "###", keywords: "h3 header heading", icon: "H3", apply: replaceWith("### ") },
  { id: "todo", group: "Basic blocks", label: "To-do list", hint: "[]", keywords: "todo task checkbox checklist", icon: "check", apply: replaceWith("- [ ] ") },
  { id: "bullet", group: "Basic blocks", label: "Bulleted list", hint: "-", keywords: "ul bullet list item", icon: "bullet", apply: replaceWith("- ") },
  { id: "number", group: "Basic blocks", label: "Numbered list", hint: "1.", keywords: "ol ordered numbered list", icon: "number", apply: replaceWith("1. ") },
  { id: "quote", group: "Basic blocks", label: "Quote", hint: ">", keywords: "blockquote quote", icon: "quote", apply: replaceWith("> ") },
  { id: "divider", group: "Basic blocks", label: "Divider", hint: "---", keywords: "hr line rule separator divider", icon: "divider", apply: replaceWith("---\n") },
  { id: "code", group: "Advanced", label: "Code block", hint: "```", keywords: "code fence snippet pre", icon: "code", apply: replaceWith("```\n\n```", 4) },
  { id: "callout", group: "Advanced", label: "Callout", hint: "[!note]", keywords: "callout note info tip warning", icon: "callout", apply: replaceWith("> [!note]\n> ") },
  { id: "wikilink", group: "Advanced", label: "File link", hint: "[[", keywords: "file note page wiki link internal", icon: "wikilink", apply: replaceWith("[[]]", 2) },
  { id: "link", group: "Advanced", label: "Link", hint: "[]()", keywords: "url web link markdown", icon: "link", apply: replaceWith("[](https://)", 1) },
  {
    id: "today",
    group: "Advanced",
    label: "Today's date",
    hint: "date",
    keywords: "date today now",
    icon: "date",
    apply: (view, from, to) => replaceWith(todayIso())(view, from, to),
  },
];

function SlashIcon({ icon }: { icon: string }) {
  if (icon === "H1" || icon === "H2" || icon === "H3") {
    return <span className="cm-slash-glyph">{icon}</span>;
  }
  const svgProps = {
    width: 15,
    height: 15,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (icon) {
    case "check":
      return (
        <svg {...svgProps}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "bullet":
      return (
        <svg {...svgProps}>
          <path d="M9 6h11M9 12h11M9 18h11" />
          <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "number":
      return (
        <svg {...svgProps}>
          <path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M4 15.5c0-.8.7-1.5 1.5-1.5s1.5.7 1.5 1.5c0 .7-.4 1.1-1 1.6L4 19h3" />
        </svg>
      );
    case "quote":
      return (
        <svg {...svgProps}>
          <path d="M5 5v14M10 8h9M10 12h9M10 16h6" />
        </svg>
      );
    case "divider":
      return (
        <svg {...svgProps}>
          <path d="M4 12h16" />
        </svg>
      );
    case "code":
      return (
        <svg {...svgProps}>
          <path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
        </svg>
      );
    case "callout":
      return (
        <svg {...svgProps}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 16v-4M12 8h.01" />
        </svg>
      );
    case "wikilink":
      return (
        <svg {...svgProps}>
          <path d="M9 5H6v14h3M15 5h3v14h-3" />
        </svg>
      );
    case "link":
      return (
        <svg {...svgProps}>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      );
    default:
      return (
        <svg {...svgProps}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
      );
  }
}

function isInsideCode(state: EditorState, from: number, to: number): boolean {
  let insideCode = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
        insideCode = true;
        return false;
      }
    },
  });
  return insideCode;
}

function findPopupTrigger(view: EditorView): { kind: "slash" | "wiki"; from: number; to: number; hasClosing?: boolean; query: string } | null {
  const sel = view.state.selection.main;
  if (!sel.empty || !view.hasFocus) return null;
  const line = view.state.doc.lineAt(sel.head);
  const before = line.text.slice(0, sel.head - line.from);
  const after = line.text.slice(sel.head - line.from);

  // Check `[[query` file-link trigger first.
  const wikiMatch = /\[\[([^\[\]\n|]*)$/.exec(before);
  if (wikiMatch) {
    const from = line.from + wikiMatch.index;
    if (!isInsideCode(view.state, from, sel.head)) {
      return { kind: "wiki", from, to: sel.head, hasClosing: after.startsWith("]]"), query: wikiMatch[1] };
    }
  }

  // Otherwise check `/query` slash-command trigger.
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before);
  if (!match) return null;
  const slashOffset = before.lastIndexOf("/");
  const from = line.from + slashOffset;
  if (isInsideCode(view.state, from, sel.head)) return null;
  return { kind: "slash", from, to: sel.head, query: match[1] };
}

function filterVaultFiles(files: VaultFile[], query: string): VaultFile[] {
  const q = query.trim().toLowerCase();
  if (!q) return files.slice(0, 40);
  const nameMatches: VaultFile[] = [];
  const folderMatches: VaultFile[] = [];
  for (const f of files) {
    if (f.name.toLowerCase().includes(q)) nameMatches.push(f);
    else if (f.folder.toLowerCase().includes(q)) folderMatches.push(f);
  }
  return [...nameMatches, ...folderMatches].slice(0, 40);
}

function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter(
    (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q) || item.id.includes(q),
  );
}

export default function LiveEditor({ initial, autoFocus, vaultFiles = [], vimMode = false, onChange, onOpenNote, onOpenUrl, loadImage, saveImage, copyImage }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const vimCompartment = useRef(new Compartment());
  const menuRef = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const vimModeRef = useRef(vimMode);
  vimModeRef.current = vimMode;
  const open = useRef<LinkHandlers>({ onOpenNote, onOpenUrl, loadImage, saveImage, copyImage });
  open.current = { onOpenNote, onOpenUrl, loadImage, saveImage, copyImage };

  const [popup, setPopup] = useState<PopupState | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const popupRef = useRef<PopupState | null>(null);
  popupRef.current = popup;
  const activeIdxRef = useRef(0);
  activeIdxRef.current = activeIdx;
  const dismissedRef = useRef<{ kind: "slash" | "wiki"; from: number; to: number } | null>(null);

  const filteredSlash = popup?.kind === "slash" ? filterSlashItems(popup.query) : [];
  const filteredFiles = popup?.kind === "wiki" ? filterVaultFiles(vaultFiles, popup.query) : [];
  const resultCount = popup?.kind === "wiki" ? filteredFiles.length : filteredSlash.length;
  const resultCountRef = useRef(resultCount);
  resultCountRef.current = resultCount;
  const filteredSlashRef = useRef(filteredSlash);
  filteredSlashRef.current = filteredSlash;
  const filteredFilesRef = useRef(filteredFiles);
  filteredFilesRef.current = filteredFiles;

  useEffect(() => {
    setActiveIdx(0);
  }, [popup?.kind, popup?.query, popup?.from]);

  useEffect(() => {
    const el = menuRef.current?.querySelector<HTMLElement>("[data-active='true']");
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, popup]);

  function closePopup(remember = false) {
    if (remember && popupRef.current) {
      dismissedRef.current = { kind: popupRef.current.kind, from: popupRef.current.from, to: popupRef.current.to };
    }
    setPopup(null);
  }

  function runSlashItem(item: SlashItem) {
    const view = viewRef.current;
    const cur = popupRef.current;
    if (!view || !cur) return;
    setPopup(null);
    dismissedRef.current = null;
    item.apply(view, cur.from, cur.to);
  }

  function insertVaultFile(file: VaultFile) {
    const view = viewRef.current;
    const cur = popupRef.current;
    if (!view || !cur) return;
    setPopup(null);
    dismissedRef.current = null;
    const to = cur.hasClosing ? cur.to + 2 : cur.to;
    const text = `[[${file.name}]]`;
    view.dispatch({
      changes: { from: cur.from, to, insert: text },
      selection: { anchor: cur.from + text.length },
    });
    view.focus();
  }

  useEffect(() => {
    const updatePopup = (view: EditorView) => {
      const trig = findPopupTrigger(view);
      if (!trig) {
        dismissedRef.current = null;
        if (popupRef.current) setPopup(null);
        return;
      }
      if (
        dismissedRef.current &&
        dismissedRef.current.kind === trig.kind &&
        dismissedRef.current.from === trig.from &&
        dismissedRef.current.to === trig.to
      ) {
        return;
      }
      dismissedRef.current = null;
      const coords = view.coordsAtPos(trig.from);
      if (!coords) {
        if (popupRef.current) setPopup(null);
        return;
      }
      const menuW = trig.kind === "wiki" ? 360 : 264;
      const menuH = 320;
      const above = window.innerHeight - coords.bottom < menuH && coords.top > menuH;
      const left = Math.max(12, Math.min(coords.left, window.innerWidth - menuW - 12));
      const top = above ? coords.top - 6 : coords.bottom + 6;
      setPopup({ ...trig, left, top, above });
    };

    const popupKeymap = Prec.highest(
      keymap.of([
        {
          key: "ArrowDown",
          run: () => {
            if (!popupRef.current || resultCountRef.current === 0) return false;
            setActiveIdx((i) => (i + 1) % resultCountRef.current);
            return true;
          },
        },
        {
          key: "ArrowUp",
          run: () => {
            if (!popupRef.current || resultCountRef.current === 0) return false;
            setActiveIdx((i) => (i - 1 + resultCountRef.current) % resultCountRef.current);
            return true;
          },
        },
        {
          key: "Enter",
          run: () => {
            if (!popupRef.current || resultCountRef.current === 0) return false;
            if (popupRef.current.kind === "wiki") {
              const file = filteredFilesRef.current[activeIdxRef.current] ?? filteredFilesRef.current[0];
              if (file) insertVaultFile(file);
            } else {
              const item = filteredSlashRef.current[activeIdxRef.current] ?? filteredSlashRef.current[0];
              if (item) runSlashItem(item);
            }
            return true;
          },
        },
        {
          key: "Tab",
          run: () => {
            if (!popupRef.current || resultCountRef.current === 0) return false;
            if (popupRef.current.kind === "wiki") {
              const file = filteredFilesRef.current[activeIdxRef.current] ?? filteredFilesRef.current[0];
              if (file) insertVaultFile(file);
            } else {
              const item = filteredSlashRef.current[activeIdxRef.current] ?? filteredSlashRef.current[0];
              if (item) runSlashItem(item);
            }
            return true;
          },
        },
        {
          key: "Escape",
          run: () => {
            if (!popupRef.current) return false;
            closePopup(true);
            return true;
          },
        },
      ]),
    );

    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          popupKeymap,
          vimCompartment.current.of(vimMode ? vim() : []),
          keymap.of([
            // Esc returns to Vim Normal mode from Insert/Visual mode; in Normal mode (or without Vim) it leaves the editor.
            {
              key: "Escape",
              run: (v) => {
                if (vimModeRef.current) {
                  const vimState = getCM(v)?.state?.vim;
                  if (vimState?.insertMode || vimState?.visualMode) return false;
                }
                v.contentDOM.blur();
                return true;
              },
            },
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
          linkMarks,
          linkClicks(open),
          imagePasteDrop(open),
          imagesFrom(open),
          EditorView.lineWrapping,
          theme,
          EditorView.domEventHandlers({
            blur: () => {
              setPopup(null);
              return false;
            },
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
            if (u.docChanged || u.selectionSet || u.focusChanged) updatePopup(u.view);
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (autoFocus) {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    }
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // Only on mount: the parent remounts this component for a different note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: vimCompartment.current.reconfigure(vimMode ? vim() : []),
    });
  }, [vimMode]);

  const groups: ("Basic blocks" | "Advanced")[] = ["Basic blocks", "Advanced"];

  return (
    <div className="live-editor" ref={host}>
      {popup && (
        <div
          ref={menuRef}
          className={`cm-slash-menu ${popup.kind === "wiki" ? "wiki" : ""} ${popup.above ? "above" : ""}`}
          role="listbox"
          aria-label={popup.kind === "wiki" ? "Link file" : "Insert block"}
          style={{ left: popup.left, top: popup.top }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="cm-slash-list">
            {popup.kind === "wiki" ? (
              filteredFiles.length === 0 ? (
                <div className="cm-slash-empty">No matching files</div>
              ) : (
                filteredFiles.map((file, idx) => {
                  const isActive = idx === activeIdx;
                  return (
                    <button
                      key={`${file.folder}${file.name}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-active={isActive ? "true" : undefined}
                      className={`cm-wiki-item ${isActive ? "active" : ""}`}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        insertVaultFile(file);
                      }}
                    >
                      <span className="cm-wiki-name">{file.name}</span>
                      {file.folder && <span className="cm-wiki-folder">{file.folder}</span>}
                    </button>
                  );
                })
              )
            ) : filteredSlash.length === 0 ? (
              <div className="cm-slash-empty">No matching blocks</div>
            ) : (
              groups.map((group) => {
                const items = filteredSlash.filter((item) => item.group === group);
                if (items.length === 0) return null;
                return (
                  <div key={group} className="cm-slash-group">
                    <div className="cm-slash-heading">{group}</div>
                    {items.map((item) => {
                      const idx = filteredSlash.indexOf(item);
                      const isActive = idx === activeIdx;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          data-active={isActive ? "true" : undefined}
                          className={`cm-slash-item ${isActive ? "active" : ""}`}
                          onMouseEnter={() => setActiveIdx(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            runSlashItem(item);
                          }}
                        >
                          <span className="cm-slash-icon">
                            <SlashIcon icon={item.icon} />
                          </span>
                          <span className="cm-slash-label">{item.label}</span>
                          {item.hint && <span className="cm-slash-hint">{item.hint}</span>}
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
          <button
            type="button"
            className="cm-slash-footer"
            onMouseDown={(e) => {
              e.preventDefault();
              closePopup(true);
            }}
          >
            <span>Close menu</span>
            <span className="cm-slash-hint">esc</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** A note's markdown, rendered the same way as in the editor, but not editable. */
export function MarkdownView({
  text,
  onOpenNote,
  onOpenUrl,
  loadImage,
  copyImage,
}: LinkHandlers & { text: string }) {
  const host = useRef<HTMLDivElement>(null);
  const open = useRef<LinkHandlers>({ onOpenNote, onOpenUrl, loadImage, copyImage });
  open.current = { onOpenNote, onOpenUrl, loadImage, copyImage };

  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(viewHighlight),
          livePreview,
          linkMarks,
          linkClicks(open),
          imagePasteDrop(open),
          imagesFrom(open),
          EditorView.lineWrapping,
          theme,
        ],
      }),
    });
    return () => view.destroy();
  }, [text]);

  return <div className="md-view" ref={host} />;
}
