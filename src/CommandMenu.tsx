import { useEffect, useRef, useState } from "react";

export type Command = {
  id: string;
  /** Section heading: "Task", "Go to", "Tasks", ... */
  group: string;
  label: string;
  /** Extra words that also match the search, e.g. the status value. */
  keywords?: string;
  hint?: string;
  run: () => void;
};

export type Palette = "all" | "tasks" | "actions";

const PLACEHOLDER: Record<Palette, string> = {
  all: "Type a command or search tasks…",
  tasks: "Search tasks…",
  actions: "Search actions…",
};

/**
 * Command menu: type to filter, ↑/↓ to move, Enter to run, Esc to close.
 * `all` shows actions and tasks, `tasks` only notes, `actions` only commands.
 */
export default function CommandMenu({
  mode,
  commands,
  search,
  onClose,
}: {
  mode: Palette;
  commands: Command[];
  search: (query: string) => Command[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const matches = (c: Command) => {
    const text = `${c.group} ${c.label} ${c.keywords ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const items = [
    ...(mode === "tasks" ? [] : commands.filter(matches)),
    ...(mode === "actions" || !q ? [] : search(q)),
  ];
  const at = Math.min(index, Math.max(items.length - 1, 0));

  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  useEffect(() => {
    document.querySelector(`[data-cmd-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  let lastGroup = "";
  return (
    <dialog
      ref={ref}
      className="modal command-menu"
      aria-label={mode === "tasks" ? "Search tasks" : mode === "actions" ? "Search actions" : "Command menu"}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <input
        className="modal-input"
        autoFocus
        placeholder={PLACEHOLDER[mode]}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
            e.preventDefault();
            setIndex(Math.min(at + 1, items.length - 1));
          } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
            e.preventDefault();
            setIndex(Math.max(at - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            run(items[at]);
          }
        }}
      />
      <ul className="modal-list command-list">
        {items.map((c, i) => {
          const heading = c.group !== lastGroup ? c.group : null;
          lastGroup = c.group;
          return (
            <li key={c.id}>
              {heading && <p className="command-group">{heading}</p>}
              <button
                data-cmd-index={i}
                className={i === at ? "active" : ""}
                onMouseMove={() => setIndex(i)}
                onClick={() => run(c)}
              >
                <span className="ellipsis">{c.label}</span>
                {c.hint && <span className="command-hint">{c.hint}</span>}
              </button>
            </li>
          );
        })}
        {items.length === 0 && (q || mode !== "tasks") && <li className="muted pad-sm">No matches.</li>}
      </ul>
    </dialog>
  );
}
