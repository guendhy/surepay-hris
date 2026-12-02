import { endOfMonth, format, parseISO } from "date-fns";

/** Payroll cut-offs: 1st–15th and 16th–end of month. */
export function cutoff(month: string, half: "1" | "2"): { start: string; end: string; label: string } {
  const first = parseISO(`${month}-01`);
  const start = half === "1" ? `${month}-01` : `${month}-16`;
  const end = half === "1" ? `${month}-15` : format(endOfMonth(first), "yyyy-MM-dd");
  return { start, end, label: `${format(first, "MMM")} ${half === "1" ? "1–15" : `16–${end.slice(8)}`}, ${month.slice(0, 4)}` };
}

/** The cut-off a date falls in. */
export function cutoffOf(iso: string): { month: string; half: "1" | "2" } {
  return { month: iso.slice(0, 7), half: Number(iso.slice(8, 10)) <= 15 ? "1" : "2" };
}

/** The cut-off before the one a date falls in (the one usually being paid). */
export function previousCutoff(iso: string): { month: string; half: "1" | "2" } {
  const { month, half } = cutoffOf(iso);
  if (half === "2") return { month, half: "1" };
  const d = parseISO(`${month}-01`);
  d.setMonth(d.getMonth() - 1);
  return { month: format(d, "yyyy-MM"), half: "2" };
}

export function minutesLabel(min: number): string {
  if (!min) return "0";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}
