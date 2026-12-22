import { PriorityIcon, StatusIcon } from "./Dashboard";
import { MarkdownView } from "./LiveEditor";
import {
  areaOf,
  isFeature,
  isProjectNote,
  isDay,
  isWorkNote,
  NO_STATUS,
  owningProject,
  relativeDay,
  projectColor,
  projectsOf,
  splitProject,
  statusValue,
  str,
  type Option,
  type Task,
} from "./model";
import { featureRows, projectRows } from "./projectTree";

type Tab = "overview" | "issues";

export function ProjectTabs({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  return (
    <div className="po-tabs" role="tablist">
      <button role="tab" aria-selected={tab === "overview"} onClick={() => onChange("overview")}>
        Overview
      </button>
      <button role="tab" aria-selected={tab === "issues"} onClick={() => onChange("issues")}>
        Issues
      </button>
    </div>
  );
}

function summaryOf(body: string) {
  const para = body
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .find((part) => part && !part.startsWith("#"));
  if (!para) return "";
  return para.replace(/\[\[+|\]\]+/g, "").replace(/[#*_`]/g, "").trim();
}

export default function ProjectOverview({
  tasks,
  projectName,
  statuses,
  priorities,
  properties,
  onOpenTask,
  onSetStatus,
}: {
  tasks: Task[];
  projectName: string;
  statuses: Option[];
  priorities: Option[];
  /** The project note's properties, in the task detail's property strip style. */
  properties: React.ReactNode;
  onOpenTask: (task: Task) => void;
  onSetStatus: (note: Task, value: string) => void;
}) {
  const note = tasks.find((t) => t.name === projectName && isProjectNote(t));
  const isCompleted = (t: Task) => statuses.find((s) => s.value === statusValue(t))?.isCompleted ?? statusValue(t) === "done";
  const area = note ? areaOf(note) : "";
  const row = area ? projectRows(tasks, area, isCompleted).find((r) => r.note.name === projectName) : undefined;
  const issues = projectIssues(tasks, projectName, statuses, priorities, isCompleted);
  const total = row?.total ?? 0;
  const done = row?.done ?? 0;
  const { name } = splitProject(projectName);
  const color = projectColor(projectName);

  return (
    <section className="project-overview">
      <div className="po-body">
        <header className="po-title">
          <span className="pj-tile" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)` }}>
            <span className="db-dot" style={{ background: color, width: 8, height: 8 }} />
          </span>
          <div>
            <h1>{name}</h1>
          </div>
        </header>

        <div className="prop-strip po-strip">
          {properties ?? <span className="muted">No project note</span>}
          <div className="prop-item" aria-label="Progress">
            <span className="po-sq done" />
            <span className="date-name">Completed</span>
            <span>
              {done} / {total}
            </span>
          </div>
        </div>

        <div className="po-features">
          <h2>Issues</h2>
          {issues.length ? (
            <ul className="po-issues">
              {issues.map((t) => {
                const value = statusValue(t);
                const status = statuses.find((x) => x.value === value);
                const done = isCompleted(t);
                const next = value === "to-do" ? "in-progress" : value === "in-progress" ? "done" : null;
                const prio = priorities.find((x) => x.value === str(t.frontmatter?.priority));
                const due = t.frontmatter?.due;
                const when = isDay(t.frontmatter?.scheduled) ? t.frontmatter?.scheduled : due;
                return (
                  <li key={t.path} className={`db-row ${done ? "done" : ""}`}>
                    <span className="issue-id">{str(t.frontmatter?.issue)}</span>
                    <button
                      className="db-status"
                      title={next ? `Move to ${statuses.find((x) => x.value === next)?.label ?? next}` : status?.label}
                      onClick={() => next && onSetStatus(t, next)}
                    >
                      <StatusIcon value={value} done={done} color={status?.color} />
                    </button>
                    <button className="db-row-main" onClick={() => onOpenTask(t)}>
                      <PriorityIcon weight={prio?.weight ?? 0} />
                      <span className={`db-title ${done ? "done" : ""}`}>{str(t.frontmatter?.title) || t.name}</span>
                      <span className="row-end">
                        <span className="db-date">{isDay(when) ? relativeDay(when as string) : ""}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="db-empty">No issues yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** Every task of a project, also the tasks of its features: open ones first, by status, priority and date. */
function projectIssues(tasks: Task[], projectName: string, statuses: Option[], priorities: Option[], isCompleted: (t: Task) => boolean) {
  const statusRank = (t: Task) => {
    const i = statuses.findIndex((x) => x.value === statusValue(t));
    return i < 0 ? statuses.length : i;
  };
  const weight = (t: Task) => priorities.find((x) => x.value === str(t.frontmatter?.priority))?.weight ?? 0;
  const day = (t: Task) => (isDay(t.frontmatter?.due) ? (t.frontmatter?.due as string) : "9999");
  return tasks
    .filter((t) => isWorkNote(t) && !isFeature(t) && !isProjectNote(t) && owningProject(t.name, tasks)?.note.name === projectName)
    .sort(
      (a, b) =>
        Number(isCompleted(a)) - Number(isCompleted(b)) ||
        statusRank(b) - statusRank(a) ||
        weight(b) - weight(a) ||
        day(a).localeCompare(day(b)),
    );
}

/** Overview for one feature: its details, task progress, and the note body. */
export function FeatureOverview({
  tasks,
  featureName,
  projectName,
  statuses,
  priorities,
  onIssues,
  onSetStatus,
  onOpenNote,
  onOpenUrl,
  loadImage,
}: {
  tasks: Task[];
  featureName: string;
  projectName: string | null;
  statuses: Option[];
  priorities: Option[];
  onIssues: () => void;
  onSetStatus: (note: Task, value: string) => void;
  onOpenNote: (target: string) => void;
  onOpenUrl: (url: string) => void;
  /** An embedded image of the note at `from`, as a URL an <img> can show. */
  loadImage: (from: string, target: string) => Promise<string>;
}) {
  const note = tasks.find((t) => t.name === featureName && isFeature(t));
  const isCompleted = (t: Task) => statuses.find((s) => s.value === statusValue(t))?.isCompleted ?? statusValue(t) === "done";
  const area = note ? areaOf(note) : "";
  const projectRow = area && projectName ? projectRows(tasks, area, isCompleted).find((r) => r.note.name === projectName) : undefined;
  const row = projectRow ? featureRows(tasks, projectRow, isCompleted).find((r) => r.note.name === featureName) : undefined;
  const direct = tasks.filter((t) => isWorkNote(t) && projectsOf(t).includes(featureName));
  const total = row?.total ?? direct.length;
  const done = row?.done ?? direct.filter(isCompleted).length;
  const value = note ? statusValue(note) : "";
  const status = statuses.find((s) => s.value === value);
  const priority = priorities.find((p) => p.value === str(note?.frontmatter?.priority));
  const { name } = splitProject(featureName);
  const notes = note?.body.trim() ?? "";
  const summary = notes ? summaryOf(notes) : "";
  const color = projectColor(featureName);

  return (
    <section className="project-overview">
      <ProjectTabs tab="overview" onChange={(tab) => tab === "issues" && onIssues()} />
      <div className="po-body">
        <header className="po-title">
          <span className="pj-tile" style={{ background: `color-mix(in srgb, ${color} 12%, transparent)` }}>
            <span className="db-dot" style={{ background: color, width: 8, height: 8 }} />
          </span>
          <div>
            <h1>{name}</h1>
            <p className={summary ? "" : "muted"}>{summary || "No summary yet."}</p>
          </div>
        </header>

        <div className="po-grid">
          <div className="po-card">
            <p className="po-label">Properties</p>
            <div className="po-props">
              {note ? (
                <select
                  className="pj-status pj-status-select"
                  aria-label="Status"
                  value={value === NO_STATUS ? "" : value}
                  onChange={(e) => onSetStatus(note, e.target.value)}
                >
                  {(value === NO_STATUS || !statuses.some((s) => s.value === value)) && (
                    <option value={value === NO_STATUS ? "" : value}>{status?.label ?? "No status"}</option>
                  )}
                  {statuses.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="muted">No feature note</span>
              )}
              <span className="po-priority" title={priority ? `${priority.label} priority` : "No priority"}>
                <PriorityIcon weight={priority?.weight ?? 0} />
                <span>{priority?.label ?? "No priority"}</span>
              </span>
              {projectName && <span className="po-priority">{splitProject(projectName).name}</span>}
            </div>
          </div>
          <div className="po-card">
            <p className="po-label">Progress</p>
            <div className="po-stats">
              <span>
                <i className="po-sq" /> Scope <strong>{total}</strong>
              </span>
              <span>
                <i className="po-sq done" /> Completed <strong>{done}</strong>
              </span>
            </div>
          </div>
        </div>

        <div className="po-features">
          <h2>Notes</h2>
          {notes ? <MarkdownView
              text={notes}
              onOpenNote={onOpenNote}
              onOpenUrl={onOpenUrl}
              loadImage={note ? (target) => loadImage(note.path, target) : undefined}
            /> : <p className="db-empty">No notes yet.</p>}
        </div>
      </div>
    </section>
  );
}
