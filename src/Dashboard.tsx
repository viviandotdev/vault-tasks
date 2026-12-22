import { useEffect, useMemo, useRef, useState } from "react";
import { LIST_STEPS, isListShortcut, undoRedo } from "./shortcuts";
import Activity from "./Activity";
import {
  ACTIVE_STATUSES,
  areaName,
  daysFromToday,
  isDay,
  isWorkNote,
  isProjectNote,
  areaOf,
  nextStatus,
  featureParent,
  projectColor,
  projectsOf,
  relativeDay,
  type SmartList,
  splitProject,
  statusValue,
  str,
  type Option,
  type Task,
} from "./model";

type Props = {
  tasks: Task[];
  folders: string[];
  statuses: Option[];
  priorities: Option[];
  onOpen: (task: Task) => void;
  onSetStatus: (task: Task, value: string) => void;
  /** "" clears the due date. */
  onSetDue: (task: Task, due: string) => void;
  /** Open the daily note of a day (YYYY-MM-DD) in Obsidian. */
  onOpenDaily: (day: string) => void;
};

type Area = {
  folder: string;
  name: string;
  color: string;
  icon: IconName;
  open: Task[];
  inbox: number;
  projectsInProgress: number;
  today: Task[];
  recent: Task[];
};

type IconName = "code" | "book" | "leaf" | "folder";
const AREA_ORDER: IconName[] = ["code", "book", "leaf", "folder"];

/** Each area keeps one color, as in vault-tasks: Develop violet, Writing blue, Life green. */
function areaLook(name: string, index: number): { color: string; icon: IconName } {
  const n = name.toLowerCase();
  if (/dev|code/.test(n)) return { color: "var(--violet)", icon: "code" };
  if (/writ|brain|note/.test(n)) return { color: "var(--blue)", icon: "book" };
  if (/life|home|personal/.test(n)) return { color: "var(--green)", icon: "leaf" };
  return { color: ["var(--teal)", "var(--orange)", "var(--rose)"][index % 3], icon: "folder" };
}

const tint = (color: string, amount: number) => `color-mix(in oklab, ${color} ${amount}%, var(--surface))`;

/** Sort by priority (highest first), then due date, then scheduled date, undated last, then title. */
function byPriorityThenDue(priorities: Option[]) {
  const weight = (t: Task) => priorities.find((p) => p.value === str(t.frontmatter?.priority))?.weight ?? 0;
  const key = (t: Task) => str(t.frontmatter?.due || t.frontmatter?.scheduled || "9999").slice(0, 10);
  return (a: Task, b: Task) => weight(b) - weight(a) || key(a).localeCompare(key(b)) || title(a).localeCompare(title(b));
}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const title = (t: Task) => str(t.frontmatter?.title) || t.name;

const parseKey = (key: string) => new Date(`${key}T00:00`);
const keyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (key: string, n: number) => {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return keyOf(d);
};
const shortDay = (key: string) => parseKey(key).toLocaleDateString(undefined, { month: "short", day: "numeric" });

const STRIP_DAYS = 14;

/** "Today" or the picked day's name, its date, and a strip of days to pick from. */
function DayStrip({ day, today, onPick }: { day: string; today: string; onPick: (day: string) => void }) {
  // The strip shows the week before the picked day and the week from it, so yesterday is always in view.
  const [start, setStart] = useState(() => addDays(day, -7));
  useEffect(() => {
    if (day < start || day > addDays(start, STRIP_DAYS - 1)) setStart(addDays(day, -7));
  }, [day, start]);
  const days = Array.from({ length: STRIP_DAYS }, (_, i) => addDays(start, i));
  const date = parseKey(day);
  const heading =
    day === today
      ? "Today"
      : day === addDays(today, -1)
        ? "Yesterday"
        : day === addDays(today, 1)
          ? "Tomorrow"
          : date.toLocaleDateString(undefined, { weekday: "long" });
  return (
    <header className="db-day">
      <div className="db-day-top">
        <div>
          <h1>{heading}</h1>
          <span className="db-day-date">{date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</span>
        </div>
        <div className="db-day-nav">
          <button className="db-day-today" onClick={() => onPick(today)} disabled={day === today}>
            Today
          </button>
          <button className="db-day-arrow" onClick={() => setStart(addDays(start, -7))} title="Earlier" aria-label="Earlier">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M10 3.5 5.5 8 10 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="db-day-arrow" onClick={() => setStart(addDays(start, 7))} title="Later" aria-label="Later">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>
      <div className="db-days" role="tablist">
        {days.map((d) => {
          const when = parseKey(d);
          return (
            <button
              key={d}
              role="tab"
              aria-selected={d === day}
              className={`db-daybtn ${d === day ? "on" : ""} ${d === today ? "is-today" : ""}`}
              onClick={() => onPick(d)}
            >
              <span className="db-daynum">{when.getDate()}</span>
              <span className="db-dayname">{when.toLocaleDateString(undefined, { weekday: "short" })}</span>
            </button>
          );
        })}
      </div>
    </header>
  );
}

export default function Dashboard({ tasks, folders, statuses, priorities, onOpen, onSetStatus, onSetDue, onOpenDaily }: Props) {
  const isCompleted = (value: string) => statuses.find((s) => s.value === value)?.isCompleted ?? value === "done";
  const statusInfo = (value: string) => statuses.find((s) => s.value === value);

  const byPlan = byPriorityThenDue(priorities);

  // The day the dashboard shows. Today unless a day in the strip is picked.
  const todayKey = localToday();
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const day = pickedDay ?? todayKey;
  const isToday = day === todayKey;

  const areas = useMemo<Area[]>(() => {
    return folders
      .map((folder, i) => {
        const notes = tasks.filter((t) => t.folder === folder);
        if (notes.length === 0) return null;
        const work = notes.filter(isWorkNote);
        const open = work.filter((t) => ACTIVE_STATUSES.has(statusValue(t))).sort(byPlan);
        // The vault keeps the completion date in due; TaskNotes may write completedDate instead.
        // The vault keeps the completion date in due; TaskNotes may write completedDate instead.
        const onDay = (v: unknown) => isDay(v) && v.slice(0, 10) === day;
        const doneToday = work
          .filter((t) => isCompleted(statusValue(t)) && (onDay(t.frontmatter?.due) || onDay(t.frontmatter?.completedDate)))
          .sort((a, b) => title(a).localeCompare(title(b)));
        const name = areaName(folder);
        return {
          folder,
          name,
          ...areaLook(name, i),
          open,
          inbox: open.filter((t) => projectsOf(t).length === 0).length,
          // Project notes live in "<area>/40 Projects", next to the area's TaskNotes folder.
          projectsInProgress: tasks.filter(
            (t) => isProjectNote(t) && areaOf(t) === folder.split("/")[0] && statusValue(t) === "in-progress",
          ).length,
          // Today: tasks in progress, plus open tasks scheduled or due today, then tasks finished today.
          // Another day: the open tasks scheduled or due on it, then the tasks finished on it.
          today: [
            ...open.filter(
              (t) =>
                (isToday && statusValue(t) === "in-progress") ||
                onDay(t.frontmatter?.scheduled) ||
                onDay(t.frontmatter?.due),
            ),
            ...doneToday,
          ],
          // Recent: unfinished tasks created today or in the two days before.
          recent: work.filter((t) => {
            const created = t.frontmatter?.dateCreated;
            if (!isDay(created) || isCompleted(statusValue(t))) return false;
            const age = daysFromToday(created);
            return age <= 0 && age >= -2;
          }).sort(byPlan),
        };
      })
      .filter((a): a is Area => a !== null)
      // Develop, then Writing, then Life, then any other folder (the sidebar order).
      .sort((a, b) => AREA_ORDER.indexOf(a.icon) - AREA_ORDER.indexOf(b.icon));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, folders, statuses, priorities, day, isToday]);

  const [tab, setTab] = useState<string>("today");
  const selected = areas.find((a) => a.folder === tab);
  const sum = (f: (a: Area) => number) => areas.reduce((n, a) => n + f(a), 0);
  const todayCount = sum((a) => a.today.length);
  const recent = areas
    .flatMap((area) => area.recent.map((task) => ({ area, task })))
    // Newest day first; inside a day, the area lists' priority-then-due order.
    .sort(
      (a, b) =>
        str(b.task.frontmatter?.dateCreated).slice(0, 10).localeCompare(str(a.task.frontmatter?.dateCreated).slice(0, 10)) ||
        byPlan(a.task, b.task),
    );
  const inbox = areas.flatMap((area) =>
    area.open.filter((task) => projectsOf(task).length === 0).map((task) => ({ area, task })),
  );

  // Keyboard: the highlighted row, in the order the list shows it.
  const rows: Task[] =
    tab === "today"
      ? areas.flatMap((a) => a.today)
      : tab === "recent"
        ? recent.map((item) => item.task)
        : tab === "inbox"
          ? inbox.map((item) => item.task)
          : selected
            ? groupByProject(selected.open).flatMap((g) => g.items)
            : [];
  const [active, setActive] = useState<string | null>(null);
  const activePath = rows.some((t) => t.path === active) ? active : (rows[0]?.path ?? null);
  const keyboardMove = useRef(false);
  type DueChange = { path: string; from: string; to: string };
  const [history, setHistory] = useState<{ past: DueChange[]; future: DueChange[] }>({ past: [], future: [] });

  const applyDue = (path: string, due: string) => {
    const task = tasks.find((t) => t.path === path);
    if (task) onSetDue(task, due);
  };

  // 1 selects Today, 2 Recent, 3 Inbox. j/k (or ↑/↓) move the highlight. t sets the due date to today,
  // or clears it when it is already today. ⌘Z / ⌘⇧Z undo and redo due changes. Enter opens, x cycles status.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    const edit = undoRedo(event);
    if (edit) {
      event.preventDefault();
      const stack = edit === "undo" ? history.past : history.future;
      const change = stack[stack.length - 1];
      if (!change) return;
      applyDue(change.path, edit === "undo" ? change.from : change.to);
      setHistory(
        edit === "undo"
          ? { past: history.past.slice(0, -1), future: [...history.future, change] }
          : { past: [...history.past, change], future: history.future.slice(0, -1) },
      );
      return;
    }
    if (!isListShortcut(event) || event.repeat) return;

    const digit = ["Digit1", "Digit2", "Digit3"].indexOf(event.code);
    if (digit !== -1 && !event.shiftKey) {
      event.preventDefault();
      setActive(null);
      setTab(["today", "recent", "inbox"][digit]);
      return;
    }

    const step = LIST_STEPS[event.key] ?? LIST_STEPS[event.key.toLowerCase()];
    const index = Math.max(0, rows.findIndex((t) => t.path === activePath));
    if (step) {
      event.preventDefault();
      const next = rows[Math.min(Math.max(index + step, 0), rows.length - 1)];
      if (next && next.path !== activePath) {
        keyboardMove.current = true;
        setActive(next.path);
      }
      return;
    }

    // o opens the daily note of the day the dashboard shows.
    if (event.key.toLowerCase() === "o" && !event.shiftKey) {
      event.preventDefault();
      onOpenDaily(day);
      return;
    }

    const task = rows.find((t) => t.path === activePath);
    if (!task) return;
    const key = event.key.toLowerCase();
    if (key === "t") {
      event.preventDefault();
      const today = localToday();
      const from = isDay(task.frontmatter?.due) ? (task.frontmatter!.due as string).slice(0, 10) : "";
      const to = from === today ? "" : today;
      onSetDue(task, to);
      setHistory({ past: [...history.past, { path: task.path, from, to }], future: [] });
    } else if (event.key === "Enter") {
      event.preventDefault();
      onOpen(task);
    } else if (key === "x") {
      event.preventDefault();
      onSetStatus(task, nextStatus(statusValue(task)));
    } else if (key === "e") {
      event.preventDefault();
      onSetStatus(task, "done");
    }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Keep the highlighted row on screen when it moves by keyboard.
  useEffect(() => {
    if (keyboardMove.current && activePath) {
      keyboardMove.current = false;
      document.querySelector(`[data-path="${CSS.escape(activePath)}"]`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activePath]);

  const inboxGroups: { area: Area; items: typeof inbox }[] = [];
  for (const item of inbox) {
    const group = inboxGroups.find((g) => g.area.folder === item.area.folder);
    if (group) group.items.push(item);
    else inboxGroups.push({ area: item.area, items: [item] });
  }
  const recentGroups: { label: string; items: typeof recent }[] = [];
  for (const item of recent) {
    const label = relativeDay(str(item.task.frontmatter?.dateCreated));
    const group = recentGroups.find((g) => g.label === label);
    if (group) group.items.push(item);
    else recentGroups.push({ label, items: [item] });
  }

  const row = (task: Task) => {
    const value = statusValue(task);
    const status = statusInfo(value);
    const done = isCompleted(value);
    const project = featureParent(task, tasks);
    const parts = project ? splitProject(project) : null;
    const priority = priorities.find((p) => p.value === str(task.frontmatter?.priority));
    const due = task.frontmatter?.due;
    const scheduled = task.frontmatter?.scheduled;
    const date = isDay(scheduled) ? scheduled : done && isDay(due) ? due : undefined;
    const next = nextStatus(value);
    return (
      <li
        key={task.path}
        data-path={task.path}
        className={`db-row ${task.path === activePath ? "active" : ""} ${done ? "done" : ""}`}
        onMouseEnter={() => setActive(task.path)}
      >
        <span className="issue-id">{str(task.frontmatter?.issue)}</span>
        <button
          className="db-status"
          title={`Move to ${statusInfo(next)?.label ?? next}`}
          onClick={() => onSetStatus(task, next)}
        >
          <StatusIcon value={value} done={done} color={status?.color} />
        </button>
        <button className="db-row-main" onClick={() => onOpen(task)}>
          <PriorityIcon weight={priority?.weight ?? 0} />
          <span className={`db-title ${done ? "done" : ""}`}>{title(task)}</span>
          <span className="row-end">
            <span className={`db-date ${date ? dateTone(date, done) : ""}`}>{date ? relativeDay(date) : ""}</span>
            {project && parts && (
              <span className="task-project" title={project} style={{ "--pill": projectColor(project) } as React.CSSProperties}>
                <span className="ellipsis">{parts.name}</span>
              </span>
            )}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="dashboard">
      <DayStrip day={day} today={todayKey} onPick={(d) => setPickedDay(d === todayKey ? null : d)} />
      <p className="db-day-sub">
        {todayCount} {todayCount === 1 ? "task" : "tasks"} {isToday ? "for today" : "on this day"}
      </p>

      <div className="db-grid">
        <div className="db-main">
          <Activity day={day} />
          <section className="db-tasks">
            <header>
              <div className="db-tasks-title">
                <h3>Tasks</h3>
              </div>
              <div className="db-tabs" role="tablist">
                <button role="tab" aria-selected={tab === "today"} onClick={() => setTab("today")}>
                  {isToday ? "Today" : shortDay(day)} <span>{todayCount}</span>
                </button>
                <button role="tab" aria-selected={tab === "recent"} onClick={() => setTab("recent")}>
                  Recent <span>{recent.length}</span>
                </button>
                <button role="tab" aria-selected={tab === "inbox"} onClick={() => setTab("inbox")}>
                  Inbox <span>{inbox.length}</span>
                </button>
              </div>
            </header>
            <ul>
              {tab === "today" &&
                areas.flatMap((a) =>
                  a.today.length
                    ? [
                        <li key={`h:${a.folder}`} className="db-group">
                          <AreaTile area={a} size="sm" />
                          <span className="db-group-name">{a.name}</span>
                          <span className="db-group-count">{a.today.length}</span>
                        </li>,
                        ...a.today.map((t) => row(t)),
                      ]
                    : [],
                )}
              {tab === "recent" &&
                recentGroups.flatMap((g) => [
                  <li key={`r:${g.label}`} className="db-group">
                    <span className="db-group-name">{g.label}</span>
                    <span className="db-group-count">{g.items.length}</span>
                  </li>,
                  ...g.items.map(({ task }) => row(task)),
                ])}
              {tab === "inbox" &&
                inboxGroups.flatMap((g) => [
                  <li key={`i:${g.area.folder}`} className="db-group">
                    <AreaTile area={g.area} size="sm" />
                    <span className="db-group-name">{g.area.name}</span>
                    <span className="db-group-count">{g.items.length}</span>
                  </li>,
                  ...g.items.map(({ task }) => row(task)),
                ])}
              {selected &&
                groupByProject(selected.open).flatMap((g) => [
                  <li key={`p:${g.project}`} className="db-group sub">
                    <span className="db-dot" style={{ background: g.project ? projectColor(g.project) : "var(--border)" }} />
                    <span className="db-group-name">{g.project || "No project"}</span>
                    <span className="db-group-count">{g.items.length}</span>
                  </li>,
                  ...g.items.map((t) => row(t)),
                ])}
            </ul>
            {tab === "today" && todayCount === 0 && (
              <p className="db-empty">{isToday ? "No tasks in progress, scheduled, due or finished today." : "No tasks scheduled, due or finished on this day."}</p>
            )}
            {tab === "recent" && recent.length === 0 && <p className="db-empty">No tasks created recently.</p>}
            {tab === "inbox" && inbox.length === 0 && <p className="db-empty">No tasks without a project.</p>}
            {selected && selected.open.length === 0 && <p className="db-empty">No active tasks.</p>}
          </section>
        </div>
      </div>
    </div>
  );
}

function groupByProject(tasks: Task[]) {
  const groups = new Map<string, Task[]>();
  for (const t of tasks) {
    const p = projectsOf(t)[0] ?? "";
    groups.set(p, [...(groups.get(p) ?? []), t]);
  }
  return [...groups]
    .map(([project, items]) => ({ project, items }))
    .sort((a, b) => (!a.project || !b.project ? (a.project ? -1 : 1) : a.project.localeCompare(b.project)));
}

function dateTone(date: string, done: boolean) {
  if (done) return "faint";
  const diff = daysFromToday(date);
  return diff < 0 ? "late" : diff === 0 ? "today" : "";
}

function AreaTile({ area, size }: { area: Pick<Area, "color" | "icon">; size: "sm" | "lg" }) {
  return (
    <span className={`db-tile ${size}`} style={{ background: tint(area.color, 18), color: area.color }}>
      <Icon name={area.icon} size={size === "lg" ? 22 : 12} />
    </span>
  );
}

/** Empty ring for to-do, half fill for later open states, dashed for backlog/none, filled check for done. */
export function StatusIcon({ value, done, color }: { value: string; done: boolean; color?: string }) {
  const c = done ? "var(--st-done)" : value === "in-progress" ? "var(--st-progress)" : color && value !== "backlog" ? "var(--st-open)" : "var(--st-none)";
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      {done ? (
        <>
          <circle cx="7" cy="7" r="6.2" fill={c} />
          <path d="M4.4 7.2 6.2 9 9.7 5.3" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : value === "backlog" || !color ? (
        <circle cx="7" cy="7" r="5.4" fill="none" stroke={c} strokeWidth="1.5" strokeDasharray="1.9 2.1" />
      ) : value === "to-do" ? (
        <circle cx="7" cy="7" r="5.4" fill="none" stroke={c} strokeWidth="1.5" />
      ) : (
        <>
          <circle cx="7" cy="7" r="5.4" fill="none" stroke={c} strokeWidth="1.5" />
          <path d="M7 3.4A3.6 3.6 0 0 1 7 10.6Z" fill={c} />
        </>
      )}
    </svg>
  );
}

/** Signal bars up to the priority's weight; weight 0 is three dashes. */
export function PriorityIcon({ weight }: { weight: number }) {
  const high = weight >= 3;
  const bar = (x: number, h: number, on: boolean) => (
    <rect x={x} y={12 - h} width="2.6" height={h} rx="1" fill={on ? (high ? "var(--red)" : "var(--fg-2)") : "var(--border-strong)"} />
  );
  return (
    <svg className="db-priority" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
      {weight === 0 ? (
        <path d="M2.5 7h2M6 7h2M9.5 7h2" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" />
      ) : (
        <>
          {bar(1.8, 4.5, weight >= 1)}
          {bar(5.7, 7.5, weight >= 2)}
          {bar(9.6, 10.5, weight >= 3)}
        </>
      )}
    </svg>
  );
}

function Icon({ name, size }: { name: IconName | "list" | "check" | "inbox"; size: number }) {
  const paths: Record<string, React.ReactNode> = {
    list: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />,
    check: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 12 2.5 2.5 4.5-5" />
      </>
    ),
    inbox: <path d="M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6H3v-6z" />,
    code: <path d="m9 7-5 5 5 5M15 7l5 5-5 5M13.5 5l-3 14" />,
    book: <path d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 3v18" />,
    leaf: <path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14zM5 19l7-7" />,
    folder: <path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {paths[name]}
    </svg>
  );
}

/** Icon of a task list (All, Today, …), as on the iPhone. */
export function ListIcon({ id }: { id: SmartList }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (id) {
    case "all":
      return (
        <svg {...common}>
          <path d="M3 13l2.5-7h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
          <path d="M3 13h5l1.5 2.5h5L16 13h5" />
        </svg>
      );
    case "today":
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="16" rx="2" />
          <path d="M3.5 9h17M8 2.5v4M16 2.5v4" />
        </svg>
      );
    case "scheduled":
      return (
        <svg {...common}>
          <path d="M11 20.5H5.5a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2V11M3.5 9h17M8 2.5v4M16 2.5v4" />
          <circle cx="17.5" cy="17.5" r="4" />
          <path d="M17.5 15.5v2l1.3 1" />
        </svg>
      );
    case "anytime":
      return (
        <svg {...common}>
          <path d="M12 12c-2-2.7-3.6-4-5.5-4a4 4 0 0 0 0 8c1.9 0 3.5-1.3 5.5-4zm0 0c2 2.7 3.6 4 5.5 4a4 4 0 0 0 0-8c-1.9 0-3.5 1.3-5.5 4z" />
        </svg>
      );
    case "in-progress":
      return (
        <svg {...common} style={{ color: "#0066cc" }}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 5.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}
