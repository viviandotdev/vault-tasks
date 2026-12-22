import { useEffect, useRef, useState } from "react";
import { PriorityIcon, StatusIcon } from "./Dashboard";
import { ProjectTable } from "./Projects";
import { isTypingTarget } from "./shortcuts";
import { projectRows, projectTree, type ProjectRow } from "./projectTree";
import {
  areaName,
  areaOf,
  daysFromToday,
  isDay,
  isWorkNote,
  isOpenTask,
  featureParent,
  projectColor,
  projectsOf,
  relativeDay,
  splitProject,
  statusValue,
  str,
  type Option,
  type Task,
} from "./model";

type Props = {
  tasks: Task[];
  /** The area, e.g. "✍️ Writing". */
  area: string;
  statuses: Option[];
  priorities: Option[];
  onOpenTask: (task: Task) => void;
  onOpenProject: (row: ProjectRow) => void;
  onAllProjects: () => void;
  onAllTasks: (tab: Tab) => void;
  onNewTask: () => void;
};

type Tab = "active" | "inbox" | "overdue" | "completed";

const BUCKETS = [
  { label: "Today", test: (d: number) => d === 0 },
  { label: "Tomorrow", test: (d: number) => d === 1 },
  { label: "This week", test: (d: number) => d > 1 && d < 7 },
  { label: "Later", test: (d: number) => d >= 7 },
];

const title = (t: Task) => str(t.frontmatter?.title) || t.name;
/** The day a task is planned for: its due date, or its scheduled date if it has no due date. */
const plannedFor = (t: Task) => [t.frontmatter?.due, t.frontmatter?.scheduled].find(isDay)?.slice(0, 10);
const byPlanned = (a: Task, b: Task) => (plannedFor(a) ?? "9999").localeCompare(plannedFor(b) ?? "9999");

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function timeAgo(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d ago` : relativeDay(iso);
}

/**
 * One area's home page, as the vault-tasks Home: stat cards, my tasks, upcoming dates,
 * recent changes, and the area's project progress.
 */
export default function AreaHome(props: Props) {
  const { tasks, area, statuses, priorities } = props;
  const statusOf = (t: Task) => statuses.find((s) => s.value === statusValue(t));
  const priorityOf = (t: Task) => priorities.find((p) => p.value === str(t.frontmatter?.priority));
  const isDone = (t: Task) => statusOf(t)?.isCompleted ?? statusValue(t) === "done";

  // "Live" tasks: work notes of this area (not project or feature notes).
  const live = tasks.filter((t) => areaOf(t) === area && isWorkNote(t));
  // Open = To do or In progress. Overdue and Upcoming look only at open tasks.
  const open = live.filter(isOpenTask);
  const backlog = live.filter((t) => statusValue(t) === "backlog");
  const isOverdue = (t: Task) => isOpenTask(t) && isDay(t.frontmatter?.due) && daysFromToday(t.frontmatter!.due as string) < 0;
  const overdue = open.filter(isOverdue);
  const completedThisWeek = live.filter(
    (t) => isDone(t) && isDay(t.frontmatter?.due) && daysFromToday(t.frontmatter!.due as string) > -7,
  );
  const rows = projectRows(tasks, area, isDone);
  const atRisk = (r: ProjectRow) => r.open > 0 && !!r.nextDue && daysFromToday(r.nextDue) < 0;
  // One row per top-level project, busiest first: most open tasks, then most tasks overall.
  const topProjects = rows.filter((r) => !r.parent).sort((a, b) => b.open - a.open || b.total - a.total);

  const [tab, setTab] = useState<Tab>("active");
  const hovered = useRef<Task | null>(null);
  const openTask = useRef(props.onOpenTask);
  openTask.current = props.onOpenTask;
  const pointAt = (task: Task) => ({
    onMouseEnter: () => {
      hovered.current = task;
    },
    onMouseLeave: () => {
      if (hovered.current?.path === task.path) hovered.current = null;
    },
  });
  // ⌘O opens the Open tab, ⌘I the Inbox tab. Enter opens the task under the pointer.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || isTypingTarget(event.target)) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        const key = event.key.toLowerCase();
        if (key !== "o" && key !== "i") return;
        event.preventDefault();
        setTab(key === "o" ? "active" : "inbox");
        return;
      }
      if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey || !hovered.current) return;
      event.preventDefault();
      openTask.current(hovered.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const completedKey = (t: Task) => str(t.frontmatter?.due || t.frontmatter?.dateModified);
  const lists: Record<Tab, Task[]> = {
    // Open: in-progress tasks first, then to-do. Each group is ordered by planned date.
    active: [...open].sort(
      (a, b) => (statusValue(a) === "in-progress" ? 0 : 1) - (statusValue(b) === "in-progress" ? 0 : 1) || byPlanned(a, b),
    ),
    // Inbox: open tasks in this area with no project, same grouping as Open.
    inbox: open
      .filter((t) => projectsOf(t).length === 0)
      .sort((a, b) => (statusValue(a) === "in-progress" ? 0 : 1) - (statusValue(b) === "in-progress" ? 0 : 1) || byPlanned(a, b)),
    overdue: overdue.sort(byPlanned),
    completed: live.filter(isDone).sort((a, b) => completedKey(b).localeCompare(completedKey(a))),
  };
  const shown = lists[tab].slice(0, 7);

  const dated = open
    .flatMap((t) => {
      const date = plannedFor(t);
      return date && daysFromToday(date) >= 0 ? [{ task: t, date }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const visible = dated.slice(0, 10);
  const groups = BUCKETS.map((b) => ({
    label: b.label,
    total: dated.filter((i) => b.test(daysFromToday(i.date))).length,
    items: visible.filter((i) => b.test(daysFromToday(i.date))),
  })).filter((g) => g.total > 0);

  const recent = live
    .filter((t) => typeof t.frontmatter?.dateModified === "string")
    .sort((a, b) => new Date(str(b.frontmatter?.dateModified)).getTime() - new Date(str(a.frontmatter?.dateModified)).getTime())
    .slice(0, 6);

  const name = areaName(area + "/x");
  const longToday = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const status = (t: Task) => <StatusIcon value={statusValue(t)} done={isDone(t)} color={statusOf(t)?.color} />;

  return (
    <div className="area-home">
      <header className="pj-head">
        <div>
          <h1>{greeting()}</h1>
          <p className="muted">
            {longToday} · Here's what's happening in your {name} space.
          </p>
        </div>
        <button className="primary ah-new" onClick={props.onNewTask}>
          + New task
        </button>
      </header>

      <div className="ah-stats">
        <Stat label="Active projects" value={rows.filter((r) => r.open > 0).length} note={`${rows.filter(atRisk).length} at risk`} />
        <Stat label="Active tasks" value={open.length} note={`${open.filter((t) => projectsOf(t).length === 0).length} without a project`} />
        <Stat label="Backlog" value={backlog.length} note="not started" />
        <Stat label="Completed" value={completedThisWeek.length} note="this week" tone="var(--green)" />
      </div>

      <div className="ah-grid">
        <div className="ah-col">
          <Card
            title="My tasks"
            action={
              <div className="db-tabs" role="tablist">
                {(
                  [
                    ["active", "Active"],
                    ["inbox", "Inbox"],
                    ["overdue", "Overdue"],
                    ["completed", "Completed"],
                  ] as const
                ).map(([value, label]) => (
                  <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>
                    {label} <span>{lists[value].length}</span>
                  </button>
                ))}
              </div>
            }
          >
            {shown.length === 0 ? (
              <p className="db-empty">
                {tab === "overdue" ? "Nothing overdue." : tab === "active" ? "No active tasks." : tab === "inbox" ? "No tasks without a project." : "No tasks here yet."}
              </p>
            ) : (
              <ul className="ah-list">
                {shown.flatMap((t, i) => {
                  const group = statusValue(t) === "in-progress" ? "In progress" : "To do";
                  const prev = i > 0 ? (statusValue(shown[i - 1]) === "in-progress" ? "In progress" : "To do") : "";
                  const header =
                    (tab === "active" || tab === "inbox") && group !== prev ? (
                      <li key={`group:${group}`} className="db-group sub">
                        <span className="db-group-name">{group}</span>
                        <span className="db-group-count">
                          {lists[tab].filter((x) => (statusValue(x) === "in-progress" ? "In progress" : "To do") === group).length}
                        </span>
                      </li>
                    ) : null;
                  const done = isDone(t);
                  const project = featureParent(t, tasks);
                  const parts = project ? splitProject(project) : null;
                  // Active rows show the scheduled day. A done task keeps its completion date in due.
                  const scheduled = str(t.frontmatter?.scheduled);
                  const date = isDay(scheduled) ? scheduled : done && isDay(str(t.frontmatter?.due)) ? str(t.frontmatter?.due) : "";
                  return [
                    header,
                    <li key={t.path}>
                      <button className="ah-task" onClick={() => props.onOpenTask(t)} {...pointAt(t)}>
                        <span className="issue-id">{str(t.frontmatter?.issue)}</span>
                        {status(t)}
                        <PriorityIcon weight={priorityOf(t)?.weight ?? 0} />
                        <span className={`db-title ${done ? "done" : ""}`}>{title(t)}</span>
                        <span className="row-end">
                          <span className={`db-date ${date && !done && daysFromToday(date) < 0 ? "late" : done ? "faint" : ""}`}>
                            {date ? relativeDay(date) : ""}
                          </span>
                          {project && parts && (
                            <span className="task-project" title={project} style={{ "--pill": projectColor(project) } as React.CSSProperties}>
                              <span className="ellipsis">{parts.name}</span>
                            </span>
                          )}
                        </span>
                      </button>
                    </li>,
                  ];
                })}
              </ul>
            )}
            <div className="ah-foot">
              <button className="ah-link" onClick={() => props.onAllTasks(tab)}>
                {lists[tab].length > shown.length ? `View all ${lists[tab].length}` : "All tasks"} ›
              </button>
            </div>
          </Card>

          <Card
            title="Project progress"
            action={
              <button className="ah-link" onClick={props.onAllProjects}>
                All projects ›
              </button>
            }
          >
            {projectTree(topProjects, tasks, isDone, new Set(), "active").length ? (
              <ProjectTable rows={topProjects} tasks={tasks} filter="active" statuses={statuses} priorities={priorities} onOpen={props.onOpenProject} />
            ) : (
              <p className="db-empty">{topProjects.length ? "No projects with active tasks." : "No project notes in this area."}</p>
            )}
          </Card>
        </div>

        <div className="ah-col">
          <Card title="Upcoming">
            {dated.length === 0 ? (
              <p className="db-empty">Nothing due or scheduled ahead.</p>
            ) : (
              <div className="ah-upcoming">
                {groups.map((g) => (
                  <div key={g.label}>
                    <p className="ah-bucket">
                      {g.label} <span>{g.total}</span>
                    </p>
                    <ul className="ah-list">
                      {g.items.map(({ task, date }) => {
                        const project = projectsOf(task)[0];
                        return (
                          <li key={task.path}>
                            <button className="ah-upcoming-row" onClick={() => props.onOpenTask(task)} {...pointAt(task)}>
                              <span className="db-dot" style={{ background: project ? projectColor(project) : "var(--border-strong)" }} />
                              <span className="db-title">{title(task)}</span>
                              <PriorityIcon weight={priorityOf(task)?.weight ?? 0} />
                              <span className="ah-when">{relativeDay(date)}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                {dated.length > visible.length && <p className="muted ah-more">+{dated.length - visible.length} more</p>}
              </div>
            )}
          </Card>

          <Card title="Recently updated">
            {recent.length === 0 ? (
              <p className="db-empty">No recent changes.</p>
            ) : (
              <ul className="ah-list ah-recent">
                {recent.map((t) => (
                  <li key={t.path}>
                    <button className="ah-recent-row" onClick={() => props.onOpenTask(t)} {...pointAt(t)}>
                      <span className="ah-recent-icon">{status(t)}</span>
                      <span className="ah-recent-text">
                        <span className="ah-clamp">{title(t)}</span>
                        <span className="muted ah-sub">{statusOf(t)?.label ?? "No status"}</span>
                      </span>
                      <time className="ah-when">{timeAgo(str(t.frontmatter?.dateModified))}</time>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function Card({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="ah-card">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: number; note: string; tone?: string }) {
  return (
    <div className="ah-stat">
      <span className="ah-stat-label">{label}</span>
      <span className="ah-stat-value" style={tone ? { color: tone } : undefined}>
        {value}
      </span>
      <span className="ah-stat-note" style={{ color: tone ?? "var(--muted)" }}>
        {note}
      </span>
    </div>
  );
}
