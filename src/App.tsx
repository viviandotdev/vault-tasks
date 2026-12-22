import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import CommandMenu, { type Command, type Palette } from "./CommandMenu";
import { NewFeatureDialog, NewTaskDialog, ParentDialog, ShortcutsDialog } from "./Dialogs";
import { LIST_STEPS, installTextUndo, isListShortcut, undoRedo } from "./shortcuts";
import LiveEditor, { type VaultFile } from "./LiveEditor";
import { hasProperty, localDate, localIsoNow, setProperty } from "./frontmatter";
import { ListIcon, PriorityIcon, StatusIcon } from "./Dashboard";
import AreaHome from "./AreaHome";
import Projects from "./Projects";
import ProjectOverview, { FeatureOverview, ProjectTabs } from "./ProjectOverview";
import type { ProjectRow } from "./projectTree";
import {
  ACTIVE_STATUSES,
  NO_STATUS,
  areaName,
  folderLabel,
  daysFromToday,
  isDay,
  featureParent,
  isFeature,
  isWorkNote,
  relativeDay,
  inTodayList,
  todayDateKey,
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
  SMART_LISTS,
  inSmartList,
  type SmartList,
} from "./model";
import "./App.css";

const LAST_VAULT_KEY = "md-reader:lastVault";

type PropertyEdit = { path: string; before: Record<string, unknown>; after: Record<string, unknown> };

function App() {
  const [vaultPath, setVaultPath] = useState<string | null>(() =>
    localStorage.getItem(LAST_VAULT_KEY),
  );
  const [vault, setVault] = useState<Vault | null>(null);
  const [vaultFiles, setVaultFiles] = useState<VaultFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** The tasks page is the list. Enter opens one task; Escape returns to the list. */
  const [inside, setInside] = useState(false);
  const [hoverPath, setHoverPath] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  /** Issue row being dragged onto another status group. */
  const [dragPath, setDragPath] = useState<string | null>(null);
  const [dropStatus, setDropStatus] = useState<string | null>(null);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  /** j/k moved the selection: hover highlights are off until the mouse moves. */
  const [keyboardNav, setKeyboardNav] = useState(false);
  const issueDragged = useRef(false);
  const issuePointer = useRef<{ path: string; x: number; y: number; active: boolean } | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [feature, setFeature] = useState<string | null>(null);
  /** Project chosen in the issue-list filter. Separate from `project`, which opens the overview. */
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Spaces whose project lists are collapsed. Spaces start open. */
  const [collapsedSpaces, setCollapsedSpaces] = useState<Set<string>>(new Set());
  /** Issues list: active is To do and In progress. */
  const [issueFilter, setIssueFilter] = useState<"active" | "backlog" | "all">("all");
  /** A sidebar task list (All, Today, …) over every area. Any other navigation clears it. */
  const [smartList, setSmartList] = useState<SmartList | null>("today");
  /** Day shown by the Today list. The week strip changes it. */
  const [todayDay, setTodayDay] = useState(() => localDate());
  const [statusMenu, setStatusMenu] = useState(0);
  const [priorityMenu, setPriorityMenu] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  /** Until this time, a filter change keeps the selected task (it was opened on purpose). */
  const keepSelectionUntil = useRef(0);
  /** A new task whose note editor takes the cursor when it opens, until `until` (ms). */
  const focusNote = useRef<{ path: string; until: number } | null>(null);
  const [view, setView] = useState<"area" | "tasks" | "projects">("tasks");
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
  const [vimMode, setVimMode] = useState(() => {
    try {
      const saved = localStorage.getItem("vimMode");
      return saved === null ? true : saved === "1";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("vimMode", vimMode ? "1" : "0");
    } catch {
      /* storage is optional */
    }
  }, [vimMode]);
  /** Sidebar width in pixels. Dragging the right border changes it. */
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("sidebarWidth"));
      if (saved >= 220 && saved <= 480) return saved;
    } catch {
      /* storage is optional */
    }
    return 320;
  });
  /** The sidebar is scrolled down: a shadow under the title bar shows that content is above. */
  const [sidebarScrolled, setSidebarScrolled] = useState(false);
  /** Width in pixels of the Today list beside the open note. Dragging its right border changes it. */
  const [todayWidth, setTodayWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem("todayListWidth"));
      if (saved >= 300 && saved <= 720) return saved;
    } catch {
      /* storage is optional */
    }
    return 380;
  });
  useEffect(() => {
    try {
      localStorage.setItem("sidebarWidth", String(sidebarWidth));
      localStorage.setItem("todayListWidth", String(todayWidth));
    } catch {
      /* storage is optional */
    }
  }, [sidebarWidth, todayWidth]);
  const startResize = (
    event: React.PointerEvent<HTMLDivElement>,
    startWidth: number,
    min: number,
    max: number,
    setWidth: (width: number) => void,
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const onMove = (move: PointerEvent) => {
      setWidth(Math.min(max, Math.max(min, startWidth + move.clientX - startX)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  /** A selected project opens its overview. Issues shows that project's tasks. */
  const [projectTab, setProjectTab] = useState<"overview" | "issues">("overview");
  const [projectActive, setProjectActive] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "help" | "new" | "feature" | "parent" | "command">(null);
  /** ⌘P searches tasks, ⌘K searches actions. */
  const [palette, setPalette] = useState<Palette>("all");
  const searchRef = useRef<HTMLInputElement>(null);
  const [loadCount, setLoadCount] = useState(0);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "error">("");
  const [saveError, setSaveError] = useState<string | null>(null);

  // Saves run one after another. `docs` holds the newest saved head, body and mtime of each
  // file, so a body save and a property save never overwrite each other's changes.
  const vaultRef = useRef(vault);
  const imageCache = useRef(new Map<string, Promise<string>>());
  vaultRef.current = vault;
  type Doc = { head: string; body: string; mtime: number };
  const docs = useRef(new Map<string, Doc>());
  const pending = useRef<{ path: string; text: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const chain = useRef(Promise.resolve());

  useEffect(() => installTextUndo(), []);
  const edits = useRef<{ past: PropertyEdit[]; future: PropertyEdit[] }>({ past: [], future: [] });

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
            expectedContent: cur.head + cur.body,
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
   * Reopening a completed task clears that completion date.
   * Moving a task to backlog clears its due and scheduled dates.
   * Setting a scheduled date on a task moves it to to-do.
   * "" writes an empty value, a list writes a YAML list, and null removes the key.
   */
  function setTaskProperty(task: Task, key: string, value: string | string[] | null) {
    flushSave();
    const completed =
      key === "status" &&
      typeof value === "string" &&
      (statuses.find((s) => s.value === value)?.isCompleted ?? value === "done");
    const reopened = key === "status" && isDone(task) && !completed;
    const backlog = key === "status" && value === "backlog";
    const activate = key === "scheduled" && isDay(value) && isWorkNote(task);
    const now = localIsoNow();
    const patch = (fm: Record<string, unknown>) => {
      if (value === null) delete fm[key];
      else fm[key] = value === "" ? null : value;
      if ("dateModified" in fm) fm.dateModified = now;
      if (completed) fm.due = localDate();
      else if (reopened) delete fm.due;
      if (key === "status" || activate) delete fm.completedDate;
      if (backlog) {
        delete fm.due;
        delete fm.scheduled;
      }
      if (activate) fm.status = "to-do";
      return fm;
    };
    const before = { ...(task.frontmatter ?? {}) };
    const after = patch({ ...before });
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    );
    if (changed.some((k) => k !== "dateModified")) {
      const pick = (fm: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, fm[k]]));
      edits.current.past.push({ path: task.path, before: pick(before), after: pick(after) });
      if (edits.current.past.length > 100) edits.current.past.shift();
      edits.current.future = [];
    }
    return saveDoc(
      task.path,
      (d) => {
        let head = setProperty(d.head, key, value);
        if (hasProperty(head, "dateModified")) head = setProperty(head, "dateModified", now);
        if (completed) head = setProperty(head, "due", localDate());
        else if (reopened) head = setProperty(head, "due", null);
        if ((key === "status" || activate) && hasProperty(head, "completedDate")) head = setProperty(head, "completedDate", null);
        if (backlog) {
          head = setProperty(head, "due", null);
          head = setProperty(head, "scheduled", null);
        }
        if (activate) head = setProperty(head, "status", "to-do");
        return { ...d, head };
      },
      patch,
    );
  }

  /** Writes frontmatter values back as they were. `undefined` removes the key. */
  function restoreProperties(path: string, props: Record<string, unknown>) {
    flushSave();
    const yaml = (v: unknown): string | string[] | null =>
      v === undefined ? null : v === null ? "" : Array.isArray(v) ? v.map(String) : String(v);
    return saveDoc(
      path,
      (d) => {
        let head = d.head;
        for (const [k, v] of Object.entries(props)) head = setProperty(head, k, yaml(v));
        return { ...d, head };
      },
      (fm) => {
        for (const [k, v] of Object.entries(props)) {
          if (v === undefined) delete fm[k];
          else fm[k] = v;
        }
        return fm;
      },
    );
  }

  /** ⌘Z / ⌘⇧Z for property changes (status, priority, dates, parent). */
  function undoProperty(kind: "undo" | "redo") {
    const { past, future } = edits.current;
    const edit = (kind === "undo" ? past : future).pop();
    if (!edit) return;
    (kind === "undo" ? future : past).push(edit);
    void restoreProperties(edit.path, kind === "undo" ? edit.before : edit.after);
  }

  /** The title is the filename. Renaming the note also updates wikilinks in the vault. */
  async function renameTaskTitle(task: Task, title: string) {
    const next = title.trim().replace(/\.md$/i, "");
    const live = str(task.frontmatter?.title) || task.name;
    if (!next || next === live || !vaultPath) return;
    await flushSave();
    const known = docs.current.get(task.path) ?? task;
    setSaveState("saving");
    setSaveError(null);
    try {
      const renamed = await invoke<{
        path: string;
        rel: string;
        name: string;
        mtime: number;
        touched: { path: string; mtime: number }[];
      }>("rename_task", { path: task.path, name: next, expectedMtime: known.mtime, expectedContent: known.head + known.body, vault: vaultPath });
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

  function spaceFolderOf(name: string) {
    const note = vault?.tasks.find((t) => t.name === name);
    const area = note?.folder.split("/")[0];
    return area ? areaFolders.find((f) => f.split("/")[0] === area) ?? null : null;
  }

  function selectProject(name: string) {
    const space = spaceFolderOf(name);
    if (space) {
      setFolder(space);
      setCollapsedSpaces((prev) => {
        if (!prev.has(space)) return prev;
        const next = new Set(prev);
        next.delete(space);
        return next;
      });
    }
    setProject(name);
    setFeature(null);
    setSmartList(null);
    setProjectTab("overview");
    setInside(false);
    setView("tasks");
    setExpanded((prev) => new Set(prev).add(name));
  }

  /** Open the project or feature named in a task's Projects field. */
  function openLinkedProject(name: string) {
    const tasks = vaultRef.current?.tasks ?? [];
    const note = tasks.find((t) => t.name === name);
    // Keep the selected space; clear it when the note is in another space.
    if (note && folder && note.folder.split("/")[0] !== folder.split("/")[0]) setFolder(null);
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
    const space = spaceFolderOf(projectName) ?? spaceFolderOf(name);
    if (space) setFolder(space);
    setProject(projectName);
    setFeature(name);
    setSmartList(null);
    setProjectTab("overview");
    setInside(false);
    setView("tasks");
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

  /** Open a wikilink's target. Obsidian finds the file by its name, as it does for its own links. */
  function openWikiLink(target: string) {
    if (!vaultPath) return;
    const vaultName = vaultPath.split("/").pop() ?? "";
    void openUrl(`obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(target)}`);
  }

  /** An image a note embeds, as a URL an <img> can show. Web images load directly. */
  function loadImage(from: string, target: string): Promise<string> {
    if (/^(https?:|data:)/i.test(target)) return Promise.resolve(target);
    if (!vaultPath) return Promise.reject(new Error("No vault"));
    const key = `${from}\n${target}`;
    let src = imageCache.current.get(key);
    if (!src) {
      src = invoke<string>("find_image", { vault: vaultPath, from, target }).then((path) => convertFileSrc(path));
      src.catch(() => imageCache.current.delete(key));
      imageCache.current.set(key, src);
    }
    return src;
  }

  /** Save a pasted or dropped image into the vault and return its filename. */
  async function saveImage(from: string, name: string, bytes: Uint8Array): Promise<string> {
    if (!vaultPath) throw new Error("No vault");
    return invoke<string>("save_image", { vault: vaultPath, from, name, bytes: Array.from(bytes) });
  }

  /** Copy an embedded vault image to the macOS clipboard. */
  async function copyImage(from: string, target: string): Promise<void> {
    if (!vaultPath) throw new Error("No vault");
    await invoke("copy_image", { vault: vaultPath, from, target });
  }

  /** Open a web link from a note. Other link types (a relative path, for example) do nothing. */
  function openWebLink(url: string) {
    const full = /^www\./i.test(url) ? `https://${url}` : url;
    if (/^(https?|obsidian):\/\//i.test(full)) void openUrl(full);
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
    let parentSave: { path: string; content: string; expectedMtime: number; expectedContent: string } | null = null;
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
          expectedContent: owned.note.head + owned.note.body,
        };
      }
    }
    try {
      if (parentSave) await invoke("save_task", parentSave);
      await invoke("create_task", { path, content: head });
      setDialog(null);
      await load(vaultPath);
      focusNote.current = { path, until: Date.now() + 2000 };
      keepSelectionUntil.current = Date.now() + 500;
      setView("tasks");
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

  /**
   * Copy a task note: same folder, body, and frontmatter, with a new filename and a new issue id.
   * The copy is To do, scheduled today, with no due date. dateCreated and dateModified are now.
   * A project task gets the next issue number.
   */
  async function duplicateTask(task: Task) {
    if (!vaultPath) return;
    await flushSave();
    const tasks = vaultRef.current?.tasks ?? [];
    const known = docs.current.get(task.path) ?? task;
    const fileName = copyNoteName(str(task.frontmatter?.title) || task.name, tasks);
    const path = `${vaultPath}/${task.folder}/${fileName}.md`;
    const now = localIsoNow();
    let head = known.head.trim() ? known.head : "---\n---\n";
    let parentSave: { path: string; content: string; expectedMtime: number; expectedContent: string } | null = null;
    const parentName = projectsOf(task)[0] ?? null;
    const owned = parentName ? owningProject(parentName, tasks) : undefined;
    const issue = str(task.frontmatter?.issue);
    const issueCode = issue.match(/^(.+)-(\d+)$/)?.[1];
    const code = issueCode || owned?.code;
    if (code) {
      const next = nextIssueNumber(code, tasks);
      head = setProperty(head, "issue", `${code}-${next}`);
      const projectNote =
        owned?.note ??
        tasks.find((t) => isProjectNote(t) && (str(t.frontmatter?.["project-id"]) || splitProject(t.name).code) === code);
      if (projectNote) {
        const live = docs.current.get(projectNote.path) ?? projectNote;
        parentSave = {
          path: projectNote.path,
          content: setProperty(live.head, "taskCount", String(next)) + live.body,
          expectedMtime: live.mtime,
          expectedContent: live.head + live.body,
        };
      }
    }
    if (hasProperty(head, "title") || str(task.frontmatter?.title)) head = setProperty(head, "title", fileName);
    head = setProperty(head, "status", "to-do");
    head = setProperty(head, "scheduled", localDate());
    head = setProperty(head, "due", null);
    if (hasProperty(head, "completedDate")) head = setProperty(head, "completedDate", null);
    head = setProperty(head, "dateCreated", now);
    head = setProperty(head, "dateModified", now);
    try {
      if (parentSave) await invoke("save_task", parentSave);
      await invoke("create_task", { path, content: head + known.body });
      await load(vaultPath);
      keepSelectionUntil.current = Date.now() + 500;
      setView("tasks");
      setFolder(task.folder);
      setFeature(null);
      setProject(parentName);
      if (parentName) setExpanded((prev) => new Set(prev).add(parentName));
      setStatus(null);
      setQuery("");
      setSmartList(null);
      setIssueFilter("active");
      setInside(true);
      setSelected(path);
    } catch (e) {
      setError(String(e));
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
    let parentSave: { path: string; content: string; expectedMtime: number; expectedContent: string } | null = null;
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
        expectedContent: owned.note.head + owned.note.body,
      };
    }
    try {
      if (parentSave) await invoke("save_task", parentSave);
      await invoke("create_task", { path, content: head });
      setDialog(null);
      await load(vaultPath);
      keepSelectionUntil.current = Date.now() + 500;
      setView("tasks");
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
    setSmartList(null);
    setProjectTab("overview");
    setInside(false);
    setStatus(null);
    setExpanded((prev) => new Set(prev).add(projectName));
  }

  /**
   * Open a task from a dashboard, with no other filters. The sidebar stays on the selected space;
   * the space filter clears when the task is in another space.
   */
  function openFromDashboard(task: Task) {
    keepSelectionUntil.current = Date.now() + 500;
    setView("tasks");
    if (folder && task.folder !== folder) setFolder(null);
    setProject(null);
    setFeature(null);
    setSmartList(null);
    setStatus(null);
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
      invoke<VaultFile[]>("list_vault_files", { vault: path })
        .then(setVaultFiles)
        .catch(() => setVaultFiles([]));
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

  /** Projects offered by the issue-list filter, limited to the selected space. */
  const projectOptions = useMemo(() => {
    const area = folder?.split("/")[0];
    const names = (vault?.tasks ?? [])
      .filter((t) => isProjectNote(t) && (!area || t.folder.split("/")[0] === area))
      .map((t) => t.name);
    if (projectFilter && !names.includes(projectFilter)) names.push(projectFilter);
    return names.sort((a, b) => a.localeCompare(b));
  }, [vault, folder, projectFilter]);

  /** Tasks in the folder: every note that is not a feature. */
  const folderTasks = useMemo(() => inFolder.filter((t) => !isFeature(t) && !isProjectNote(t)), [inFolder]);

  /** Tasks inside the selected feature, or the selected project and all its features. */
  const scoped = useMemo(() => {
    let tasks = folderTasks;
    if (feature) tasks = folderTasks.filter((t) => projectsOf(t).includes(feature));
    else if (project) {
      const names = new Set([project]);
      for (const f of features.values()) if (projectsOf(f).includes(project)) names.add(f.name);
      tasks = folderTasks.filter((t) => projectsOf(t).some((p) => names.has(p)));
    }
    if (projectFilter) {
      const names = new Set([projectFilter]);
      for (const f of features.values()) if (projectsOf(f).includes(projectFilter)) names.add(f.name);
      tasks = tasks.filter((t) => projectsOf(t).some((p) => names.has(p)));
    }
    return tasks;
  }, [folderTasks, features, project, feature, projectFilter]);

  /** Sidebar status order: In progress, To do, Backlog, other statuses, Done last. */
  const statusSort = (v: string) => {
    const i = ["in-progress", "to-do", "backlog"].indexOf(v);
    if (i !== -1) return i;
    return (statuses.find((s) => s.value === v)?.isCompleted ?? v === "done") ? 4 : 3;
  };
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
        smartList === "today"
          ? inTodayList(t, todayDay, isDone)
          : smartList
          ? inSmartList(t, smartList, isDone)
          : feature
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
      .sort((a, b) => {
        if (smartList === "today") {
          return todayDateKey(a).localeCompare(todayDateKey(b)) || (str(a.frontmatter?.title) || a.name).localeCompare(str(b.frontmatter?.title) || b.name);
        }
        return (
          statusRank(a) - statusRank(b) ||
          str(a.frontmatter?.due || "9999").localeCompare(str(b.frontmatter?.due || "9999")) ||
          weight(b) - weight(a) ||
          a.name.localeCompare(b.name)
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, feature, status, issueFilter, query, statuses, priorities, smartList, todayDay]);

  // A task list stays only while nothing else narrows the task list.
  useEffect(() => {
    if (smartList && (view !== "tasks" || folder || project || feature || status || issueFilter !== "all")) setSmartList(null);
  }, [smartList, view, folder, project, feature, status, issueFilter]);

  /** Sidebar counts of the task lists, over every area. */
  const smartCounts = useMemo(
    () =>
      new Map(
        SMART_LISTS.map((l) => [
          l.id,
          (vault?.tasks ?? []).filter((t) => (l.id === "today" ? inTodayList(t, localDate(), isDone) : inSmartList(t, l.id, isDone))).length,
        ]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vault, statuses],
  );

  /** Issues card: every area, every issue. Active card: to-do and in-progress. */
  const listPage = view === "tasks" && !smartList && !folder && !project && !feature;
  const issuesOpen = listPage && issueFilter !== "active";
  const activeOpen = listPage && issueFilter === "active";
  const workNotes = (vault?.tasks ?? []).filter((t) => isWorkNote(t));
  const issueCount = workNotes.length;
  const activeCount = workNotes.filter((t) => isOpenTask(t)).length;
  function openIssueList(filter: "active" | "all") {
    setInside(false);
    setFolder(null);
    setProject(null);
    setFeature(null);
    setProjectFilter(null);
    setStatus(null);
    setQuery("");
    setIssueFilter(filter);
    setSmartList(null);
    setView("tasks");
  }

  /** Open a task list from the sidebar: every area, no project, every status the list allows. */
  function openSmartList(id: SmartList) {
    setInside(false);
    setFolder(null);
    setProject(null);
    setFeature(null);
    setProjectFilter(null);
    setStatus(null);
    setQuery("");
    setIssueFilter("all");
    setSmartList(id);
    if (id === "today") {
      setTodayDay(localDate());
      setSelected(null);
    }
    setView("tasks");
  }

  const issueGroups: { status: string; tasks: Task[] }[] = [];
  for (const task of visible) {
    const value = statusOf(task);
    const last = issueGroups[issueGroups.length - 1];
    if (last?.status === value) last.tasks.push(task);
    else issueGroups.push({ status: value, tasks: [task] });
  }
  /** While a row is dragged, every status is a drop target, including groups with no tasks. */
  const issueDropGroups = (() => {
    if (!dragPath) return issueGroups;
    const values = new Set(statuses.map((s) => s.value));
    for (const group of issueGroups) values.add(group.status);
    return [...values]
      .sort((a, b) => statusSort(a) - statusSort(b) || a.localeCompare(b))
      .map((status) => ({ status, tasks: visible.filter((t) => statusOf(t) === status) }));
  })();

  const current = vault?.tasks.find((t) => t.path === selected) ?? null;
  /** Name of the page, shown in the title bar. */
  const pageTitle =
    view === "area" && folder
      ? areaName(folder)
      : view === "projects"
        ? "Projects"
        : feature || project || (smartList ? SMART_LISTS.find((l) => l.id === smartList)?.label : issueFilter === "active" ? "Active" : "Issues");
  /** Areas with tasks, in sidebar order (Develop, Writing, Life). ⌘1–⌘3 follow this order. */
  const areaFolders = useMemo(
    () => sortAreaFolders(vault?.folders.filter((f) => vault.tasks.some((t) => t.folder === f)) ?? []),
    [vault],
  );

  /**
   * Projects under each space. A project shows when it has a to-do or in-progress feature or task.
   * Its dropdown lists its to-do and in-progress features. Counts are to-do and in-progress tasks.
   */
  const spaceProjects = useMemo(() => {
    const isActive = (t: Task) => ACTIVE_STATUSES.has(statusOf(t));
    const all = vault?.tasks ?? [];
    return areaFolders.map((spaceFolder) => {
      const area = spaceFolder.split("/")[0];
      const work = all.filter((t) => t.folder === spaceFolder && !isFeature(t) && !isProjectNote(t));
      const areaFeatures = all.filter((t) => isFeature(t) && t.folder.split("/")[0] === area);
      const activeTasks = (name: string) =>
        work.filter((t) => isActive(t) && projectsOf(t).includes(name)).length;
      const projectNames = new Set(
        all.filter((t) => isProjectNote(t) && t.folder.split("/")[0] === area).map((t) => t.name),
      );
      const tree = new Map<string, { direct: number; features: { name: string; count: number }[] }>();
      const node = (p: string) => {
        if (!tree.has(p)) tree.set(p, { direct: 0, features: [] });
        return tree.get(p)!;
      };
      for (const f of areaFeatures) {
        const count = activeTasks(f.name);
        if ((!isActive(f) || count === 0) && f.name !== feature) continue;
        for (const p of projectsOf(f)) if (projectNames.has(p)) node(p).features.push({ name: f.name, count });
      }
      for (const t of work) {
        if (!isActive(t)) continue;
        for (const p of projectsOf(t)) if (projectNames.has(p)) node(p).direct++;
      }
      if (project && projectNames.has(project)) node(project);

      const projects = [...tree]
        .map(([name, n]) => ({
          name,
          features: n.features.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
          count: n.direct + n.features.reduce((sum, f) => sum + f.count, 0),
        }))
        .filter((p) => p.count > 0 || p.name === project)
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      return { folder: spaceFolder, projects, count: work.filter(isActive).length };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, areaFolders, project, feature, statuses]);

  // Navigation history stack for ⌘[ (back) and ⌘] (forward). Captures every piece of screen
  // state so popping back restores the exact previous screen (smart list, area, project, tab,
  // filter, list vs open task).
  type Place = {
    view: typeof view;
    folder: string | null;
    project: string | null;
    feature: string | null;
    projectTab: typeof projectTab;
    status: string | null;
    issueFilter: typeof issueFilter;
    smartList: SmartList | null;
    todayDay: string;
    projectFilter: string | null;
    inside: boolean;
    selected: string | null;
  };
  const effectiveSmartList: SmartList | null =
    smartList && view === "tasks" && !folder && !project && !feature && !status && issueFilter === "all" ? smartList : null;
  const place: Place = {
    view,
    folder,
    project,
    feature,
    projectTab,
    status,
    issueFilter,
    smartList: effectiveSmartList,
    todayDay,
    projectFilter,
    inside,
    selected: view === "tasks" && (inside || effectiveSmartList === "today") ? selected : null,
  };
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
    const stack = direction === "back" ? h.back : h.forward;
    if (!h.current) return;
    let target = stack.pop();
    while (target && JSON.stringify(target) === placeKey) target = stack.pop();
    if (!target) return;
    (direction === "back" ? h.forward : h.back).push(h.current);
    h.moving = true;
    h.replace = false;
    keepSelectionUntil.current = Date.now() + 500;
    if (target.selected !== selected) void flushSave();
    setView(target.view);
    setFolder(target.folder);
    setProject(target.project);
    setFeature(target.feature);
    setProjectTab(target.projectTab);
    setStatus(target.status);
    setIssueFilter(target.issueFilter);
    setSmartList(target.smartList);
    setTodayDay(target.todayDay);
    setProjectFilter(target.projectFilter);
    setInside(target.inside);
    setSelected(target.selected);
    if (target.project) setExpanded((prev) => new Set(prev).add(target.project!));
  }

  // When the task view's filter changes, open the first task of the new list, unless the open
  // task is still in it. Opening a specific task (dashboard, ⌘P, ⌘[ / ⌘]) keeps that task.
  const filterKey = JSON.stringify([view, folder, project, feature, status, issueFilter, query, smartList, visible.map((t) => t.path)]);
  useEffect(() => {
    if (Date.now() < keepSelectionUntil.current || view !== "tasks") return;
    if (selected && visible.some((t) => t.path === selected)) return;
    const first = visible[0]?.path ?? null;
    if (first === selected) return;
    if (inside || effectiveSmartList === "today") history.current.replace = true;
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
    setSmartList(null);
    if (page === "tasks") {
      setStatus(null);
      setIssueFilter("active");
    }
    setInside(false);
    setView(page);
  }

  /** The command palette (⌘K) actions. Task commands act on the open task in the task view. */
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
        { id: "scheduled:clear", group: g, label: "Scheduled: Clear", keywords: "remove scheduled date schedule none", run: () => setTaskProperty(task, "scheduled", null) },
        { id: "obsidian", group: g, label: "Open in Obsidian", hint: "o", run: () => openInObsidian(task) },
        { id: "duplicate", group: g, label: "Duplicate task", hint: "c", keywords: "copy clone", run: () => void duplicateTask(task) },
        { id: "delete", group: g, label: "Delete task", hint: "d", keywords: "trash remove", run: () => void deleteTask(task) },
      );
    }
    cmds.push(
      { id: "new", group: "Create", label: "New task", hint: "n", keywords: "add create", run: () => setDialog("new") },
      { id: "new-feature", group: "Create", label: "New feature", keywords: "add create feature", run: () => setDialog("feature") },
      { id: "go:today", group: "Go to", label: "Today", hint: "⌘D", keywords: "home today", run: () => openSmartList("today") },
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
          setFolder(f);
          setProject(null);
          setFeature(null);
        },
      });
    cmds.push({
      id: "editor:vim",
      group: "Editor",
      label: "Toggle Vim mode",
      hint: vimMode ? "On" : "Off",
      keywords: "vim keybindings modal editor",
      run: () => setVimMode((v) => !v),
    });
    cmds.push({ id: "reload", group: "Vault", label: "Reload vault", hint: "⌘R", keywords: "refresh disk", run: () => vaultPath && void load(vaultPath) });
    cmds.push({ id: "help", group: "Help", label: "Keyboard shortcuts", hint: "?", run: () => setDialog("help") });
    return cmds;
  }

  /** ⌘P task search: titles that contain every typed word. */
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
    // Text fields and the editor keep their own undo.
    const edit = undoRedo(event);
    if (edit) {
      event.preventDefault();
      undoProperty(edit);
      return;
    }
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
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.code === "BracketLeft" || event.code === "BracketRight" || event.key === "[" || event.key === "]")
    ) {
      if (!vault || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      go(event.code === "BracketLeft" || event.key === "[" ? "back" : "forward");
      return;
    }
    // ⌘1 Today, ⌘2 Scheduled, ⌘3 Issues, ⌘4 Active. Work everywhere, also in the editor.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && /^Digit[1-4]$/.test(event.code)) {
      if (!vault || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      const idx = event.code.slice(5);
      if (idx === "1") openSmartList("today");
      else if (idx === "2") openSmartList("scheduled");
      else if (idx === "3") openIssueList("all");
      else if (idx === "4") openIssueList("active");
      return;
    }
    // ⌘D opens Today. Works everywhere, also in the editor and search box.
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "d") {
      if (!vault) return;
      event.preventDefault();
      setDialog(null);
      openSmartList("today");
      return;
    }
    // ⌘N opens a new task. Works everywhere, also in the editor and search box.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "n") {
      if (!vault) return;
      event.preventDefault();
      if (!document.querySelector("dialog[open]")) setDialog("new");
      return;
    }
    // ⌘P searches tasks, ⌘K searches actions. Work everywhere, also in the editor.
    const paletteKey = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : "";
    const paletteMode: Palette | null = paletteKey === "p" ? "tasks" : paletteKey === "k" ? "actions" : null;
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
      (inside || smartList === "today") &&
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
    // 1 / 2 / 3: this area's dashboard, tasks, and projects. ⌘D is Today.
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
      const rows = smartList === "today" ? visible : issueGroups.flatMap((g) => (collapsedGroups.has(g.status) ? [] : g.tasks));
      const i = rows.findIndex((t) => t.path === (hoverPath ?? selected));
      const from = i === -1 ? (step > 0 ? -1 : rows.length) : i;
      const next = rows[Math.min(Math.max(from + step, 0), Math.max(rows.length - 1, 0))];
      setHoverPath(null);
      setKeyboardNav(true);
      if (next) {
        selectTask(next.path);
        requestAnimationFrame(() =>
          document.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" }),
        );
      }
      return;
    }
    if (key === "Escape" && document.querySelector(".date-cal, .prop-menu")) return;
    if (key === "Escape" && inside && smartList !== "today") {
      event.preventDefault();
      setInside(false);
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      if (!inside && smartList !== "today") {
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
    if (key === "s" || key === "p") {
      event.preventDefault();
      if (key === "s") setStatusMenu((n) => n + 1);
      else setPriorityMenu((n) => n + 1);
    } else if (key === "o") {
      event.preventDefault();
      openInObsidian(current);
    } else if (key === "c") {
      event.preventDefault();
      void duplicateTask(current);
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
    <div
      className={`layout ${sidebarHidden ? "no-sidebar" : ""} ${sidebarScrolled ? "sidebar-scrolled" : ""} ${view === "tasks" && smartList === "today" ? "today-split" : ""} ${keyboardNav ? "keyboard-nav" : ""}`}
      onMouseMove={() => keyboardNav && setKeyboardNav(false)}
      style={{ "--sidebar-width": `${sidebarWidth}px`, "--today-width": `${todayWidth}px` } as React.CSSProperties}
    >
      <div className="titlebar" data-tauri-drag-region>
        <div className="titlebar-side" data-tauri-drag-region>
          <button
            type="button"
            className="titlebar-toggle"
            onClick={() => setSidebarHidden((hidden) => !hidden)}
            aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
            title={`${sidebarHidden ? "Show" : "Hide"} sidebar (⌘S)`}
          >
            <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden>
              <rect x="2" y="3" width="14" height="12" rx="3" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M7 3.5v11" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </button>
        </div>
        {view === "tasks" && smartList === "today" && (
          <div className="titlebar-pane titlebar-list" data-tauri-drag-region>
            <span className="titlebar-title">Today</span>
          </div>
        )}
        <div className="titlebar-pane" data-tauri-drag-region>
          {current && (inside || (view === "tasks" && smartList === "today")) ? (
            <span className="titlebar-title">
              {str(current.frontmatter?.issue) && <span className="titlebar-id">{str(current.frontmatter?.issue)}</span>}
              {str(current.frontmatter?.title) || current.name}
            </span>
          ) : view === "tasks" && smartList === "today" ? null : (
            vault && <span className="titlebar-title">{pageTitle}</span>
          )}
        </div>
      </div>
      <aside className="sidebar" onScroll={(e) => setSidebarScrolled(e.currentTarget.scrollTop > 0)}>
        {!vaultPath && (
          <button className="primary" onClick={pickVault}>
            Select Obsidian vault…
          </button>
        )}
        {vault && (
            <div className="side-cards" aria-label="Task lists">
              {(["today", "scheduled"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`side-card ${id} ${view === "tasks" && smartList === id ? "active" : ""}`}
                  onClick={() => openSmartList(id)}
                >
                  <span className="side-card-top">
                    <ListIcon id={id} />
                    <span className="side-card-count">{smartCounts.get(id) ?? 0}</span>
                  </span>
                  <span className="side-card-label">{SMART_LISTS.find((list) => list.id === id)?.label}</span>
                </button>
              ))}
              <button
                type="button"
                className={`side-card issues ${issuesOpen ? "active" : ""}`}
                onClick={() => openIssueList("all")}
              >
                <span className="side-card-top">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M8 4H6a2 2 0 0 0-2 2v2M16 4h2a2 2 0 0 1 2 2v2M8 20H6a2 2 0 0 1-2-2v-2M16 20h2a2 2 0 0 0 2-2v-2" />
                  </svg>
                  <span className="side-card-count">{issueCount}</span>
                </span>
                <span className="side-card-label">Issues</span>
              </button>
              <button
                type="button"
                className={`side-card active-list ${activeOpen ? "active" : ""}`}
                onClick={() => openIssueList("active")}
              >
                <span className="side-card-top">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
                  </svg>
                  <span className="side-card-count">{activeCount}</span>
                </span>
                <span className="side-card-label">Active</span>
              </button>
            </div>
        )}
        {vault && (
          <div
            className="filters"
            onClickCapture={(e) => {
              // A filter click shows the task view; opening or closing a dropdown does not.
              const target = e.target as HTMLElement;
              if (target.closest("button") && !target.closest(".chevron, [data-view], [data-toggle]")) setView("tasks");
            }}
          >
            <ul className="nav space-nav">
              {spaceProjects.map(({ folder: spaceFolder, projects, count: spaceCount }) => {
                const spaceOpen = !collapsedSpaces.has(spaceFolder);
                const spaceName = areaName(spaceFolder);
                const spaceActive = view === "area" && folder === spaceFolder;
                const toggleSpace = () => {
                  setCollapsedSpaces((prev) => {
                    const next = new Set(prev);
                    if (next.has(spaceFolder)) next.delete(spaceFolder);
                    else next.add(spaceFolder);
                    return next;
                  });
                };
                return (
                  <li key={spaceFolder} className="space-group">
                    <div className={`space-head ${spaceActive ? "active" : ""}`}>
                      <button
                        data-view="area"
                        className="space-head-main"
                        onClick={() => {
                          setInside(false);
                          setFolder(spaceFolder);
                          setProject(null);
                          setFeature(null);
                          setView("area");
                        }}
                        title={spaceFolder}
                      >
                        <SpaceIcon name={spaceName} />
                        <span className="space-head-name">{spaceName}</span>
                      </button>
                      <button
                        className="chevron"
                        onClick={toggleSpace}
                        aria-expanded={spaceOpen}
                        aria-label={spaceOpen ? `Collapse ${spaceName}` : `Expand ${spaceName}`}
                      >
                        <svg viewBox="0 0 12 12" width="10" height="10" className={spaceOpen ? "open" : ""} aria-hidden>
                          <path d="M2.2 4.1 6 8.1 9.8 4.1" fill="currentColor" />
                        </svg>
                      </button>
                      <span className="space-head-count">{spaceCount}</span>
                    </div>
                    {spaceOpen && (
                      <ul className="nav sub">
                        {projects.map((p) => {
                          const open = expanded.has(p.name);
                          return (
                            <li key={p.name}>
                              <div className="tree-row">
                                {p.features.length > 0 && (
                                  <button
                                    className="chevron"
                                    onClick={() => toggleExpanded(p.name)}
                                    aria-label={open ? "Collapse" : "Expand"}
                                  >
                                    <svg viewBox="0 0 16 16" width="12" height="12" className={open ? "open" : ""} aria-hidden>
                                      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                  </button>
                                )}
                                <button
                                  className={project === p.name && !feature ? "active" : ""}
                                  onClick={() => selectProject(p.name)}
                                  title={p.name}
                                >
                                  <span className="ellipsis">{p.name}</span>
                                  <span className="count">{p.count}</span>
                                </button>
                              </div>
                              {open && (
                                <ul className="nav sub">
                                  {p.features.map((feat) => {
                                    const fs = splitProject(feat.name);
                                    const note = vault.tasks.find((t) => t.name === feat.name && isFeature(t));
                                    return (
                                      <li key={feat.name}>
                                        <button
                                          className={feature === feat.name ? "active" : ""}
                                          onClick={() => selectFeature(p.name, feat.name)}
                                          title={feat.name}
                                        >
                                          <span
                                            className="dot"
                                            style={{ background: note ? statusInfo(statusOf(note))?.color ?? "#888" : "#888" }}
                                          />
                                          <span className="ellipsis">{fs.name}</span>
                                          <span className="count">{feat.count}</span>
                                        </button>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                        {projects.length === 0 && <li className="muted pad-sm">No ongoing projects.</li>}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </aside>
      {!sidebarHidden && (
        <div
          className="sidebar-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={220}
          aria-valuemax={480}
          aria-valuenow={sidebarWidth}
          onPointerDown={(e) => startResize(e, sidebarWidth, 220, 480, setSidebarWidth)}
        />
      )}
      {view === "tasks" && smartList === "today" && (
        <div
          className="today-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Today list"
          aria-valuemin={300}
          aria-valuemax={720}
          aria-valuenow={todayWidth}
          onPointerDown={(e) => startResize(e, todayWidth, 300, 720, setTodayWidth)}
        />
      )}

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
            onAllTasks={(tab) => {
              // The list, not the last opened task: openFromDashboard leaves `inside` on.
              setInside(false);
              setQuery("");
              setView("tasks");
              setProject(null);
              setFeature(null);
              if (tab === "completed") {
                setStatus(statuses.find((s) => s.isCompleted)?.value ?? "done");
              } else {
                setStatus(null);
                setIssueFilter("active");
              }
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
      ) : view === "tasks" && project && !feature && !inside && vault ? (
        <ProjectOverview
          tasks={vault.tasks}
          projectName={project}
          statuses={statuses}
          priorities={priorities}
          properties={(() => {
            const note = vault.tasks.find((t) => t.name === project && isProjectNote(t));
            if (!note) return null;
            const created = str(note.frontmatter?.dateCreated).slice(0, 10);
            return (
              <>
                <PropSelect
                  label="Status"
                  icon={<StatusIcon value={statusOf(note)} done={isDone(note)} color={statusInfo(statusOf(note))?.color} />}
                  value={statusOf(note) === NO_STATUS ? "" : statusOf(note)}
                  options={statuses}
                  placeholder="Change status..."
                  renderIcon={(option) => (
                    <StatusIcon value={option.value} done={!!option.isCompleted || option.value === "done"} color={option.color} />
                  )}
                  onChange={(v) => setTaskProperty(note, "status", v)}
                />
                <PropSelect
                  label="Priority"
                  icon={<PriorityIcon weight={priorityInfo(str(note.frontmatter?.priority))?.weight ?? 0} />}
                  value={str(note.frontmatter?.priority)}
                  options={[...priorities].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))}
                  placeholder="Change priority to..."
                  renderIcon={(option) => <PriorityIcon weight={option.weight ?? 0} />}
                  onChange={(v) => setTaskProperty(note, "priority", v)}
                />
                {isDay(created) && (
                  <div className="prop-item" aria-label="Created date">
                    <CalendarIcon />
                    <span className="date-name">Created</span>
                    <span>{propDay(created)}</span>
                  </div>
                )}
                {(["contexts", "tags"] as const).map(
                  (k) =>
                    list(note.frontmatter?.[k]).length > 0 && (
                      <PropRow key={k} icon={<TagIcon />} label={k === "tags" ? "Tags" : "Contexts"} value={list(note.frontmatter?.[k]).map(wikiText).join(", ")} />
                    ),
                )}
              </>
            );
          })()}
          onOpenTask={(t) => {
            selectTask(t.path);
            setInside(true);
          }}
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
          onOpenNote={openWikiLink}
          onOpenUrl={openWebLink}
          loadImage={loadImage}
        />
      ) : (
        <>
        {(smartList === "today" || (inside && current)) && (
      <main className={smartList === "today" ? "detail" : "detail full"}>
        {current ? (
          <article>
            <div className="detail-head">
              <TitleField
                title={str(current.frontmatter?.title) || current.name}
                onCommit={(title) => void renameTaskTitle(current, title)}
              />
              <span className={`save-state ${saveState === "error" ? "bad" : ""}`}>
                {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "error" ? "Not saved" : ""}
              </span>
            </div>
            {saveError && <div className="error">{saveError}</div>}
            <div className="prop-strip">
              <PropSelect
                label="Status"
                icon={<StatusIcon value={statusOf(current)} done={isDone(current)} color={statusInfo(statusOf(current))?.color} />}
                value={statusOf(current) === NO_STATUS ? "" : statusOf(current)}
                options={statuses}
                placeholder="Change status..."
                shortcut="S"
                openRequest={statusMenu}
                renderIcon={(option) => (
                  <StatusIcon value={option.value} done={!!option.isCompleted || option.value === "done"} color={option.color} />
                )}
                onChange={(v) => setTaskProperty(current, "status", v)}
              />
              <PropSelect
                label="Priority"
                icon={<PriorityIcon weight={priorityInfo(str(current.frontmatter?.priority))?.weight ?? 0} />}
                value={str(current.frontmatter?.priority)}
                options={[...priorities].sort((a, b) => {
                  const aw = a.weight ?? 0;
                  const bw = b.weight ?? 0;
                  if (aw === 0) return -1;
                  if (bw === 0) return 1;
                  return bw - aw;
                })}
                placeholder="Change priority to..."
                shortcut="P"
                openRequest={priorityMenu}
                menuKey={(option, index) =>
                  (option.weight ?? 0) === 0 ? "0" : String(priorities.some((item) => (item.weight ?? 0) === 0) ? index : index + 1)
                }
                renderIcon={(option) => <PriorityIcon weight={option.weight ?? 0} />}
                onChange={(v) => setTaskProperty(current, "priority", v)}
              />
              <DateField
                name="Scheduled"
                label="Scheduled date"
                value={str(current.frontmatter?.scheduled).slice(0, 10)}
                onChange={(value) => setTaskProperty(current, "scheduled", value)}
              />
              {isDay(str(current.frontmatter?.dateCreated).slice(0, 10)) && (
                <div className="prop-item" aria-label="Created date">
                  <CalendarIcon />
                  <span className="date-name">Created</span>
                  <span>{propDay(str(current.frontmatter?.dateCreated).slice(0, 10))}</span>
                </div>
              )}
              {isDone(current) && (
                <div className="prop-item" aria-label="Completed">
                  <CheckIcon />
                  <span className="date-name">Completed</span>
                  <span>
                    {propDay(
                      [str(current.frontmatter?.due), str(current.frontmatter?.completedDate)]
                        .map((day) => day.slice(0, 10))
                        .find(isDay) || "",
                    )}
                  </span>
                </div>
              )}
              {projectsOf(current).map((name) => (
                <button key={name} type="button" className="prop-item prop-link" aria-label={`Project ${name}`} onClick={() => openLinkedProject(name)}>
                  <span className="prop-dot" style={{ background: projectColor(name) }} />
                  {name}
                </button>
              ))}
              {(["contexts", "tags"] as const).map(
                (k) =>
                  list(current.frontmatter?.[k]).length > 0 && (
                    <PropRow key={k} icon={<TagIcon />} label={k === "tags" ? "Tags" : "Contexts"} value={list(current.frontmatter?.[k]).map(wikiText).join(", ")} />
                  ),
              )}
            </div>
            <LiveEditor
              key={`${current.path}#${loadCount}`}
              initial={current.body}
              autoFocus={focusNote.current?.path === current.path && Date.now() < focusNote.current.until}
              onChange={(text) => queueSave(current.path, text)}
              onOpenNote={openWikiLink}
              onOpenUrl={openWebLink}
              loadImage={(target) => loadImage(current.path, target)}
              saveImage={(name, bytes) => saveImage(current.path, name, bytes)}
              copyImage={(target) => copyImage(current.path, target)}
              vaultFiles={vaultFiles}
              vimMode={vimMode}
            />
          </article>
        ) : (
          <p className="muted empty">{vault ? "Select a task." : ""}</p>
        )}
      </main>
        )}
        {(smartList === "today" || !(inside && current)) && (
      <section className="issue-board" onMouseLeave={() => setHoverPath(null)}>
        {/* Only features have tabs; a project shows its issues on its overview. */}
        {project && feature && (
          <ProjectTabs
            tab="issues"
            onChange={(tab) => {
              setProjectTab(tab);
              setInside(false);
            }}
          />
        )}
        {!feature && !smartList && <div className="issue-filters" role="tablist">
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
                setIssueFilter(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>}
        {smartList === "today" ? (
          <TodayHead
            day={todayDay}
            onPick={setTodayDay}
            hasTasks={(d) => (vault?.tasks ?? []).some((t) => inTodayList(t, d, isDone))}
          />
        ) : smartList === "scheduled" ? (
          <header className="scheduled-head">
            <h1>Scheduled</h1>
          </header>
        ) : listPage ? null : (
        <header className="issue-head">
          <div>
            <p className="issue-crumb">
              <span>{folder ? folderLabel(folder) : "Tasks"}</span>
              <span className="muted">›</span>
              <span>
                {smartList
                  ? SMART_LISTS.find((l) => l.id === smartList)?.label
                  : project
                    ? splitProject(project).name
                    : feature
                      ? splitProject(feature).name
                      : "All tasks"}
              </span>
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
                className={`project-filter ${projectFilter ? "set" : ""}`}
                aria-label="Filter by project"
                value={projectFilter ?? ""}
                onChange={(e) => setProjectFilter(e.target.value || null)}
              >
                <option value="">All projects</option>
                {projectOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
        </header>
        )}
        {error && <div className="error">{error}</div>}
        {loading && <p className="muted pad">Loading tasks…</p>}
        {!vaultPath && <p className="muted pad">Select your Obsidian vault to see your TaskNotes.</p>}
        {vault && !loading && vault.folders.length === 0 && <p className="muted pad">This vault has no TaskNotes folders.</p>}
        <div className={smartList === "today" ? "today-list" : "issue-groups"}>
          {smartList === "today"
            ? visible.map((t) => {
                const fm = t.frontmatter;
                const root = owningProject(projectsOf(t)[0] ?? "", vault?.tasks ?? []);
                const projectName = root?.note.name;
                const due = isDay(fm?.due) ? String(fm?.due).slice(0, 10) : "";
                const scheduled = isDay(fm?.scheduled) ? String(fm?.scheduled).slice(0, 10) : "";
                const when = due || scheduled;
                const mark = hoverPath ? t.path === hoverPath : t.path === selected;
                const done = isDone(t);
                const weight = priorityInfo(str(fm?.priority))?.weight ?? 0;
                return (
                  <button
                    key={t.path}
                    data-path={t.path}
                    className={`today-row ${mark ? "active" : ""} ${done ? "done" : ""}`}
                    onMouseEnter={() => !keyboardNav && setHoverPath(t.path)}
                    onClick={() => selectTask(t.path)}
                  >
                    <span
                      className="today-check"
                      title={statusOf(t) === "to-do" ? "Start" : statusOf(t) === "in-progress" ? "Mark done" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        const value = statusOf(t);
                        const next = value === "to-do" ? "in-progress" : value === "in-progress" ? "done" : null;
                        if (next) setTaskProperty(t, "status", next);
                        selectTask(t.path);
                      }}
                    >
                      <StatusIcon value={statusOf(t)} done={done} color={statusInfo(statusOf(t))?.color} />
                    </span>
                    <span className="today-body">
                      <span className="today-title">{str(fm?.title) || t.name}</span>
                      {(str(fm?.issue) || when || weight >= 3 || projectName) && (
                        <span className="today-meta">
                          {str(fm?.issue) && <span className="today-id">{str(fm?.issue)}</span>}
                          {when && (
                            <span className={`today-date ${daysFromToday(when) < 0 ? "late" : daysFromToday(when) === 0 ? "now" : ""}`}>
                              {due ? <FlagIcon /> : <CalendarIcon />}
                              {relativeDay(when)}
                            </span>
                          )}
                          {weight >= 3 && <PriorityIcon weight={weight} />}
                          {projectName && (
                            <span className="today-project" title={projectName}>
                              <span className="today-project-dot" style={{ background: projectColor(projectName) }} />
                              <span className="ellipsis">{projectName}</span>
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })
            : issueDropGroups.map((group) => {
            const info = statusInfo(group.status);
            const open = !collapsedGroups.has(group.status);
            const done = info?.isCompleted ?? group.status === "done";
            return (
              <section
                key={group.status}
                data-status={group.status}
                className={`issue-section ${dropStatus === group.status ? "drop" : ""}`}
              >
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
                {dragPath && group.tasks.length === 0 && <p className="issue-drop-hint">Drop here</p>}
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
                        className={`issue-row ${mark ? "active" : ""} ${isDone(t) ? "done" : ""} ${dragPath === t.path ? "dragging" : ""}`}
                        onMouseEnter={() => !keyboardNav && setHoverPath(t.path)}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          issueDragged.current = false;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          issuePointer.current = { path: t.path, x: e.clientX, y: e.clientY, active: false };
                        }}
                        onPointerMove={(e) => {
                          const drag = issuePointer.current;
                          if (!drag || drag.path !== t.path) return;
                          if (!drag.active && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
                          drag.active = true;
                          issueDragged.current = true;
                          setDragPath(t.path);
                          setDragPoint({ x: e.clientX, y: e.clientY });
                          const status = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-status]")?.getAttribute("data-status") ?? null;
                          setDropStatus(status);
                        }}
                        onPointerUp={(e) => {
                          const drag = issuePointer.current;
                          issuePointer.current = null;
                          if (!drag?.active) return;
                          const status = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-status]")?.getAttribute("data-status");
                          const task = vault?.tasks.find((item) => item.path === drag.path);
                          setDragPath(null);
                          setDropStatus(null);
                          setDragPoint(null);
                          if (task && status && statusOf(task) !== status) setTaskProperty(task, "status", status === NO_STATUS ? "" : status);
                          requestAnimationFrame(() => {
                            issueDragged.current = false;
                          });
                        }}
                        onPointerCancel={() => {
                          issuePointer.current = null;
                          setDragPath(null);
                          setDropStatus(null);
                          setDragPoint(null);
                        }}
                        onClick={() => {
                          if (issueDragged.current) return;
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
          {vault && !loading && visible.length === 0 && (
            <p className="muted pad">{smartList === "today" ? "All caught up!" : "No tasks match."}</p>
          )}
        </div>
        {(() => {
          const task = dragPath && dragPoint ? vault?.tasks.find((t) => t.path === dragPath) : null;
          if (!task || !dragPoint) return null;
          const fm = task.frontmatter;
          const moving = dropStatus !== null && dropStatus !== statusOf(task);
          return (
            <IssueDragPreview
              point={dragPoint}
              issue={str(fm?.issue)}
              title={str(fm?.title) || task.name}
              priority={<PriorityIcon weight={priorityInfo(str(fm?.priority))?.weight ?? 0} />}
              status={<StatusIcon value={statusOf(task)} done={isDone(task)} color={statusInfo(statusOf(task))?.color} />}
              target={moving ? (statusInfo(dropStatus)?.label ?? (dropStatus === NO_STATUS ? "No status" : dropStatus)) : null}
            />
          );
        })()}
      </section>
        )}
        </>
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

/** "2026-12-25" → "Dec 25". */
function propDay(day: string) {
  if (!isDay(day)) return "";
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Icon, name, and a clickable day. Backspace, Delete, and the clear button remove the date. */
function DateField({
  name,
  label,
  value,
  onChange,
}: {
  name: string;
  label: string;
  value: string;
  onChange: (value: string | null) => void;
}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const start = day ? new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, 1) : new Date();
  const [cursor, setCursor] = useState(() => new Date(start.getFullYear(), start.getMonth(), 1));

  useEffect(() => {
    if (!open) return;
    const base = day ? new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, 1) : new Date();
    setCursor(new Date(base.getFullYear(), base.getMonth(), 1));
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, day]);

  const today = localDate();
  const cells = monthCells(cursor.getFullYear(), cursor.getMonth());

  return (
    <span
      className={`prop-item date-field prop-menu-anchor ${open ? "open" : ""}`}
      ref={root}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest(".date-clear, .date-cal")) return;
        setOpen((was) => !was);
      }}
    >
      <button
        type="button"
        className="date-hit"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((was) => !was);
        }}
      >
        <CalendarIcon />
        <span className="date-name">{name}</span>
        <span className="date-display">{day ? propDay(day) : "—"}</span>
      </button>
      {day && (
        <button type="button" className="date-clear" aria-label={`Clear ${label.toLowerCase()}`} title={`Clear ${label.toLowerCase()}`} onClick={() => onChange(null)}>
          <svg viewBox="0 0 12 12" aria-hidden>
            <path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {open && (
        <div className="date-cal" role="dialog" aria-label={label}>
          <div className="date-cal-head">
            <span>{cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
            <button type="button" aria-label="Previous month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}>
              ‹
            </button>
            <button type="button" aria-label="Next month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}>
              ›
            </button>
          </div>
          <div className="date-cal-week">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
          <div className="date-cal-grid">
            {cells.map((cell) => {
              const id = isoDay(cell);
              const outside = cell.getMonth() !== cursor.getMonth();
              return (
                <button
                  key={id}
                  type="button"
                  className={`date-cal-day ${outside ? "out" : ""} ${id === today ? "today" : ""} ${id === day ? "on" : ""}`}
                  onClick={() => {
                    onChange(id);
                    setOpen(false);
                  }}
                >
                  {cell.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </span>
  );
}

/** The card that follows the pointer while an issue row is dragged, and what dropping it does. */
function IssueDragPreview({
  point,
  issue,
  title,
  priority,
  status,
  target,
}: {
  point: { x: number; y: number };
  issue: string;
  title: string;
  priority: React.ReactNode;
  status: React.ReactNode;
  target: string | null;
}) {
  return (
    <>
      <div className="issue-drag-chip" style={{ left: point.x + 14, top: point.y - 16 }} aria-hidden>
        {priority}
        {issue && <span className="issue-drag-id">{issue}</span>}
        {status}
        <span className="issue-drag-title">{title}</span>
      </div>
      {target && (
        <div className="issue-drag-hint" style={{ left: point.x - 24, top: point.y + 26 }} aria-hidden>
          <span className="issue-drag-hint-side">List grouped by Status</span>
          <span className="issue-drag-hint-main">
            Drop to move to <strong>{target}</strong>
          </span>
        </div>
      )}
    </>
  );
}

/** Sidebar icon for a space, matching the dashboard area colors. */
function SpaceIcon({ name }: { name: string }) {
  const n = name.toLowerCase();
  const look = /dev|code/.test(n)
    ? { color: "var(--violet)", path: "m9 7-5 5 5 5M15 7l5 5-5 5M13.5 5l-3 14" }
    : /writ|brain|note/.test(n)
      ? { color: "var(--blue)", path: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9 3v18" }
      : /life|home|personal/.test(n)
        ? { color: "var(--green)", path: "M5 19c0-8 5-13 14-14 0 9-5 14-13 14zM5 19l7-7" }
        : { color: "var(--muted)", path: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" };
  return (
    <svg className="space-head-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={look.color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={look.path} />
    </svg>
  );
}

/** "2026-12-25" for a local date. */
function isoDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Six Sunday-first weeks covering the month, including the days around it. */
function monthCells(year: number, month: number) {
  const start = new Date(year, month, 1).getDay();
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - start + i));
}

/** An icon and the current value. A click opens a menu to change the property. */
function PropSelect({
  label,
  icon,
  value,
  options,
  placeholder,
  shortcut,
  openRequest = 0,
  menuKey,
  renderIcon,
  onChange,
}: {
  label: string;
  icon: React.ReactNode;
  value: string;
  options: Option[];
  placeholder: string;
  shortcut?: string;
  /** Bumped to open the menu from a keyboard shortcut. */
  openRequest?: number;
  /** The number shown on a row, and the key that picks it. Defaults to 1, 2, 3… */
  menuKey?: (option: Option, index: number) => string;
  renderIcon: (option: Option) => React.ReactNode;
  onChange: (value: string) => void;
}) {
  const all = value && !options.some((o) => o.value === value) ? [...options, { value, label: value, color: "#888" }] : options;
  const current = all.find((o) => o.value === value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const shown = all.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    if (!openRequest) return;
    setOpen(true);
  }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const index = all.findIndex((o) => o.value === value);
    setActive(index < 0 ? 0 : index);
    const id = requestAnimationFrame(() => search.current?.focus());
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("pointerdown", close);
    };
  }, [open]);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <span className={`prop-item prop-menu-anchor ${open ? "open" : ""}`} ref={root}>
      <button
        type="button"
        className="prop-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        {icon}
        <span>{current?.label ?? "—"}</span>
      </button>
      {open && (
        <div className="prop-menu" role="listbox" aria-label={label}>
          <label className="prop-menu-search">
            <input
              ref={search}
              value={query}
              placeholder={placeholder}
              aria-label={placeholder}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setOpen(false);
                  return;
                }
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  if (shown.length === 0) return;
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setActive((i) => (i + step + shown.length) % shown.length);
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (shown[active]) choose(shown[active].value);
                  return;
                }
                if (!query && /^[0-9]$/.test(e.key)) {
                  const option = shown.find((item, index) => (menuKey?.(item, index) ?? String(index + 1)) === e.key);
                  if (!option) return;
                  e.preventDefault();
                  choose(option.value);
                }
              }}
            />
            {shortcut && <kbd>{shortcut}</kbd>}
          </label>
          <div className="prop-menu-list">
            {shown.map((option, index) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                className={`prop-menu-row ${index === active ? "on" : ""}`}
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(option.value)}
              >
                {renderIcon(option)}
                <span>{option.label}</span>
                {option.value === value && (
                  <svg className="prop-menu-check" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                    <path d="M2.5 7.2 5.6 10.2 11.5 3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
                {index < 9 && <span className="prop-menu-key">{menuKey?.(option, index) ?? index + 1}</span>}
              </button>
            ))}
            {shown.length === 0 && <p className="prop-menu-empty">No matches</p>}
          </div>
        </div>
      )}
    </span>
  );
}

/** Filename for a note title: the same character replacements as a new task. */
function noteFileName(title: string) {
  return title.replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();
}

/** "Buy milk" → "Buy milk copy", then "Buy milk copy 2" when that name is taken. */
function copyNoteName(base: string, tasks: Task[]) {
  const taken = new Set(tasks.map((t) => t.name.toLowerCase()));
  const root = noteFileName(base).replace(/ copy(?: \d+)?$/i, "") || "Task";
  const first = `${root} copy`;
  if (!taken.has(first.toLowerCase())) return first;
  let n = 2;
  while (taken.has(`${root} copy ${n}`.toLowerCase())) n++;
  return `${root} copy ${n}`;
}

/** Next issue number for a project code: one past the highest issue or the project's taskCount. */
function nextIssueNumber(code: string, tasks: Task[]) {
  let max = 0;
  const issueRe = new RegExp(`^${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)$`);
  for (const t of tasks) {
    const issue = str(t.frontmatter?.issue).match(issueRe);
    if (issue) max = Math.max(max, Number(issue[1]));
    if (!isProjectNote(t)) continue;
    const own = str(t.frontmatter?.["project-id"]) || splitProject(t.name).code;
    if (own === code) max = Math.max(max, Number(str(t.frontmatter?.taskCount)) || 0);
  }
  return max + 1;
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
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(title), [title]);
  // A long title wraps: the field grows to fit its lines.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el.parentElement ?? el);
    return () => observer.disconnect();
  }, [value]);
  return (
    <textarea
      ref={field}
      rows={1}
      className="title-input"
      aria-label="Task title"
      value={value}
      onChange={(e) => setValue(e.target.value.replace(/\n/g, " "))}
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

function PropRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="prop-item" aria-label={label}>
      {icon}
      {value && <span>{value}</span>}
    </div>
  );
}

/** Sunday-first week containing `day`, as on the iPhone Today strip. */
function weekOf(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const start = new Date(date);
  start.setDate(date.getDate() - date.getDay());
  return Array.from({ length: 7 }, (_, i) => {
    const next = new Date(start);
    next.setDate(start.getDate() + i);
    return localDate(next);
  });
}

function shiftDay(day: string, days: number) {
  const [y, m, d] = day.split("-").map(Number);
  return localDate(new Date(y, m - 1, d + days));
}

function TodayHead({ day, onPick, hasTasks }: { day: string; onPick: (day: string) => void; hasTasks: (day: string) => boolean }) {
  const today = localDate();
  const [y, m, dNum] = day.split("-").map(Number);
  const selected = new Date(y, m - 1, dNum);
  const weekday = selected.toLocaleDateString(undefined, { weekday: "short" });
  const monthDay = selected.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  const year = selected.getFullYear();
  return (
    <header className="today-head">
      <div className="today-head-top">
        <button
          type="button"
          className="today-title-btn"
          onClick={() => onPick(today)}
          title={day === today ? "Today" : "Jump to today"}
        >
          <h1>{weekday}</h1>
          {day === today && <span className="today-accent-dot" aria-hidden />}
        </button>
        <div className="today-date-meta">
          <span className="today-month-day">{monthDay}</span>
          <span className="today-year">{year}</span>
        </div>
      </div>
      <div className="today-week-row">
        <button type="button" className="today-week-btn" aria-label="Previous week" onClick={() => onPick(shiftDay(day, -7))}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M10 3.5 5.5 8 10 12.5" />
          </svg>
        </button>
        <div className="today-week" role="tablist" aria-label="Day">
          {weekOf(day).map((d) => {
            const date = new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
            return (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={d === day}
                className={`today-day ${d === day ? "on" : ""} ${d === today ? "is-today" : ""}`}
                onClick={() => onPick(d)}
              >
                <span className="today-dom">{date.getDate()}</span>
                <span className="today-dow">{date.toLocaleDateString(undefined, { weekday: "short" }).toUpperCase()}</span>
                <span className={`today-dot ${hasTasks(d) ? "show" : ""}`} aria-hidden />
              </button>
            );
          })}
        </div>
        <button type="button" className="today-week-btn" aria-label="Next week" onClick={() => onPick(shiftDay(day, 7))}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 3.5 10.5 8 6 12.5" />
          </svg>
        </button>
      </div>
    </header>
  );
}

function CalendarIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.5 6.5h11M5.5 2.5v2M10.5 2.5v2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.2 8.2 7.1 10.1 10.9 6.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TagIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d="M2.8 8.4 8.2 3h4.3v4.3L7.1 12.7a1.2 1.2 0 0 1-1.7 0L2.8 10.1a1.2 1.2 0 0 1 0-1.7Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="10.4" cy="5.6" r="0.7" fill="currentColor" />
    </svg>
  );
}

function FlagIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
      <path d="M4 2.5v11M4 3.2h7.2L9.6 6l1.6 2.8H4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default App;
