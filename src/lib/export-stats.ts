import { categoryLabel } from "./constants";
import { slaClass } from "./sla";

/** Statistics sheets of the Excel backup. Pure, and fed page by page, so the rows never have to fit in memory twice. */

export type StatTicket = {
  created_at: string;
  closed_at: string | null;
  status: string;
  urgency: string;
  category: string;
  team_name: string;
  closed_team_name: string | null;
  closed_handler: string | null;
  handling_hours: number | null;
  /** From opening to closing, in working hours. */
  total_hours: number | null;
  sla_met: boolean | null;
  rating: number | null;
};

const monthOf = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit" }).format(new Date(iso));

class Bucket {
  opened = 0; critical = 0; resolved = 0; cancelled = 0; met = 0; measured = 0;
  private hours = 0; private timed = 0; private stars = 0; private rated = 0;

  open(t: StatTicket) {
    this.opened++;
    if (slaClass(t.urgency) === "critical") this.critical++;
  }
  close(t: StatTicket) {
    if (t.status === "cancelled") { this.cancelled++; return; }
    this.resolved++;
    if (t.handling_hours != null) { this.hours += Number(t.handling_hours); this.timed++; }
    if (t.sla_met != null) { this.measured++; if (t.sla_met) this.met++; }
    if (t.rating != null) { this.stars += t.rating; this.rated++; }
  }
  row(): (number | null)[] {
    const round = (v: number, digits: number) => Number(v.toFixed(digits));
    return [
      this.opened, this.critical, this.resolved, this.cancelled,
      this.timed ? round(this.hours / this.timed, 2) : null,
      this.measured ? round((this.met / this.measured) * 100, 1) : null,
      this.rated ? round(this.stars / this.rated, 2) : null,
      this.rated,
    ];
  }
}

export const STAT_HEADER = [
  "נפתחו", "מתוכן משביתות", "טופלו", "בוטלו", "זמן טיפול ממוצע בשעות עבודה", "עמידה ביעד SLA באחוזים", "דירוג ממוצע", "מספר דירוגים",
];

/** Openings count where a ticket was opened, closings where it was closed: the same rule as the analytics page. */
export class ExportStats {
  private total = new Bucket();
  private groups = { month: new Map<string, Bucket>(), category: new Map<string, Bucket>(), team: new Map<string, Bucket>(), handler: new Map<string, Bucket>() };

  private first: string | null = null;
  private last: string | null = null;
  private stillOpen = 0;
  private hours = 0;
  private timed = 0;

  private at(group: keyof ExportStats["groups"], key: string) {
    const map = this.groups[group];
    if (!map.has(key)) map.set(key, new Bucket());
    return map.get(key)!;
  }

  add(t: StatTicket) {
    if (!this.first || t.created_at < this.first) this.first = t.created_at;
    if (!this.last || t.created_at > this.last) this.last = t.created_at;
    if (!["resolved", "cancelled"].includes(t.status)) this.stillOpen++;
    if (t.status === "resolved" && t.total_hours != null) { this.hours += Number(t.total_hours); this.timed++; }
    const category = this.at("category", categoryLabel(t.category));
    for (const b of [this.total, this.at("month", monthOf(t.created_at)), category, this.at("team", t.team_name)]) b.open(t);
    if (!t.closed_at || !["resolved", "cancelled"].includes(t.status)) return;
    for (const b of [
      this.total, this.at("month", monthOf(t.closed_at)), category,
      this.at("team", t.closed_team_name ?? t.team_name), this.at("handler", t.closed_handler ?? "ללא גורם מטפל"),
    ]) b.close(t);
  }

  totals() {
    return this.total.row();
  }

  /** The whole file at a glance: how many tickets, from when to when, and the overall averages. */
  overview() {
    const [opened, critical, resolved, cancelled, handling, sla, rating, rated] = this.total.row();
    return {
      opened, critical, resolved, cancelled, stillOpen: this.stillOpen, first: this.first, last: this.last,
      handling, total: this.timed ? Number((this.hours / this.timed).toFixed(2)) : null, sla, rating, rated,
    };
  }

  /** Months in order; the other groups from the busiest down. */
  rows(group: keyof ExportStats["groups"]): (string | number | null)[][] {
    const size = (b: Bucket) => (group === "handler" ? b.resolved + b.cancelled : b.opened);
    return [...this.groups[group]]
      .sort(([a, x], [b, y]) => (group === "month" ? a.localeCompare(b) : size(y) - size(x)))
      .map(([key, b]) => [key, ...b.row()]);
  }
}
