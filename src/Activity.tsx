import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

/** YYYY-MM-DD → the day's count. */
type Counts = Record<string, number>;
type ActivityData = { chess: Counts | null; reading: Counts | null; reps: Counts | null; steps: Counts | null };
type ChartKey = keyof ActivityData;

const WEEKS = 12;

/** Lucide icon paths (24×24, stroke). */
const ICONS: Record<ChartKey, string[]> = {
  chess: [
    "M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z",
    "M5 21h14",
  ],
  reading: [
    "M12 7v14",
    "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
  ],
  reps: [
    "M14.4 14.4 9.6 9.6",
    "M18.657 21.485a2 2 0 1 1-2.829-2.828l-1.767 1.768a2 2 0 1 1-2.829-2.829l6.364-6.364a2 2 0 1 1 2.829 2.829l-1.768 1.767a2 2 0 1 1 2.828 2.829z",
    "m21.5 21.5-1.4-1.4",
    "M3.9 3.9 2.5 2.5",
    "M6.404 12.768a2 2 0 1 1-2.829-2.829l1.768-1.767a2 2 0 1 1-2.828-2.829l2.828-2.828a2 2 0 1 1 2.829 2.828l1.767-1.768a2 2 0 1 1 2.829 2.829z",
  ],
  steps: [
    "M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z",
    "M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z",
    "M16 17h4",
    "M4 13h4",
  ],
};

const CHARTS: { key: ChartKey; title: string; unit: string; color: string }[] = [
  { key: "chess", title: "Chess", unit: "puzzles", color: "var(--violet)" },
  { key: "reading", title: "Reading", unit: "paragraphs", color: "var(--blue)" },
  { key: "reps", title: "Reps", unit: "reps", color: "var(--green)" },
  { key: "steps", title: "Steps", unit: "steps", color: "var(--orange)" },
];

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The days of `weeks` weeks ending this week, Monday first, in columns of seven. Days after today are null. */
function weekColumns(weeks = WEEKS): (string | null)[][] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7) - (weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const day = new Date(monday);
      day.setDate(monday.getDate() + w * 7 + d);
      return day > today ? null : dayKey(day);
    }),
  );
}

/** 0 for no activity, else 1–4 by the share of the busiest day in view. */
function level(value: number, max: number) {
  return value <= 0 || max <= 0 ? 0 : Math.max(1, Math.ceil((value / max) * 4));
}

function formatNumber(n: number) {
  if (n >= 1000) return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 }).format(n);
  return n < 10 ? n.toFixed(1).replace(/\.0$/, "") : String(Math.round(n));
}

function Chart({
  icon,
  title,
  unit,
  color,
  counts,
  selected,
  onAdd,
}: {
  icon: ChartKey;
  title: string;
  unit: string;
  color: string;
  counts: Counts | null | undefined;
  /** The day whose count shows, YYYY-MM-DD. */
  selected: string;
  /** Adds one to the selected day's count. */
  onAdd?: () => void;
}) {
  const weeks = WEEKS;
  const columns = weekColumns(weeks);
  const days = columns.flat().filter((d): d is string => d !== null);
  const total = (list: string[]) => list.reduce((n, d) => n + (counts?.[d] ?? 0), 0);
  const average = days.length ? total(days) / days.length : 0;
  const value = counts?.[selected] ?? 0;
  const before = new Date(`${selected}T00:00`);
  before.setDate(before.getDate() - 1);
  const dayBefore = counts?.[dayKey(before)] ?? 0;
  const max = Math.max(0, ...days.map((d) => counts?.[d] ?? 0));

  return (
    <section className="act-card" style={{ "--act": color } as React.CSSProperties}>
      <div className="act-stat">
        <span className="act-icon" title={title} aria-label={title}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {ICONS[icon].map((d) => (
              <path key={d} d={d} />
            ))}
          </svg>
        </span>
        <span className="act-value" title={`${title} on ${selected}: ${value} ${unit} · ${formatNumber(dayBefore)} the day before · avg. ${formatNumber(average)} per day`}>
          {counts === undefined ? "–" : formatNumber(value)}
          <small className="act-unit">{unit}</small>
        </span>
        {onAdd && (
          <button type="button" className="act-plus" aria-label="Add a rep" title="Add a rep" onClick={onAdd}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14" />
              <path d="M5 12h14" />
            </svg>
          </button>
        )}
      </div>
      {counts === null && <span className="act-caption">No data from the server</span>}
      <div className="act-grid" style={{ "--weeks": weeks } as React.CSSProperties}>
        {columns.flatMap((week, w) =>
          week.map((day, d) =>
            day === null ? (
              <span key={`${w}-${d}`} className="act-cell empty" />
            ) : (
              <span
                key={day}
                className={`act-cell l${level(counts?.[day] ?? 0, max)} ${day === selected ? "sel" : ""}`}
                title={`${day}: ${counts?.[day] ?? 0} ${unit}`}
              />
            ),
          ),
        )}
      </div>
      <footer>
        <span className="act-legend">
          Less
          {[0, 1, 2, 3, 4].map((l) => (
            <span key={l} className={`act-cell l${l}`} />
          ))}
          More
        </span>
      </footer>
    </section>
  );
}

/** Contribution charts for chess, reading and reps, kept live from the home server. */
export default function Activity({ day }: { day: string }) {
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState<string | null>(null);

  function addRep() {
    setData((d) => {
      if (!d) return d;
      const reps = { ...(d.reps ?? {}) };
      reps[day] = (reps[day] ?? 0) + 1;
      return { ...d, reps };
    });
    invoke("increment_reps", { day }).catch((e) => {
      setData((d) => {
        if (!d) return d;
        const reps = { ...(d.reps ?? {}) };
        const next = (reps[day] ?? 1) - 1;
        if (next > 0) reps[day] = next;
        else delete reps[day];
        return { ...d, reps };
      });
      setError(String(e));
    });
  }

  // The server sends new counts whenever its data changes; see watch_activity in lib.rs.
  useEffect(() => {
    let live = true;
    const unlisten = listen<{ data?: ActivityData; error?: string }>("activity", ({ payload }) => {
      if (!live) return;
      if (payload.data) {
        setData(payload.data);
        setError(null);
      } else if (payload.error) {
        setError(payload.error);
      }
    });
    invoke<ActivityData | null>("watch_activity")
      .then((d) => live && d && setData(d))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
      void unlisten.then((stop) => stop());
    };
  }, []);

  return (
    <div className="act">
      {error && <p className="act-error">Cannot load activity: {error}</p>}
      <div className="act-cards">
        {CHARTS.map((c) => (
          <Chart
            key={c.key}
            icon={c.key}
            title={c.title}
            unit={c.unit}
            color={c.color}
            counts={data ? data[c.key] : undefined}
            selected={day}
            onAdd={c.key === "reps" ? addRep : undefined}
          />
        ))}
      </div>
    </div>
  );
}
