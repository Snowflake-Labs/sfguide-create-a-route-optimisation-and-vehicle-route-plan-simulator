#!/usr/bin/env python3
"""Negative tests for fleet_tools/user/verify_work_week.mts - each case breaks
one rule of the weekly on-duty budget: the rolling-window cap, the window
length, the consecutive-days rest rule, the disabled escape hatch and the
overnight-rest exclusion."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from negtest import Harness  # noqa: E402

USER = ".cortex/skills/install-fleet-apps/fleet_tools/user"
MOD = ".cortex/skills/install-fleet-apps/fleet_admin_app/ui/src/server/studio/engine/work-week.ts"

h = Harness("verify_work_week.mts", path=f"{USER}/verify_work_week.mts", cwd=USER,
            cmd=["npx", "tsx"])

# The cap itself: a budget that ignores minutes already used never binds.
h.replace(MOD, "const remainingMin = capHours * 60 - used;", "const remainingMin = capHours * 60;",
          expect="FAIL  short haul 55h/7d: rolling window never above cap",
          name="weekly cap ignores hours already worked")

# Off-by-one on the window: counting window days BEFORE today lets the window
# that includes today run one day over.
h.replace(MOD, "d = Math.max(0, dayOffset - (windowDays - 1))", "d = Math.max(0, dayOffset - (windowDays - 2))",
          expect="FAIL  short haul 55h/7d: rolling window never above cap",
          name="rolling window one day too short")

# Rest days: with the run check gone a driver can work every day. Short haul is
# still held to 5 by its 55h cap (12-14h days), so it is the long-haul rotation
# that exposes this.
h.replace(MOD, "if (run >= maxRun) return", "if (run > maxRun * 10) return",
          expect="FAIL  long haul 70h/8d: consecutive work days never above 6",
          name="consecutive-days rule no longer forces a day off")

# enabled:false must reproduce the historical unbounded behaviour.
h.replace(MOD, "return !!cfg && cfg.enabled !== false;", "return !!cfg;",
          expect="FAIL  enabled:false is treated as absent",
          name="enabled:false no longer honoured")

# Overnight rest must be excluded from duty, or HGV days exhaust the budget asleep.
h.replace(MOD, "if (points[i].status === 'OVERNIGHT') {", "if (points[i].status === 'NEVER') {",
          expect="FAIL  overnight minutes summed incrementally",
          name="overnight rest counted as duty")

sys.exit(h.finish())
