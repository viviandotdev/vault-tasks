import { useEffect, useRef, useState } from "react";
import { splitProject } from "./model";
import { SHORTCUTS } from "./shortcuts";

export type SpaceChoice = { name: string; folder: string };

export type ProjectChoice = {
  name: string;
  status: string;
  statusLabel: string;
  color: string;
  /** Display name of the space this project belongs to, e.g. "Develop". */
  area: string;
  /** Milliseconds of the last edit, for ordering. */
  recent: number;
};

/** The `!` the caret is in, and the search typed after it. `!` starts a token at the beginning or after a space. */
export function bangQuery(text: string, cursor: number): { start: number; query: string } | null {
  const upto = text.slice(0, cursor);
  const start = upto.lastIndexOf("!");
  if (start === -1) return null;
  if (start > 0 && !/\s/.test(upto[start - 1]!)) return null;
  return { start, query: upto.slice(start + 1) };
}

/** A modal <dialog> that opens on mount. Esc and a backdrop click close it. */
function Modal({ onClose, children, label }: { onClose: () => void; children: React.ReactNode; label: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={label}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} label="Keyboard shortcuts">
      <h2>Keyboard shortcuts</h2>
      <dl className="shortcut-list">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={keys}>
            <dt>
              {keys.split(" / ").map((k, i) => (
                <span key={k}>
                  {i > 0 && " / "}
                  <kbd>{k}</kbd>
                </span>
              ))}
            </dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

export function NewTaskDialog({
  spaces,
  initialSpace,
  initialProject,
  projects,
  onCreate,
  onClose,
}: {
  spaces: SpaceChoice[];
  initialSpace: string | null;
  initialProject: string | null;
  projects: ProjectChoice[];
  onCreate: (title: string, folder: string, project: string | null) => void;
  onClose: () => void;
}) {
  const starting = spaces.find((s) => s.name === initialSpace) ?? null;
  const [title, setTitle] = useState("");
  const [cursor, setCursor] = useState(0);
  const [space, setSpace] = useState<SpaceChoice | null>(starting);
  const [project, setProject] = useState<string | null>(
    starting && projects.some((p) => p.name === initialProject && p.area === starting.name) ? initialProject : null,
  );
  const [field, setField] = useState<"title" | "space" | "project">("title");
  const [argQuery, setArgQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const spaceRef = useRef<HTMLInputElement>(null);
  const projectRef = useRef<HTMLInputElement>(null);
  const spaceNow = useRef(space);
  spaceNow.current = space;
  const caret = useRef<number | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  const bang = field === "title" ? bangQuery(title, cursor) : null;
  const bangKey = bang ? `${bang.start}:${bang.query}` : null;
  const bangOpen = bang !== null && hiddenFor !== bangKey;
  const menu = bangOpen ? "bang" : field === "space" ? "space" : field === "project" ? "project" : null;
  const q = (menu === "bang" ? bang?.query ?? "" : argQuery).trim().toLowerCase();
  const spaceMatches = spaces.filter((s) => !q || s.name.toLowerCase().includes(q));
  // `!` searches every project. The Project field searches the selected space.
  const projectPool = menu === "bang" ? projects : projects.filter((p) => !space || p.area === space.name);
  const projectMatches = projectPool.filter((p) => !q || p.name.toLowerCase().includes(q) || p.area.toLowerCase().includes(q));
  const matches = menu === "space" ? spaceMatches : menu === "project" || menu === "bang" ? projectMatches : [];
  const at = Math.min(index, Math.max(matches.length - 1, 0));

  useEffect(() => {
    setIndex(0);
  }, [q, menu, bang?.start]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [at, menu]);

  useEffect(() => {
    if (caret.current != null && titleRef.current) {
      const pos = caret.current;
      titleRef.current.setSelectionRange(pos, pos);
      caret.current = null;
    }
  }, [title]);

  function focusSpace() {
    spaceRef.current?.focus();
  }
  function focusProject() {
    if (!spaceNow.current) focusSpace();
    else projectRef.current?.focus();
  }
  function focusTitle() {
    titleRef.current?.focus();
  }

  function chooseSpace(next: SpaceChoice) {
    setSpace(next);
    spaceNow.current = next;
    if (project && !projects.some((p) => p.name === project && p.area === next.name)) setProject(null);
    setArgQuery("");
    focusProject();
  }

  function chooseProject(name: string, area?: string) {
    if (bang) {
      const before = title.slice(0, bang.start).replace(/\s+$/, "");
      const after = title.slice(cursor).replace(/^\s+/, "");
      const nextTitle = [before, after].filter(Boolean).join(" ");
      caret.current = before.length;
      setTitle(nextTitle);
      setCursor(before.length);
      setHiddenFor(null);
    }
    setProject(name);
    const chosen = projects.find((p) => p.name === name && (area == null || p.area === area));
    if (chosen) {
      const match = spaces.find((s) => s.name === chosen.area);
      if (match && spaceNow.current?.name !== match.name) {
        setSpace(match);
        spaceNow.current = match;
      }
    }
    setArgQuery("");
    focusTitle();
  }

  function submitTask() {
    const clean = title.trim();
    const chosen = spaceNow.current;
    if (!clean || !chosen) {
      focusSpace();
      return;
    }
    onCreate(clean, chosen.folder, project);
  }

  function move(key: string, shift: boolean) {
    if (key !== "Tab") return false;
    if (shift) {
      if (field === "title") focusProject();
      else if (field === "project") focusSpace();
      else focusTitle();
    } else if (field === "title") focusSpace();
    else if (field === "space") {
      if (spaceNow.current) focusProject();
    } else focusTitle();
    return true;
  }

  return (
    <Modal onClose={onClose} label="New task">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitTask();
        }}
      >
        <h2>New task</h2>
        <div className="composer">
          <input
            ref={titleRef}
            className="composer-title"
            autoFocus
            placeholder="Task title"
            value={title}
            onFocus={() => setField("title")}
            onChange={(e) => {
              setTitle(e.target.value);
              setCursor(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onKeyDown={(e) => {
              if (move(e.key, e.shiftKey)) {
                e.preventDefault();
                return;
              }
              if (e.key === "Escape" && bangOpen) {
                e.preventDefault();
                e.stopPropagation();
                setHiddenFor(bangKey);
                return;
              }
              if (e.key === "Enter" && menu !== "bang") {
                e.preventDefault();
                submitTask();
                return;
              }
              if (menu !== "bang") return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(at + 1, matches.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(at - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (projectMatches.length) chooseProject(projectMatches[at]!.name, projectMatches[at]!.area);
              }
            }}
          />
          <input
            ref={spaceRef}
            className="arg"
            placeholder={space?.name ?? "Space"}
            aria-label="Space"
            value={field === "space" ? argQuery : (space?.name ?? "")}
            onFocus={() => {
              setField("space");
              setArgQuery("");
              setIndex(0);
            }}
            onChange={(e) => setArgQuery(e.target.value)}
            onKeyDown={(e) => {
              if (move(e.key, e.shiftKey)) {
                e.preventDefault();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                focusTitle();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(at + 1, spaceMatches.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(at - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (spaceMatches.length) chooseSpace(spaceMatches[at]!);
              }
            }}
          />
          <input
            ref={projectRef}
            className={`arg ${space ? "" : "arg-wait"}`}
            placeholder={project ?? "Project"}
            aria-label="Project"
            value={field === "project" ? argQuery : (project ?? "")}
            onFocus={() => {
              if (!spaceNow.current) {
                focusSpace();
                return;
              }
              setField("project");
              setArgQuery("");
              setIndex(0);
            }}
            onChange={(e) => setArgQuery(e.target.value)}
            onKeyDown={(e) => {
              if (move(e.key, e.shiftKey)) {
                e.preventDefault();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                focusTitle();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(at + 1, projectMatches.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(at - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (projectMatches.length) chooseProject(projectMatches[at]!.name, projectMatches[at]!.area);
                else focusTitle();
              }
            }}
          />
        </div>
        {menu === "space" && (
          <ul className="modal-list project-suggest" role="listbox" aria-label="Spaces">
            {spaceMatches.length === 0 && (
              <li>
                <span className="muted suggest-empty">No spaces</span>
              </li>
            )}
            {spaceMatches.map((s, i) => (
              <li key={s.folder}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === at}
                  ref={i === at ? activeRef : undefined}
                  className={i === at ? "active" : ""}
                  onMouseEnter={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => chooseSpace(s)}
                >
                  <span className="suggest-name">{s.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {(menu === "project" || menu === "bang") && (
          <ul className="modal-list project-suggest" role="listbox" aria-label="Projects">
            {projectMatches.length === 0 && (
              <li>
                <span className="muted suggest-empty">No projects</span>
              </li>
            )}
            {projectMatches.map((p, i) => (
              <li key={`${p.area}/${p.name}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === at}
                  ref={i === at ? activeRef : undefined}
                  className={i === at ? "active" : ""}
                  onMouseEnter={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => chooseProject(p.name, p.area)}
                >
                  <span className="dot" style={{ background: p.color }} />
                  <span className="suggest-name">{p.name}</span>
                  <span className="muted suggest-meta">
                    {p.statusLabel}
                    {menu === "bang" && p.area ? ` · ${p.area}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="muted modal-hint">
          Tab to {space ? "project" : "space"}
          {space ? ` · ${space.name}` : ""}
          {project ? ` · ${project}` : ""}. Type ! for a project. Enter creates the task.
        </p>
      </form>
    </Modal>
  );
}

/** New feature in the current space: pick a project, then name it. */
export function NewFeatureDialog({
  space,
  projects,
  onCreate,
  onClose,
}: {
  space: string;
  projects: ProjectChoice[];
  onCreate: (title: string, project: string) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [field, setField] = useState<"project" | "title">("project");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const titleRef = useRef<HTMLInputElement>(null);
  const projectRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const q = query.trim().toLowerCase();
  const labelOf = (name: string) => splitProject(name).name || name;
  const matches = projects.filter((p) => {
    const label = labelOf(p.name).toLowerCase();
    return !q || p.name.toLowerCase().includes(q) || label.includes(q) || p.statusLabel.toLowerCase().includes(q);
  });
  const at = Math.min(index, Math.max(matches.length - 1, 0));

  useEffect(() => {
    setIndex(0);
  }, [q]);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [at, field]);

  function chooseProject(name: string) {
    setProject(name);
    setQuery("");
    setField("title");
    titleRef.current?.focus();
  }

  function submit() {
    const clean = title.trim();
    if (!project) {
      projectRef.current?.focus();
      return;
    }
    if (!clean) {
      titleRef.current?.focus();
      return;
    }
    onCreate(clean, project);
  }

  const chosen = projects.find((p) => p.name === project);

  return (
    <Modal onClose={onClose} label="New feature">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>New feature</h2>
        <p className="muted modal-hint">In {space}. Choose a project, then name the feature.</p>
        <div className="composer">
          <input
            ref={projectRef}
            className="arg"
            autoFocus
            placeholder={chosen ? labelOf(chosen.name) : "Project"}
            aria-label="Project"
            value={field === "project" ? query : (chosen ? labelOf(chosen.name) : "")}
            onFocus={() => {
              setField("project");
              setQuery("");
              setIndex(0);
            }}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                e.preventDefault();
                titleRef.current?.focus();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex(Math.min(at + 1, matches.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex(Math.max(at - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (matches.length) chooseProject(matches[at]!.name);
              }
            }}
          />
          <input
            ref={titleRef}
            className="composer-title"
            placeholder="Feature name"
            aria-label="Feature name"
            value={title}
            onFocus={() => setField("title")}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab") {
                e.preventDefault();
                projectRef.current?.focus();
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>
        {field === "project" && (
          <ul className="modal-list project-suggest" role="listbox" aria-label="Projects">
            {matches.length === 0 && (
              <li>
                <span className="muted suggest-empty">No projects in {space}</span>
              </li>
            )}
            {matches.map((p, i) => (
              <li key={p.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === at}
                  ref={i === at ? activeRef : undefined}
                  className={i === at ? "active" : ""}
                  onMouseEnter={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => chooseProject(p.name)}
                >
                  <span className="dot" style={{ background: p.color }} />
                  <span className="suggest-name">{labelOf(p.name)}</span>
                  <span className="muted suggest-meta">{p.statusLabel}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
    </Modal>
  );
}

export function ParentDialog({
  options,
  current,
  onPick,
  onClose,
}: {
  options: string[];
  current: string | null;
  onPick: (parent: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = [null, ...options].filter((o) => !query || (o ?? "no parent").toLowerCase().includes(query.toLowerCase()));
  const at = Math.min(index, matches.length - 1);
  return (
    <Modal onClose={onClose} label="Set parent">
      <h2>Set parent</h2>
      <input
        className="modal-input"
        autoFocus
        placeholder="Search projects and features"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setIndex(Math.min(at + 1, matches.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setIndex(Math.max(at - 1, 0));
          } else if (e.key === "Enter" && matches.length) {
            e.preventDefault();
            onPick(matches[at]);
          }
        }}
      />
      <ul className="modal-list">
        {matches.map((o, i) => (
          <li key={o ?? ""}>
            <button className={i === at ? "active" : ""} onMouseEnter={() => setIndex(i)} onClick={() => onPick(o)}>
              {o ?? "No parent"}
              {o === current && <span className="muted"> · current</span>}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
