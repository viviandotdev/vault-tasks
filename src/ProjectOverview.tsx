import { PriorityIcon } from "./Dashboard";
import { ProjectTable } from "./Projects";
import {
  areaOf,
  isFeature,
  isProjectNote,
  isWorkNote,
  NO_STATUS,
  projectColor,
  projectsOf,
  splitProject,
  statusValue,
  str,
  type Option,
  type Task,
} from "./model";
import { featureRows, projectRows, type ProjectRow } from "./projectTree";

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
  onIssues,
  onOpenFeature,
  onSetStatus,
}: {
  tasks: Task[];
  projectName: string;
  statuses: Option[];
  priorities: Option[];
  onIssues: () => void;
  onOpenFeature: (row: ProjectRow) => void;
  onSetStatus: (note: Task, value: string) => void;
}) {
  const note = tasks.find((t) => t.name === projectName && isProjectNote(t));
  const isCompleted = (t: Task) => statuses.find((s) => s.value === statusValue(t))?.isCompleted ?? statusValue(t) === "done";
  const area = note ? areaOf(note) : "";
  const row = area ? projectRows(tasks, area, isCompleted).find((r) => r.note.name === projectName) : undefined;
  const features = row ? featureRows(tasks, row, isCompleted).map((r) => ({ ...r, depth: 0 })) : [];
  const total = row?.total ?? 0;
  const done = row?.done ?? 0;
  const value = note ? statusValue(note) : "";
  const status = statuses.find((s) => s.value === value);
  const priority = priorities.find((p) => p.value === str(note?.frontmatter?.priority));
  const { name } = splitProject(projectName);
  const summary = note ? summaryOf(note.body) : "";
  const color = projectColor(projectName);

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
                <span className="muted">No project note</span>
              )}
              <span className="po-priority" title={priority ? `${priority.label} priority` : "No priority"}>
                <PriorityIcon weight={priority?.weight ?? 0} />
                <span>{priority?.label ?? "No priority"}</span>
              </span>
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
          <h2>Features</h2>
          {features.length ? (
            <div className="pj-table">
              <ProjectTable
                items={features.map((row) => ({ row, childCount: 0, open: false }))}
                statuses={statuses}
                priorities={priorities}
                onOpen={onOpenFeature}
                onSetStatus={onSetStatus}
              />
            </div>
          ) : (
            <p className="db-empty">No features yet.</p>
          )}
        </div>
      </div>
    </section>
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
}: {
  tasks: Task[];
  featureName: string;
  projectName: string | null;
  statuses: Option[];
  priorities: Option[];
  onIssues: () => void;
  onSetStatus: (note: Task, value: string) => void;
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
          {notes ? <div className="po-notes">{notes}</div> : <p className="db-empty">No notes yet.</p>}
        </div>
      </div>
    </section>
  );
}
