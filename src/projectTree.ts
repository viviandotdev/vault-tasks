/** Project and feature rows for the Projects view and the area dashboards (vault-tasks rules). */
import {
  ACTIVE_STATUSES,
  areaOf,
  isDay,
  isFeature,
  isOpenTask,
  isProjectNote,
  isWorkNote,
  projectsOf,
  statusValue,
  type Task,
} from "./model";

export type ProjectRow = {
  note: Task;
  area: string;
  /** The project this one rolls up into: the parent project of a sub-project or of a feature. */
  parent?: string;
  /** "feature" for a feature row in a project's dropdown. */
  kind?: "project" | "feature";
  depth: number;
  total: number;
  done: number;
  open: number;
  nextDue?: string;
};

/**
 * Project rows for one area, in tree order: each top-level project, then its sub-projects.
 * A project's tasks are the area's tasks that link to it, to one of its sub-projects, or to one of
 * their features. Project and feature notes are not counted as tasks (same rules as vault-tasks).
 */
export function projectRows(tasks: Task[], area: string, isCompleted: (t: Task) => boolean): ProjectRow[] {
  const inArea = tasks.filter((t) => areaOf(t) === area);
  const projects = inArea.filter(isProjectNote);
  const names = new Set(projects.map((p) => p.name));
  const features = inArea.filter(isFeature);
  const work = inArea.filter(isWorkNote);
  const parentOf = (p: Task) => projectsOf(p).find((n) => names.has(n) && n !== p.name);

  const family = (p: Task) => {
    const linked = new Set([p.name, ...projects.filter((c) => parentOf(c) === p.name).map((c) => c.name)]);
    // Features of the project (and features of those features).
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of features)
        if (!linked.has(f.name) && projectsOf(f).some((n) => linked.has(n))) {
          linked.add(f.name);
          grew = true;
        }
    }
    return linked;
  };

  const row = (note: Task, depth: number, parent?: string): ProjectRow => {
    const linked = family(note);
    const own = work.filter((t) => projectsOf(t).some((n) => linked.has(n)));
    const open = own.filter(isOpenTask); // to-do and in-progress only
    const nextDue = open
      .map((t) => t.frontmatter?.due)
      .filter(isDay)
      .map((d) => d.slice(0, 10))
      .sort()[0];
    return { note, area, parent, depth, total: own.length, done: own.filter(isCompleted).length, open: open.length, nextDue };
  };

  const byName = (a: Task, b: Task) => a.name.localeCompare(b.name);
  return projects
    .filter((p) => !parentOf(p))
    .sort(byName)
    .flatMap((p) => [row(p, 0), ...projects.filter((c) => parentOf(c) === p.name).sort(byName).map((c) => row(c, 1, p.name))]);
}

/**
 * The features of one project (or feature), for its dropdown: features that link to it, each with
 * the numbers of its own tasks and of its sub-features' tasks. Nested features follow their parent.
 */
export function featureRows(
  tasks: Task[],
  parent: ProjectRow,
  isCompleted: (t: Task) => boolean,
): ProjectRow[] {
  const inArea = tasks.filter((t) => areaOf(t) === parent.area);
  const features = inArea.filter(isFeature);
  const work = inArea.filter(isWorkNote);
  const top = parent.kind === "feature" ? parent.parent : parent.note.name;

  const descendants = (name: string) => {
    const linked = new Set([name]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of features)
        if (!linked.has(f.name) && projectsOf(f).some((n) => linked.has(n))) {
          linked.add(f.name);
          grew = true;
        }
    }
    return linked;
  };

  return features
    .filter((f) => f.name !== parent.note.name && projectsOf(f).includes(parent.note.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((note) => {
      const linked = descendants(note.name);
      const own = work.filter((t) => projectsOf(t).some((n) => linked.has(n)));
      const open = own.filter(isOpenTask); // to-do and in-progress only
      const nextDue = open.map((t) => t.frontmatter?.due).filter(isDay).map((d) => d.slice(0, 10)).sort()[0];
      return {
        note,
        area: parent.area,
        parent: top,
        kind: "feature" as const,
        depth: parent.depth + 1,
        total: own.length,
        done: own.filter(isCompleted).length,
        open: open.length,
        nextDue,
      };
    });
}

export type TreeItem = { row: ProjectRow; childCount: number; open: boolean };
/**
 * "active": not completed and has open tasks (the area dashboard card).
 * "status-active" / "backlog": the note's own status, matching the issues list.
 */
export type ProjectFilter = "all" | "open" | "completed" | "active" | "status-active" | "backlog";

/**
 * The visible table rows in screen order: each project, then (unless collapsed) its features.
 * A row shows when it matches the filter, or when one of its features does, so the tree keeps
 * its context. Dropdowns are open unless their path is in `collapsed`.
 */
export function projectTree(
  rows: ProjectRow[],
  tasks: Task[],
  isCompleted: (t: Task) => boolean,
  collapsed: Set<string>,
  filter: ProjectFilter = "all",
): TreeItem[] {
  const matches = (r: ProjectRow) => {
    if (filter === "all") return true;
    const status = statusValue(r.note);
    if (filter === "status-active") return ACTIVE_STATUSES.has(status);
    if (filter === "backlog") return status === "backlog";
    if (filter === "completed") return isCompleted(r.note);
    return !isCompleted(r.note) && (filter === "open" || r.open > 0);
  };
  type Node = { row: ProjectRow; kids: Node[] };
  const build = (r: ProjectRow): Node | null => {
    const kids = featureRows(tasks, r, isCompleted)
      .map(build)
      .filter((n): n is Node => n !== null);
    return matches(r) || kids.length ? { row: r, kids } : null;
  };
  const flat = (n: Node): TreeItem[] => {
    const open = !collapsed.has(n.row.note.path);
    return [{ row: n.row, childCount: n.kids.length, open }, ...(open ? n.kids.flatMap(flat) : [])];
  };
  return rows
    .map(build)
    .filter((n): n is Node => n !== null)
    .flatMap(flat);
}

