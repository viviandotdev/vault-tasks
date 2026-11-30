/** Keyboard shortcut helpers, the same rules as in vault-tasks. */

/** Is the key event from a text field? Then shortcuts do not fire. */
export function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || !!target.closest(".cm-editor"))
  );
}

/** A plain key press for list shortcuts: no modifier, not typing, no dialog open. */
export function isListShortcut(event: KeyboardEvent) {
  return (
    !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target) && !document.querySelector("dialog[open]")
  );
}

/** Moves the highlight one row: j/↑ up, k/↓ down (as in vault-tasks). */
export const LIST_STEPS: Record<string, number> = { j: -1, ArrowUp: -1, k: 1, ArrowDown: 1 };

/** ⌘Z / ⌘⇧Z, or Ctrl+Z / Ctrl+Shift+Z, outside text fields and dialogs. */
export function undoRedo(event: KeyboardEvent): "undo" | "redo" | null {
  const key = (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z" && !event.repeat;
  if (!key || isTypingTarget(event.target) || document.querySelector("dialog[open]")) return null;
  return event.shiftKey ? "redo" : "undo";
}

type TextHist = { past: string[]; future: string[]; value: string };
const textHistory = new WeakMap<HTMLInputElement | HTMLTextAreaElement, TextHist>();

function isTextField(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  if (target instanceof HTMLTextAreaElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !["button", "checkbox", "radio", "submit", "file", "range", "color", "reset", "image"].includes(target.type);
}

/**
 * Ctrl+Z / Ctrl+Shift+Z undo and redo typing in text fields.
 * ⌘Z stays the browser's own undo. Call once at startup.
 */
export function installTextUndo() {
  const remember = (el: HTMLInputElement | HTMLTextAreaElement) => {
    const hist = textHistory.get(el) ?? { past: [], future: [], value: el.value };
    if (el.value !== hist.value) {
      hist.past.push(hist.value);
      if (hist.past.length > 100) hist.past.shift();
      hist.value = el.value;
      hist.future = [];
    }
    textHistory.set(el, hist);
  };

  const onFocus = (event: FocusEvent) => {
    if (!isTextField(event.target) || textHistory.has(event.target)) return;
    textHistory.set(event.target, { past: [], future: [], value: event.target.value });
  };
  const onInput = (event: Event) => {
    if (!isTextField(event.target)) return;
    const kind = event instanceof InputEvent ? event.inputType : "";
    if (kind === "historyUndo" || kind === "historyRedo") return;
    remember(event.target);
  };
  const onKey = (event: KeyboardEvent) => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== "z" || event.repeat) return;
    if (!isTextField(event.target)) return;
    const hist = textHistory.get(event.target);
    if (!hist) return;
    const next = event.shiftKey ? hist.future.pop() : hist.past.pop();
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    (event.shiftKey ? hist.past : hist.future).push(hist.value);
    hist.value = next;
    const proto = event.target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(event.target, next);
    event.target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: event.shiftKey ? "historyRedo" : "historyUndo" }));
    const end = next.length;
    event.target.setSelectionRange(end, end);
  };

  window.addEventListener("focusin", onFocus);
  window.addEventListener("input", onInput);
  window.addEventListener("keydown", onKey, true);
  return () => {
    window.removeEventListener("focusin", onFocus);
    window.removeEventListener("input", onInput);
    window.removeEventListener("keydown", onKey, true);
  };
}

/** The shortcut list for the "?" dialog. */
export const SHORTCUTS: [string, string][] = [
  ["⌘K then E", "This area's active issues"],
  ["⌘K then G", "This area's projects"],
  ["⌘K then A", "This area's all issues"],
  ["⌘K then B", "This area's backlog"],
  ["⌘P", "Search tasks"],
  ["⌘⇧P", "Search actions"],
  ["⌘R", "Reload the vault from disk"],
  ["⌘[ / ⌘]", "Back / forward"],
  ["⌘D", "Go to dashboard"],
  ["⌘1 / ⌘2 / ⌘3", "Develop / Writing / Life"],
  ["1 / 2 / 3", "This area's dashboard / tasks / projects"],
  ["⌘O / ⌘I", "Area dashboard: Active / Inbox"],
  ["Enter", "Area dashboard: open the task under the pointer"],
  ["j / k", "Move up / down"],
  ["Enter", "Open the task"],
  ["Tab", "Edit the open task"],
  ["o", "Open note in Obsidian"],
  ["x", "Next status"],
  ["e", "Mark done, due today"],
  ["m", "Set parent"],
  ["d", "Delete task (to the Trash)"],
  ["n / ⌘N", "New task"],
  ["/", "Search"],
  ["?", "Show shortcuts"],
  ["Dashboard: 1 / 2 / 3", "Today / Recent / Inbox"],
  ["Dashboard: t", "Due today on / off"],
  ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo"],
  ["Dashboard: ⌘Z / ⌘⇧Z", "Undo / redo a due change"],
  ["Esc", "Back to the task list, leave the editor, or close a dialog"],
];
