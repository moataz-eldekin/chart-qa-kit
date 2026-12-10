import type { Chart } from "./types";

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "2026-08-14" -> "Aug 14, 2026" (no time zone shift). */
export function formatDay(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return day;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "2026-08-14" -> "August 14, 2026". */
export function longDay(day: string): string {
  const m = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return day;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export type ChartStatus = "new" | "working" | "ready" | "asked" | "error";

export function chartStatus(c: Pick<Chart, "read" | "answers">): ChartStatus {
  if (c.read.status === "running") return "working";
  if (c.read.status === "error") return "error";
  if (c.read.status !== "done") return "new";
  return c.answers.length ? "asked" : "ready";
}

export const STATUS_LABELS: Record<ChartStatus, string> = {
  new: "Not read yet",
  working: "Reading",
  ready: "Ready for questions",
  asked: "Ready for questions",
  error: "Needs attention",
};

export const ANSWER_LABELS = {
  answered: "Answered from the record",
  partly: "Partly answered",
  not_in_record: "Not in the record",
  removed: "Removed by the checks",
} as const;
