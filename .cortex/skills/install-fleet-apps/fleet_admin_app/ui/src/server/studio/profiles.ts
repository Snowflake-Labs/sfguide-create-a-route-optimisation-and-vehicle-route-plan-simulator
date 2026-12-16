export type VehicleType = 'car' | 'ebike' | 'hgv';
export type RegionScale = 'city' | 'country';

export interface ProfileTemplate {
  id: string;
  name: string;
  description: string;
  vehicleType: VehicleType;
  orsProfile: 'driving-car' | 'cycling-electric' | 'driving-hgv';
  regionScale: RegionScale;
  defaultConfig: Partial<GenerationConfig>;
  feeds: string[];
}

export const PROFILE_TEMPLATES: ProfileTemplate[] = [
  {
    id: 'urban-car',
    name: 'Urban Car Fleet',
    description: 'Car fleet operating within a city',
    vehicleType: 'car',
    orsProfile: 'driving-car',
    regionScale: 'city',
    feeds: ['fleet-intelligence-car', 'emergency-response'],
    defaultConfig: {
      mode: 'urban_car',
      fleet: { num_vehicles: 50, weekday_operating_rate: 0.9, weekend_operating_rate: 0.6, trips_per_day: { min: 8, max: 20 } },
      shifts: [
        { name: 'Morning', start: 6, end: 14, proportion: 0.4 },
        { name: 'Afternoon', start: 14, end: 22, proportion: 0.4 },
        { name: 'Night', start: 22, end: 6, proportion: 0.2 },
      ],
      time: { start_date: '2026-03-01', end_date: '2026-03-07', chunk_size_days: 7 },
      distance_distribution: { short_pct: 0.6, short_max_km: 5, medium_pct: 0.3, medium_max_km: 15, long_pct: 0.1 },
      driver_profiles: {
        COMPLIANT: { proportion: 0.80, detour_probability: 0.05, speeding_probability: 0.05, speed_variance: 0.08 },
        MILD: { proportion: 0.15, detour_probability: 0.12, speeding_probability: 0.10, speed_variance: 0.12 },
        OUTLIER: { proportion: 0.05, detour_probability: 0.25, speeding_probability: 0.20, speed_variance: 0.18 },
      },
      routing: { optimal_route_probability: 0.75, alternative_route_probability: 0.20, detour_probability: 0.05, posted_speeds: { primary: 50, secondary: 40, residential: 30, default: 35 } },
      telemetry: { ping_interval_moving: { mean_sec: 10, std_sec: 3 }, ping_interval_dwell: { min_sec: 30, max_sec: 120 }, gps_jitter: { typical_m: 6, multipath_probability: 0.02, multipath_max_m: 80 } },
      dwell: { origin: { median_min: 3, sigma: 0.5, max_min: 12, long_wait_probability: 0.08 }, destination: { median_min: 2, sigma: 0.4, max_min: 20, long_wait_probability: 0.05 }, idle: { median_min: 5, sigma: 0.5, max_min: 20, long_wait_probability: 0.08 } },
      detour: { probability: 0.05, max_detour_factor: 1.4 },
      shift_overrun: { enabled: true, probability: 0.4, max_hours: 2.5, min_rest_hours: 8, profile_multiplier: { COMPLIANT: 0.6, MILD: 1.0, OUTLIER: 1.6 } },
      // Short haul: about 50h/week realised, never above 55h in any 7 days.
      work_week: { enabled: true, max_duty_hours: 55, window_days: 7, max_consecutive_days: 5 },
      poi_categories: ['restaurant', 'bar', 'hotel', 'corporate_or_business_office', 'shopping_mall', 'hospital', 'airport', 'cafe', 'coffee_shop', 'lounge'],
      base_speed_kmh: { min: 30, max: 55 },
      // Without a category_map every POI fell through to the mapper's catch-all
      // 'LOCATION', which is semantically empty and, because LOCATION was in no
      // consumer's monitored-site whitelist, made Delivery Sync render blank for
      // car regions. Keys mirror poi_categories above so the estate carries a
      // meaningful type. home_location_types makes the generator pick a depot,
      // which the DELIVERY_SYNC detector needs to exclude overnight parking.
      home_location_types: ['DESTINATION'],
      category_map: {
        STORE: ['shopping_mall', 'restaurant', 'cafe', 'coffee_shop', 'bar'],
        DESTINATION: ['corporate_or_business_office', 'hotel', 'hospital', 'airport', 'lounge'],
        _default: 'DESTINATION',
      },
      generates_offers: true,
      // Universal-generation entities (Overture + free Marketplace). Enabled on
      // the canonical seed preset so one Data Studio run produces anchors,
      // demographics, hazard zones, and the demand catalog. Demographics/hazard
      // are US-only (SafeGraph / FEMA) and gracefully yield 0 rows elsewhere;
      // anchors/demand work for any region with Overture coverage.
      generates_anchors: true,
      generates_demographics: true,
      generates_hazard: true,
      generates_demand: true,
      generates_places: true,
      // Emergency Response: 10 random medical centers + a 50km raw Overture-address
      // participant sample. The wizard's isochrone step filters this sample.
      anchor_limits: { HEALTH_FACILITY: 10 },
      generates_participants: true,
      participant_radius_km: 50,
      participant_sample_size: 3000,
      ghost_trailer: {
        probability: 0.05,
        start_day_min: 0,
        start_day_max: 2,
        duration_days_min: 1,
        duration_days_max: 2,
        ping_interval_min_sec: 120,
        ping_interval_max_sec: 600,
      },
    },
  },
  {
    id: 'urban-ebike',
    name: 'Urban E-Bike Fleet',
    description: 'Electric-bike fleet operating within an urban area',
    vehicleType: 'ebike',
    orsProfile: 'cycling-electric',
    regionScale: 'city',
    feeds: ['fleet-intelligence-ebike', 'emergency-response'],
    defaultConfig: {
      mode: 'urban_ebike',
      fleet: { num_vehicles: 100, daily_operating_rate: 0.85, trips_per_day: { min: 15, max: 35 } },
      shifts: [
        { name: 'Lunch', start: 10, end: 15, proportion: 0.3 },
        { name: 'Dinner', start: 17, end: 23, proportion: 0.5 },
        { name: 'AllDay', start: 10, end: 23, proportion: 0.2 },
      ],
      time: { start_date: '2026-03-01', end_date: '2026-03-07', chunk_size_days: 7 },
      distance_distribution: { short_pct: 0.7, short_max_km: 3, medium_pct: 0.25, medium_max_km: 8, long_pct: 0.05 },
      driver_profiles: {
        COMPLIANT: { proportion: 0.85, detour_probability: 0.03, speeding_probability: 0.02, speed_variance: 0.06 },
        MILD: { proportion: 0.12, detour_probability: 0.10, speeding_probability: 0.08, speed_variance: 0.10 },
        OUTLIER: { proportion: 0.03, detour_probability: 0.20, speeding_probability: 0.15, speed_variance: 0.14 },
      },
      routing: { optimal_route_probability: 0.85, alternative_route_probability: 0.12, detour_probability: 0.03, posted_speeds: { primary: 25, secondary: 20, residential: 15, default: 18 } },
      telemetry: { ping_interval_moving: { mean_sec: 8, std_sec: 2 }, ping_interval_dwell: { min_sec: 20, max_sec: 90 }, gps_jitter: { typical_m: 5, multipath_probability: 0.03, multipath_max_m: 60 } },
      dwell: { origin: { median_min: 4, sigma: 0.6, max_min: 15, long_wait_probability: 0.08 }, destination: { median_min: 2, sigma: 0.3, max_min: 18, long_wait_probability: 0.05 }, idle: { median_min: 6, sigma: 0.5, max_min: 20, long_wait_probability: 0.08 } },
      battery: { range_km: 60, drain_per_km: 1.67, recharge_threshold_pct: 15 },
      delivery_sla: { target_minutes: 30, warning_minutes: 25 },
      detour: { probability: 0.03, max_detour_factor: 1.3 },
      shift_overrun: { enabled: true, probability: 0.4, max_hours: 2.5, min_rest_hours: 8, profile_multiplier: { COMPLIANT: 0.6, MILD: 1.0, OUTLIER: 1.6 } },
      work_week: { enabled: true, max_duty_hours: 55, window_days: 7, max_consecutive_days: 5 },
      poi_categories: ['restaurant', 'fast_food_restaurant', 'cafe', 'bakery', 'pizzaria', 'casual_eatery', 'coffee_shop', 'sandwich_shop', 'chicken_restaurant'],
      base_speed_kmh: { min: 15, max: 22 },
      home_location_types: ['RESTAURANT'],
      category_map: {
        RESTAURANT: ['restaurant', 'fast_food_restaurant', 'cafe', 'bakery', 'pizzaria', 'casual_eatery', 'coffee_shop', 'sandwich_shop', 'chicken_restaurant'],
        _default: 'ADDRESS',
      },
      generates_offers: true,
      // Universal-generation entities (Overture + free Marketplace) for the
      // canonical seed preset. Emergency Response reads hazard + anchors.
      generates_anchors: true,
      generates_demographics: true,
      generates_hazard: true,
      generates_demand: true,
      generates_places: true,
      // Emergency Response: 10 random medical centers + a 50km raw Overture-address
      // participant sample. The wizard's isochrone step filters this sample.
      anchor_limits: { HEALTH_FACILITY: 10 },
      generates_participants: true,
      participant_radius_km: 50,
      participant_sample_size: 3000,
      ghost_trailer: {
        probability: 0.08,
        start_day_min: 0,
        start_day_max: 3,
        duration_days_min: 1,
        duration_days_max: 1,
        ping_interval_min_sec: 180,
        ping_interval_max_sec: 600,
      },
    },
  },
  {
    id: 'regional-hgv',
    name: 'Regional HGV Fleet',
    description: 'Heavy goods vehicles operating at regional or country scale',
    vehicleType: 'hgv',
    orsProfile: 'driving-hgv',
    regionScale: 'country',
    feeds: ['route-deviation', 'emergency-response'],
    defaultConfig: {
      mode: 'regional_hgv',
      fleet: { num_vehicles: 30, weekday_operating_rate: 0.85, weekend_operating_rate: 0.35, trips_per_day: { min: 2, max: 4 } },
      shifts: [
        { name: 'Day', start: 5, end: 17, proportion: 0.7 },
        { name: 'Night', start: 18, end: 4, proportion: 0.3 },
      ],
      time: { start_date: '2026-03-01', end_date: '2026-03-07', chunk_size_days: 7 },
      distance_distribution: { short_pct: 0.15, short_max_km: 30, medium_pct: 0.45, medium_max_km: 150, long_pct: 0.40 },
      driver_profiles: {
        COMPLIANT: { proportion: 0.75, detour_probability: 0.08, speeding_probability: 0.05, hos_violation_probability: 0.02, speed_variance: 0.06 },
        MILD: { proportion: 0.18, detour_probability: 0.18, speeding_probability: 0.12, hos_violation_probability: 0.08, speed_variance: 0.10 },
        OUTLIER: { proportion: 0.07, detour_probability: 0.35, speeding_probability: 0.25, hos_violation_probability: 0.15, speed_variance: 0.16 },
      },
      routing: { optimal_route_probability: 0.70, alternative_route_probability: 0.20, detour_probability: 0.10, posted_speeds: { motorway: 80, primary: 60, secondary: 50, residential: 30, default: 55 } },
      telemetry: { ping_interval_moving: { mean_sec: 15, std_sec: 5 }, ping_interval_dwell: { min_sec: 60, max_sec: 180 }, gps_jitter: { typical_m: 8, multipath_probability: 0.02, multipath_max_m: 100 } },
      dwell: { origin: { median_min: 15, sigma: 0.6, max_min: 45, long_wait_probability: 0.10 }, destination: { median_min: 20, sigma: 0.7, max_min: 60, long_wait_probability: 0.08 }, idle: { median_min: 10, sigma: 0.5, max_min: 30, long_wait_probability: 0.10 } },
      breaks: { driving_hours_between_breaks: 4.5, mandatory_break_duration_min: 45, max_daily_driving_hours: 9 },
      overnight: {
        enabled: true,
        rest_hours_min: 10,
        rest_hours_max: 11,
        ping_interval_min_sec: 300,
        ping_interval_max_sec: 900,
      },
      detour: { probability: 0.10, max_detour_factor: 1.5 },
      // NOTE for this preset: `breaks.max_daily_driving_hours` (9h) is a LEGAL cap
      // and may bind before the roster does, in which case the overrun allowance
      // correctly yields nothing. That is the intended precedence - an HGV driver
      // may finish a late route, but not by driving beyond their permitted hours.
      shift_overrun: { enabled: true, probability: 0.4, max_hours: 2.5, min_rest_hours: 8, profile_multiplier: { COMPLIANT: 0.6, MILD: 1.0, OUTLIER: 1.6 } },
      // Long haul: 49 CFR 395.3(b) 70h/8-day limit for a carrier operating every
      // day, with six-day rotations. Realised weeks land around 60-65h.
      work_week: { enabled: true, max_duty_hours: 70, window_days: 8, max_consecutive_days: 6 },
      poi_categories: ['warehouse', 'gas_station', 'parking', 'storage_facility', 'b2b_transportation_and_storage_service', 'transportation_location', 'ground_transport_facility_or_service', 'industrial_facility_or_service'],
      base_speed_kmh: { min: 60, max: 85 },
      home_location_types: ['WAREHOUSE'],
      category_map: {
        WAREHOUSE: ['warehouse', 'storage_facility', 'b2b_transportation_and_storage_service', 'industrial_facility_or_service'],
        REST_STOP: ['gas_station', 'parking', 'transportation_location', 'ground_transport_facility_or_service'],
        _default: 'DESTINATION',
      },
      generates_offers: true,
      generates_anchors: true,
      generates_demographics: true,
      generates_hazard: true,
      generates_demand: true,
      generates_places: true,
      // Emergency Response: 10 random medical centers + a 50km raw Overture-address
      // participant sample. The wizard's isochrone step filters this sample.
      anchor_limits: { HEALTH_FACILITY: 10 },
      generates_participants: true,
      participant_radius_km: 50,
      participant_sample_size: 3000,
      ghost_trailer: {
        probability: 0.10,
        start_day_min: 0,
        start_day_max: 1,
        duration_days_min: 5,
        duration_days_max: 7,
        ping_interval_min_sec: 300,
        ping_interval_max_sec: 900,
      },
    },
  },
];

export interface DwellConfig {
  median_min: number;
  sigma: number;
  max_min: number;
  long_wait_probability?: number;
}

export interface ShiftConfig {
  name: string;
  start: number;
  end: number;
  proportion: number;
}

export interface DriverProfileConfig {
  proportion: number;
  detour_probability: number;
  speeding_probability: number;
  hos_violation_probability?: number;
  speed_variance: number;
}

export interface GenerationConfig {
  mode: string;
  vehicleType?: VehicleType;
  region: string;
  regionScale?: RegionScale;
  ors_profile: string;
  bbox: { min_lat: number; max_lat: number; min_lng: number; max_lng: number };
  fleet: {
    num_vehicles: number;
    weekday_operating_rate?: number;
    weekend_operating_rate?: number;
    daily_operating_rate?: number;
    trips_per_day: { min: number; max: number };
  };
  shifts: ShiftConfig[];
  time: { start_date: string; end_date: string; chunk_size_days: number };
  distance_distribution: { short_pct: number; short_max_km: number; medium_pct: number; medium_max_km: number; long_pct: number };
  driver_profiles: Record<string, DriverProfileConfig>;
  routing: {
    optimal_route_probability: number;
    alternative_route_probability: number;
    detour_probability: number;
    posted_speeds: Record<string, number>;
  };
  telemetry: {
    ping_interval_moving: { mean_sec: number; std_sec: number };
    ping_interval_dwell: { min_sec: number; max_sec: number };
    gps_jitter: { typical_m: number; multipath_probability: number; multipath_max_m: number };
  };
  dwell: Record<string, DwellConfig | Record<string, DwellConfig>>;
  breaks?: { driving_hours_between_breaks: number; mandatory_break_duration_min: number; max_daily_driving_hours: number };
  // Shift OVERRUN: how far past the rostered shift end a vehicle may keep working
  // when it still has assigned jobs left.
  //
  // WHY THIS EXISTS. Without it the trip loop hard-stops at shift end and silently
  // DISCARDS the remaining assigned jobs, which makes daily capacity equal to shift
  // width and nothing else. Measured on a 100-vehicle e-bike fleet: throughput was a
  // flat ~3.5 jobs/hour on all three shifts, the 13h shift finished 0.5h EARLY
  // (it exhausted its assignment) while the 5h and 6h shifts stopped dead at the
  // wall having delivered 18.8 and 22.3 jobs. Weekly hours therefore reduced to
  // `shift_width x days_worked`, with hard ceilings of 35h / 42h / 91h - so two of
  // three cohorts could never reach a 40-hour overtime threshold at ANY horizon,
  // and `trips_per_day` acted as an unreachable ceiling rather than a workload.
  //
  // That inverts the real causality. In a real fleet overtime IS the overrun:
  // nobody is rostered 13 hours, they are rostered 8 and the route takes 10. The
  // old model could only produce overtime by rostering a long shift, never by a
  // day going badly - which also understated dwell at closing sites and SLA
  // breaches across the other demos.
  //
  // WORKLOAD-DRIVEN, not a coin flip. The allowance only matters when jobs remain,
  // so a shift that exhausts its assignment gains nothing and a capacity-bound
  // shift accrues overtime precisely because it was given more work than fits.
  // A purely probabilistic overrun would produce overtime unrelated to workload,
  // leaving no way to explain WHY a driver ran late.
  //
  // DISTINCT FROM `breaks.max_daily_driving_hours`. That is an hours-of-service
  // LEGAL cap and stays hard; this is a ROSTER boundary and is the thing that goes
  // soft. Exceeding legal driving hours remains rare and is modelled separately as
  // IS_HOS_VIOLATION.
  //
  // Omit the block entirely (or set enabled:false) to reproduce the historical
  // hard-stop behaviour exactly.
  shift_overrun?: {
    enabled?: boolean;
    /** Share of vehicle-days eligible to overrun at all (0-1). */
    probability: number;
    /** Hard cap on overrun hours before the profile multiplier is applied. */
    max_hours: number;
    /** Never encroach within this many hours of the next shift start. */
    min_rest_hours: number;
    /**
     * Per-driver persistence, keyed by DRIVER_PROFILE. Reuses the existing
     * behaviour model (which already drives detour / speeding / HOS probability)
     * so a consistently slower driver is consistently later, WITHOUT introducing
     * new per-vehicle state. A key absent from this map defaults to 1.0.
     */
    profile_multiplier?: Record<string, number>;
  };
  overnight?: {
    enabled?: boolean;
    rest_hours_min: number;
    rest_hours_max: number;
    ping_interval_min_sec: number;
    ping_interval_max_sec: number;
  };
  // Weekly on-duty budget and rest days per driver (see engine/work-week.ts).
  // Without it every vehicle-day is an independent operating-rate draw, so a
  // driver can work every day of the horizon and weekly hours land wherever
  // shift width x days drawn puts them - 80h+ on the UsTexas HGV dataset, over
  // the US federal 60h/7-day limit. Omit the block (or enabled:false) to
  // reproduce the historical behaviour exactly.
  work_week?: {
    enabled?: boolean;
    /** Rolling-window on-duty cap in hours (49 CFR 395.3(b): 60 per 7 days, 70 per 8). */
    max_duty_hours: number;
    /** Length of the rolling window in days, including the current day. */
    window_days: number;
    /** Maximum consecutive work days before a forced day off (0 = no limit). */
    max_consecutive_days: number;
  };
  battery?: { range_km: number; drain_per_km: number; recharge_threshold_pct: number };
  delivery_sla?: { target_minutes: number; warning_minutes: number };
  detour?: { probability: number; max_detour_factor: number };
  poi_categories?: string[];
  // --- Declarative, mode-agnostic generation knobs (replace engine vt/mode
  // branches; see studio/generation-profile-catalog.ts). Adding a new mode is a
  // data/config change - a profile row carrying these fields - with no engine
  // code edits. Capability behaviors (battery drain, HOS breaks, overnight rest)
  // are driven purely by the PRESENCE of `battery` / `breaks` / `overnight`
  // above, not by vehicle type.
  // Per-vehicle base speed sampling range (km/h). Replaces the hardcoded
  // `vt==='ebike'?15-22:vt==='hgv'?60-85:30-55` branch in engine/fleet.ts.
  base_speed_kmh?: { min: number; max: number };
  // Home-base POI location types for the fleet (null/empty => any POI). Replaces
  // the `mode==='urban_ebike'->RESTAURANT / 'regional_hgv'->WAREHOUSE` branch.
  home_location_types?: string[];
  // Overture BASIC_CATEGORY -> LOCATION_TYPE mapping. Keys are target
  // LOCATION_TYPE values mapped to the category lists that resolve to them;
  // optional `_default` is the fallback LOCATION_TYPE (default 'LOCATION').
  // Replaces mapCategoryToType(category, mode) in engine/routability.ts.
  category_map?: Record<string, string[] | string>;
  // Whether this mode generates offers (delivery/freight offers + partners +
  // lane history) for the marketplace. Defaults to generating when unset;
  // offers are vehicle-agnostic, so EVERY fleet type produces them (content
  // scales to the vehicle class). `generates_deliveries` and `generates_freight`
  // are deprecated legacy names, still honoured as fallbacks so saved presets
  // keep working.
  generates_offers?: boolean;
  /** @deprecated use generates_offers */
  generates_deliveries?: boolean;
  /** @deprecated use generates_offers */
  generates_freight?: boolean;
  ghost_trailer?: {
    probability: number;
    start_day_min: number;
    start_day_max: number;
    duration_days_min: number;
    duration_days_max: number;
    ping_interval_min_sec: number;
    ping_interval_max_sec: number;
  };
  // Region-agnostic spatial-bin stratification for home POI assignment and
  // destination picking. Spreads synthetic data evenly across the active
  // region polygon instead of inheriting Overture POI density (which clusters
  // in metros - Ruhr for Germany, Bay Area for California, Paris for France).
  // Defaults are applied to ALL 5,194 regions in REGION_CATALOG; bin_deg is
  // null = auto-derived from BOUNDARY_AREA_KM2 at job start.
  spatial_spread?: {
    enabled: boolean;
    bin_deg: number | null;       // null = auto from area
    min_bins_required: number;    // small regions w/ < N populated bins fall back
  };
  region_area_km2?: number | null; // populated by routes.ts before generation
  // Explicit POI pool size, overriding the area-derived default
  // (poiCapForArea in engine/spatial.ts). Omit to keep the default.
  //
  // WHY AN OVERRIDE AND NOT A BIGGER DEFAULT. poiCapForArea's first tier is
  // "< 250,000 km^2 -> 5,000", which spans a 300x area range: San Francisco
  // (839 km^2) and Switzerland (41,822 km^2) receive the SAME 5,000 POIs, so
  // the Swiss estate lands 50x sparser at 0.121 POIs/km^2 against 6.0. The
  // H3 round-robin in loadPOIs then draws ~14 POIs per res-5 cell, so a Zurich
  // origin finds ~14 outlets inside an 8 km band and a 25-stop route has to
  // revisit the same handful. MEASURED consequence of sparse pools elsewhere:
  // UnitedStatesOfAmerica averages 1.3 stops per route against SanFrancisco's
  // 28.1, which makes multi-drop route-quality analytics impossible.
  //
  // Re-tiering the defaults was rejected: it would silently change what a
  // regeneration of the existing SanFrancisco and UnitedStatesOfAmerica
  // datasets produces. Presets that omit poi_cap reproduce byte-identically.
  //
  // Supply is the real ceiling. Measured inside the Swiss boundary, the category
  // set the national-multidrop-hgv preset uses holds 83,548 qualifying POIs, so
  // its 75,000 cap sits just under what actually exists rather than above it.
  poi_cap?: number | null;
  // Per-day fleet parallelism. Up to N vehicles run their ORS calls
  // concurrently within a single simulated day. Defaults to 8 - safe for the
  // 4-instance ORS_SERVICE_<REGION> + 8-instance ROUTING_GATEWAY_SERVICE
  // back-end. Set to 1 for fully sequential / reproducible runs.
  parallelism?: number;
  // Empty-leg / deadhead modeling (vehicle-type agnostic). When enabled
  // (default on for every profile), the vehicle drives an EMPTY repositioning
  // leg from its current drop-off to the next pickup, and an EMPTY return-to-base
  // leg back to its home POI at end of an operating day - instead of teleporting.
  // This makes paths continuous and lets `empty_distance_pct` be computed
  // (EMPTY km / total km). Set { enabled: false } to restore back-to-back trips.
  empty_legs?: { enabled: boolean };
  offers?: {
    count: number;
  };
  // --- Universal-generation knobs (Overture + free Marketplace) ---------------
  // Each flag gates a region-scoped, config-driven generator that writes a
  // SYNTHETIC_DATASETS.UNIFIED entity table. All default OFF so existing presets
  // are unchanged; the canonical seed preset enables them. See engine/anchors,
  // engine/hazard, engine/demographics, engine/demand and studio/region-source.
  //
  // Location anchors (PACE/health centres, key sites, depots, delivery stops)
  // from Overture Places + Buildings centroids -> DIM_ANCHORS.
  generates_anchors?: boolean;
  // ANCHOR_TYPE -> Overture BASIC_CATEGORY list. Depot is special-cased to a
  // Buildings/POI centroid, so it needs no category list.
  anchor_categories?: Record<string, string[]>;
  // ANCHOR_TYPE -> max rows kept (random sample) for that type. When unset for a
  // type the engine falls back to its internal MAX_PER_TYPE cap. Lets a preset
  // pin a small, demo-sized set (e.g. { HEALTH_FACILITY: 10 }) for one anchor
  // type without shrinking the others (KEY_SITE / DELIVERY_STOP feed other demos).
  anchor_limits?: Record<string, number>;
  // Passenger/participant locations: a raw sample of real Overture addresses
  // within participant_radius_km (straight-line ST_DWITHIN) of the region's
  // HEALTH_FACILITY anchors -> DIM_PARTICIPANTS. The emergency-response wizard's
  // isochrone step later filters this raw sample. Requires generates_anchors so
  // the centers exist; the engine runs after generateAnchors.
  generates_participants?: boolean;
  // Straight-line radius (km) around each HEALTH_FACILITY anchor when sampling
  // participant addresses. Default 50.
  participant_radius_km?: number;
  // Number of raw participant addresses to sample (ORDER BY RANDOM() LIMIT).
  // The isochrone step subsets this further. Default 3000.
  participant_sample_size?: number;
  // Area demographics from SafeGraph Open Census (block-group) -> DIM_AREA_DEMOGRAPHICS.
  generates_demographics?: boolean;
  // Hazard/disaster zones from FEMA NRI (+ optional Overture Divisions boundary)
  // -> FACT_HAZARD_ZONES.
  generates_hazard?: boolean;
  // Neutral category-derived demand catalog -> DIM_DEMAND_CATALOG.
  generates_demand?: boolean;
  // Route-optimization PLACES (region Overture sample) + LOOKUP (industry/skills
  // config) -> FLEET_INTELLIGENCE.ROUTE_OPTIMIZATION.PLACES / LOOKUP, JOB_ID-
  // versioned. Required for a seed-complete dataset (the Route Optimisation demo
  // + Overture place-search read these). Self-contained: sources Overture Places
  // directly, no dependency on the external SEED_ROUTE_OPTIMIZATION_REGION proc.
  generates_places?: boolean;
  // --- Vehicle-agnostic delivery content (config-driven; the per-vehicle-class
  // defaults in engine/deliveries.ts are fallbacks when these are unset) -------
  // Delivery marketplace source labels (e.g. ['DISPATCH','MARKETPLACE']).
  delivery_sources?: string[];
  // Delivery product descriptions cycled across offers.
  delivery_products?: string[];
  // Delivery equipment / carrier labels (e.g. ['INSULATED_BAG'] for ebike).
  delivery_equipment?: string[];
  // Per-delivery weight band (kg). Defaults to the vehicle-class band.
  delivery_weight_kg?: { min: number; max: number };
  // Probability a delivery is flagged hazmat. Defaults per vehicle class.
  delivery_hazmat_rate?: number;
  // Market-mean USD/km used to price deliveries. Defaults per vehicle class.
  delivery_base_rate_per_km?: number;
  /** @deprecated use delivery_sources */
  freight_sources?: string[];
  /** @deprecated use delivery_products */
  freight_products?: string[];
  /** @deprecated use delivery_equipment */
  freight_equipment?: string[];
  // Fictional partner company name roots.
  partner_name_roots?: string[];
  // Partner ISO-2 country codes (overrides the region-derived list).
  partner_countries?: string[];
}

export function resolveVehicleType(config: GenerationConfig): VehicleType {
  if (config.vehicleType) return config.vehicleType;
  if (config.ors_profile === 'cycling-electric') return 'ebike';
  if (config.ors_profile === 'driving-hgv') return 'hgv';
  return 'car';
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function lognormalSample(medianMin: number, sigma: number, maxMin: number, rng: () => number): number {
  const mu = Math.log(medianMin);
  const u1 = rng();
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(Math.max(u1, 1e-10))) * Math.cos(2 * Math.PI * u2);
  const val = Math.exp(mu + sigma * z);
  return Math.min(Math.max(val, 0.5), maxMin);
}

export function calculateHeading(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const la1 = lat1 * Math.PI / 180;
  const la2 = lat2 * Math.PI / 180;
  const x = Math.sin(dLng) * Math.cos(la2);
  const y = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
  return ((Math.atan2(x, y) * 180 / Math.PI) + 360) % 360;
}

export function addGpsJitter(lat: number, lng: number, jitterM: number, rng: () => number): [number, number] {
  const angle = rng() * 2 * Math.PI;
  const dist = jitterM * rng() / 111320;
  return [lat + dist * Math.cos(angle), lng + dist * Math.sin(angle) / Math.cos(lat * Math.PI / 180)];
}

export function createRng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0xffffffff;
    return (s >>> 0) / 0xffffffff;
  };
}

export function rngInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

export function rngFloat(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function uuid(rng: () => number): string {
  const hex = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += hex[(Math.floor(rng() * 4) + 8)];
    else s += hex[Math.floor(rng() * 16)];
  }
  return s;
}

// Region-agnostic distance-distribution defaults. Templates that explicitly
// set `distance_distribution` keep their values; this only fills gaps when the
// caller (or saved preset) omits the block entirely. Larger regions get a
// higher long-trip share so trips actually cross spatial bins; tiny regions
// (cities) keep most trips short.
export function defaultDistanceDistributionForArea(areaKm2: number | null | undefined): {
  short_pct: number; short_max_km: number; medium_pct: number; medium_max_km: number; long_pct: number;
} {
  if (areaKm2 == null || !Number.isFinite(areaKm2) || areaKm2 <= 0) {
    return { short_pct: 0.5, short_max_km: 10, medium_pct: 0.3, medium_max_km: 50, long_pct: 0.2 };
  }
  if (areaKm2 < 5_000) {
    return { short_pct: 0.7, short_max_km: 5, medium_pct: 0.25, medium_max_km: 15, long_pct: 0.05 };
  }
  if (areaKm2 < 100_000) {
    return { short_pct: 0.5, short_max_km: 15, medium_pct: 0.3, medium_max_km: 75, long_pct: 0.2 };
  }
  return { short_pct: 0.35, short_max_km: 30, medium_pct: 0.35, medium_max_km: 200, long_pct: 0.3 };
}
