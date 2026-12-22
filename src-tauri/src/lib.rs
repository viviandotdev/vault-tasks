use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Serialize)]
struct Task {
    /// Absolute path on disk.
    path: String,
    /// Path relative to the vault root.
    rel: String,
    /// TaskNotes folder (relative to the vault) that holds this note.
    folder: String,
    /// File name without the .md extension.
    name: String,
    /// Parsed YAML frontmatter, or null when there is none or it is invalid.
    frontmatter: Value,
    /// Raw text before the body: the "---" frontmatter block, or "" when there is none.
    head: String,
    /// Markdown body after the frontmatter.
    body: String,
    /// Last-modified time in ms since the epoch, used to detect outside edits before a save.
    mtime: u64,
}

#[derive(Serialize)]
struct Vault {
    folders: Vec<String>,
    tasks: Vec<Task>,
    /// `.obsidian/plugins/tasknotes/data.json`, when it exists.
    settings: Value,
}

fn is_markdown(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()),
        Some(ref e) if e == "md" || e == "markdown"
    )
}

fn is_hidden(path: &Path) -> bool {
    path.file_name()
        .map(|n| n.to_string_lossy().starts_with('.'))
        .unwrap_or(false)
}

/// Find every folder whose name contains `needle` (lower case), e.g. "tasknotes" or "projects".
fn find_folders(dir: &Path, needle: &str, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_hidden(&path) || !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name.contains(needle) {
            out.push(path);
        } else {
            find_folders(&path, needle, out);
        }
    }
}

fn collect_md(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            collect_md(&path, out);
        } else if ft.is_file() && is_markdown(&path) {
            out.push(path);
        }
    }
}

/// Split "---\n<yaml>\n---\n<body>" into (frontmatter, body).
fn split_frontmatter(text: &str) -> (Value, String) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return (Value::Null, text.to_string());
    };
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            let yaml = &rest[..offset];
            let body = &rest[offset + line.len()..];
            let fm = serde_yaml::from_str::<Value>(yaml).unwrap_or(Value::Null);
            return (fm, body.to_string());
        }
        offset += line.len();
    }
    (Value::Null, text.to_string())
}

fn rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

fn read_note(root: &Path, folder: &Path, path: &Path) -> Option<Task> {
    let text = fs::read_to_string(path).ok()?;
    let (frontmatter, body) = split_frontmatter(&text);
    let head = text[..text.len() - body.len()].to_string();
    Some(Task {
        head,
        mtime: mtime_ms(path),
        rel: rel(root, path),
        folder: rel(root, folder),
        name: path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        frontmatter,
        body,
    })
}

/// Does the frontmatter list this tag ("tags: [project]" or "tags: project")?
fn has_tag(frontmatter: &Value, tag: &str) -> bool {
    let matches = |v: &Value| v.as_str().map(|s| s.trim_start_matches('#') == tag).unwrap_or(false);
    match &frontmatter["tags"] {
        Value::Array(items) => items.iter().any(matches),
        v => matches(v),
    }
}

/// Load every note in every TaskNotes folder of an Obsidian vault, plus its project notes.
#[tauri::command]
fn load_vault(vault: String) -> Result<Vault, String> {
    let root = PathBuf::from(&vault);
    if !root.is_dir() {
        return Err(format!("Not a folder: {vault}"));
    }

    let mut folders = Vec::new();
    find_folders(&root, "tasknotes", &mut folders);
    folders.sort();

    let mut tasks = Vec::new();
    for folder in &folders {
        let mut files = Vec::new();
        collect_md(folder, &mut files);
        tasks.extend(files.iter().filter_map(|p| read_note(&root, folder, p)));
    }

    // Project notes (tagged "project") live outside the TaskNotes folders, e.g. "Develop/40 Projects".
    let mut project_folders = Vec::new();
    find_folders(&root, "projects", &mut project_folders);
    for folder in &project_folders {
        let mut files = Vec::new();
        collect_md(folder, &mut files);
        tasks.extend(
            files
                .iter()
                .filter_map(|p| read_note(&root, folder, p))
                .filter(|t| has_tag(&t.frontmatter, "project")),
        );
    }

    let settings = fs::read_to_string(root.join(".obsidian/plugins/tasknotes/data.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);

    Ok(Vault {
        folders: folders.iter().map(|f| rel(&root, f)).collect(),
        tasks,
        settings,
    })
}

fn mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// True when the file differs from the version the app last read or wrote. A new mtime alone
/// is not a change when the text is still `expected_content`: iCloud and Obsidian touch new
/// notes a moment after the app creates them, without changing the text.
fn changed_on_disk(path: &Path, expected_mtime: u64, expected_content: Option<&str>) -> bool {
    if mtime_ms(path) == expected_mtime {
        return false;
    }
    match expected_content {
        Some(expected) => fs::read_to_string(path).map(|text| text != expected).unwrap_or(true),
        None => true,
    }
}

/// Write a task note. Refuses when the file changed on disk since the app last read or wrote
/// it: see `changed_on_disk`. Returns the new mtime.
#[tauri::command]
fn save_task(path: String, content: String, expected_mtime: u64, expected_content: Option<String>) -> Result<u64, String> {
    let p = PathBuf::from(&path);
    if !is_markdown(&p) || !p.is_file() {
        return Err(format!("Not an existing markdown file: {path}"));
    }
    if changed_on_disk(&p, expected_mtime, expected_content.as_deref()) {
        return Err("The file changed on disk. Reload the vault (↻) before you edit it again.".into());
    }
    fs::write(&p, content).map_err(|e| format!("Cannot save {path}: {e}"))?;
    Ok(mtime_ms(&p))
}

/// Create a new task note. Refuses to overwrite an existing file. Returns its mtime.
#[tauri::command]
fn create_task(path: String, content: String) -> Result<u64, String> {
    let p = PathBuf::from(&path);
    if !is_markdown(&p) {
        return Err(format!("Not a markdown file name: {path}"));
    }
    if !p.parent().map(|d| d.is_dir()).unwrap_or(false) {
        return Err(format!("The folder does not exist: {path}"));
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&p)
        .map_err(|e| format!("Cannot create {path}: {e}"))?;
    std::io::Write::write_all(&mut file, content.as_bytes()).map_err(|e| format!("Cannot write {path}: {e}"))?;
    Ok(mtime_ms(&p))
}

fn yaml_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Swap a note name inside wikilinks only: `[[Old]]`, `[[Old|alias]]`, and `[[folder/Old]]`.
fn rewrite_links(text: &str, old: &str, new: &str) -> String {
    if old.is_empty() || old == new {
        return text.to_string();
    }
    text.replace(&format!("[[{old}|"), &format!("[[{new}|"))
        .replace(&format!("[[{old}]]"), &format!("[[{new}]]"))
        .replace(&format!("/{old}|"), &format!("/{new}|"))
        .replace(&format!("/{old}]]"), &format!("/{new}]]"))
}

/// When the note stores `title:`, keep it equal to the filename.
fn retitle(text: &str, name: &str) -> String {
    let Some(end) = text.find("\n---\n") else {
        return text.to_string();
    };
    if !text.starts_with("---\n") {
        return text.to_string();
    }
    let head = &text[..end];
    let rest = &text[end..];
    let mut found = false;
    let lines: Vec<String> = head
        .lines()
        .map(|line| {
            if line.starts_with("title:") {
                found = true;
                format!("title: {}", yaml_quote(name))
            } else {
                line.to_string()
            }
        })
        .collect();
    if !found {
        return text.to_string();
    }
    format!("{}{}", lines.join("\n"), rest)
}

fn link_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            link_files(&path, out);
        } else if ft.is_file() {
            let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
            if matches!(ext.as_deref(), Some("md" | "markdown" | "canvas" | "base")) {
                out.push(path);
            }
        }
    }
}

#[derive(Serialize)]
struct TouchedFile {
    path: String,
    mtime: u64,
}

#[derive(Serialize)]
struct RenamedTask {
    path: String,
    rel: String,
    name: String,
    mtime: u64,
    touched: Vec<TouchedFile>,
}

/// Rename a task note to `name` and update wikilinks in the vault. The title lives in the filename.
#[tauri::command]
fn rename_task(path: String, name: String, expected_mtime: u64, expected_content: Option<String>, vault: String) -> Result<RenamedTask, String> {
    let name = name.trim().strip_suffix(".md").unwrap_or(name.trim()).trim();
    if name.is_empty() {
        return Err("The title is empty.".into());
    }
    if name.contains(['/', '\\', ':']) || name == "." || name == ".." {
        return Err("The title cannot include / \\ or :.".into());
    }
    let p = PathBuf::from(&path);
    if !is_markdown(&p) || !p.is_file() {
        return Err(format!("Not an existing markdown file: {path}"));
    }
    if changed_on_disk(&p, expected_mtime, expected_content.as_deref()) {
        return Err("The file changed on disk. Reload the vault (↻) before you edit it again.".into());
    }
    let old = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("md");
    let dest = p.with_file_name(format!("{name}.{ext}"));
    let root = PathBuf::from(&vault);
    if old != name {
        if dest.exists() && dest.canonicalize().ok() != p.canonicalize().ok() {
            return Err(format!("A note named “{name}” already exists."));
        }
        if dest.exists() {
            let tmp = p.with_file_name(format!(".{name}.renaming.{ext}"));
            fs::rename(&p, &tmp).map_err(|e| format!("Cannot rename {path}: {e}"))?;
            fs::rename(&tmp, &dest).map_err(|e| format!("Cannot rename {path}: {e}"))?;
        } else {
            fs::rename(&p, &dest).map_err(|e| format!("Cannot rename {path}: {e}"))?;
        }
    }
    let mut files = Vec::new();
    link_files(&root, &mut files);
    let mut touched = Vec::new();
    for file in files {
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let mut next = rewrite_links(&text, &old, name);
        if file == dest {
            next = retitle(&next, name);
        }
        if next != text {
            fs::write(&file, &next).map_err(|e| format!("Cannot update links in {}: {e}", file.display()))?;
            if file != dest {
                touched.push(TouchedFile { path: file.to_string_lossy().into_owned(), mtime: mtime_ms(&file) });
            }
        }
    }
    Ok(RenamedTask {
        path: dest.to_string_lossy().into_owned(),
        rel: rel(&root, &dest),
        name: name.to_string(),
        mtime: mtime_ms(&dest),
        touched,
    })
}

/// Move a task note to the system Trash, so the user can restore it.
#[tauri::command]
fn trash_task(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !is_markdown(&p) || !p.is_file() {
        return Err(format!("Not an existing markdown file: {path}"));
    }
    trash::delete(&p).map_err(|e| format!("Cannot move {path} to the Trash: {e}"))
}

fn is_image(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" | "bmp")
    )
}

/// The first file named `name` under `dir`, skipping hidden folders.
fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        match entry.file_type() {
            Ok(ft) if ft.is_dir() => dirs.push(path),
            Ok(ft) if ft.is_file() && entry.file_name().to_string_lossy() == name => return Some(path),
            _ => {}
        }
    }
    dirs.iter().find_map(|d| find_file(d, name))
}

fn resolve_image_path(vault: &str, from: &str, target: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = fs::canonicalize(vault).map_err(|e| format!("Cannot open {vault}: {e}"))?;
    let target = target.trim().trim_start_matches('/');
    let rel = Path::new(target);
    if !is_image(rel) {
        return Err(format!("Not an image: {target}"));
    }
    let found = [Path::new(from).parent().map(|d| d.join(rel)), Some(root.join(rel))]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
        .or_else(|| rel.file_name().and_then(|n| find_file(&root, &n.to_string_lossy())))
        .and_then(|p| fs::canonicalize(p).ok())
        .filter(|p| p.starts_with(&root))
        .ok_or_else(|| format!("Image not found: {target}"))?;
    Ok((root, found))
}

/// The path of an image a note embeds, found as Obsidian finds it: next to the note, from the
/// vault root, then by file name anywhere in the vault. The webview then loads the file itself
/// through the asset protocol, which may read files inside the vault only.
#[tauri::command]
fn find_image(app: tauri::AppHandle, vault: String, from: String, target: String) -> Result<String, String> {
    let (root, found) = resolve_image_path(&vault, &from, &target)?;
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|e| format!("Cannot allow {}: {e}", root.display()))?;
    Ok(found.to_string_lossy().into_owned())
}

/// Resolve Obsidian's configured attachment folder (from `.obsidian/app.json`), falling back to
/// the note's own directory.
fn attachment_dir(root: &Path, from: &str) -> PathBuf {
    let note_dir = Path::new(from)
        .parent()
        .map(Path::to_path_buf)
        .filter(|p| p.starts_with(root))
        .unwrap_or_else(|| root.to_path_buf());
    let app_json = root.join(".obsidian").join("app.json");
    let configured = fs::read_to_string(&app_json)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("attachmentFolderPath")?.as_str().map(str::to_string));
    match configured.as_deref().map(str::trim) {
        Some("/") => root.to_path_buf(),
        Some(".") | Some("./") => note_dir,
        Some(rel) if rel.starts_with("./") => note_dir.join(rel.trim_start_matches("./")),
        Some(rel) if !rel.is_empty() => root.join(rel.trim_start_matches('/')),
        _ => note_dir,
    }
}

/// Save a pasted or dropped image into the vault's attachment folder and return its filename.
#[tauri::command]
fn save_image(app: tauri::AppHandle, vault: String, from: String, name: String, bytes: Vec<u8>) -> Result<String, String> {
    let root = fs::canonicalize(&vault).map_err(|e| format!("Cannot open {vault}: {e}"))?;
    let clean = Path::new(&name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid image name: {name}"))?;
    let clean_path = Path::new(clean);
    if !is_image(clean_path) {
        return Err(format!("Unsupported image type: {clean}"));
    }
    let dir = attachment_dir(&root, &from);
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let dir = fs::canonicalize(&dir).map_err(|e| format!("Cannot access {}: {e}", dir.display()))?;
    if !dir.starts_with(&root) {
        return Err("Attachment folder is outside the vault".into());
    }
    let stem = clean_path.file_stem().and_then(|s| s.to_str()).unwrap_or("Pasted image");
    let ext = clean_path.extension().and_then(|e| e.to_str()).unwrap_or("png");
    let mut final_name = format!("{stem}.{ext}");
    let mut dest = dir.join(&final_name);
    let mut n = 2u32;
    while dest.exists() {
        final_name = format!("{stem} {n}.{ext}");
        dest = dir.join(&final_name);
        n += 1;
    }
    fs::write(&dest, &bytes).map_err(|e| format!("Cannot save {}: {e}", dest.display()))?;
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|e| format!("Cannot allow {}: {e}", root.display()))?;
    Ok(final_name)
}

/// Copy an embedded vault image to the system clipboard.
#[tauri::command]
fn copy_image(vault: String, from: String, target: String) -> Result<(), String> {
    let (_, found) = resolve_image_path(&vault, &from, &target)?;
    #[cfg(target_os = "macos")]
    {
        let script = r#"
ObjC.import('AppKit');
function run(argv) {
  var img = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
  if (!img || img.isNil()) throw new Error('Cannot read image');
  var pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  pb.writeObjects($.NSArray.arrayWithObject(img));
}
"#;
        let out = std::process::Command::new("osascript")
            .args(["-l", "JavaScript", "-e", script, "--"])
            .arg(&found)
            .output()
            .map_err(|e| format!("Cannot run osascript: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = found;
        Err("Image copy is only supported on macOS".into())
    }
}

/// The home server that holds the chess, Fitness and BookNotes data, at its Tailscale
/// address. Tailscale works away from home, and macOS Local Network privacy does not apply.
const STATS_HOST: &str = "vivian@100.103.87.35";
/// The SSH key for STATS_HOST, relative to the home folder.
const STATS_KEY: &str = ".ssh/id_viviandotdev";
/// Runs on the server with `python3 -I -` and keeps running. Each second it checks the
/// modified times of the chess and Fitness files and of the vault's notes. On a change it
/// prints one line {"chess", "reading", "reps", "steps"}: each maps YYYY-MM-DD to the day's
/// count (puzzles, paragraphs, Pull up reps, Steps), or is null when its source fails.
/// It stops when its stdin closes, which happens when the app (and so ssh) ends. Every 30
/// seconds it also prints an empty line, so it stops when the connection is gone.
const STATS_SCRIPT: &str = r#"
import collections, json, os, pathlib, re, sys, threading, time
home = pathlib.Path.home()

def exit_when_app_quits():
    # The app holds ssh's stdin open; it closes when the app ends, even after a crash.
    sys.stdin.read()
    os._exit(0)

threading.Thread(target=exit_when_app_quits, daemon=True).start()
CHESS = home / "servers/chess/data/progress.json"
FITNESS = home / "servers/fitness/data/library.json"
VAULT = home / "vault"

def notes():
    for root, dirs, files in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for f in files:
            if f.endswith(".md"):
                yield os.path.join(root, f)

def chess():
    p = json.loads(CHESS.read_text())["progress"]
    c = collections.Counter()
    for s in p.get("sessions") or []:
        c[s.get("date")] += len(s.get("puzzles") or [])
    return c

def habit(title):
    """Daily progress of the Fitness habit with this title (case ignored)."""
    lib = json.loads(FITNESS.read_text())
    c = collections.Counter()
    for e in lib.get("exercises") or []:
        if e.get("deletedAt") is None and str(e.get("title", "")).strip().lower() == title:
            for d in e.get("entries") or []:
                c[d.get("date")] += d.get("progressValue") or 0
    return c

LOG = re.compile(r'^paragraph-activity:\s*"?([^"\n]*)', re.M)
DAY = re.compile(r"(\d{4}-\d{2}-\d{2})=(\d+)")

def reading():
    c = collections.Counter()
    for path in notes():
        try:
            text = open(path, encoding="utf-8", errors="ignore").read()
        except OSError:
            continue
        for log in LOG.findall(text):
            for day, n in DAY.findall(log):
                c[day] += int(n)
    return c

def snapshot():
    out = {}
    for name, fn in (
        ("chess", chess),
        ("reading", reading),
        ("reps", lambda: habit("pull up")),
        ("steps", lambda: habit("steps")),
    ):
        try:
            out[name] = {k: v for k, v in fn().items() if k and v > 0}
        except Exception:
            out[name] = None
    return out

def mtime(path):
    try:
        return os.stat(path).st_mtime_ns
    except OSError:
        return None

def signature():
    times = [mtime(p) for p in notes()]
    return (mtime(CHESS), mtime(FITNESS), len(times), max((t for t in times if t), default=0))

last, quiet = None, 0
while True:
    sig = signature()
    if sig != last:
        last, quiet = sig, 0
        print(json.dumps(snapshot()), flush=True)
    else:
        quiet += 1
        if quiet >= 30:
            quiet = 0
            print("", flush=True)
    time.sleep(1)
"#;

fn hex(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

/// The running ssh process, so the app can stop it when it quits.
static WATCHER: std::sync::Mutex<Option<std::process::Child>> = std::sync::Mutex::new(None);
/// The last counts from the server, for a dashboard that opens after the first update.
static LAST_ACTIVITY: std::sync::Mutex<Option<Value>> = std::sync::Mutex::new(None);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Runs STATS_SCRIPT over ssh until the connection ends. Sends each update as an
/// "activity" event with {"data"}. Returns the error text when the connection ends.
fn run_watcher(app: &tauri::AppHandle) -> String {
    use std::io::{BufRead, BufReader, Read};
    use std::process::{Command, Stdio};
    use tauri::Emitter;
    let Ok(home) = std::env::var("HOME") else { return "HOME is not set".into() };
    let spawned = Command::new("/usr/bin/ssh")
        .args([
            "-i", &format!("{home}/{STATS_KEY}"),
            "-o", "BatchMode=yes",
            "-o", "ConnectTimeout=5",
            "-o", "ServerAliveInterval=15",
            "-o", "ServerAliveCountMax=2",
            // Its own connection: a shared ControlMaster from ~/.ssh/config would run in the
            // background, outlive the app, and take this session down when it ends.
            "-o", "ControlMaster=no",
            "-o", "ControlPath=none",
            STATS_HOST,
            // The script goes in the command as hex, so stdin stays free to signal the app's end.
            &format!("python3 -I -c \"exec(bytes.fromhex('{}').decode())\"", hex(STATS_SCRIPT)),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => return format!("Cannot start ssh: {e}"),
    };
    // Kept open until this function returns. The script exits when it closes.
    let _stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    *WATCHER.lock().unwrap() = Some(child);

    if let Some(stdout) = stdout {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            if let Ok(data) = serde_json::from_str::<Value>(&line) {
                *LAST_ACTIVITY.lock().unwrap() = Some(data.clone());
                let _ = app.emit("activity", serde_json::json!({ "data": data }));
            }
        }
    }
    if let Some(mut child) = WATCHER.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let mut err = String::new();
    if let Some(stderr) = stderr.as_mut() {
        let _ = stderr.read_to_string(&mut err);
    }
    let err = err.trim();
    format!("Lost the connection to {STATS_HOST}{}", if err.is_empty() { String::new() } else { format!(": {err}") })
}

/// Starts the live link to the server once, and returns the last counts it sent.
/// Later updates arrive as "activity" events: {"data"} or {"error"}.
#[tauri::command]
fn watch_activity(app: tauri::AppHandle) -> Option<Value> {
    use std::sync::atomic::Ordering;
    if !WATCHING.swap(true, Ordering::SeqCst) {
        std::thread::spawn(move || loop {
            use tauri::Emitter;
            let error = run_watcher(&app);
            let _ = app.emit("activity", serde_json::json!({ "error": error }));
            // Try again after a pause, for example when the Mac comes back to the home network.
            std::thread::sleep(std::time::Duration::from_secs(10));
        });
    }
    LAST_ACTIVITY.lock().unwrap().clone()
}

/// Logs one Pull up set on the Fitness server. `day` is YYYY-MM-DD; today uses the current
/// time, and another day uses noon so the set lands on that calendar day.
const INCREMENT_SCRIPT: &str = r#"
import json, pathlib, sys, urllib.error, urllib.request
from datetime import datetime

day = sys.argv[1]
home = pathlib.Path.home()
token = ""
for line in (home / "servers/fitness/.env").read_text().splitlines():
    line = line.strip()
    if line.startswith("FITNESS_TOKEN="):
        token = line.split("=", 1)[1].strip().strip('"').strip("'")
if not token:
    raise SystemExit("FITNESS_TOKEN is missing")
lib = json.loads((home / "servers/fitness/data/library.json").read_text())
ex = next((e for e in lib.get("exercises") or []
           if e.get("deletedAt") is None and str(e.get("title", "")).strip().lower() == "pull up"), None)
if not ex:
    raise SystemExit("Pull up exercise not found")
now = datetime.now().astimezone()
if now.strftime("%Y-%m-%d") == day:
    at = now.isoformat(timespec="seconds")
else:
    at = datetime.fromisoformat(day + "T12:00:00").replace(tzinfo=now.tzinfo).isoformat(timespec="seconds")
req = urllib.request.Request(
    "http://127.0.0.1:8084/api/exercises/%s/log-set" % ex["uuid"],
    data=json.dumps({"at": at}).encode(),
    method="POST",
    headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
)
try:
    with urllib.request.urlopen(req, timeout=10) as res:
        res.read()
except urllib.error.HTTPError as e:
    raise SystemExit("Fitness API HTTP %s" % e.code)
except urllib.error.URLError as e:
    raise SystemExit("Fitness API: %s" % e.reason)
print("ok")
"#;

fn valid_day(day: &str) -> bool {
    let b = day.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn increment_reps_now(day: &str) -> Result<(), String> {
    use std::process::Command;
    if !valid_day(day) {
        return Err("Bad day".into());
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    let output = Command::new("/usr/bin/ssh")
        .args([
            "-i",
            &format!("{home}/{STATS_KEY}"),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=5",
            "-o",
            "ControlMaster=no",
            "-o",
            "ControlPath=none",
            STATS_HOST,
            &format!(
                "python3 -I -c \"exec(bytes.fromhex('{}').decode())\" {}",
                hex(INCREMENT_SCRIPT),
                day
            ),
        ])
        .output()
        .map_err(|e| format!("Cannot start ssh: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&output.stderr);
    let out = String::from_utf8_lossy(&output.stdout);
    let msg = if err.trim().is_empty() { out.trim() } else { err.trim() };
    Err(if msg.is_empty() {
        "Could not add a rep".into()
    } else {
        msg.to_string()
    })
}

/// Adds one Pull up rep on `day` through the Fitness API on the home server.
#[tauri::command]
async fn increment_reps(day: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || increment_reps_now(&day))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct VaultFile {
    name: String,
    folder: String,
    mtime: u64,
}

fn collect_vault_files(root: &Path, dir: &Path, out: &mut Vec<VaultFile>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            if entry.file_name().to_string_lossy() == "node_modules" {
                continue;
            }
            collect_vault_files(root, &path, out);
        } else if ft.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase());
            let name = match ext.as_deref() {
                Some("md") => path.file_stem().and_then(|s| s.to_str()).map(str::to_string),
                Some("canvas" | "pdf") => path.file_name().and_then(|s| s.to_str()).map(str::to_string),
                _ => None,
            };
            let Some(name) = name else { continue };
            let folder = path
                .parent()
                .and_then(|p| p.strip_prefix(root).ok())
                .map(|p| {
                    let s = p.to_string_lossy().replace('\\', "/");
                    if s.is_empty() { s } else { format!("{s}/") }
                })
                .unwrap_or_default();
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            out.push(VaultFile { name, folder, mtime });
        }
    }
}

/// List linkable notes/files across the entire Obsidian vault, most recently modified first.
#[tauri::command]
fn list_vault_files(vault: String) -> Result<Vec<VaultFile>, String> {
    let root = fs::canonicalize(&vault).map_err(|e| format!("Cannot open {vault}: {e}"))?;
    let mut files = Vec::new();
    collect_vault_files(&root, &root, &mut files);
    files.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.name.cmp(&b.name)));
    Ok(files)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            load_vault,
            save_task,
            create_task,
            rename_task,
            trash_task,
            find_image,
            save_image,
            copy_image,
            list_vault_files,
            watch_activity,
            increment_reps
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(mut child) = WATCHER.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_frontmatter() {
        let (fm, body) = split_frontmatter("---\nstatus: done\ntags:\n  - task\n---\n## Goal\n");
        assert_eq!(fm["status"], "done");
        assert_eq!(fm["tags"][0], "task");
        assert_eq!(body, "## Goal\n");
        assert_eq!(split_frontmatter("no fm").0, Value::Null);
    }

    #[test]
    fn rewrites_wikilinks_only() {
        let text = "See [[Old]] and [[Old|alias]] and [[Dir/Old]] and the word Old.";
        assert_eq!(
            rewrite_links(text, "Old", "New"),
            "See [[New]] and [[New|alias]] and [[Dir/New]] and the word Old."
        );
        let titled = "---\ntitle: Old\nstatus: to-do\n---\nbody\n";
        assert!(retitle(titled, "New").starts_with("---\ntitle: \"New\"\nstatus: to-do\n---\nbody\n"));
        assert_eq!(retitle("---\nstatus: to-do\n---\n", "New"), "---\nstatus: to-do\n---\n");
    }

    #[test]
    fn save_checks_mtime() {
        let dir = std::env::temp_dir().join(format!("tn-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.md");
        fs::write(&f, "old").unwrap();
        let path = f.to_string_lossy().into_owned();
        let m = mtime_ms(&f);
        assert!(save_task(path.clone(), "x".into(), m + 1, None).is_err());
        assert_eq!(fs::read_to_string(&f).unwrap(), "old");
        let m2 = save_task(path.clone(), "new".into(), m, None).unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "new");
        assert!(save_task(dir.join("b.txt").to_string_lossy().into_owned(), "x".into(), m2, None).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_allows_touched_unchanged_file() {
        let dir = std::env::temp_dir().join(format!("tn-touch-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.md");
        fs::write(&f, "old").unwrap();
        let path = f.to_string_lossy().into_owned();
        let stale = mtime_ms(&f) - 1000;
        // Same text, new mtime (an iCloud or Obsidian touch): the save goes through.
        assert!(save_task(path.clone(), "new".into(), stale, Some("old".into())).is_ok());
        assert_eq!(fs::read_to_string(&f).unwrap(), "new");
        // Different text: the save is refused and the file stays as it is.
        assert!(save_task(path.clone(), "x".into(), stale, Some("old".into())).is_err());
        assert!(save_task(path.clone(), "x".into(), stale, None).is_err());
        assert_eq!(fs::read_to_string(&f).unwrap(), "new");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn create_refuses_overwrite() {
        let dir = std::env::temp_dir().join(format!("tn-create-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("New.md").to_string_lossy().into_owned();
        assert!(create_task(f.clone(), "a".into()).is_ok());
        assert!(create_task(f.clone(), "b".into()).is_err());
        assert_eq!(fs::read_to_string(&f).unwrap(), "a");
        assert!(create_task(dir.join("x.txt").to_string_lossy().into_owned(), "a".into()).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Run with: VAULT=/path/to/vault cargo test real_vault -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_vault() {
        let v = load_vault(std::env::var("VAULT").unwrap()).unwrap();
        let no_fm = v.tasks.iter().filter(|t| t.frontmatter.is_null()).count();
        let projects: Vec<&str> = v.tasks.iter().filter(|t| has_tag(&t.frontmatter, "project")).map(|t| t.rel.as_str()).collect();
        println!("projects={projects:?}");
        println!("folders={:?} tasks={} without_frontmatter={no_fm} settings={}",
            v.folders, v.tasks.len(), !v.settings.is_null());
    }
}
