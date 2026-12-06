import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

/** YYYY-MM-DD → the day's count. */
type Counts = Record<string, number>;
type ActivityData = { chess: Counts | null; reading: Counts | null; reps: Counts | null };
type ChartKey = keyof ActivityData | "steps";

const WEEKS = 12;

const CHARTS: { key: ChartKey; title: string; unit: string; color: string; mock?: boolean }[] = [
  { key: "chess", title: "Chess", unit: "puzzles", color: "var(--violet)" },
  { key: "reading", title: "Reading", unit: "paragraphs", color: "var(--blue)" },
  { key: "reps", title: "Reps", unit: "reps", color: "var(--green)" },
  { key: "steps", title: "Steps", unit: "steps", color: "var(--orange)", mock: true },
];

/** Made-up steps for the last year until a real source exists. The same date always gets the same value. */
function mockSteps(): Counts {
  const counts: Counts = {};
  const day = new Date();
  for (let i = 0; i < 366; i++) {
    const key = dayKey(day);
    let h = 2166136261;
    for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    const r = (h >>> 0) / 4294967296;
    if (r > 0.12) counts[key] = 2000 + Math.round(r * 12000);
    day.setDate(day.getDate() - 1);
  }
  return counts;
}
const MOCK_STEPS = mockSteps();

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
  title,
  unit,
  color,
  counts,
  mock,
}: {
  title: string;
  unit: string;
  color: string;
  counts: Counts | null | undefined;
  mock?: boolean;
}) {
  const weeks = WEEKS;
  const columns = weekColumns(weeks);
  const days = columns.flat().filter((d): d is string => d !== null);
  const total = (list: string[]) => list.reduce((n, d) => n + (counts?.[d] ?? 0), 0);
  const average = days.length ? total(days) / days.length : 0;
  const today = counts?.[days[days.length - 1]] ?? 0;
  const yesterday = counts?.[days[days.length - 2]] ?? 0;
  // Today against yesterday. Hidden until there is activity on both days.
  const change = yesterday > 0 && today > 0 ? Math.round(((today - yesterday) / yesterday) * 100) : null;
  const max = Math.max(0, ...days.map((d) => counts?.[d] ?? 0));

  return (
    <section className="act-card" style={{ "--act": color } as React.CSSProperties}>
      <header>
        <h3>{title}</h3>
        <span className="act-sub">{mock ? `Mock data · ${weeks} weeks` : `${weeks} weeks`}</span>
      </header>
      <div className="act-stat">
        <span className="act-value" title={`${unit} today · ${formatNumber(yesterday)} yesterday · avg. ${formatNumber(average)} per day`}>
          {counts === undefined ? "–" : formatNumber(today)}
        </span>
        {change !== null && (
          <span className={`act-change ${change < 0 ? "down" : "up"}`}>
            {change > 0 ? "+" : ""}
            {change}%
          </span>
        )}
      </div>
      {counts === null && <span className="act-caption">No data from the server</span>}
      <div className="act-grid">
        {columns.flatMap((week, w) =>
          week.map((day, d) =>
            day === null ? (
              <span key={`${w}-${d}`} className="act-cell empty" />
            ) : (
              <span
                key={day}
                className={`act-cell l${level(counts?.[day] ?? 0, max)}`}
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
export default function Activity() {
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState<string | null>(null);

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
            title={c.title}
            unit={c.unit}
            color={c.color}
            mock={c.mock}
            counts={c.key === "steps" ? MOCK_STEPS : data ? data[c.key] : undefined}
          />
        ))}
      </div>
    </div>
  );
}
