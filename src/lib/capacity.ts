/** Space limits and thresholds. Pure functions, shared by the maintenance job and the Settings page. */

export const MB = 1024 * 1024;

const limit = (value: string | undefined, fallback: number) => (Number(value) > 0 ? Number(value) : fallback) * MB;

/** Defaults: the free Supabase plan (500 MB database, 1 GB files). Set the variables on a bigger plan. */
export const LIMITS = {
  db: limit(process.env.DB_LIMIT_MB, 500),
  storage: limit(process.env.STORAGE_LIMIT_MB, 1024),
};

/** Each threshold produces one backup and one e-mail, on the way up. */
export const CAPACITY_LEVELS = [80, 90, 95] as const;
/** Usage must drop below this before the thresholds count again, so hovering around 80% sends one e-mail and not many. */
const REARM_BELOW = 75;

/** Making room for files stops here, so the next clean-up is months away and not tomorrow. */
export const FILES_TARGET = 60;

export const percent = (used: number, max: number) => (max > 0 ? (used / max) * 100 : 0);

/** What to do, given the current usage and the last threshold that was already handled. */
export function capacityStep(usedPercent: number, handled: number): { level: number; act: boolean } {
  const reached = CAPACITY_LEVELS.filter((l) => usedPercent >= l).at(-1) ?? 0;
  if (reached > handled) return { level: reached, act: true };
  if (usedPercent < REARM_BELOW) return { level: 0, act: false };
  return { level: handled, act: false };
}
