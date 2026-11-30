/** Task note types and helpers shared by the task view and the dashboard. */

export type Frontmatter = Record<string, unknown> | null;
export type Task = {
  path: string;
  rel: string;
  folder: string;
  name: string;
  frontmatter: Frontmatter;
  head: string;
  body: string;
  mtime: number;
};
export type Option = { value: string; label: string; color: string; isCompleted?: boolean; weight?: number };
export type Vault = {
  folders: string[];
  tasks: Task[];
  settings: { customStatuses?: Option[]; customPriorities?: Option[] } | null;
};

export const NO_STATUS = "(no status)";
/** A project is "ongoing" when it has tasks with one of these statuses. */
export const ACTIVE_STATUSES = new Set(["to-do", "in-progress"]);

export function str(v: unknown): string {
  return v == null ? "" : String(v);
}

export function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  return v ? [str(v)] : [];
}

/** "[[Folder/Note|Alias]]" → "Alias", "[[[MED]-Media Player]]" → "[MED]-Media Player". */
export function wikiText(s: string) {
  const m = s.match(/^\[\[(.*)\]\]$/);
  if (!m) return s;
  const inner = m[1];
  const alias = inner.split("|")[1];
  return alias ?? inner.split("/").pop()!;
}

/** Project names of a task, without wiki-link brackets or folder paths. */
export function projectsOf(t: Task): string[] {
  return [...new Set(list(t.frontmatter?.projects).map(wikiText))];
}

export function isFeature(t: Task) {
  return list(t.frontmatter?.tags).some((tag) => tag.replace(/^#/, "") === "feature");
}

/** The nearest ancestor tagged feature, following each note's first project link. */
export function featureParent(task: Task, tasks: Task[]): string | undefined {
  const byName = new Map(tasks.map((t) => [t.name, t]));
  const seen = new Set<string>();
  let name = projectsOf(task)[0];
  const fallback = name ?? null;
  while (name && !seen.has(name)) {
    seen.add(name);
    const note = byName.get(name);
    if (!note || isFeature(note)) return name;
    name = projectsOf(note)[0];
  }
  return fallback ?? undefined;
}

/** "[SCB]- Dub App Screens" → { code: "SCB", name: "Dub App Screens" }. */
export function splitProject(p: string) {
  const m = p.match(/^\[([^\]]+)\]\s*-?\s*(.*)$/);
  return m ? { code: m[1], name: m[2] || p } : { code: "", name: p };
}

export function folderLabel(folder: string) {
  const parts = folder.split("/");
  return parts.length > 1 ? parts[parts.length - 2] : parts[0];
}


/** The first status value. Some notes write the status as a one-item list. */
export function statusValue(t: Task): string {
  return list(t.frontmatter?.status)[0] || NO_STATUS;
}

/** Projects and features group tasks; every other note is work someone does. */
export function isWorkNote(t: Task) {
  return !list(t.frontmatter?.tags).some((tag) => ["feature", "project"].includes(tag.replace(/^#/, "")));
}

/** Status cycle of the dashboard's status circle, as in vault-tasks. */
const STATUS_CYCLE = ["backlog", "to-do", "in-progress", "done"];
export function nextStatus(current: string) {
  const at = STATUS_CYCLE.indexOf(current);
  return STATUS_CYCLE[(at === -1 ? 0 : at + 1) % STATUS_CYCLE.length];
}

/** "2026-11-25" or "2026-11-25T01:40:33-05:00" → local midnight of that day. */
function parseDay(value: string) {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function daysFromToday(value: string) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((parseDay(value).getTime() - today.getTime()) / 86_400_000);
}

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);
}

/** Today, Tomorrow, Yesterday, a weekday for the next week, or "Nov 16". */
export function relativeDay(value: string) {
  const diff = daysFromToday(value);
  const date = parseDay(value);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff < 7) return date.toLocaleDateString(undefined, { weekday: "short" });
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

const PALETTE = ["--blue", "--violet", "--teal", "--rose", "--orange", "--green", "--amber", "--red"];

/** A stable color for a project name. */
export function projectColor(project: string) {
  let hash = 0;
  for (const ch of project) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 2_147_483_647;
  return `var(${PALETTE[Math.abs(hash) % PALETTE.length]})`;
}

/** "👩‍💻Develop/01 TaskNotes" → "Develop": the folder label without leading emoji. */
export function areaName(folder: string) {
  return folderLabel(folder).replace(/^[^\p{L}\p{N}]+/u, "").trim() || folderLabel(folder);
}

export function hasTag(t: Task, tag: string) {
  return list(t.frontmatter?.tags).some((x) => x.replace(/^#/, "") === tag);
}

/** Project notes are tagged "project" and live in "<area>/40 Projects". */
export function isProjectNote(t: Task) {
  return hasTag(t, "project");
}

/** The project a note belongs to, and that project's id prefix. Features use the project's id. */
export function owningProject(start: string, tasks: Task[]): { code: string; note: Task } | undefined {
  const byName = new Map(tasks.map((t) => [t.name, t]));
  const seen = new Set<string>();
  let name: string | undefined = start;
  while (name && !seen.has(name)) {
    seen.add(name);
    const note = byName.get(name);
    if (!note) return;
    if (isProjectNote(note)) {
      const code = str(note.frontmatter?.["project-id"]) || splitProject(note.name).code;
      return code ? { code, note } : undefined;
    }
    name = projectsOf(note)[0];
  }
}

/** The area a note belongs to: the first folder of its path, e.g. "👩‍💻Develop". */
export function areaOf(t: Task) {
  return t.rel.split("/")[0];
}

/** Active means status To do or In progress. Backlog, hold and done are not active. */
export function isOpenTask(t: Task) {
  return ACTIVE_STATUSES.has(statusValue(t));
}

/** Sidebar order of the areas: Develop, Writing, Life, then any other area by name. */
const AREA_RANK = [/dev|code/i, /writ/i, /life/i];
export function sortAreaFolders(folders: string[]) {
  const rank = (f: string) => {
    const i = AREA_RANK.findIndex((re) => re.test(areaName(f)));
    return i === -1 ? AREA_RANK.length : i;
  };
  return [...folders].sort((a, b) => rank(a) - rank(b) || areaName(a).localeCompare(areaName(b)));
}
