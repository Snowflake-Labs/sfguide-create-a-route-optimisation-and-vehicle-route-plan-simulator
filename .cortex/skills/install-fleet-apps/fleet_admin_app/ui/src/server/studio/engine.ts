// Studio synthetic telemetry orchestrator. The pure helpers
// (POI loading, routing, interpolation, dwell emission, fleet build, freight
// offers) live in engine/*; this file only hosts the day-by-day generateTelemetry
// async generator that ties them together and emits SSE events to jobs.ts.
//
// Per-day execution is parallelised: up to `config.parallelism` (default 8)
// vehicles run their ORS-bound day simultaneously, and telemetry is streamed in
// 2k-point batches as workers complete instead of one giant flush per day.

import {
  GenerationConfig, DwellConfig, createRng, rngInt, resolveVehicleType, uuid,
  haversineKm,
} from './profiles';
import { log } from '../diagnostics';

import type {
  POI, RouteGeometry, TelemetryPoint, TripRecord, GenerationEvent,
  GenerationProgress, SnowSqlFn, VehicleLifecycle, FleetMember,
} from './engine/types';

import { loadPOIs } from './engine/routability';
import {
  fetchRoute, fetchDetourRoute, pickDestination,
  pickNearestRoutableNeighbor, pickDetourWaypoint, probeRoutability,
  clearRouteCache, routeCacheStats,
} from './engine/routing';
import { interpolateRoute } from './engine/interpolate';
import { emitDwell, emitLongIdleDwell } from './engine/dwell';
import { overrunAllowanceHours } from './engine/shift-overrun';
import { dayBudget, overnightMinutes } from './engine/work-week';

export type {
  TelemetryPoint, TripRecord, GenerationEvent, POI, RouteGeometry,
  FleetMember, GenerationProgress, RouteFetchResult, Offer, DeliveryOffer,
  Partner, PartnerHistoryRow,
} from './engine/types';

// Re-exports kept for backwards-compatibility with jobs.ts and tests.
export { generateOffers } from './engine/offers';
/** @deprecated Use generateOffers */
export { generateOffers as generateDeliveries } from './engine/offers';
export { generatePartners, generatePartnerHistory } from './engine/partners';
export { buildFleet } from './engine/fleet';
export { loadPOIs } from './engine/routability';
export { probeRoutability } from './engine/routing';
// Universal-generation engines (Overture + free Marketplace). Each writes a
// region-scoped, JOB_ID-versioned SYNTHETIC_DATASETS.UNIFIED entity table.
export { generateAnchors } from './engine/anchors';
export { generateParticipants } from './engine/participants';
export { generateDemographics } from './engine/demographics';
export { generateHazardZones } from './engine/hazard';
export { generateDemandCatalog } from './engine/demand';
// Route-optimization PLACES + LOOKUP, JOB_ID-versioned (first-class generator,
// replaces the legacy external-proc + blanket-re-tag path).
export { generatePlacesAndLookup } from './engine/places';
export type { PlacesLookupResult } from './engine/places';

interface VehicleDayResult {
  vehicleId: string;
  points: TelemetryPoint[];
  trips: TripRecord[];
  successes: number;
  failures: number;
  unroutable: number;
  busyUntilDayOffset?: number;
  /** On-duty minutes worked this vehicle-day, overnight rest excluded. */
  dutyMinutes?: number;
}

// `fleet` is REQUIRED and must be the SAME array that was written to DIM_FLEET.
// This used to be rebuilt here from a second, differently-seeded RNG
// (`createRng(start_date.length * 31 + num_vehicles)`) while jobs.ts inserted a
// fleet drawn from `createRng(num_vehicles * 31)`. Vehicle ids are index-derived
// so every join still succeeded and every panel still populated, but everything
// rng-derived (home_poi, profile_type, base_speed_kmh, and the ghost window)
// described a DIFFERENT fleet than the one that produced the facts. Measured on
// a live account: 2 of 96 Europe vehicles had a DIM_FLEET home base matching
// their first telemetry ping, and speeding rate by driver profile was flat
// (COMPLIANT 5.78%, MILD 5.83%, OUTLIER 5.19%) - i.e. the dimension was
// uncorrelated with the behaviour it is supposed to explain. Never rebuild the
// fleet in here.
export async function* generateTelemetry(
  config: GenerationConfig,
  snowSql: SnowSqlFn,
  fleet: FleetMember[],
  onProgress?: (p: GenerationProgress) => void,
  abortSignal?: { aborted: boolean },
  onLog?: (msg: string) => void,
): AsyncGenerator<GenerationEvent, void, void> {
  const rng = createRng(config.time.start_date.length * 31 + config.fleet.num_vehicles);
  const vt = resolveVehicleType(config);
  const PARALLELISM = Math.max(1, Math.floor(config.parallelism ?? 8));
  const STREAM_FLUSH_THRESHOLD = 2000;

  // Fresh per-job route cache so hit-rate stats and memory are scoped to this run.
  clearRouteCache();

  log('INFO', 'Studio', `Starting generation for ${config.region}`, {
    detail: {
      vehicleType: vt, profile: config.ors_profile, mode: config.mode,
      vehicles: config.fleet.num_vehicles, tripsPerDay: config.fleet.trips_per_day,
      days: config.time.start_date + ' to ' + config.time.end_date,
      bbox: config.bbox,
      driverProfiles: Object.keys(config.driver_profiles),
      parallelism: PARALLELISM,
    },
  });
  const pois = await loadPOIs(config, snowSql, onLog);

  // Pre-flight probe: confirm at least 3 of 5 random POI pairs actually route on the
  // active graph before we burn time generating telemetry. This catches both the
  // historical Germany/CH border-leak and any other graph/POI mismatch (wrong profile,
  // unprovisioned region, partial graph).
  const probe = await probeRoutability(pois, config.ors_profile, config.region, snowSql, { rng });
  log('INFO', 'Studio', `Pre-flight POI routability probe: ${probe.success}/${probe.total} succeeded`, {
    detail: { region: config.region, profile: config.ors_profile, failures: probe.failures.slice(0, 3) },
  });
  onLog?.(`Pre-flight routability: ${probe.success}/${probe.total} of random POI pairs routed`);
  if (!probe.ok) {
    const sample = probe.failures.slice(0, 3).map(f => `(${f.origin[0].toFixed(4)},${f.origin[1].toFixed(4)})->(${f.dest[0].toFixed(4)},${f.dest[1].toFixed(4)}):${f.reason}`).join('; ');
    throw new Error(
      `POI/graph mismatch: only ${probe.success}/${probe.total} pre-flight pairs routed for ` +
      `region=${config.region} profile=${config.ors_profile}. ` +
      `Likely causes: bbox extends beyond country graph, wrong profile for region, or graph not yet ready. ` +
      `Sample failures: ${sample}`
    );
  }

  const profileBreakdown: Record<string, number> = {};
  for (const m of fleet) profileBreakdown[m.profile_type] = (profileBreakdown[m.profile_type] || 0) + 1;
  const shiftBreakdown: Record<string, number> = {};
  for (const m of fleet) {
    const key = `${m.shift_start}:00-${m.shift_end}:00`;
    shiftBreakdown[key] = (shiftBreakdown[key] || 0) + 1;
  }
  log('INFO', 'Studio', `Using fleet of ${fleet.length} ${vt} vehicles as written to DIM_FLEET (parallelism=${PARALLELISM})`, {
    detail: { driverProfiles: profileBreakdown, shifts: shiftBreakdown, homePoisUsed: new Set(fleet.map(m => m.home_poi.location_id)).size },
  });

  const startDate = new Date(config.time.start_date + 'T00:00:00Z');
  const endDate = new Date(config.time.end_date + 'T23:59:59Z');
  const totalDays = Math.ceil((endDate.getTime() - startDate.getTime()) / 86400000);
  let totalPoints = 0;
  let totalTrips = 0;
  let routeSuccesses = 0;
  let routeFailures = 0;
  let consecutiveFails = 0;
  let unroutableSkips = 0;
  // Trips produced per vehicle across the whole horizon, so the run can report
  // WHICH vehicles ended up with none. Until this existed, a vehicle that lost
  // every route call was indistinguishable from one the generator deliberately
  // parked: both emit IDLE-only telemetry with no trip and no schedule row, and
  // only fleet-wide counters (unroutableSkips / routeFailures) recorded that
  // anything had gone wrong at all.
  const tripsByVehicle = new Map<string, number>();
  const unroutablePoiIds = new Set<string>();
  const busyUntil = new Map<string, number>();
  // Per-vehicle duty minutes by day offset, for the weekly budget. Safe to read
  // inside a worker because every vehicle-day of day N settles before day N+1
  // is dispatched.
  const dutyLedger = new Map<string, number[]>();
  const recordDuty = (r: VehicleDayResult, dayOffset: number) => {
    if (!r.dutyMinutes) return;
    const ledger = dutyLedger.get(r.vehicleId) ?? [];
    ledger[dayOffset] = (ledger[dayOffset] ?? 0) + r.dutyMinutes;
    // Days a spilled trip reserved are worked days, not rest days, for the
    // consecutive-days rule. Their minutes are already on the start day.
    for (let d = dayOffset + 1; d <= (r.busyUntilDayOffset ?? dayOffset); d++) {
      ledger[d] = Math.max(ledger[d] ?? 0, 0.001);
    }
    dutyLedger.set(r.vehicleId, ledger);
  };
  const MAX_CONSECUTIVE_FAILURES = 25;
  const MIN_ATTEMPTS_BEFORE_STOP = 20;
  // Fewer retries on continent-scale regions: each retry is a full ORS call, and
  // once the POI pool is routable (filter fix) genuine unroutable picks are rare,
  // so 3 retries mostly burns calls. Small regions keep 3 for robustness.
  const isLargeRegion = (config.region_area_km2 ?? 0) >= 1_000_000;
  const MAX_ROUTE_RETRIES = isLargeRegion ? 2 : 3;
  const RECOVERY_THRESHOLD = 10;
  const RECOVERY_COOLDOWN_MS = 5 * 60 * 1000;
  let lastRecoveryMs = 0;
  let recoveryInFlight: Promise<void> | null = null;

  // Single-flight ORS recovery shared across all parallel workers.
  async function tryRecover() {
    if (recoveryInFlight) return recoveryInFlight;
    if (Date.now() - lastRecoveryMs <= RECOVERY_COOLDOWN_MS) return;
    lastRecoveryMs = Date.now();
    log('WARN', 'Studio', `${consecutiveFails} consecutive failures, attempting ORS service recovery...`, {
      detail: { region: config.region, profile: config.ors_profile, routeSuccesses },
    });
    recoveryInFlight = (async () => {
      try {
        await snowSql('ALTER SERVICE IF EXISTS OPENROUTESERVICE_APP.CORE.ROUTING_GATEWAY_SERVICE RESUME');
        // v1.1.0: bare ORS_SERVICE removed; resume per-region service for the
        // active region (defaults to SANFRANCISCO when region is missing).
        const recoveryRegion = (config.region || 'SanFrancisco').replace(/\s+/g, '').toUpperCase();
        await snowSql(`ALTER SERVICE IF EXISTS OPENROUTESERVICE_APP.CORE.ORS_SERVICE_${recoveryRegion} RESUME`);
        await new Promise(resolve => setTimeout(resolve, 30000));
        log('INFO', 'Studio', 'ORS recovery attempt complete, resuming generation');
      } catch (e: any) {
        log('WARN', 'Studio', `ORS recovery failed: ${e.message?.slice(0, 200)}`);
      } finally {
        recoveryInFlight = null;
      }
    })();
    return recoveryInFlight;
  }

  // Per-vehicle day simulation. Pure local state apart from the shared
  // unroutablePoiIds set (Set.add is safe under JS event-loop concurrency).
  // Returns accumulated points/trips/stats; the parent generator yields them.
  async function simulateMemberDay(
    member: FleetMember,
    dayOffset: number,
    currentDay: Date,
    isWeekend: boolean,
    memberRng: () => number,
  ): Promise<VehicleDayResult> {
    const points: TelemetryPoint[] = [];
    const trips: TripRecord[] = [];
    let successes = 0;
    let failures = 0;
    let unroutable = 0;
    let busyUntilDayOffset: number | undefined;

    // Day-spill guard FIRST. This must precede the ghost branch below: the ghost
    // emitter writes a midnight-anchored block of totalGhostDays * 86400 s of
    // home-pinned IDLE pings regardless of anything else, so if the previous
    // vehicle-day spilled past midnight into this one, running it here would lay
    // that block straight over the tail of the still-active trip - manufacturing
    // exactly the interleaved-stream artifact the reservation exists to prevent.
    if ((busyUntil.get(member.vehicle_id) ?? -1) >= dayOffset) {
      return { vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable };
    }

    // Ghost trailer handling - vehicle is parked at home for several days.
    const inGhostWindow = member.ghost_start_day !== undefined
      && member.ghost_end_day !== undefined
      && dayOffset >= member.ghost_start_day
      && dayOffset <= member.ghost_end_day;
    if (inGhostWindow) {
      // On any ghost day other than the first, the long-idle pings were
      // already emitted on the start day - skip silently.
      if (dayOffset !== member.ghost_start_day) {
        return { vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable };
      }
      const ghostCfg = config.ghost_trailer!;
      const totalGhostDays = (member.ghost_end_day! - member.ghost_start_day!) + 1;
      const ghostStartTime = new Date(Date.UTC(currentDay.getUTCFullYear(), currentDay.getUTCMonth(), currentDay.getUTCDate(), 0, rngInt(memberRng, 0, 30)));
      const ghostLifecycle: VehicleLifecycle = {
        vehicle: { ...member, battery_pct: config.battery ? 100 : -1 },
        lat: member.home_poi.lat,
        lng: member.home_poi.lng,
        currentTime: ghostStartTime,
        state: 'IDLE',
        location_id: member.home_poi.location_id,
        location_type: member.home_poi.location_type,
        dailyDrivingMin: 0,
        minSinceBreak: 0,
        tripSeq: 0,
        odometerKm: 0,
        pointIndex: 0,
      };
      const durationSec = totalGhostDays * 86400;
      points.push(...emitLongIdleDwell(
        ghostLifecycle, config, member.home_poi,
        durationSec, ghostCfg.ping_interval_min_sec, ghostCfg.ping_interval_max_sec, memberRng,
      ));
      // Reserve the whole ghost window, so the days this block already covers
      // cannot also run a normal operating day on top of it.
      return {
        vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable,
        busyUntilDayOffset: member.ghost_end_day!,
      };
    }

    const operatingRate = config.fleet.daily_operating_rate
      || (isWeekend ? (config.fleet.weekend_operating_rate || 0.4) : (config.fleet.weekday_operating_rate || 0.85));
    if (memberRng() > operatingRate) {
      return { vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable };
    }
    // Weekly budget AFTER the operating-rate draw, so the RNG sequence - and
    // therefore every preset without a work_week block - is unchanged.
    const budget = dayBudget(dutyLedger.get(member.vehicle_id) ?? [], dayOffset, config.work_week);
    if (!budget.canWork) {
      return { vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable };
    }

    const shiftStart = member.shift_start;
    const lifecycle: VehicleLifecycle = {
      vehicle: { ...member, battery_pct: config.battery ? 100 : -1 },
      lat: member.home_poi.lat,
      lng: member.home_poi.lng,
      currentTime: new Date(Date.UTC(currentDay.getUTCFullYear(), currentDay.getUTCMonth(), currentDay.getUTCDate(), shiftStart, rngInt(memberRng, 0, 30))),
      state: 'DWELL_ORIGIN',
      location_id: member.home_poi.location_id,
      location_type: member.home_poi.location_type,
      dailyDrivingMin: 0,
      minSinceBreak: 0,
      tripSeq: 0,
      odometerKm: 0,
      pointIndex: 0,
    };

    const numTrips = rngInt(memberRng, config.fleet.trips_per_day.min, config.fleet.trips_per_day.max);
    let currentOriginPoi = member.home_poi;
    // Hoisted out of the trip loop: the day-spill reservation is now computed
    // AFTER the loop and after the post-loop legs, so both need this in scope.
    const dayStartMidnight = Date.UTC(
      currentDay.getUTCFullYear(), currentDay.getUTCMonth(), currentDay.getUTCDate(),
    );

    // How far past the rostered shift end this vehicle may work TODAY if it still
    // has jobs left. Drawn ONCE per vehicle-day: drawing per trip would let the
    // allowance change mid-shift, so a day could stop and then resume.
    //
    // This is an ALLOWANCE, not an instruction. The loop below still ends when
    // the assignment is exhausted, so a shift with time to spare gains nothing
    // and only a capacity-bound shift accrues overtime - which is what makes the
    // overtime explainable (more work was assigned than fits). See
    // engine/shift-overrun.ts for the measurements that motivated this.
    const overrunHours = overrunAllowanceHours({
      shiftStartHour: member.shift_start,
      shiftEndHour: member.shift_end,
      driverProfile: member.profile_type,
      cfg: config.shift_overrun,
      draw: memberRng(),
    });

    // Empty-leg / deadhead modeling (all vehicle types, default on). Routes a
    // repositioning leg from the vehicle's current location to `toPoi`, emitting
    // MOVING pings and a TRIP_KIND='EMPTY' trip row. Returns true when the
    // vehicle actually moved; false when unroutable (vehicle stays put - never
    // teleports). Used between jobs (drop-off -> next pickup) and at end of day
    // (last drop-off -> home base), so the path stays continuous and empty miles
    // (EMPTY km / total km) are measurable.
    const emptyLegsEnabled = config.empty_legs?.enabled ?? true;
    async function emitEmptyLeg(toPoi: POI): Promise<boolean> {
      if (!toPoi || toPoi.location_id === lifecycle.location_id) return false;
      let route: RouteGeometry | null = null;
      for (let attempt = 0; attempt < MAX_ROUTE_RETRIES; attempt++) {
        const r = await fetchRoute(lifecycle.lat, lifecycle.lng, toPoi.lat, toPoi.lng, config.ors_profile, config.region, snowSql);
        if (r && r !== 'UNROUTABLE') { route = r; break; }
        if (r === 'UNROUTABLE' && toPoi.location_id) unroutablePoiIds.add(toPoi.location_id);
      }
      if (!route || route.coordinates.length < 2) return false;
      const legTripId = uuid(memberRng);
      const legStart = new Date(lifecycle.currentTime);
      const fromPoiId = lifecycle.location_id ?? currentOriginPoi.location_id;
      const fromLat = lifecycle.lat;
      const fromLon = lifecycle.lng;
      lifecycle.state = 'MOVING';
      points.push(...interpolateRoute(route, config, lifecycle, legTripId, toPoi, memberRng, false));
      lifecycle.location_id = toPoi.location_id;
      lifecycle.location_type = toPoi.location_type;
      const legEnd = new Date(lifecycle.currentTime);
      trips.push({
        trip_id: legTripId,
        vehicle_id: member.vehicle_id,
        driver_id: member.driver_id,
        vehicle_type: vt,
        region: config.region,
        origin_poi_id: fromPoiId,
        destination_poi_id: toPoi.location_id,
        origin_lat: fromLat,
        origin_lon: fromLon,
        destination_lat: toPoi.lat,
        destination_lon: toPoi.lng,
        route_coordinates: route.coordinates as [number, number][],
        distance_km: Math.round((route.distance_m / 1000) * 100) / 100,
        duration_minutes: Math.round(((legEnd.getTime() - legStart.getTime()) / 60000) * 100) / 100,
        planned_route_coordinates: null,
        planned_distance_km: null,
        is_detour: false,
        detour_distance_km: null,
        trip_start: legStart,
        trip_end: legEnd,
        status: 'COMPLETED',
        ors_profile: config.ors_profile,
        trip_kind: 'EMPTY',
      });
      return true;
    }

    const dayStartMs = lifecycle.currentTime.getTime();
    let restMin = 0;
    let restScan = 0;
    const dutyMinSoFar = () => {
      const r = overnightMinutes(points, restScan);
      restMin += r.minutes;
      restScan = r.next;
      return (lifecycle.currentTime.getTime() - dayStartMs) / 60000 - restMin;
    };

    for (let t = 0; t < numTrips; t++) {
      if (abortSignal?.aborted) break;
      // WEEKLY cap - hard, like the legal driving cap below: no new job once the
      // rolling-window duty budget is spent. Checked before the job starts, so
      // the job in progress is always finished.
      if (dutyMinSoFar() >= budget.remainingMin) break;
      const shiftEnd = member.shift_end < member.shift_start ? member.shift_end + 24 : member.shift_end;
      const currentHour = lifecycle.currentTime.getUTCHours() + (lifecycle.currentTime.getUTCHours() < member.shift_start ? 24 : 0);
      // ROSTER boundary - soft. Exceeding it is ordinary overtime, so the vehicle
      // may keep working its remaining jobs up to today's allowance. With
      // overrunHours = 0 (no shift_overrun config, or a day that does not run
      // late) this is exactly the historical hard stop.
      if (currentHour >= shiftEnd + overrunHours) break;

      if (config.breaks && lifecycle.minSinceBreak >= config.breaks.driving_hours_between_breaks * 60) {
        const breakDwell: DwellConfig = { median_min: config.breaks.mandatory_break_duration_min, sigma: 0.2, max_min: config.breaks.mandatory_break_duration_min * 1.5 };
        const restPois = pois.filter(p => p.location_type === 'REST_STOP');
        const breakPoi = restPois.length > 0 ? restPois[Math.floor(memberRng() * restPois.length)] : currentOriginPoi;
        points.push(...emitDwell(lifecycle, config, null, breakDwell, 'DWELL_REST', breakPoi, memberRng));
        lifecycle.minSinceBreak = 0;
      }

      // LEGAL cap - hard, deliberately unlike the roster boundary above. A driver
      // may finish a late route; they may not drive beyond permitted hours. Real
      // breaches are modelled separately and rarely as IS_HOS_VIOLATION.
      if (config.breaks?.max_daily_driving_hours && lifecycle.dailyDrivingMin >= config.breaks.max_daily_driving_hours * 60) break;

      if (config.battery && lifecycle.vehicle.battery_pct <= (config.battery.recharge_threshold_pct || 15)) {
        const rechargeDwell: DwellConfig = { median_min: 20, sigma: 0.3, max_min: 40 };
        points.push(...emitDwell(lifecycle, config, null, rechargeDwell, 'DWELL_RECHARGE', currentOriginPoi, memberRng));
        lifecycle.vehicle.battery_pct = 100;
      }

      // Prefer destinations not already known to be unroutable, so as the run
      // learns dead POIs it stops picking them on the FIRST attempt (not just in
      // the retry loop). Rebuilt once per trip; falls back to the full list if
      // filtering leaves too few candidates.
      const routableCandidates = unroutablePoiIds.size > 0
        ? pois.filter(p => !unroutablePoiIds.has(p.location_id))
        : pois;
      const pickPool = routableCandidates.length > 10 ? routableCandidates : pois;

      // Reposition to the next pickup as an EMPTY leg (deadhead). The pickup is
      // chosen independently of the previous drop-off so the move is a visible
      // routed movement, not a teleport. The first job (t===0) starts at home.
      if (emptyLegsEnabled && t > 0) {
        const pickupPoi = pickDestination(currentOriginPoi, pickPool, config, memberRng);
        if (await emitEmptyLeg(pickupPoi)) {
          currentOriginPoi = pickupPoi;
        }
      }

      let destPoi = pickDestination(currentOriginPoi, pickPool, config, memberRng);
      const tripId = uuid(memberRng);
      const tripStartTime = new Date(lifecycle.currentTime);

      const originDwellKey = currentOriginPoi.location_type === 'WAREHOUSE' ? 'warehouse' : 'origin';
      let originDwell = config.dwell[originDwellKey];
      if (!originDwell || !('median_min' in originDwell)) {
        originDwell = { median_min: 5, sigma: 0.5, max_min: 20 };
      }
      points.push(...emitDwell(lifecycle, config, tripId, originDwell as DwellConfig, 'DWELL_ORIGIN', currentOriginPoi, memberRng));

      const detourProb = config.detour?.probability ?? config.routing.detour_probability ?? 0.05;
      const shouldDetour = memberRng() < detourProb;
      let plannedRoute: RouteGeometry | null = null;
      let actualRoute: RouteGeometry | null = null;
      let isDetour = false;
      let attemptsUnroutable = 0;
      let attemptsHardFail = 0;

      for (let attempt = 0; attempt < MAX_ROUTE_RETRIES; attempt++) {
        const result = await fetchRoute(lifecycle.lat, lifecycle.lng, destPoi.lat, destPoi.lng, config.ors_profile, config.region, snowSql);
        if (result && result !== 'UNROUTABLE') {
          plannedRoute = result;
          break;
        }
        if (result === 'UNROUTABLE') {
          attemptsUnroutable++;
          if (destPoi.location_id) unroutablePoiIds.add(destPoi.location_id);
          if (currentOriginPoi.location_id) unroutablePoiIds.add(currentOriginPoi.location_id);
        } else {
          attemptsHardFail++;
        }
        if (attempt < MAX_ROUTE_RETRIES - 1) {
          const candidatePois = pois.filter(p => !unroutablePoiIds.has(p.location_id));
          const fromPois = candidatePois.length > 10 ? candidatePois : pois;
          destPoi = pickDestination(currentOriginPoi, fromPois, config, memberRng);
          if (attempt === MAX_ROUTE_RETRIES - 2) {
            const nearbyPoi = pickNearestRoutableNeighbor(currentOriginPoi, fromPois, memberRng);
            if (nearbyPoi) {
              currentOriginPoi = nearbyPoi;
              lifecycle.lat = nearbyPoi.lat;
              lifecycle.lng = nearbyPoi.lng;
              lifecycle.location_id = nearbyPoi.location_id;
              lifecycle.location_type = nearbyPoi.location_type;
            }
          }
        }
      }

      if (plannedRoute) {
        successes++;
      } else if (attemptsHardFail === 0 && attemptsUnroutable > 0) {
        unroutable++;
        continue;
      } else {
        failures++;
        // Recovery + hard-stop checks happen in the parent loop after this
        // worker resolves; we just bail out of this vehicle's day here.
        break;
      }

      if (shouldDetour && plannedRoute) {
        const waypoint = pickDetourWaypoint(currentOriginPoi, destPoi, pois, memberRng);
        if (waypoint) {
          const detoured = await fetchDetourRoute(
            lifecycle.lat, lifecycle.lng,
            waypoint.lat, waypoint.lng,
            destPoi.lat, destPoi.lng,
            config.ors_profile, config.region, snowSql
          );
          if (detoured && detoured !== 'UNROUTABLE' && detoured.coordinates.length >= 2) {
            actualRoute = detoured;
            isDetour = true;
          } else if (detoured === 'UNROUTABLE' && waypoint.location_id) {
            unroutablePoiIds.add(waypoint.location_id);
          }
        }
      }

      const routeToFollow = actualRoute || plannedRoute;

      if (routeToFollow && routeToFollow.coordinates.length >= 2) {
        lifecycle.state = 'MOVING';
        points.push(...interpolateRoute(routeToFollow, config, lifecycle, tripId, destPoi, memberRng, isDetour));
      } else {
        lifecycle.lat = destPoi.lat;
        lifecycle.lng = destPoi.lng;
        lifecycle.currentTime = new Date(lifecycle.currentTime.getTime() + rngInt(memberRng, 300, 1200) * 1000);
      }

      const destDwellKey = 'destination';
      let destDwell = config.dwell[destDwellKey];
      if (!destDwell || !('median_min' in destDwell)) {
        destDwell = { median_min: 3, sigma: 0.5, max_min: 15 };
      }
      points.push(...emitDwell(lifecycle, config, tripId, destDwell as DwellConfig, 'DWELL_DESTINATION', destPoi, memberRng));

      const tripEndTime = new Date(lifecycle.currentTime);
      const actualDistKm = routeToFollow ? routeToFollow.distance_m / 1000 : haversineKm(currentOriginPoi.lat, currentOriginPoi.lng, destPoi.lat, destPoi.lng);
      const plannedDistKm = plannedRoute ? plannedRoute.distance_m / 1000 : actualDistKm;
      const durationMin = (tripEndTime.getTime() - tripStartTime.getTime()) / 60000;

      if (routeToFollow && routeToFollow.coordinates.length >= 2) {
        const tripRecord: TripRecord = {
          trip_id: tripId,
          vehicle_id: member.vehicle_id,
          driver_id: member.driver_id,
          vehicle_type: vt,
          region: config.region,
          origin_poi_id: currentOriginPoi.location_id,
          destination_poi_id: destPoi.location_id,
          origin_lat: currentOriginPoi.lat,
          origin_lon: currentOriginPoi.lng,
          destination_lat: destPoi.lat,
          destination_lon: destPoi.lng,
          route_coordinates: routeToFollow.coordinates as [number, number][],
          distance_km: Math.round(actualDistKm * 100) / 100,
          duration_minutes: Math.round(durationMin * 100) / 100,
          planned_route_coordinates: isDetour && plannedRoute ? plannedRoute.coordinates as [number, number][] : null,
          planned_distance_km: isDetour ? Math.round(plannedDistKm * 100) / 100 : null,
          is_detour: isDetour,
          detour_distance_km: isDetour ? Math.round((actualDistKm - plannedDistKm) * 100) / 100 : null,
          trip_start: tripStartTime,
          trip_end: tripEndTime,
          status: 'COMPLETED',
          ors_profile: config.ors_profile,
          trip_kind: 'LADEN',
        };
        trips.push(tripRecord);
      }

      // The day has spilled past midnight. Stop taking new jobs, but do NOT
      // compute the reservation here - the post-loop return-to-base leg and the
      // end-of-day idle still advance the clock, and reserving before them
      // systematically under-reserves. See the block after the loop.
      const daysConsumedSoFar = Math.floor(
        (lifecycle.currentTime.getTime() - dayStartMidnight) / 86400000,
      );
      if (daysConsumedSoFar > 0) {
        break;
      }

      currentOriginPoi = destPoi;
      lifecycle.tripSeq++;
    }

    // Return-to-base: close the operating day with an EMPTY leg from the last
    // drop-off back to the home POI, so the day ends where the next one starts
    // (and where ghost/idle pings are emitted) - removing the home_poi teleport.
    if (emptyLegsEnabled && currentOriginPoi.location_id !== member.home_poi.location_id) {
      if (await emitEmptyLeg(member.home_poi)) {
        currentOriginPoi = member.home_poi;
      }
    }

    // Day-spill reservation: AFTER the return-to-base leg, BEFORE the idle.
    // Both bounds are load-bearing, and they guard different failures.
    //
    // AFTER the empty leg, because that leg is real MOVEMENT - it writes a trip
    // row and can cross midnight (or two midnights, once an OVERNIGHT rest is
    // inserted mid-route). It used to be computed inside the trip loop, before
    // this leg, so whatever the leg consumed was never reserved and the next
    // vehicle-day started at shift_start and ran CONCURRENTLY with it: 42
    // strictly overlapping trip pairs across 24 vehicles on UsTexas, the longest
    // 1,030 minutes (UnitedStatesOfAmerica 38 / 20 / 1,787 min). Worked example
    // V-DRI-00086, two trips alternating by timestamp 436 km apart, which
    // produced 36 "visits" to one site on one day.
    //
    // BEFORE the idle, because the idle is PARKED-AT-BASE time, not work, and it
    // is clamped below so it cannot reach the next shift. Counting it here
    // over-reserves: idle max_min is 20-30 min across the presets, so a day
    // ending after ~23:30 pushes the clock past midnight, daysConsumed becomes 1
    // and the whole NEXT operating day is skipped - trading the overlap for
    // silently missing data. The clamp and this ordering are therefore a pair:
    // remove the clamp and an unbounded idle overlaps the next shift with nothing
    // watching, because the reservation no longer looks at it.
    const daysConsumed = Math.floor(
      (lifecycle.currentTime.getTime() - dayStartMidnight) / 86400000,
    );
    if (daysConsumed > 0) {
      busyUntilDayOffset = dayOffset + daysConsumed;
    }

    // Duty for the weekly budget, measured here for the same reason as the
    // reservation above: after the return-to-base leg (real work), before the
    // idle heartbeat (parked at base, not duty). A day with no trip is not a
    // worked day.
    const dutyMinutes = trips.length > 0 ? Math.max(0, dutyMinSoFar()) : 0;

    // End-of-day idle heartbeat, CLAMPED to the next shift start.
    //
    // This emitter is trip-less and knows nothing about trip activity, and its
    // duration is a lognormal sample that `long_wait_probability` can double past
    // max_min (see emitDwell). Unbounded on the right, it runs into the vehicle's
    // NEXT shift and interleaves home-pinned pings into the middle of the next
    // day's active dwell - 1,204 such pings on UsTexas, 1,192 of them a >5 km jump
    // from the previous ping. Downstream that is not cosmetic: the ping becomes a
    // sequence discontinuity that shreds one delivery dwell into three, and it
    // becomes the "next ping after the fence" that Delivery Sync reads as evidence
    // of DEPARTURE, so the notification feed announced a departure while the
    // vehicle was still parked on the customer's site 434 km away.
    //
    // long_wait_probability is dropped rather than clamped: the tail is what
    // overruns, and a parked heartbeat gains nothing analytically from it.
    const idleDwell = config.dwell.idle;
    if (idleDwell && 'median_min' in idleDwell) {
      const nextShiftStartMs = dayStartMidnight + 86400000 + shiftStart * 3600000;
      const budgetMin = (nextShiftStartMs - lifecycle.currentTime.getTime()) / 60000;
      if (budgetMin > 0) {
        const capped: DwellConfig = {
          ...(idleDwell as DwellConfig),
          median_min: Math.min((idleDwell as DwellConfig).median_min, budgetMin),
          max_min: Math.min((idleDwell as DwellConfig).max_min, budgetMin),
          long_wait_probability: undefined,
        };
        points.push(...emitDwell(lifecycle, config, null, capped, 'IDLE', currentOriginPoi, memberRng));
      }
    }

    return {
      vehicleId: member.vehicle_id, points, trips, successes, failures, unroutable,
      busyUntilDayOffset, dutyMinutes,
    };
  }

  // Day loop: dispatch up to PARALLELISM vehicle-day workers concurrently and
  // drain results race-style. Mid-day flushes keep the SSE stream alive and
  // overlap inserts with subsequent ORS calls.
  for (let dayOffset = 0; dayOffset < totalDays; dayOffset++) {
    if (abortSignal?.aborted) return;

    const currentDay = new Date(startDate.getTime() + dayOffset * 86400000);
    const isWeekend = currentDay.getUTCDay() === 0 || currentDay.getUTCDay() === 6;
    const dayBatch: TelemetryPoint[] = [];

    // Pre-derive a stable per-vehicle RNG seed so worker order does not change
    // any single vehicle's emitted sequence (the global rng state still drifts
    // non-deterministically across runs because of concurrency, but at least
    // each vehicle's day stays self-consistent).
    const memberRngs = fleet.map(() =>
      createRng(Math.floor(rng() * Number.MAX_SAFE_INTEGER) ^ (dayOffset * 2654435761)),
    );

    type Pending = Promise<{ idx: number; result: VehicleDayResult }>;
    const inFlight = new Map<number, Pending>();
    let nextIdx = 0;
    let stopRequested = false;

    const launchNext = () => {
      while (!stopRequested && inFlight.size < PARALLELISM && nextIdx < fleet.length) {
        const idx = nextIdx++;
        const member = fleet[idx];
        const p = simulateMemberDay(member, dayOffset, currentDay, isWeekend, memberRngs[idx])
          .then(result => ({ idx, result }));
        inFlight.set(idx, p);
      }
    };

    launchNext();

    while (inFlight.size > 0) {
      if (abortSignal?.aborted) return;
      const { idx, result } = await Promise.race(inFlight.values());
      inFlight.delete(idx);

      // Accumulate counters
      routeSuccesses += result.successes;
      routeFailures += result.failures;
      unroutableSkips += result.unroutable;
      totalTrips += result.trips.length;
      tripsByVehicle.set(result.vehicleId, (tripsByVehicle.get(result.vehicleId) || 0) + result.trips.length);
      if (result.successes > 0) {
        consecutiveFails = 0;
      } else       if (result.failures > 0) {
        consecutiveFails += result.failures;
      }

      if (result.busyUntilDayOffset != null) {
        busyUntil.set(result.vehicleId, result.busyUntilDayOffset);
      }
      recordDuty(result, dayOffset);

      // Emit trips immediately (they are small; consumer batches them at 50)
      for (const trip of result.trips) {
        yield { type: 'trip', record: trip };
      }

      // Buffer telemetry; flush incrementally to keep memory bounded and the
      // UI alive between days.
      dayBatch.push(...result.points);
      if (dayBatch.length >= STREAM_FLUSH_THRESHOLD) {
        const flush = dayBatch.splice(0);
        totalPoints += flush.length;
        yield { type: 'telemetry', points: flush };
      }

      // ORS recovery (single-flight across all parallel workers)
      if (consecutiveFails >= RECOVERY_THRESHOLD && Date.now() - lastRecoveryMs > RECOVERY_COOLDOWN_MS) {
        await tryRecover();
      }

      // Hard-fail if the engine never managed a single success
      const totalAttempts = routeSuccesses + routeFailures;
      if (consecutiveFails >= MAX_CONSECUTIVE_FAILURES && totalAttempts >= MIN_ATTEMPTS_BEFORE_STOP && routeSuccesses === 0) {
        log('ERROR', 'Studio', `ORS unavailable: ${routeFailures} consecutive failures, 0 successes`, {
          detail: { region: config.region, profile: config.ors_profile },
        });
        throw new Error(
          `ORS unavailable: ${routeFailures} consecutive route requests failed. ` +
          `Check that ORS is running and "${config.ors_profile}" is built for "${config.region}".`
        );
      }
      // Soft-stop after partial success
      if (consecutiveFails >= MAX_CONSECUTIVE_FAILURES && totalAttempts >= MIN_ATTEMPTS_BEFORE_STOP) {
        log('WARN', 'Studio', `Stopping: ${consecutiveFails} consecutive failures after ${routeSuccesses} successes`, {
          detail: { region: config.region, profile: config.ors_profile, totalAttempts },
        });
        stopRequested = true;
        // Drain remaining in-flight workers (they cannot be cancelled, but
        // their results still flow through this loop on the next iterations).
        if (dayBatch.length > 0) {
          totalPoints += dayBatch.length;
          yield { type: 'telemetry', points: dayBatch.splice(0) };
        }
        // Wait for the rest to settle before yielding the stopped event
        if (inFlight.size > 0) {
          const remaining = await Promise.all(inFlight.values());
          inFlight.clear();
          for (const { result: rest } of remaining) {
            if (rest.busyUntilDayOffset != null) {
              busyUntil.set(rest.vehicleId, rest.busyUntilDayOffset);
            }
            recordDuty(rest, dayOffset);
            for (const trip of rest.trips) yield { type: 'trip', record: trip };
            if (rest.points.length > 0) {
              totalPoints += rest.points.length;
              yield { type: 'telemetry', points: rest.points };
            }
            totalTrips += rest.trips.length;
            routeSuccesses += rest.successes;
            routeFailures += rest.failures;
            unroutableSkips += rest.unroutable;
          }
        }
        yield {
          type: 'stopped',
          reason: `Stopped after ${consecutiveFails} consecutive route failures ` +
                  `(profile=${config.ors_profile}, region=${config.region}, ` +
                  `${routeSuccesses}/${routeSuccesses + routeFailures} routes succeeded). ` +
                  `If ORS is healthy, many POIs may be unroutable for this profile.`,
          completedDays: dayOffset,
          totalDays,
          routeSuccesses,
          routeFailures,
        } as GenerationEvent;
        return;
      }

      onProgress?.({
        day: dayOffset + 1,
        totalDays,
        vehicleId: result.vehicleId,
        pointsToday: dayBatch.length,
        totalPoints: totalPoints + dayBatch.length,
        totalTrips,
        routeSuccesses,
        routeFailures,
        unroutableSkips,
        unroutablePois: unroutablePoiIds.size,
        status: `Day ${dayOffset + 1}: ${result.vehicleId} (${dayBatch.length} pts buffered, ${totalTrips} trips)`,
      });

      launchNext();
    }

    // End-of-day flush of whatever is left in dayBatch.
    if (dayBatch.length > 0) {
      totalPoints += dayBatch.length;
      yield { type: 'telemetry', points: dayBatch.splice(0) };
    }

    const unroutableSuffix = unroutableSkips > 0 ? `, ${unroutableSkips} unroutable POI skips (${unroutablePoiIds.size} unique)` : '';
    const rc = routeCacheStats();
    const cacheSuffix = ` [route cache ${(rc.hitRate * 100).toFixed(0)}% hit, ${rc.size} entries]`;
    onProgress?.({
      day: dayOffset + 1,
      totalDays,
      pointsToday: 0,
      totalPoints,
      totalTrips,
      routeSuccesses,
      routeFailures,
      unroutableSkips,
      unroutablePois: unroutablePoiIds.size,
      status: `Day ${dayOffset + 1}/${totalDays} complete: ${totalTrips} trips total${unroutableSuffix}${cacheSuffix}`,
    });
  }

  // Per-vehicle zero-trip diagnostic. A vehicle that produced no trip has no
  // actual or expected path anywhere downstream, and its whole stay collapses
  // into one unbroken IDLE dwell session. Two very different causes produce
  // that identical signature, so name both rather than leaving a reader to
  // guess from fleet-wide counters:
  //   ghost   - deliberate. config.ghost_trailer parked it for a day window,
  //             and when that window spans the horizon it never works at all.
  //   no_route- a defect. Every destination it tried was unroutable, or the
  //             routing engine hard-failed, and the trip loop skipped out.
  // The ghost share is expected (probability * fleet size); a non-zero
  // no_route count means the POI catalog and the graph disagree.
  const undispatched = fleet.filter(m => (tripsByVehicle.get(m.vehicle_id) || 0) === 0);
  if (undispatched.length > 0) {
    const ghosts = undispatched.filter(m => m.ghost_start_day !== undefined);
    const noRoute = undispatched.filter(m => m.ghost_start_day === undefined);
    const msg = `${undispatched.length}/${fleet.length} vehicles produced ZERO trips: `
      + `${ghosts.length} parked by design (ghost window), ${noRoute.length} with no routable work`
      + (noRoute.length > 0 ? ` - INVESTIGATE: ${noRoute.slice(0, 10).map(m => m.vehicle_id).join(', ')}` : '');
    log(noRoute.length > 0 ? 'WARN' : 'INFO', 'Studio', msg, {
      detail: {
        region: config.region,
        ghost_vehicles: ghosts.map(m => ({ vehicle_id: m.vehicle_id, from_day: m.ghost_start_day, to_day: m.ghost_end_day })),
        no_route_vehicles: noRoute.map(m => m.vehicle_id),
        unroutable_poi_skips: unroutableSkips,
        route_failures: routeFailures,
      },
    });
    onLog?.(msg);
  }
}
