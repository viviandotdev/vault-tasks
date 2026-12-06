import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import CommandMenu, { type Command, type Palette } from "./CommandMenu";
import { NewFeatureDialog, NewTaskDialog, ParentDialog, ShortcutsDialog } from "./Dialogs";
import { LIST_STEPS, installTextUndo, isListShortcut } from "./shortcuts";
import LiveEditor from "./LiveEditor";
import { hasProperty, localDate, localIsoNow, setProperty } from "./frontmatter";
import Dashboard, { PriorityIcon, StatusIcon } from "./Dashboard";
import AreaHome from "./AreaHome";
import Projects from "./Projects";
import ProjectOverview, { FeatureOverview, ProjectTabs } from "./ProjectOverview";
import type { ProjectRow } from "./projectTree";
import {
  ACTIVE_STATUSES,
  NO_STATUS,
  areaName,
  folderLabel,
  isDay,
  featureParent,
  isFeature,
  relativeDay,
  list,
  projectColor,
  projectsOf,
  splitProject,
  statusValue,
  str,
  wikiText,
  type Option,
  type Task,
  type Vault,
  nextStatus,
  isProjectNote,
  owningProject,
  isOpenTask,
  sortAreaFolders,
} from "./model";
import "./App.css";

const LAST_VAULT_KEY = "md-reader:lastVault";

function App() {
  const [vaultPath, setVaultPath] = useState<string | null>(() =>
    localStorage.getItem(LAST_VAULT_KEY),
  );
  const [vault, setVault] = useState<Vault | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** Sidebar highlight for Active. Key 2 and clicking that row turn it on. */
  const [openItemsOn, setOpenItemsOn] = useState(false);
  /** The tasks page is the list. Enter opens one task; Escape returns to the list. */
  const [inside, setInside] = useState(false);
  const [hoverPath, setHoverPath] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [project, setProject] = useState<string | null>(null);
  const [feature, setFeature] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Issues list: active is To do and In progress. */
  const [issueFilter, setIssueFilter] = useState<"active" | "backlog" | "all">("active");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  /** Until this time, a filter change keeps the selected task (it was opened on purpose). */
  const keepSelectionUntil = useRef(0);
  const [view, setView] = useState<"dashboard" | "area" | "tasks" | "projects">("dashboard");
  // ⌘S hides or shows the sidebar. Remembered between launches.
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try {
      return localStorage.getItem("sidebarHidden") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("sidebarHidden", sidebarHidden ? "1" : "0");
    } catch {
      /* storage is optional */
    }
  }, [sidebarHidden]);
  /** A selected project opens its overview. Issues shows that project's tasks. */
  const [projectTab, setProjectTab] = useState<"overview" | "issues">("overview");
  const [projectActive, setProjectActive] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "help" | "new" | "feature" | "parent" | "command">(null);
  /** ⌘P searches tasks, ⌘⇧P searches actions. */
  const [palette, setPalette] = useState<Palette>("all");
  const searchRef = useRef<HTMLInputElement>(null);
  /** Set by ⌘K. The next key finishes the chord: E tasks, G projects. */
  const chord = useRef<null | "k">(null);
  const [loadCount, setLoadCount] = useState(0);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "error">("");
  const [saveError, setSaveError] = useState<string | null>(null);

  // Saves run one after another. `docs` holds the newest saved head, body and mtime of each
  // file, so a body save and a property save never overwrite each other's changes.
  const vaultRef = useRef(vault);
  vaultRef.current = vault;
  type Doc = { head: string; body: string; mtime: number };
  const docs = useRef(new Map<string, Doc>());
  const pending = useRef<{ path: string; text: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const chain = useRef(Promise.resolve());

  useEffect(() => installTextUndo(), []);

  /** Queue a save of `path`. `edit` gets the newest document and returns the new one. */
  const saveDoc = useCallback(
    (path: string, edit: (doc: Doc) => Doc, fmPatch?: (fm: Record<string, unknown>) => Record<string, unknown>) => {
      chain.current = chain.current.then(async () => {
        const task = vaultRef.current?.tasks.find((t) => t.path === path);
        if (!task) return;
        const cur = docs.current.get(path) ?? { head: task.head, body: task.body, mtime: task.mtime };
        const next = edit(cur);
        setSaveState("saving");
        try {
          const mtime = await invoke<number>("save_task", {
            path,
            content: next.head + next.body,
            expectedMtime: cur.mtime,
          });
          docs.current.set(path, { ...next, mtime });
          setVault(
            (v) =>
              v && {
                ...v,
                tasks: v.tasks.map((t) =>
                  t.path === path
                    ? {
                        ...t,
                        head: next.head,
                        body: next.body,
                        mtime,
                        frontmatter: fmPatch ? fmPatch({ ...(t.frontmatter ?? {}) }) : t.frontmatter,
                      }
                    : t,
                ),
              },
          );
          setSaveState("saved");
          setSaveError(null);
        } catch (e) {
          setSaveState("error");
          setSaveError(String(e));
        }
      });
      return chain.current;
    },
    [],
  );

  const flushSave = useCallback(() => {
    window.clearTimeout(timer.current);
    const job = pending.current;
    pending.current = null;
    if (!job) return chain.current;
    return saveDoc(job.path, (d) => ({ ...d, body: job.text }));
  }, [saveDoc]);

  /**
   * Set one frontmatter property, plus dateModified. Completing a task sets due to today
   * (the vault keeps the completion date in due) and removes any completedDate.
   * "" writes an empty value, a list writes a YAML list, and null removes the key.
   */
  function setTaskProperty(task: Task, key: string, value: string | string[] | null) {
    flushSave();
    const completed =
      key === "status" &&
      typeof value === "string" &&
      (statuses.find((s) => s.value === value)?.isCompleted ?? value === "done");
    const now = localIsoNow();
    return saveDoc(
      task.path,
      (d) => {
        let head = setProperty(d.head, key, value);
        if (hasProperty(head, "dateModified")) head = setProperty(head, "dateModified", now);
        if (completed) head = setProperty(head, "due", localDate());
        if (key === "status" && hasProperty(head, "completedDate")) head = setProperty(head, "completedDate", null);
        return { ...d, head };
      },
      (fm) => {
        if (value === null) delete fm[key];
        else fm[key] = value === "" ? null : value;
        if ("dateModified" in fm) fm.dateModified = now;
        if (completed) fm.due = localDate();
        if (key === "status") delete fm.completedDate;
        return fm;
      },
    );
  }

  /** The title is the filename. Renaming the note also updates wikilinks in the vault. */
  async function renameTaskTitle(task: Task, title: string) {
    const next = title.trim().replace(/\.md$/i, "");
    const live = str(task.frontmatter?.title) || task.name;
    if (!next || next === live || !vaultPath) return;
    await flushSave();
    const mtime = docs.current.get(task.path)?.mtime ?? task.mtime;
    setSaveState("saving");
    setSaveError(null);
    try {
      const renamed = await invoke<{
        path: string;
        rel: string;
        name: string;
        mtime: number;
        touched: { path: string; mtime: number }[];
      }>("rename_task", { path: task.path, name: next, expectedMtime: mtime, vault: vaultPath });
      const oldName = task.name;
      const touched = new Map(renamed.touched.map((file) => [file.path, file.mtime]));
      const moved = docs.current.get(task.path);
      docs.current.delete(task.path);
      const rewrite = (text: string) => rewriteNoteName(text, oldName, renamed.name);
      if (moved) docs.current.set(renamed.path, { head: rewrite(moved.head), body: rewrite(moved.body), mtime: renamed.mtime });
      for (const [path, fileMtime] of touched) {
        const doc = docs.current.get(path);
        if (doc) docs.current.set(path, { head: rewrite(doc.head), body: rewrite(doc.body), mtime: fileMtime });
      }
      setVault((v) =>
        v && {
          ...v,
          tasks: v.tasks.map((t) => {
            const isThis = t.path === task.path;
            let frontmatter = t.frontmatter;
            if (frontmatter) {
              const projects = frontmatter.projects;
              frontmatter = {
                ...frontmatter,
                ...(projects !== undefined
                  ? {
                      projects: Array.isArray(projects)
                        ? projects.map((item) => (typeof item === "string" ? rewrite(item) : item))
                        : typeof projects === "string"
                          ? rewrite(projects)
                          : projects,
                    }
                  : {}),
                ...(isThis && typeof frontmatter.title === "string" ? { title: renamed.name } : {}),
              };
            }
            return {
              ...t,
              path: isThis ? renamed.path : t.path,
              rel: isThis ? renamed.rel : t.rel,
              name: isThis ? renamed.name : t.name,
              head: rewrite(t.head),
              body: rewrite(t.body),
              mtime: isThis ? renamed.mtime : (touched.get(t.path) ?? t.mtime),
              frontmatter,
            };
          }),
        },
      );
      setSelected(renamed.path);
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setSaveError(String(e));
    }
  }

  const queueSave = useCallback(
    (path: string, text: string) => {
      if (pending.current && pending.current.path !== path) flushSave();
      pending.current = { path, text };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flushSave, 700);
    },
    [flushSave],
  );

  // Save the last edit when the window closes.
  useEffect(() => {
    const onUnload = () => void flushSave();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [flushSave]);

  function toggleExpanded(name: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function selectProject(name: string) {
    setProject(name);
    setFeature(null);
    setProjectTab("overview");
    setInside(false);
    setOpenItemsOn(false);
    setExpanded((prev) => new Set(prev).add(name));
  }

  /** Open the project or feature named in a task's Projects field. */
  function openLinkedProject(name: string) {
    const tasks = vaultRef.current?.tasks ?? [];
    const note = tasks.find((t) => t.name === name);
    if (note) setFolder(note.folder);
    setView("tasks");
    setStatus(null);
    setQuery("");
    setInside(false);
    if (note && isFeature(note)) {
      const seen = new Set<string>();
      let parent: string | undefined;
      let cursor: string | undefined = projectsOf(note)[0];
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        const next = tasks.find((t) => t.name === cursor);
        if (next && isProjectNote(next)) {
          parent = next.name;
          break;
        }
        cursor = next ? projectsOf(next)[0] : undefined;
      }
      selectFeature(parent ?? name, name);
    } else {
      selectProject(name);
    }
    setInside(false);
  }

  /** Filter to the feature's tasks and open the feature note in the editor. */
  function selectFeature(projectName: string, name: string) {
    setProject(projectName);
    setFeature(name);
    setProjectTab("overview");
    setInside(false);
    setOpenItemsOn(false);
    const note = vaultRef.current?.tasks.find((t) => t.name === name && isFeature(t));
    if (note) selectTask(note.path);
  }

  /** obsidian://open?vault=<vault folder name>&file=<path in the vault, without .md> */
  function openInObsidian(task: Task) {
    if (!vaultPath) return;
    const vaultName = vaultPath.split("/").pop() ?? "";
    const file = task.rel.replace(/\.md$/i, "");
    void openUrl(`obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}`);
  }

  /** Ask, then move the note to the Trash and select its neighbor in the list. */
  async function deleteTask(task: Task) {
    const ok = await ask(`Delete “${str(task.frontmatter?.title) || task.name}”? The file moves to the Trash.`, {
      title: "Delete task",
      kind: "warning",
    });
    if (!ok) return;
    await flushSave();
    try {
      await invoke("trash_task", { path: task.path });
      const i = visible.findIndex((t) => t.path === task.path);
      const neighbor = visible[i + 1] ?? visible[i - 1];
      setVault((v) => v && { ...v, tasks: v.tasks.filter((t) => t.path !== task.path) });
      setSelected(neighbor?.path ?? null);
    } catch (e) {
      setError(String(e));
    }
  }

  /** The folder and parent a new task starts from: the current filters, else the selected task's folder. */
  const newTaskFolder = folder ?? vault?.tasks.find((t) => t.path === selected)?.folder ?? null;
  const newTaskParent = feature ?? project;
  /** Spaces a new task can be filed in (Develop, Writing, Life), in sidebar order. */
  const newTaskSpaces = useMemo(() => {
    const folders = sortAreaFolders(vault?.folders.filter((f) => vault.tasks.some((t) => t.folder === f)) ?? []);
    const seen = new Set<string>();
    const spaces: { name: string; folder: string }[] = [];
    for (const taskFolder of folders) {
      const name = areaName(taskFolder);
      if (seen.has(name)) continue;
      seen.add(name);
      spaces.push({ name, folder: taskFolder });
    }
    return spaces;
  }, [vault]);

  /**
   * Everything a new task can be filed under: project notes and features, any status.
   * In-progress notes stay first; a search still matches the rest.
   */
  const newTaskProjects = useMemo(() => {
    const statuses = vault?.settings?.customStatuses ?? [];
    const recentOf = (t: Task) => {
      const parsed = Date.parse(str(t.frontmatter?.dateModified));
      if (Number.isFinite(parsed)) return parsed;
      return t.mtime < 1e12 ? t.mtime * 1000 : t.mtime;
    };
    return (vault?.tasks ?? [])
      .filter((t) => isProjectNote(t) || isFeature(t))
      .map((t) => {
        const value = statusValue(t);
        const info = statuses.find((s) => s.value === value);
        return {
          name: t.name,
          status: value,
          statusLabel: info?.label ?? (value === NO_STATUS ? "No status" : value),
          color: info?.color ?? "#888",
          area: areaName(t.folder),
          recent: recentOf(t),
        };
      })
      .sort((a, b) => (a.status === "in-progress" ? 0 : 1) - (b.status === "in-progress" ? 0 : 1) || b.recent - a.recent || a.name.localeCompare(b.name));
  }, [vault]);

  async function createTask(title: string, taskFolder: string, parentName: string | null) {
    if (!vaultPath) return;
    const fileName = title.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();
    const path = `${vaultPath}/${taskFolder}/${fileName}.md`;
    const settings = (vault?.settings ?? {}) as { defaultTaskStatus?: string; defaultTaskPriority?: string };
    const now = localIsoNow();
    let head = "---\n---\n";
    let parentSave: { path: string; content: string; expectedMtime: number } | null = null;
    head = setProperty(head, "status", "to-do");
    head = setProperty(head, "scheduled", localDate());
    head = setProperty(head, "priority", settings.defaultTaskPriority || "normal");
    head = setProperty(head, "dateCreated", now);
    head = setProperty(head, "dateModified", now);
    head = setProperty(head, "tags", ["task"]);
    if (parentName) {
      head = setProperty(head, "projects", [`[[${parentName}]]`]);
      const owned = owningProject(parentName, vault?.tasks ?? []);
      if (owned) {
        const { code } = owned;
        let max = 0;
        for (const t of vault?.tasks ?? []) {
          const issue = str(t.frontmatter?.issue).match(new RegExp(`^${code}-(\\d+)$`));
          if (issue) max = Math.max(max, Number(issue[1]));
          if (!isProjectNote(t)) continue;
          const own = str(t.frontmatter?.["project-id"]) || splitProject(t.name).code;
          if (own === code) max = Math.max(max, Number(str(t.frontmatter?.taskCount)) || 0);
        }
        const next = max + 1;
        head = setProperty(head, "issue", `${code}-${next}`);
        parentSave = {
          path: owned.note.path,
          content: setProperty(owned.note.head, "taskCount", String(next)) + owned.note.body,
          expectedMtime: owned.note.mtime,
        };
      }
    }
    try {
      if (parentSave) await invoke("save_task", parentSave);
      await invoke("create_task", { path, content: head });
      setDialog(null);
      await load(vaultPath);
      keepSelectionUntil.current = Date.now() + 500;
      setView("tasks");
      setOpenItemsOn(false);
      setFolder(taskFolder);
      setFeature(null);
      setProject(parentName);
      if (parentName) setExpanded((prev) => new Set(prev).add(parentName));
      setStatus(null);
      setQuery("");
      setInside(true);
      setSelected(path);
    } catch (e) {
      setError(String(e));
      setDialog(null);
    }
  }

  /** A feature note in the current space, named with the project's prefix, tagged feature. */
  async function createFeature(title: string, projectName: string) {
    if (!vaultPath) return;
    const taskFolder = newTaskFolder ?? newTaskSpaces[0]?.folder;
    if (!taskFolder) return;
    const tasks = vault?.tasks ?? [];
    const owned = owningProject(projectName, tasks);
    const code = owned?.code || splitProject(projectName).code;
    const clean = title.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();
    if (!clean) return;
    const prefixed = code && !clean.startsWith(`[${code}]`) ? `[${code}]-${clean}` : clean;
    const path = `${vaultPath}/${taskFolder}/${prefixed}.md`;
    const settings = (vault?.settings ?? {}) as { defaultTaskPriority?: string };
    const now = localIsoNow();
    let head = "---\n---\n";
    let parentSave: { path: string; content: string; expectedMtime: number } | null = null;
    head = setProperty(head, "status", "to-do");
    head = setProperty(head, "scheduled", localDate());
    head = setProperty(head, "priority", settings.defaultTaskPriority || "normal");
    head = setProperty(head, "dateCreated", now);
    head = setProperty(head, "dateModified", now);
    head = setProperty(head, "tags", ["task", "feature"]);
    if (code) head = setProperty(head, "project-id", code);
    head = setProperty(head, "projects", [`[[${projectName}]]`]);
    if (owned) {
      let max = 0;
      for (const t of tasks) {
        const issue = str(t.frontmatter?.issue).match(new RegExp(`^${code}-(\\d+)$`));
        if (issue) max = Math.max(max, Number(issue[1]));
        if (!isProjectNote(t)) continue;
        const own = str(t.frontmatter?.["project-id"]) || splitProject(t.name).code;
        if (own === code) max = Math.max(max, Number(str(t.frontmatter?.taskCount)) || 0);
      }
      const next = max + 1;
      head = setProperty(head, "issue", `${code}-${next}`);
      parentSave = {
        path: owned.note.path,
        content: setProperty(owned.note.head, "taskCount", String(next)) + owned.note.body,
        expectedMtime: owned.note.mtime,
      };
    }
    try {
      if (parentSave) await invoke("save_task", parentSave);
      await invoke("create_task", { path, content: head });
      setDialog(null);
      await load(vaultPath);
      keepSelectionUntil.current = Date.now() + 500;
      setView("tasks");
      setOpenItemsOn(false);
      setFolder(taskFolder);
      setProject(projectName);
      setFeature(prefixed);
      setProjectTab("overview");
      setExpanded((prev) => new Set(prev).add(projectName));
      setStatus(null);
      setQuery("");
      setInside(false);
      setSelected(path);
    } catch (e) {
      setError(String(e));
      setDialog(null);
    }
  }

  /** Projects and features a task can have as its parent. */
  const parentOptions = useMemo(() => {
    const names = new Set<string>();
    for (const t of vault?.tasks ?? []) {
      if (isFeature(t)) names.add(t.name);
      for (const p of projectsOf(t)) names.add(p);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [vault]);

  /** Open the task view filtered to one project, or to one feature (with its project selected). */
  function openProject(row: ProjectRow) {
    const projectName = row.kind === "feature" ? (row.parent ?? row.note.name) : row.note.name;
    setView("tasks");
    setFolder(vault?.folders.find((f) => f.startsWith(row.area + "/")) ?? folder);
    setProject(projectName);
    setFeature(row.kind === "feature" ? row.note.name : null);
    setProjectTab("overview");
    setInside(false);
    setStatus(null);
    setOpenItemsOn(false);
    setExpanded((prev) => new Set(prev).add(projectName));
  }

  /** Open a task from the dashboard: show its folder in the task view, with no other filters. */
  function openFromDashboard(task: Task) {
    keepSelectionUntil.current = Date.now() + 500;
    setView("tasks");
    setFolder(task.folder);
    setProject(null);
    setFeature(null);
    setStatus(null);
    setOpenItemsOn(false);
    setQuery("");
    setInside(true);
    selectTask(task.path);
  }

  function selectTask(path: string) {
    flushSave();
    setSaveState("");
    setSaveError(null);
    setSelected(path);
  }

  const load = useCallback(async (path: string) => {
    await flushSave();
    setLoading(true);
    setError(null);
    setSaveState("");
    setSaveError(null);
    try {
      setVault(await invoke<Vault>("load_vault", { vault: path }));
      docs.current.clear();
      setLoadCount((n) => n + 1);
    } catch (e) {
      setError(String(e));
      setVault(null);
    } finally {
      setLoading(false);
    }
  }, [flushSave]);

  useEffect(() => {
    if (vaultPath) load(vaultPath);
  }, [vaultPath, load]);

  async function pickVault() {
    const picked = await open({ directory: true, multiple: false, title: "Select your Obsidian vault" });
    if (typeof picked === "string") {
      localStorage.setItem(LAST_VAULT_KEY, picked);
      setVaultPath(picked);
      setFolder(null);
      setProject(null);
      setFeature(null);
      setStatus(null);
      setSelected(null);
    }
  }

  const statuses = vault?.settings?.customStatuses ?? [];
  const priorities = vault?.settings?.customPriorities ?? [];
  const statusOf = (t: Task) => list(t.frontmatter?.status)[0] || NO_STATUS; // "status: [in-progress]" is a list in some notes
  const isDone = (t: Task) =>
    statuses.find((s) => s.value === statusOf(t))?.isCompleted ?? statusOf(t) === "done";
  const statusInfo = (v: string) => statuses.find((s) => s.value === v);
  const priorityInfo = (v: string) => priorities.find((p) => p.value === v);

  const inFolder = useMemo(
    () => (vault?.tasks ?? []).filter((t) => !folder || t.folder === folder),
    [vault, folder],
  );

  /** Feature notes (tag "feature") in the folder, by name. They group tasks under a project. */
  const features = useMemo(
    () => new Map(inFolder.filter(isFeature).map((t) => [t.name, t])),
    [inFolder],
  );

  /**
   * Choices for the feature filter: the features of the selected project (with their sub-features),
   * or every feature in the folder. The count is the open tasks in each feature.
   */
  const featureOptions = useMemo(() => {
    const all = [...features.values()];
    let names = new Set(all.map((f) => f.name));
    if (project) {
      names = new Set([project]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const f of all)
          if (!names.has(f.name) && projectsOf(f).some((n) => names.has(n))) {
            names.add(f.name);
            grew = true;
          }
      }
      names.delete(project);
    }
    return all
      .filter((f) => names.has(f.name))
      .map((f) => f.name)
      .sort((a, b) => a.localeCompare(b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, project, inFolder, statuses]);

  /** Tasks in the folder: every note that is not a feature. */
  const folderTasks = useMemo(() => inFolder.filter((t) => !isFeature(t) && !isProjectNote(t)), [inFolder]);

  /**
   * Ongoing projects: a project shows when it has a to-do or in-progress feature or task.
   * Its dropdown lists its to-do and in-progress features. Counts are to-do and in-progress tasks.
   */
  const projectTree = useMemo(() => {
    const isActive = (t: Task) => ACTIVE_STATUSES.has(statusOf(t));
    const activeTasks = (name: string) =>
      folderTasks.filter((t) => isActive(t) && projectsOf(t).includes(name)).length;

    const area = folder?.split("/")[0];
    const projectNames = new Set(
      (vault?.tasks ?? [])
        .filter((t) => isProjectNote(t) && (!area || t.folder.split("/")[0] === area))
        .map((t) => t.name),
    );
    const tree = new Map<string, { direct: number; features: { name: string; count: number }[] }>();
    const node = (p: string) => {
      if (!tree.has(p)) tree.set(p, { direct: 0, features: [] });
      return tree.get(p)!;
    };
    // A feature shows when it is To do / In progress and has open tasks (or is selected).
    for (const f of features.values()) {
      const count = activeTasks(f.name);
      if ((!isActive(f) || count === 0) && f.name !== feature) continue;
      for (const p of projectsOf(f)) if (projectNames.has(p)) node(p).features.push({ name: f.name, count });
    }
    for (const t of folderTasks) {
      if (!isActive(t)) continue;
      for (const p of projectsOf(t)) if (projectNames.has(p)) node(p).direct++;
    }
    if (project && projectNames.has(project)) node(project);

    return [...tree]
      .map(([name, n]) => ({
        name,
        features: n.features.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
        count: n.direct + n.features.reduce((sum, f) => sum + f.count, 0),
      }))
      // Nothing open: hide the project (unless it is selected).
      .filter((p) => p.count > 0 || p.name === project)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, folderTasks, project, feature]);

  /** Tasks inside the selected feature, or the selected project and all its features. */
  const scoped = useMemo(() => {
    if (feature) return folderTasks.filter((t) => projectsOf(t).includes(feature));
    if (!project) return folderTasks;
    const names = new Set([project]);
    for (const f of features.values()) if (projectsOf(f).includes(project)) names.add(f.name);
    return folderTasks.filter((t) => projectsOf(t).some((p) => names.has(p)));
  }, [folderTasks, features, project, feature]);

  /** Sidebar status order: In progress, To do, Backlog, other statuses, Done last. */
  const statusSort = (v: string) => {
    const i = ["in-progress", "to-do", "backlog"].indexOf(v);
    if (i !== -1) return i;
    return (statuses.find((s) => s.value === v)?.isCompleted ?? v === "done") ? 4 : 3;
  };
  const statusCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of scoped) counts.set(statusOf(t), (counts.get(statusOf(t)) ?? 0) + 1);
    return [...counts].sort((a, b) => statusSort(a[0]) - statusSort(b[0]) || a[0].localeCompare(b[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, statuses]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const weight = (t: Task) => priorityInfo(str(t.frontmatter?.priority))?.weight ?? 0;
    const statusRank = (t: Task) => {
      const i = ["in-progress", "to-do", "backlog"].indexOf(statusOf(t));
      return i !== -1 ? i : isDone(t) ? 4 : 3;
    };
    return scoped
      // "Open tasks" = To do and In progress; the checkbox off shows every status.
      .filter((t) =>
        feature
          ? true
          : status
            ? statusOf(t) === status
            : issueFilter === "active"
              ? isOpenTask(t)
              : issueFilter === "backlog"
                ? statusOf(t) === "backlog"
                : true,
      )
      .filter((t) => !q || t.name.toLowerCase().includes(q) || t.body.toLowerCase().includes(q))
      // In progress first, then To do, Backlog, other statuses, and Done last;
      // inside a status group: due date, then priority, then name.
      .sort(
        (a, b) =>
          statusRank(a) - statusRank(b) ||
          str(a.frontmatter?.due || "9999").localeCompare(str(b.frontmatter?.due || "9999")) ||
          weight(b) - weight(a) ||
          a.name.localeCompare(b.name),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, feature, status, issueFilter, query, statuses, priorities]);

  const issueGroups: { status: string; tasks: Task[] }[] = [];
  for (const task of visible) {
    const value = statusOf(task);
    const last = issueGroups[issueGroups.length - 1];
    if (last?.status === value) last.tasks.push(task);
    else issueGroups.push({ status: value, tasks: [task] });
  }

  const current = vault?.tasks.find((t) => t.path === selected) ?? null;
  /** Areas with tasks, in sidebar order (Develop, Writing, Life). ⌘1–⌘3 follow this order. */
  const areaFolders = useMemo(
    () => sortAreaFolders(vault?.folders.filter((f) => vault.tasks.some((t) => t.folder === f)) ?? []),
    [vault],
  );

  // Navigation history for ⌘[ (back) and ⌘] (forward). Each change of view, area, project,
  // feature, status filter or open task is one step, like pages in a browser.
  type Place = {
    view: typeof view;
    folder: string | null;
    project: string | null;
    feature: string | null;
    status: string | null;
    selected: string | null;
  };
  const place: Place = { view, folder, project, feature, status, selected };
  const placeKey = JSON.stringify(place);
  const history = useRef<{ back: Place[]; forward: Place[]; current: Place | null; moving: boolean; replace: boolean }>({
    back: [],
    forward: [],
    current: null,
    moving: false,
    replace: false,
  });
  useEffect(() => {
    const h = history.current;
    if (h.replace) {
      // The automatic first-task selection updates the current step instead of adding one.
      h.replace = false;
    } else if (h.moving) {
      // This change came from ⌘[ / ⌘]: do not record it as a new step.
      h.moving = false;
    } else if (h.current && JSON.stringify(h.current) !== placeKey) {
      h.back.push(h.current);
      if (h.back.length > 200) h.back.shift();
      h.forward = [];
    }
    h.current = JSON.parse(placeKey) as Place;
  }, [placeKey]);

  function go(direction: "back" | "forward") {
    const h = history.current;
    const target = (direction === "back" ? h.back : h.forward).pop();
    if (!target || !h.current) return;
    (direction === "back" ? h.forward : h.back).push(h.current);
    h.moving = true;
    keepSelectionUntil.current = Date.now() + 500;
    if (target.selected !== selected) void flushSave();
    setView(target.view);
    setFolder(target.folder);
    setProject(target.project);
    setFeature(target.feature);
    setStatus(target.status);
    setOpenItemsOn(target.view === "tasks" && !target.status && !target.project && !target.feature);
    setSelected(target.selected);
    if (target.project) setExpanded((prev) => new Set(prev).add(target.project!));
  }

  // When the task view's filter changes, open the first task of the new list, unless the open
  // task is still in it. Opening a specific task (dashboard, ⌘K, ⌘[ / ⌘]) keeps that task.
  const filterKey = JSON.stringify([view, folder, project, feature, status, issueFilter, query]);
  useEffect(() => {
    if (Date.now() < keepSelectionUntil.current || view !== "tasks") return;
    if (selected && visible.some((t) => t.path === selected)) return;
    const first = visible[0]?.path ?? null;
    if (first === selected) return;
    history.current.replace = true;
    void flushSave();
    setSaveState("");
    setSaveError(null);
    setSelected(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey]);

  /** 1, 2, and 3 stay in the current area: its dashboard, its tasks, its projects. */
  function showAreaPage(page: "area" | "tasks" | "projects") {
    const area = folder ?? current?.folder ?? areaFolders[0] ?? null;
    if (!area) return;
    if (area !== folder) setFolder(area);
    setProject(null);
    setFeature(null);
    if (page === "tasks") {
      setStatus(null);
      setIssueFilter("active");
    }
    setOpenItemsOn(page === "tasks");
    setInside(false);
    setView(page);
  }

  /** This area's issue list, on Active, Backlog, or All issues. */
  function showAreaIssues(filter: "active" | "backlog" | "all") {
    showAreaPage("tasks");
    setIssueFilter(filter);
    setStatus(null);
    setOpenItemsOn(false);
  }

  /** The ⌘K commands. Task commands act on the open task in the task view. */
  function buildCommands(): Command[] {
    const cmds: Command[] = [];
    const task = view === "tasks" ? current : view === "projects" ? (vault?.tasks.find((t) => t.path === projectActive) ?? null) : null;
    if (task) {
      const name = str(task.frontmatter?.title) || task.name;
      const g = `Task: ${name}`;
      for (const s of statuses)
        cmds.push({ id: `status:${s.value}`, group: g, label: `Status: ${s.label}`, keywords: `set status ${s.value}`, run: () => setTaskProperty(task, "status", s.value) });
      for (const p of priorities)
        cmds.push({ id: `priority:${p.value}`, group: g, label: `Priority: ${p.label}`, keywords: `set priority ${p.value}`, run: () => setTaskProperty(task, "priority", p.value) });
      cmds.push(
        { id: "parent", group: g, label: "Set parent…", hint: "m", keywords: "project feature move", run: () => setDialog("parent") },
        { id: "scheduled:today", group: g, label: "Scheduled: Today", keywords: "set scheduled date schedule", run: () => setTaskProperty(task, "scheduled", localDate()) },
        { id: "scheduled:tomorrow", group: g, label: "Scheduled: Tomorrow", keywords: "set scheduled date schedule", run: () => setTaskProperty(task, "scheduled", localDate(new Date(Date.now() + 86_400_000))) },
        { id: "scheduled:week", group: g, label: "Scheduled: In a week", keywords: "set scheduled date schedule next", run: () => setTaskProperty(task, "scheduled", localDate(new Date(Date.now() + 7 * 86_400_000))) },
        { id: "scheduled:clear", group: g, label: "Scheduled: Clear", keywords: "remove scheduled date schedule none", run: () => setTaskProperty(task, "scheduled", "") },
        { id: "obsidian", group: g, label: "Open in Obsidian", hint: "o", run: () => openInObsidian(task) },
        { id: "delete", group: g, label: "Delete task", hint: "d", keywords: "trash remove", run: () => void deleteTask(task) },
      );
    }
    cmds.push(
      { id: "new", group: "Create", label: "New task", hint: "n", keywords: "add create", run: () => setDialog("new") },
      { id: "new-feature", group: "Create", label: "New feature", keywords: "add create feature", run: () => setDialog("feature") },
      { id: "go:dashboard", group: "Go to", label: "Dashboard", hint: "⌘D", keywords: "home today", run: () => setView("dashboard") },
      { id: "go:area", group: "Go to", label: "Area dashboard", hint: "1", keywords: "home space", run: () => showAreaPage("area") },
      { id: "go:tasks", group: "Go to", label: "Area tasks", hint: "2", keywords: "task list", run: () => showAreaPage("tasks") },
      { id: "go:projects", group: "Go to", label: "Area projects", hint: "3", keywords: "all projects", run: () => showAreaPage("projects") },
    );
    for (const f of areaFolders)
      cmds.push({
        id: `go:${f}`,
        group: "Go to",
        label: folderLabel(f),
        keywords: "folder tasks",
        run: () => {
          setView("tasks");
          setOpenItemsOn(false);
          setFolder(f);
          setProject(null);
          setFeature(null);
        },
      });
    cmds.push({ id: "reload", group: "Vault", label: "Reload vault", hint: "⌘R", keywords: "refresh disk", run: () => vaultPath && void load(vaultPath) });
    cmds.push({ id: "help", group: "Help", label: "Keyboard shortcuts", hint: "?", run: () => setDialog("help") });
    return cmds;
  }

  /** ⌘K task search: titles that contain every typed word. */
  function searchTasks(query: string): Command[] {
    const words = query.split(/\s+/).filter(Boolean);
    return (vault?.tasks ?? [])
      .filter((t) => {
        const name = (str(t.frontmatter?.title) || t.name).toLowerCase();
        return words.every((w) => name.includes(w));
      })
      .slice(0, 30)
      .map((t) => ({
        id: `task:${t.path}`,
        group: "Tasks",
        label: str(t.frontmatter?.title) || t.name,
        hint: `${folderLabel(t.folder)} · ${statusInfo(statusOf(t))?.label ?? statusOf(t)}`,
        run: () => openFromDashboard(t),
      }));
  }

  // Keyboard shortcuts, as in vault-tasks. The dashboard handles its own keys (0–3, j/k, t, ⌘Z).
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    // ⌘S hides or shows the sidebar. Works everywhere.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!event.repeat) setSidebarHidden((hidden) => !hidden);
      return;
    }
    // ⌘R reloads the vault from disk (instead of reloading the page). Works everywhere.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "r") {
      event.preventDefault();
      if (vaultPath && !document.querySelector("dialog[open]")) void load(vaultPath);
      return;
    }
    // ⌘[ back, ⌘] forward. Work everywhere, also in the editor and in text fields.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.code === "BracketLeft" || event.code === "BracketRight")) {
      if (!vault || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      go(event.code === "BracketLeft" ? "back" : "forward");
      return;
    }
    // ⌘1 Develop, ⌘2 Writing, ⌘3 Life. Work everywhere, also in the editor.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^Digit[1-3]$/.test(event.code)) {
      if (!vault || document.querySelector("dialog[open]")) return;
      const area = areaFolders[Number(event.code.slice(5)) - 1];
      if (!area) return;
      event.preventDefault();
      setFolder(area);
      setProject(null);
      setFeature(null);
      setView("area");
      return;
    }
    // ⌘D opens the dashboard. Works everywhere, also in the editor and search box.
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "d") {
      if (!vault) return;
      event.preventDefault();
      setDialog(null);
      setView("dashboard");
      return;
    }
    // ⌘K starts a chord. Then E opens this area's active issues, G its projects, A all issues, B backlog.
    if (chord.current) {
      const next = event.key.toLowerCase();
      if (next === "meta" || next === "control" || next === "shift" || next === "alt") return;
      if ((event.metaKey || event.ctrlKey) && next === "k") {
        event.preventDefault();
        return;
      }
      chord.current = null;
      if ((next === "e" || next === "g" || next === "a" || next === "b") && !event.altKey && vault && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        if (next === "e" || next === "a" || next === "b") showAreaIssues(next === "e" ? "active" : next === "a" ? "all" : "backlog");
        else showAreaPage("projects");
        return;
      }
      if (next === "escape") {
        event.preventDefault();
        return;
      }
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
      if (!vault || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      chord.current = "k";
      return;
    }
    // ⌘N opens a new task. Works everywhere, also in the editor and search box.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "n") {
      if (!vault) return;
      event.preventDefault();
      if (!document.querySelector("dialog[open]")) setDialog("new");
      return;
    }
    // ⌘P searches tasks, ⌘⇧P searches actions. Work everywhere, also in the editor.
    const paletteKey = (event.metaKey || event.ctrlKey) && !event.altKey ? event.key.toLowerCase() : "";
    const paletteMode: Palette | null = paletteKey === "p" ? (event.shiftKey ? "actions" : "tasks") : null;
    if (paletteMode) {
      if (!vault) return;
      event.preventDefault();
      if (dialog === "command" && palette === paletteMode) setDialog(null);
      else if (dialog === "command" || !document.querySelector("dialog[open]")) {
        setPalette(paletteMode);
        setDialog("command");
      }
      return;
    }
    // On the task page, Tab focuses the editor. Inside the editor, Tab still indents.
    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      view === "tasks" &&
      inside &&
      current &&
      !document.querySelector("dialog[open]") &&
      !(event.target instanceof HTMLElement && event.target.closest(".cm-editor"))
    ) {
      event.preventDefault();
      document.querySelector<HTMLElement>(".live-editor .cm-content")?.focus();
      return;
    }
    if (!vault || !isListShortcut(event)) return;
    const key = event.key;
    if (key === "?") {
      event.preventDefault();
      setDialog("help");
      return;
    }
    if (key === "n") {
      event.preventDefault();
      setDialog("new");
      return;
    }
    if (view === "dashboard") return;
    // 1 / 2 / 3: this area's dashboard, tasks, and projects. ⌘D is the main dashboard.
    const page = ({ "1": "area", "2": "tasks", "3": "projects" } as const)[key as "1" | "2" | "3"];
    if (page) {
      event.preventDefault();
      showAreaPage(page);
      return;
    }
    // The Projects view handles its own list keys; the area dashboard has none.
    if (view !== "tasks") return;
    if (key === "/") {
      event.preventDefault();
      searchRef.current?.focus();
      return;
    }
    const step = LIST_STEPS[key];
    if (step) {
      event.preventDefault();
      const rows = issueGroups.flatMap((g) => (collapsedGroups.has(g.status) ? [] : g.tasks));
      const i = rows.findIndex((t) => t.path === (hoverPath ?? selected));
      const from = i === -1 ? (step > 0 ? -1 : rows.length) : i;
      const next = rows[Math.min(Math.max(from + step, 0), Math.max(rows.length - 1, 0))];
      setHoverPath(null);
      if (next) {
        selectTask(next.path);
        requestAnimationFrame(() =>
          document.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" }),
        );
      }
      return;
    }
    if (key === "Escape" && inside) {
      event.preventDefault();
      setInside(false);
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      if (!inside) {
        const path = hoverPath ?? selected;
        const task = visible.find((t) => t.path === path);
        if (!task) return;
        selectTask(task.path);
        setInside(true);
        return;
      }
      document.querySelector<HTMLElement>(".live-editor .cm-content")?.focus();
      return;
    }
    if (!current) return;
    if (key === "o") {
      event.preventDefault();
      openInObsidian(current);
    } else if (key === "x") {
      event.preventDefault();
      setTaskProperty(current, "status", nextStatus(statusOf(current) === NO_STATUS ? "" : statusOf(current)));
    } else if (key === "e" || key === "E") {
      event.preventDefault();
      setTaskProperty(current, "status", "done");
    } else if (key === "m") {
      event.preventDefault();
      setDialog("parent");
    } else if (key === "d" || key === "Backspace" || key === "Delete") {
      event.preventDefault();
      void deleteTask(current);
    }
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <div className={`layout ${sidebarHidden ? "no-sidebar" : ""}`}>
      <aside className="sidebar">
        {!vaultPath && (
          <button className="primary" onClick={pickVault}>
            Select Obsidian vault…
          </button>
        )}
        {vaultPath && (
          <div className="vault" title={vaultPath}>
            <span>{vaultPath.split("/").pop()}</span>
            <button onClick={() => load(vaultPath)} title="Reload the vault from disk (⌘R)">↻</button>
          </div>
        )}

        {vault && (
          <button className={`nav-dashboard ${view === "dashboard" ? "active" : ""}`} onClick={() => { setOpenItemsOn(false); setView("dashboard"); }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="3" width="7" height="9" rx="1.5" />
              <rect x="14" y="3" width="7" height="5" rx="1.5" />
              <rect x="14" y="12" width="7" height="9" rx="1.5" />
              <rect x="3" y="16" width="7" height="5" rx="1.5" />
            </svg>
            Dashboard
          </button>
        )}
        {vault && (
          <div
            className="filters"
            onClickCapture={(e) => {
              // A filter click shows the task view; opening or closing a dropdown does not.
              const target = e.target as HTMLElement;
              if (target.closest("button") && !target.closest(".chevron, [data-view]")) setView("tasks");
            }}
          >
            <ul className="nav">
              {areaFolders.map((f) => (
                <li key={f}>
                  <button
                    data-view="projects"
                    className={view !== "dashboard" && folder === f ? "active" : ""}
                    onClick={() => {
                      // A folder opens its area's dashboard.
                      setFolder(f);
                      setProject(null);
                      setFeature(null);
                      setOpenItemsOn(false);
                      setView("area");
                    }}
                    title={f}
                  >
                    {folderLabel(f)}
                    <span className="count">{vault.tasks.filter((t) => t.folder === f && !isDone(t)).length}</span>
                  </button>
                </li>
              ))}
            </ul>

            {/* Task filters, then the area's projects. Both are hidden on the main dashboard. */}
            {view !== "dashboard" && (
              <>
                <h4>Tasks</h4>
                <ul className="nav">
                  <li>
                    <button
                      className={
                        view === "tasks" && !project && !feature && !status && (openItemsOn || issueFilter === "active")
                          ? "active"
                          : ""
                      }
                      onClick={() => {
                        setProject(null);
                        setFeature(null);
                        setStatus(null);
                        setIssueFilter("active");
                        setView("tasks");
                        setOpenItemsOn(true);
                      }}
                      title="To do and In progress"
                    >
                      <span className="dot" style={{ background: "var(--accent)" }} />
                      Active
                      <span className="count">{scoped.filter(isOpenTask).length}</span>
                    </button>
                  </li>
                  {statusCounts
                    .filter(([s]) => s === "backlog" || (statusInfo(s)?.isCompleted ?? s === "done"))
                    .map(([s, n]) => (
                    <li key={s}>
                      <button
                        className={
                          view === "tasks" &&
                          (status === s || (!feature && !status && s === "backlog" && issueFilter === "backlog"))
                            ? "active"
                            : ""
                        }
                        onClick={() => {
                          setOpenItemsOn(false);
                          if (s === "backlog") {
                            setStatus(null);
                            setIssueFilter("backlog");
                          } else {
                            setStatus(s);
                          }
                        }}
                      >
                        <span className="dot" style={{ background: statusInfo(s)?.color ?? "#888" }} />
                        {statusInfo(s)?.label ?? (s === NO_STATUS ? "No status" : s)}
                        <span className="count">{n}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <h4>Ongoing projects</h4>
                <ul className="nav">
                  <li>
                    <button
                      data-view="projects"
                      className={view === "projects" ? "active" : ""}
                      onClick={() => {
                        setProject(null);
                        setFeature(null);
                        setOpenItemsOn(false);
                        setView("projects");
                      }}
                    >
                      All projects
                    </button>
                  </li>
                  {projectTree.map((p) => {
                    const open = expanded.has(p.name);
                    const { name } = splitProject(p.name);
                    return (
                      <li key={p.name}>
                        <div className="tree-row">
                          <button
                            className={`chevron ${p.features.length ? "" : "invisible"}`}
                            onClick={() => toggleExpanded(p.name)}
                            aria-label={open ? "Collapse" : "Expand"}
                          >
                            <svg viewBox="0 0 16 16" width="12" height="12" className={open ? "open" : ""} aria-hidden>
                              <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                          <button
                            className={project === p.name && !feature ? "active" : ""}
                            onClick={() => selectProject(p.name)}
                            title={p.name}
                          >
                            <span className="ellipsis">{name}</span>
                            <span className="count">{p.count}</span>
                          </button>
                        </div>
                        {open && (
                          <ul className="nav sub">
                            {p.features.map((f) => {
                              const fs = splitProject(f.name);
                              const note = features.get(f.name);
                              return (
                                <li key={f.name}>
                                  <button
                                    className={feature === f.name ? "active" : ""}
                                    onClick={() => selectFeature(p.name, f.name)}
                                    title={f.name}
                                  >
                                    <span
                                      className="dot"
                                      style={{ background: note ? statusInfo(statusOf(note))?.color ?? "#888" : "#888" }}
                                    />
                                    <span className="ellipsis">{fs.name}</span>
                                    <span className="count">{f.count}</span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                  {projectTree.length === 0 && <li className="muted pad-sm">No ongoing projects.</li>}
                </ul>
              </>
            )}
          </div>
        )}
      </aside>

      {view === "area" && vault && folder ? (
        <div className="dash-wrap">
          {saveError && <div className="error">{saveError}</div>}
          <AreaHome
            tasks={vault.tasks}
            area={folder.split("/")[0]}
            statuses={statuses}
            priorities={priorities}
            onOpenTask={openFromDashboard}
            onOpenProject={openProject}
            onAllProjects={() => setView("projects")}
            onAllTasks={() => {
              setView("tasks");
              setProject(null);
              setFeature(null);
              setStatus(null);
              setIssueFilter("active");
              setOpenItemsOn(true);
            }}
            onNewTask={() => setDialog("new")}
          />
        </div>
      ) : view === "projects" && vault ? (
        <div className="dash-wrap">
          {saveError && <div className="error">{saveError}</div>}
          <Projects
            tasks={vault.tasks}
            area={folder ? folder.split("/")[0] : null}
            statuses={statuses}
            priorities={priorities}
            activePath={projectActive}
            onActive={setProjectActive}
            onOpenProject={openProject}
            onCycleStatus={(note) => setTaskProperty(note, "status", nextStatus(statusOf(note) === NO_STATUS ? "" : statusOf(note)))}
            onDelete={(note) => void deleteTask(note)}
            onObsidian={openInObsidian}
          />
        </div>
      ) : view === "dashboard" && vault ? (
        <div className="dash-wrap">
          {saveError && <div className="error">{saveError}</div>}
          <Dashboard
            tasks={vault.tasks}
            folders={vault.folders}
            statuses={statuses}
            priorities={priorities}
            onOpen={openFromDashboard}
            onSetStatus={(task, value) => setTaskProperty(task, "status", value)}
            onSetDue={(task, due) => setTaskProperty(task, "due", due)}
          />
        </div>
      ) : view === "tasks" && project && !feature && projectTab === "overview" && !inside && vault ? (
        <ProjectOverview
          tasks={vault.tasks}
          projectName={project}
          statuses={statuses}
          priorities={priorities}
          onIssues={() => setProjectTab("issues")}
          onOpenFeature={(row) => selectFeature(row.parent ?? project, row.note.name)}
          onSetStatus={(note, value) => setTaskProperty(note, "status", value)}
        />
      ) : view === "tasks" && feature && projectTab === "overview" && !inside && vault ? (
        <FeatureOverview
          tasks={vault.tasks}
          featureName={feature}
          projectName={project}
          statuses={statuses}
          priorities={priorities}
          onIssues={() => setProjectTab("issues")}
          onSetStatus={(note, value) => setTaskProperty(note, "status", value)}
        />
      ) : (
        inside && current ? (
      <main className="detail full">
        {current ? (
          <article>
            <div className="detail-head">
              <button className="issue-back" onClick={() => setInside(false)} title="Back to the list (Esc)">
                ‹ Tasks
              </button>
              <TitleField
                title={str(current.frontmatter?.title) || current.name}
                onCommit={(title) => void renameTaskTitle(current, title)}
              />
              <button className="obsidian-btn" onClick={() => openInObsidian(current)} title="Open in Obsidian (o)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                </svg>
                Open in Obsidian
              </button>
              <span className={`save-state ${saveState === "error" ? "bad" : ""}`}>
                {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? "Not saved" : ""}
              </span>
            </div>
            {saveError && <div className="error">{saveError}</div>}
            <dl className="props">
              {str(current.frontmatter?.issue) && (
                <PropRow label="Issue" value={str(current.frontmatter?.issue)} />
              )}
              <dt>Status</dt>
              <dd>
                <PropSelect
                  value={statusOf(current) === NO_STATUS ? "" : statusOf(current)}
                  options={statuses}
                  onChange={(v) => setTaskProperty(current, "status", v)}
                />
              </dd>
              <dt>Priority</dt>
              <dd>
                <PropSelect
                  value={str(current.frontmatter?.priority)}
                  options={priorities}
                  onChange={(v) => setTaskProperty(current, "priority", v)}
                />
              </dd>
              {str(current.frontmatter?.due) && (
                <PropRow label="Due" value={str(current.frontmatter?.due).slice(0, 10)} />
              )}
              <dt>Scheduled</dt>
              <dd>
                <input
                  type="date"
                  className="date-input"
                  aria-label="Scheduled date"
                  value={str(current.frontmatter?.scheduled).slice(0, 10)}
                  onChange={(e) => setTaskProperty(current, "scheduled", e.target.value || null)}
                />
              </dd>
              {str(current.frontmatter?.dateCreated) && (
                <PropRow label="dateCreated" value={str(current.frontmatter?.dateCreated).slice(0, 10)} />
              )}
              {projectsOf(current).length > 0 && (
                <>
                  <dt>Projects</dt>
                  <dd className="prop-links">
                    {projectsOf(current).map((name) => (
                      <button key={name} type="button" className="prop-link" onClick={() => openLinkedProject(name)}>
                        {name}
                      </button>
                    ))}
                  </dd>
                </>
              )}
              {(["contexts", "tags"] as const).map(
                (k) =>
                  list(current.frontmatter?.[k]).length > 0 && (
                    <PropRow key={k} label={k} value={list(current.frontmatter?.[k]).map(wikiText).join(", ")} />
                  ),
              )}
              <dt>File</dt>
              <dd className="muted">{current.rel}</dd>
            </dl>
            <LiveEditor
              key={`${current.path}#${loadCount}`}
              initial={current.body}
              onChange={(text) => queueSave(current.path, text)}
            />
          </article>
        ) : (
          <p className="muted empty">{vault ? "Select a task." : ""}</p>
        )}
      </main>
        ) : (
      <section className="issue-board" onMouseLeave={() => setHoverPath(null)}>
        {project && (
          <ProjectTabs
            tab="issues"
            onChange={(tab) => {
              setProjectTab(tab);
              setInside(false);
            }}
          />
        )}
        {!feature && <div className="issue-filters" role="tablist">
          {(
            [
              ["active", "Active"],
              ["backlog", "Backlog"],
              ["all", "All issues"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={!status && issueFilter === id}
              onClick={() => {
                setStatus(null);
                setOpenItemsOn(false);
                setIssueFilter(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>}
        <header className="issue-head">
          <div>
            <p className="issue-crumb">
              <span>{folder ? folderLabel(folder) : "Tasks"}</span>
              <span className="muted">›</span>
              <span>{project ? splitProject(project).name : feature ? splitProject(feature).name : "All tasks"}</span>
            </p>
            <p className="issue-count">{visible.length} {visible.length === 1 ? "task" : "tasks"}</p>
          </div>
          <div className="issue-tools">
            <input
              ref={searchRef}
              className="search"
              placeholder="Search tasks…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              className={`feature-filter ${feature ? "set" : ""}`}
              aria-label="Filter by feature"
              value={feature ?? ""}
              onChange={(e) => setFeature(e.target.value || null)}
            >
              <option value="">{project ? `All features of ${splitProject(project).name}` : "All features"}</option>
              {feature && !featureOptions.includes(feature) && <option value={feature}>{feature}</option>}
              {featureOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </header>
        {error && <div className="error">{error}</div>}
        {loading && <p className="muted pad">Loading tasks…</p>}
        {!vaultPath && <p className="muted pad">Select your Obsidian vault to see your TaskNotes.</p>}
        {vault && !loading && vault.folders.length === 0 && <p className="muted pad">This vault has no TaskNotes folders.</p>}
        <div className="issue-groups">
          {issueGroups.map((group) => {
            const info = statusInfo(group.status);
            const open = !collapsedGroups.has(group.status);
            const done = info?.isCompleted ?? group.status === "done";
            return (
              <section key={group.status}>
                <button
                  className="issue-group"
                  onClick={() =>
                    setCollapsedGroups((prev) => {
                      const next = new Set(prev);
                      if (next.has(group.status)) next.delete(group.status);
                      else next.add(group.status);
                      return next;
                    })
                  }
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" className={open ? "open" : ""} aria-hidden>
                    <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <StatusIcon value={group.status} done={done} color={info?.color} />
                  <span>{info?.label ?? (group.status === NO_STATUS ? "No status" : group.status)}</span>
                  <span className="issue-group-count">{group.tasks.length}</span>
                </button>
                {open &&
                  group.tasks.map((t) => {
                    const fm = t.frontmatter;
                    const parent = featureParent(t, vault?.tasks ?? []);
                    const parentParts = parent ? splitProject(parent) : null;
                    const when = isDay(fm?.scheduled) ? fm?.scheduled : isDone(t) && isDay(fm?.due) ? fm?.due : undefined;
                    const mark = hoverPath ? t.path === hoverPath : t.path === selected;
                    return (
                      <button
                        key={t.path}
                        data-path={t.path}
                        className={`issue-row ${mark ? "active" : ""} ${isDone(t) ? "done" : ""}`}
                        onMouseEnter={() => setHoverPath(t.path)}
                        onClick={() => {
                          selectTask(t.path);
                          setInside(true);
                        }}
                      >
                        <span className="issue-main">
                          {str(fm?.issue) && <span className="issue-id">{str(fm?.issue)}</span>}
                          <span
                            className="issue-check"
                            title={statusOf(t) === "to-do" ? "Start" : statusOf(t) === "in-progress" ? "Mark done" : undefined}
                            onClick={(e) => {
                              e.stopPropagation();
                              const value = statusOf(t);
                              const next = value === "to-do" ? "in-progress" : value === "in-progress" ? "done" : null;
                              if (next) setTaskProperty(t, "status", next);
                              selectTask(t.path);
                              setInside(true);
                            }}
                          >
                            <StatusIcon value={statusOf(t)} done={isDone(t)} color={statusInfo(statusOf(t))?.color} />
                          </span>
                          <PriorityIcon weight={priorityInfo(str(fm?.priority))?.weight ?? 0} />
                          <span className="issue-title">{str(fm?.title) || t.name}</span>
                        </span>
                        <span className="issue-side">
                          <span className="issue-when">{isDay(when) ? relativeDay(when as string) : ""}</span>
                          {parent && parentParts && (
                            <span className="task-project" title={parent} style={{ "--pill": projectColor(parent) } as React.CSSProperties}>
                              <span className="ellipsis">{parentParts.name}</span>
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
              </section>
            );
          })}
          {vault && !loading && visible.length === 0 && <p className="muted pad">No tasks match.</p>}
        </div>
      </section>
        )
      )}
      {dialog === "command" && (
        <CommandMenu mode={palette} commands={buildCommands()} search={searchTasks} onClose={() => setDialog(null)} />
      )}
      {dialog === "help" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "feature" && (
        <NewFeatureDialog
          space={newTaskFolder ? areaName(newTaskFolder) : (newTaskSpaces[0]?.name ?? "this space")}
          projects={newTaskProjects.filter((p) => {
            const note = vault?.tasks.find((t) => t.name === p.name);
            const space = newTaskFolder ? areaName(newTaskFolder) : newTaskSpaces[0]?.name;
            return !!note && isProjectNote(note) && (!space || p.area === space);
          })}
          onCreate={createFeature}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "new" && (
        <NewTaskDialog
          spaces={newTaskSpaces}
          initialSpace={newTaskFolder ? areaName(newTaskFolder) : null}
          initialProject={newTaskParent}
          projects={newTaskProjects}
          onCreate={createTask}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "parent" && current && (
        <ParentDialog
          options={parentOptions}
          current={projectsOf(current)[0] ?? null}
          onPick={(parent) => {
            setDialog(null);
            setTaskProperty(current, "projects", parent ? [`[[${parent}]]`] : "");
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

const LABELS: Record<string, string> = {
  due: "Due",
  scheduled: "Scheduled",
  dateCreated: "Created",
  projects: "Projects",
  contexts: "Contexts",
  tags: "Tags",
};

/** A select styled as a colored pill. Keeps an unknown current value as an option. */
function PropSelect({
  value,
  options,
  onChange,
}: {
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}) {
  const all = value && !options.some((o) => o.value === value) ? [...options, { value, label: value, color: "#888" }] : options;
  const color = all.find((o) => o.value === value)?.color ?? "#888";
  return (
    <select
      className="pill-select"
      style={{ "--pill": color } as React.CSSProperties}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {!value && <option value="">—</option>}
      {all.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function rewriteNoteName(text: string, oldName: string, newName: string) {
  if (!oldName || oldName === newName) return text;
  const swap = (value: string, from: string, to: string) => value.split(from).join(to);
  return swap(
    swap(swap(swap(text, `[[${oldName}|`, `[[${newName}|`), `[[${oldName}]]`, `[[${newName}]]`), `/${oldName}|`, `/${newName}|`),
    `/${oldName}]]`,
    `/${newName}]]`,
  );
}

function TitleField({ title, onCommit }: { title: string; onCommit: (title: string) => void }) {
  const [value, setValue] = useState(title);
  const skip = useRef(false);
  useEffect(() => setValue(title), [title]);
  return (
    <input
      className="title-input"
      aria-label="Task title"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (skip.current) {
          skip.current = false;
          setValue(title);
          return;
        }
        const next = value.trim();
        if (!next || next === title) setValue(title);
        else onCommit(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          skip.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function PropRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{LABELS[label] ?? label}</dt>
      <dd>{value}</dd>
    </>
  );
}

export default App;
