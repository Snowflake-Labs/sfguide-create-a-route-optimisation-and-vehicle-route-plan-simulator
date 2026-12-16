// ----------------------------------------------------------------------------
// engine/work-week.ts - weekly on-duty budget and rest days per driver.
//
// Pure and dependency-free on purpose, like shift-overrun.ts: the ledger is a
// plain array the caller owns, so the whole policy is testable without running
// a generation (see fleet_tools/user/verify_work_week.mts).
//
// ---------------------------------------------------------------------------
// WHY THIS EXISTS
// ---------------------------------------------------------------------------
// Every vehicle-day used to be an independent draw against the operating rate
// (0.85-0.92 on weekdays), with no memory of the days before it. Nothing stopped
// a driver working eleven 12h days in a row, so weekly hours were whatever
// `shift_width x days_drawn` happened to produce. Measured on the UsTexas HGV
// dataset: 41 completed operator-weeks above 60h and a maximum of 80.5h, and an
// industry reviewer flagged the demo as showing drivers "in the 80-100 range,
// which for the most part would be over the US federal max". Realistic figures
// are about 50h a week for short haul and about 65h for long haul.
//
// The rule modelled is the shape of 49 CFR 395.3(b): no new duty once the
// rolling window total reaches the cap (60h in 7 days, or 70h in 8 days for a
// carrier operating every day), plus a maximum run of consecutive work days so
// rest days happen deterministically rather than only by luck of the draw.
//
// Duty minutes are the vehicle-day's elapsed time with OVERNIGHT rest removed,
// which is the same rule FLEET_APP.LABOR.F_FACT_DUTY_PERIOD_SCOPED applies, so
// what the generator budgets is what the labour dashboard reports.
// ----------------------------------------------------------------------------
import type { GenerationConfig } from '../profiles';
import type { TelemetryPoint } from './types';

export type WorkWeekConfig = NonNullable<GenerationConfig['work_week']>;

/** Minutes of duty below which starting a day is not worthwhile. */
export const MIN_VIABLE_DAY_MIN = 120;

export interface DayBudget {
  /** False => the driver takes this day off. */
  canWork: boolean;
  /** On-duty minutes still available today; Infinity when uncapped. */
  remainingMin: number;
  reason: 'OK' | 'DISABLED' | 'CONSECUTIVE_DAYS' | 'WEEKLY_CAP';
}

function enabled(cfg: WorkWeekConfig | undefined): cfg is WorkWeekConfig {
  return !!cfg && cfg.enabled !== false;
}

/**
 * Budget for `dayOffset`, given the driver's duty minutes on earlier days.
 * `ledger[d]` is duty minutes recorded for day d (undefined or 0 = day off).
 */
export function dayBudget(ledger: readonly number[], dayOffset: number, cfg: WorkWeekConfig | undefined): DayBudget {
  if (!enabled(cfg)) return { canWork: true, remainingMin: Infinity, reason: 'DISABLED' };

  const maxRun = Number.isFinite(cfg.max_consecutive_days) ? cfg.max_consecutive_days : 0;
  if (maxRun > 0) {
    let run = 0;
    for (let d = dayOffset - 1; d >= 0 && (ledger[d] ?? 0) > 0; d--) run++;
    if (run >= maxRun) return { canWork: false, remainingMin: 0, reason: 'CONSECUTIVE_DAYS' };
  }

  const capHours = Number.isFinite(cfg.max_duty_hours) ? cfg.max_duty_hours : 0;
  if (capHours <= 0) return { canWork: true, remainingMin: Infinity, reason: 'OK' };

  // The window INCLUDES today, so the days counted before it are window - 1.
  const windowDays = Math.max(1, Math.floor(Number.isFinite(cfg.window_days) ? cfg.window_days : 7));
  let used = 0;
  for (let d = Math.max(0, dayOffset - (windowDays - 1)); d < dayOffset; d++) used += ledger[d] ?? 0;

  const remainingMin = capHours * 60 - used;
  if (remainingMin < MIN_VIABLE_DAY_MIN) return { canWork: false, remainingMin: Math.max(0, remainingMin), reason: 'WEEKLY_CAP' };
  return { canWork: true, remainingMin, reason: 'OK' };
}

/**
 * Minutes of OVERNIGHT rest in `points[from..]`, measured ping-to-next-ping, so
 * a caller can scan incrementally. Returns the minutes found and the index to
 * resume from (the last ping is held back because its gap is not yet known).
 */
export function overnightMinutes(points: readonly TelemetryPoint[], from: number): { minutes: number; next: number } {
  let minutes = 0;
  let i = Math.max(0, from);
  for (; i < points.length - 1; i++) {
    if (points[i].status === 'OVERNIGHT') {
      minutes += (points[i + 1].ts.getTime() - points[i].ts.getTime()) / 60000;
    }
  }
  return { minutes, next: i };
}
