import { useEffect, useMemo, useRef, useState } from "react";
import { PriorityIcon, StatusIcon } from "./Dashboard";
import {
  areaName,
  areaOf,
  daysFromToday,
  isProjectNote,
  projectColor,
  statusValue,
  str,
  type Option,
  type Task,
} from "./model";
import { LIST_STEPS, isListShortcut } from "./shortcuts";
import {
  projectRows,
  projectTree,
  type ProjectFilter,
  type ProjectRow,
  type TreeItem,
} from "./projectTree";

type Props = {
  tasks: Task[];
  /** Show one area ("👩‍💻Develop"), or every area when null. */
  area: string | null;
  statuses: Option[];
  priorities: Option[];
  activePath: string | null;
  onActive: (path: string) => void;
  onOpenProject: (row: ProjectRow) => void;
  onCycleStatus: (note: Task) => void;
  onDelete: (note: Task) => void;
  onObsidian: (note: Task) => void;
};

export default function Projects({
  tasks,
  area,
  statuses,
  priorities,
  activePath,
  onActive,
  onOpenProject,
  onCycleStatus,
  onDelete,
  onObsidian,
}: Props) {
  const isCompleted = (t: Task) => {
    const v = statusValue(t);
    return statuses.find((s) => s.value === v)?.isCompleted ?? v === "done";
  };

  const areas = useMemo(() => {
    const all = [...new Set(tasks.filter(isProjectNote).map(areaOf))].sort();
    return area ? all.filter((a) => a === area) : all;
  }, [tasks, area]);
  const groups = useMemo(
    () => areas.map((a) => ({ area: a, rows: projectRows(tasks, a, isCompleted) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, areas, statuses],
  );
  // Dropdowns are open by default; this holds the ones the user closed.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (path: string, open?: boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (open ?? next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const [filter, setFilter] = useState<ProjectFilter>("status-active");
  const filters = [
    ["status-active", "Active"],
    ["backlog", "Backlog"],
    ["all", "All projects"],
  ] as const;
  const trees = groups.map((g) => projectTree(g.rows, tasks, isCompleted, collapsed, filter));
  // Rows in screen order, for j/k.
  const items = trees.flat();
  const rows = items.map((i) => i.row);
  const active = rows.some((r) => r.note.path === activePath) ? activePath : (rows[0]?.note.path ?? null);
  const keyboardMove = useRef(false);

  // j/k move, Enter opens the project's tasks, o opens the note, x moves to the next status, d deletes.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    if (!isListShortcut(event)) return;
    const index = rows.findIndex((r) => r.note.path === active);
    const step = LIST_STEPS[event.key];
    if (step) {
      event.preventDefault();
      const next = rows[Math.min(Math.max(index + step, 0), rows.length - 1)];
      if (next) {
        keyboardMove.current = true;
        onActive(next.note.path);
      }
      return;
    }
    const row = rows[index];
    if (!row) return;
    const actions: Record<string, () => void> = {
      ArrowRight: () => toggle(row.note.path, true),
      ArrowLeft: () => {
        // ← closes the dropdown, or moves from a feature up to its project.
        if (items[index]?.childCount && items[index].open) toggle(row.note.path, false);
        else if (row.kind === "feature") {
          const up = rows.slice(0, index).reverse().find((r) => r.depth < row.depth);
          if (up) onActive(up.note.path);
        }
      },
      Enter: () => onOpenProject(row),
      o: () => onObsidian(row.note),
      x: () => onCycleStatus(row.note),
      d: () => onDelete(row.note),
      Backspace: () => onDelete(row.note),
      Delete: () => onDelete(row.note),
    };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    if (keyboardMove.current && active) {
      keyboardMove.current = false;
      document.querySelector(`[data-path="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [active]);

  const allRows = groups.flatMap((g) => g.rows);
  const top = allRows.filter((r) => !r.parent).length;
  const sub = allRows.length - top;
  const empty =
    filter === "backlog"
      ? "No backlog projects or features."
      : filter === "status-active"
        ? "No active projects or features."
        : "No projects or features in this filter.";

  return (
    <div className="projects">
      <header className="pj-head">
        <div>
          <h1>Projects</h1>
          <p className="muted">
            {top} {top === 1 ? "project" : "projects"} · {sub} sub-projects · every note tagged <code>#project</code>
          </p>
        </div>
        <p className="pj-keys muted">
          <kbd>⌘⇧P</kbd> status · priority · delete <span>·</span> <kbd>←</kbd> <kbd>→</kbd> features <kbd>x</kbd> next status <kbd>d</kbd> delete <kbd>↵</kbd> open
        </p>
      </header>

      <div className="issue-filters pj-filters" role="tablist" aria-label="Projects">
        {filters.map(([value, label]) => (
          <button key={value} role="tab" aria-selected={filter === value} onClick={() => setFilter(value)}>
            {label}
          </button>
        ))}
      </div>

      {groups.map((g, gi) => (
        <section key={g.area} className="pj-table">
          {!area && <h2 className="db-label pj-area">{areaName(g.area + "/x")}</h2>}
          <ProjectTable
            items={trees[gi]}
            onToggle={toggle}
            statuses={statuses}
            priorities={priorities}
            activePath={active}
            onActive={onActive}
            onOpen={onOpenProject}
          />
          {g.rows.length === 0 && <p className="db-empty">No project notes in this area.</p>}
          {g.rows.length > 0 && trees[gi].length === 0 && (
            <p className="db-empty">{empty}</p>
          )}
        </section>
      ))}
      {groups.length === 0 && <p className="db-empty">No notes tagged #project in a “Projects” folder.</p>}
    </div>
  );
}

/**
 * Projects with status, priority, progress, and completed/total tasks.
 * Give it `items` from `projectTree`, or `rows` (it then builds the tree itself, all dropdowns open).
 */
export function ProjectTable({
  rows,
  items: itemsProp,
  tasks,
  statuses,
  priorities,
  activePath,
  onActive,
  onOpen,
  onSetStatus,
  onToggle: onToggleProp,
  filter = "all",
}: {
  rows?: ProjectRow[];
  items?: TreeItem[];
  /** All notes, to find each project's features (needed with `rows`). */
  tasks?: Task[];
  statuses: Option[];
  priorities: Option[];
  activePath?: string | null;
  onActive?: (path: string) => void;
  onOpen: (row: ProjectRow) => void;
  /** Choosing a status from the dropdown writes it on the note. */
  onSetStatus?: (note: Task, value: string) => void;
  onToggle?: (path: string) => void;
  /** With `rows`: which projects and features to show (default all). */
  filter?: ProjectFilter;
}) {
  const [ownCollapsed, setOwnCollapsed] = useState<Set<string>>(new Set());
  const toggle =
    onToggleProp ??
    ((path: string) =>
      setOwnCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      }));
  const isCompleted = (t: Task) => {
    const v = statusValue(t);
    return statuses.find((s) => s.value === v)?.isCompleted ?? v === "done";
  };

  const items = itemsProp ?? projectTree(rows ?? [], tasks ?? [], isCompleted, ownCollapsed, filter);

  const renderRow = ({ row: r, childCount, open }: TreeItem) => {
    const value = statusValue(r.note);
    const status = statuses.find((s) => s.value === value);
    const done = isCompleted(r.note);
    const priority = priorities.find((p) => p.value === str(r.note.frontmatter?.priority));
    const percent = r.total ? Math.round((r.done / r.total) * 100) : 0;
    const color = projectColor(r.note.name);
    const feature = r.kind === "feature";
    return (
      <div
        key={r.note.path}
        role="button"
        tabIndex={-1}
        data-path={r.note.path}
        className={`pj-row ${feature ? "feature" : ""} ${r.note.path === activePath ? "active" : ""}`}
        onMouseEnter={() => onActive?.(r.note.path)}
        onClick={() => onOpen(r)}
      >
        <span className="pj-name" style={{ paddingLeft: r.depth * 22 }}>
          <button
            className={`pj-chevron ${childCount ? "" : "invisible"}`}
            aria-label={open ? "Hide features" : "Show features"}
            title={open ? "Hide features (←)" : `Show ${childCount} features (→)`}
            onClick={(e) => {
              e.stopPropagation();
              toggle(r.note.path);
            }}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" className={open ? "open" : ""} aria-hidden>
              <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {feature ? (
            <span className="db-dot" style={{ background: color, width: 7, height: 7 }} />
          ) : (
            <span className="pj-tile" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)` }}>
              <span className="db-dot" style={{ background: color, width: 8, height: 8 }} />
            </span>
          )}
          <span className={`ellipsis ${r.depth === 0 ? "strong" : ""} ${done ? "muted" : ""}`}>{r.note.name}</span>
          {!feature && childCount > 0 && <span className="pj-count">{childCount}</span>}
          {!done && r.nextDue && daysFromToday(r.nextDue) < 0 && <span className="pj-risk">At risk</span>}
        </span>
        <span>
          {onSetStatus ? (
            <select
              className="pj-status pj-status-select"
              aria-label="Status"
              value={value === "(no status)" ? "" : value}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onSetStatus(r.note, e.target.value)}
            >
              {(value === "(no status)" || !statuses.some((s) => s.value === value)) && (
                <option value={value === "(no status)" ? "" : value}>{status?.label ?? "No status"}</option>
              )}
              {statuses.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="pj-status">
              <StatusIcon value={value} done={done} color={status?.color} />
              <span className="ellipsis">{status?.label ?? (value === "(no status)" ? "No status" : value)}</span>
            </span>
          )}
        </span>
        <span title={priority ? `${priority.label} priority` : "No priority"}>
          <PriorityIcon weight={priority?.weight ?? 0} />
        </span>
        <span className="pj-progress">
          <span className="pj-bar">
            <span style={{ width: `${percent}%` }} />
          </span>
          <span className="pj-num">{percent}%</span>
        </span>
        <span className="pj-num left" title={`${r.done} completed of ${r.total}`}>
          {r.done} / {r.total}
        </span>
      </div>
    );
  };

  return (
    <>
      <div className="pj-row pj-header">
        <span>Project</span>
        <span>Status</span>
        <span title="Priority" />
        <span>Progress</span>
        <span>Completed</span>
      </div>
      {items.map(renderRow)}
    </>
  );
}
