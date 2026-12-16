// Regression test for engine/work-week.ts - the weekly on-duty budget.
//
// Run with: npx tsx verify_work_week.mts   (from fleet_tools/user)
//
// Lives here, beside verify_shift_overrun.mts, for the same reason: this package
// carries tsx, and work-week.ts is dependency-free (type-only imports), so a
// relative import works.
//
// WHAT THIS PROTECTS. An industry reviewer read the demo's weekly driver hours
// as "80-100, over the US federal max". The generator had no memory across
// days, so nothing bounded a week. This drives the budget the way engine.ts
// does - ask for a budget, work a greedy day truncated to it, record it - over
// 28 days and asserts the two properties the dashboard depends on: no rolling
// window ever exceeds the cap, and no run of work days exceeds the maximum.
import { dayBudget, overnightMinutes, MIN_VIABLE_DAY_MIN } from '../../fleet_admin_app/ui/src/server/studio/engine/work-week';
import type { WorkWeekConfig } from '../../fleet_admin_app/ui/src/server/studio/engine/work-week';

let fails = 0;
function chk(label: string, ok: boolean) {
  if (!ok) { fails++; console.log(`FAIL  ${label}`); } else { console.log(`ok    ${label}`); }
}

// Deterministic LCG, same constants as profiles.ts createRng.
function rng(seed: number) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) & 0xffffffff; return (s >>> 0) / 0xffffffff; };
}

function simulate(cfg: WorkWeekConfig | undefined, days: number, seed: number) {
  const r = rng(seed);
  const ledger: number[] = [];
  for (let d = 0; d < days; d++) {
    // Operating-rate draw first, as in engine.ts.
    if (r() > 0.92) continue;
    const b = dayBudget(ledger, d, cfg);
    if (!b.canWork) continue;
    // A greedy 12-14h day, truncated to the remaining budget. engine.ts checks
    // before each job, so a day can overshoot by at most one job; model that
    // with up to 45 extra minutes.
    const want = (12 + r() * 2) * 60;
    const overshoot = want > b.remainingMin ? r() * 45 : 0;
    ledger[d] = Math.min(want, b.remainingMin + overshoot);
  }
  return ledger;
}

function maxWindow(ledger: number[], days: number, windowDays: number) {
  let max = 0;
  for (let d = 0; d < days; d++) {
    let s = 0;
    for (let k = Math.max(0, d - windowDays + 1); k <= d; k++) s += ledger[k] ?? 0;
    max = Math.max(max, s);
  }
  return max / 60;
}
function maxRun(ledger: number[], days: number) {
  let run = 0, max = 0;
  for (let d = 0; d < days; d++) { run = (ledger[d] ?? 0) > 0 ? run + 1 : 0; max = Math.max(max, run); }
  return max;
}

const DAYS = 28;
const shortHaul: WorkWeekConfig = { enabled: true, max_duty_hours: 55, window_days: 7, max_consecutive_days: 5 };
const longHaul: WorkWeekConfig = { enabled: true, max_duty_hours: 70, window_days: 8, max_consecutive_days: 6 };

for (const [name, cfg] of [['short haul 55h/7d', shortHaul], ['long haul 70h/8d', longHaul]] as const) {
  let worstWin = 0, worstRun = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const l = simulate(cfg, DAYS, seed);
    worstWin = Math.max(worstWin, maxWindow(l, DAYS, cfg.window_days));
    worstRun = Math.max(worstRun, maxRun(l, DAYS));
  }
  // One job of overshoot (<= 45 min) is the only permitted excess.
  chk(`${name}: rolling window never above cap + one job (${worstWin.toFixed(1)}h)`, worstWin <= cfg.max_duty_hours + 0.75);
  chk(`${name}: consecutive work days never above ${cfg.max_consecutive_days} (${worstRun})`, worstRun <= cfg.max_consecutive_days);
}

// Absent / disabled block reproduces the historical unbounded behaviour.
{
  const l = simulate(undefined, DAYS, 7);
  chk('absent block: unbounded (window above 70h)', maxWindow(l, DAYS, 7) > 70);
  chk('enabled:false is treated as absent', dayBudget([600, 600, 600, 600, 600, 600], 6, { ...shortHaul, enabled: false }).reason === 'DISABLED');
}

// Edge cases.
chk('day 0 has the full budget', dayBudget([], 0, shortHaul).remainingMin === 55 * 60);
chk('a stub budget below the viable minimum is a day off',
  !dayBudget([55 * 60 - MIN_VIABLE_DAY_MIN + 20, 0, 0, 0, 0, 0], 6, { ...shortHaul, max_consecutive_days: 0 }).canWork);
chk('budget recovers once old days roll out of the window',
  dayBudget([3300, 0, 0, 0, 0, 0, 0], 7, shortHaul).remainingMin === 55 * 60);
chk('max_consecutive_days 0 means no run limit',
  dayBudget([60, 60, 60, 60, 60, 60, 60, 60], 8, { ...shortHaul, max_consecutive_days: 0, max_duty_hours: 1000 }).canWork);

// overnightMinutes counts OVERNIGHT ping-to-next-ping and resumes incrementally.
{
  const at = (min: number, status: string) => ({ ts: new Date(Date.UTC(2026, 0, 1, 0, min)), status }) as any;
  const pts = [at(0, 'MOVING'), at(60, 'OVERNIGHT'), at(360, 'OVERNIGHT'), at(660, 'MOVING'), at(700, 'MOVING')];
  const a = overnightMinutes(pts.slice(0, 3), 0);
  const b = overnightMinutes(pts, a.next);
  chk(`overnight minutes summed incrementally (${a.minutes + b.minutes})`, a.minutes + b.minutes === 600);
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
