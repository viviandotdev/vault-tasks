/**
 * Line-based edits of a note's raw frontmatter ("---\n...\n---\n").
 * Only the changed keys are touched, so the rest of the YAML keeps its exact text and order.
 */

/**
 * Set a property in the frontmatter. A string writes `key: value` ("" writes an empty `key:`),
 * a list writes a YAML block list, and `null` removes the key. Creates the block when there is none.
 */
export function setProperty(head: string, key: string, value: string | string[] | null): string {
  const newLines =
    value === null
      ? []
      : Array.isArray(value)
        ? [`${key}:`, ...value.map((v) => `  - ${yamlScalar(v)}`)]
        : [value === "" ? `${key}:` : `${key}: ${value}`];
  if (!head.trim()) {
    return value === null ? head : `---\n${newLines.join("\n")}\n---\n`;
  }
  const nl = head.includes("\r\n") ? "\r\n" : "\n";
  const lines = head.split(/\r?\n/);
  // lines[0] is the opening "---"; find the closing one.
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (close === -1) return head;

  const keyLine = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`);
  const start = lines.findIndex((l, i) => i > 0 && i < close && keyLine.test(l));

  if (start === -1) {
    if (value !== null) lines.splice(close, 0, ...newLines);
  } else {
    // The old value can continue on indented lines ("  - in-progress").
    let end = start + 1;
    while (end < close && /^\s+\S/.test(lines[end])) end++;
    lines.splice(start, end - start, ...newLines);
  }
  return lines.join(nl);
}

/** Plain YAML text when it is safe, else a quoted string: task → task, [[X]] → "[[X]]". */
function yamlScalar(v: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N} _./-]*$/u.test(v) && v.trim() === v ? v : JSON.stringify(v);
}

/** Has the frontmatter got this key? */
export function hasProperty(head: string, key: string): boolean {
  return new RegExp(`^${key}\\s*:`, "m").test(head);
}

/** Local time as ISO 8601 with offset, as TaskNotes writes it: 2026-11-25T01:40:33.424-05:00 */
export function localIsoNow(d = new Date()): string {
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${off >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  );
}

export function localDate(d = new Date()): string {
  return localIsoNow(d).slice(0, 10);
}
