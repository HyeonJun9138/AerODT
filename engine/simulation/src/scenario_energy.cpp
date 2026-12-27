#include "aerodt/engine/simulation/scenario_energy.hpp"

#include <algorithm>
#include <cmath>
#include <tuple>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::scenario_energy {

using foundation::geodesy::GreatCircleDistance;
using foundation::geodesy::InitialBearing;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

namespace {

constexpr double kNearStandM = 1.0;
constexpr double kNearDeckM = 0.5;
constexpr double kStillMps = 0.05;
constexpr double kSocketHeightM = 1.1;
constexpr double kFullPct = 1e-8;  // so close to the target counts as charged
// How fast the pilot turns the aircraft over the pad, and how fast it closes in on it: the speed is this share of the distance.
constexpr double kLandingYawDps = 10.0;
constexpr double kMostApproachGain = 0.10;

[[nodiscard]] double Towards(const Geodetic& a, const Geodetic& b) {
  return InitialBearing(a.latitude_deg, a.longitude_deg, b.latitude_deg, b.longitude_deg);
}

[[nodiscard]] double Draw(const ScenarioEngine& engine, const AircraftPtr& aircraft, models::FlightStage stage) {
  return DemandKw(*aircraft->energy->profile, stage, aircraft->speed_mps, aircraft->climb_mps, engine.Tilt(aircraft),
                  static_cast<double>(aircraft->passengers));
}

void Rest(BatteryState& battery) { battery.power_kw = battery.charge_power_kw = 0.0; }

// Whether the aircraft stands where its charger can reach it. No way over the deck is planned for that: it is asked in every
// step, and the middle of the stand is enough.
[[nodiscard]] bool StandsStill(ScenarioEngine& engine, const Aircraft& aircraft) {
  if (!(aircraft.speed_mps <= kStillMps)) return false;
  const LayoutPtr layout = engine.Layout(aircraft.vertiport);
  const auto* const gate = layout->boarding.stands ? layout->boarding.StandOf(aircraft.stand) : nullptr;
  if (!gate) return false;
  const Geodetic middle = models::LocalToGlobal(*layout->boarding.frame, gate->center->east_m, gate->center->north_m);
  return GreatCircleDistance(middle, aircraft.Position()) <= kNearStandM &&
         std::abs(aircraft.altitude - engine.DeckHeightOf(aircraft.vertiport)) <= kNearDeckM &&
         engine.psu->Stands().Occupant(aircraft.vertiport, aircraft.stand) == aircraft.aircraft_id;
}

void ChargeAtStand(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, double seconds) {
  const std::shared_ptr<BatteryState> battery = aircraft->energy;
  const ChargeState prior = battery->charge_state;
  double eligible_s = *battery->parked_at_s + battery->profile->connect_delay_s;
  if (const auto people = aircraft->unloading) eligible_s = MaxOf(eligible_s, people->from_s + people->duration_s);
  if (!StandsStill(engine, *aircraft) || !(now_s >= eligible_s)) {
    battery->connection.reset();
    battery->charge_state = ChargeState::kConnecting;
    Rest(*battery);
    return;
  }
  const auto charger = UsableCharger(engine, aircraft->vertiport, aircraft->stand, *aircraft, now_s);
  if (battery->connection && (!charger || charger->id != battery->connection->charger_id)) {
    Record(engine, aircraft, now_s, "charging_disconnected");
    battery->connection.reset();
    Rest(*battery);
  }
  if (!battery->connection && charger) {
    battery->connection = Connect(engine, *aircraft, charger);
    if (battery->connection) {
      battery->charge_state = ChargeState::kCharging;
      Record(engine, aircraft, now_s, "charging_connected");
    }
  }
  if (battery->connection) {
    battery->Charge(MinOf(seconds, MaxOf(0.0, now_s - eligible_s)));
    const bool full = battery->soc_pct >= battery->profile->charge_target_pct - kFullPct;
    battery->charge_state = full ? ChargeState::kComplete : ChargeState::kCharging;
    if (full && prior != ChargeState::kComplete) Record(engine, aircraft, now_s, "charging_complete");
  } else {
    battery->charge_state = ChargeState::kUnavailable;
    if (prior != ChargeState::kUnavailable) Record(engine, aircraft, now_s, "charging_unavailable");
  }
}

// The straight way to the pad, until the aircraft stands over it.
[[nodiscard]] double StopsOverPadSeconds(double distance_m, const PilotPolicy& pilot) {
  const double speed_mps = MaxOf(0.1, pilot.approach_horizontal_speed_mps);
  const double gain = MinOf(kMostApproachGain, pilot.approach_gain);
  const double slow_m = MinOf(distance_m, speed_mps / gain);
  return (distance_m - slow_m) / speed_mps + std::log(MaxOf(1.0, slow_m / MaxOf(0.1, pilot.hover_capture_m))) / gain;
}

// What of it the times of a route leave out: they go up to the pad at one speed.
[[nodiscard]] double SlowsDownSeconds(double distance_m, const PilotPolicy& pilot) {
  return MaxOf(0.0, StopsOverPadSeconds(distance_m, pilot) - distance_m / MaxOf(0.1, pilot.approach_horizontal_speed_mps));
}

// The taxi after the landing; null for none.
[[nodiscard]] const Phase* TaxiBehind(const Route& route) {
  for (std::size_t at = *route.landing_index + 1; at < route.phases.size(); ++at) {
    if (route.phases[at]->stage_name == "gate_in") return route.phases[at].get();
  }
  return nullptr;
}

// The time to clear the pad on this way, worked out once.
[[nodiscard]] double PadVacateOf(ScenarioEngine& engine, const Phase& ground) {
  const double speed_mps = MaxOf(0.1, ground.speed_mps);
  const double radius_m = engine.policy->psu.pad_clear_radius_m;
  const bool early_release = engine.policy->psu.release_pad_at_touchdown;
  const auto is_same = [](const Geodetic& a, const Geodetic& b) {
    return a.latitude_deg == b.latitude_deg && a.longitude_deg == b.longitude_deg;
  };
  const auto& centreline = ground.detail.taxi_waypoints;
  const std::vector<Geodetic>& way = centreline && !centreline->empty() ? *centreline : ground.points;
  std::vector<PadVacate>& known = engine.pad_vacates;
  for (const PadVacate& answer : known) {
    if (answer.speed_mps == speed_mps && answer.radius_m == radius_m && answer.early_release == early_release &&
        std::ranges::equal(answer.way, way, is_same)) {
      return answer.seconds;
    }
  }
  if (known.size() >= kPadVacatesKept) known.erase(known.begin());
  const double seconds = PadVacateSeconds(way, speed_mps, radius_m, early_release);
  known.push_back({way, speed_mps, radius_m, early_release, seconds});
  return seconds;
}

}  // namespace

void Record(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, const std::string& kind) {
  const BatteryState& battery = *aircraft->energy;
  FlightPtr flight = aircraft->flight;
  if (!flight && battery.flight_id) {
    if (const auto* const last = engine.flights->Find(*battery.flight_id)) flight = *last;
  }
  if (!flight) return;
  engine.Record(now_s, kind, flight,
                {{"phase", aircraft->phase},
                 {"energy", battery.Snapshot()},
                 {"vertiport", aircraft->vertiport},
                 {"stand", aircraft->stand},
                 {"charger_id", battery.connection ? foundation::records::Json(battery.connection->charger_id)
                                                   : foundation::records::Json()}});
}

void Depart(ScenarioEngine& engine, const AircraftPtr& aircraft, const models::FlightRow& flight, double now_s) {
  const std::shared_ptr<BatteryState> battery = aircraft->energy;
  if (battery->connection) Record(engine, aircraft, now_s, "charging_disconnected");
  battery->connection.reset();
  battery->parked_at_s.reset();
  battery->charge_state = ChargeState::kDisconnected;
  battery->charge_power_kw = 0.0;
  battery->flight_id = flight.flight_id;
  battery->flight_start_used_kwh = battery->used_kwh;
  battery->flight_start_deficit_kwh = battery->deficit_kwh;
  battery->flight_start_charged_kwh = battery->charged_kwh;
  battery->flight_start_grid_kwh = battery->grid_kwh;
  battery->ClearWarnings();
  battery->last_sample_s = now_s;
  battery->last_stage.reset();
  Record(engine, aircraft, now_s, "battery_flight_start");
}

// Whoever flies by hand asks for the door and the charger himself. That he stands on a stand starts no turnaround.
void Arrive(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s) {
  BatteryState& battery = *aircraft->energy;
  battery.parked_at_s = aircraft->external ? std::nullopt : std::optional(now_s);
  battery.charge_state = aircraft->external ? ChargeState::kDisconnected : ChargeState::kConnecting;
  Rest(battery);
  Record(engine, aircraft, now_s, "battery_flight_end");
}

void TakeBack(Aircraft& aircraft, double now_s) {
  BatteryState& battery = *aircraft.energy;
  if (!aircraft.IsParked() || aircraft.flight || battery.parked_at_s) return;
  battery.parked_at_s = now_s;
  battery.charge_state = ChargeState::kConnecting;
}

void Advance(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, double seconds) {
  const std::shared_ptr<BatteryState> battery = aircraft->energy;
  const models::EnergyProfile& profile = *battery->profile;
  if (aircraft->IsParked() && battery->parked_at_s && !aircraft->external) {
    ChargeAtStand(engine, aircraft, now_s, seconds);
  } else {
    Rest(*battery);
    if (aircraft->flight && !aircraft->failed) {
      battery->Discharge(Draw(engine, aircraft, models::StageOf(aircraft->phase)), seconds);
    }
  }
  if (aircraft->flight) {
    const std::pair<BatteryLevel, double> levels[]{{BatteryLevel::kLow, profile.low_pct},
                                                   {BatteryLevel::kCritical, profile.critical_pct},
                                                   {BatteryLevel::kDepleted, 0.0}};
    for (const auto& [level, limit_pct] : levels) {
      if (!(battery->soc_pct <= limit_pct) || battery->IsWarned(level)) continue;
      battery->SetWarned(level);
      Record(engine, aircraft, now_s, "battery_" + std::string(NameOf(level)));
    }
  }
  // A sample with every new phase, and one every so often. Never one per step: the reports keep them all.
  const models::FlightStage stage = models::StageOf(aircraft->phase);
  if (!battery->flight_id || battery->flight_id->empty()) return;
  const bool changes = aircraft->flight || battery->charge_state == ChargeState::kCharging;
  if (battery->last_stage != stage || (changes && now_s - battery->last_sample_s >= profile.sample_interval_s)) {
    Record(engine, aircraft, now_s, "battery_sample");
    battery->last_sample_s = now_s;
    battery->last_stage = stage;
  }
}

// ---- the charger -------------------------------------------------------------------------------

std::shared_ptr<const models::LayoutCharger> UsableCharger(const ScenarioEngine& engine, const std::string& vertiport,
                                                           const std::string& stand, const Aircraft& aircraft,
                                                           std::optional<double> now_s) {
  const VertiportResourceMonitor* const monitor = engine.psu->ResourceMonitor();
  const std::string& owner = aircraft.aircraft_id;
  const std::optional<std::string> flight_id =
      aircraft.flight && !aircraft.flight->flight_id.empty() ? aircraft.flight->flight_id : aircraft.energy->flight_id;
  const LayoutPtr layout = engine.Layout(vertiport);
  for (const models::LayoutCharger& charger : layout->chargers) {
    if (charger.gate != stand) continue;
    const std::shared_ptr<const models::LayoutCharger> found(layout, &charger);
    if (!monitor) return found;
    const auto* const state = monitor->Resource(vertiport, contracts::ResourceType::kCharger, charger.id, now_s);
    if (state && state->Usable() && (!state->occupant_id || state->occupant_id == owner) &&
        (!state->reservation_id || state->reservation_id == owner || state->reservation_id == flight_id)) {
      return found;
    }
  }
  return nullptr;
}

std::shared_ptr<const ChargingConnection> Connect(ScenarioEngine& engine, const Aircraft& aircraft,
                                                  std::shared_ptr<const models::LayoutCharger> charger) {
  const LayoutPtr layout = engine.Layout(aircraft.vertiport);
  if (!charger) charger = UsableCharger(engine, aircraft.vertiport, aircraft.stand, aircraft, engine.time_s);
  const auto* const gate = layout->boarding.stands ? layout->boarding.StandOf(aircraft.stand) : nullptr;
  if (!charger || !gate) return nullptr;
  // The socket is on the side of the cabinet that looks at the stand, not in its middle.
  const double x = charger->center->east_m, y = charger->center->north_m;
  const double dx = gate->center->east_m - x, dy = gate->center->north_m - y;
  const double t = layout->charger_size_m / 2 / MaxOf(MaxOf(std::abs(dx), std::abs(dy)), 0.01);
  const Geodetic socket = models::LocalToGlobal(*layout->boarding.frame, x + dx * t, y + dy * t);
  const models::EnergyProfile& profile = *aircraft.energy->profile;
  const ChargingPort port = engine.charging_ports ? engine.charging_ports(aircraft.asset_id) : ChargingPort();
  return std::make_shared<const ChargingConnection>(
      ChargingConnection{.charger_id = charger->id,
                         .vertiport_id = aircraft.vertiport,
                         .longitude_deg = socket.longitude_deg,
                         .latitude_deg = socket.latitude_deg,
                         .altitude_m = engine.DeckHeightOf(aircraft.vertiport) + kSocketHeightM,
                         .port_forward_m = port.forward_m,
                         .port_right_m = port.right_m.value_or(profile.connector_right_m),
                         .port_height_m = port.height_m.value_or(profile.connector_height_m)});
}

// ---- the forecast of an arrival ----------------------------------------------------------------

double PadVacateSeconds(std::span<const Geodetic> points, double speed_mps, double radius_m, bool early_release) {
  const models::PreparedTaxi taxi = models::Prepare(points, speed_mps, models::kTaxiStartStopHoldS);
  if (!early_release || !taxi.profile) return taxi.duration_s;
  double previous_m = 0.0;
  for (std::size_t at = 1; at < taxi.path.size(); ++at) {
    const double distance_m = GreatCircleDistance(taxi.path[0], taxi.path[at]);
    if (distance_m >= radius_m) {
      const std::vector<double>& marks = taxi.profile->distances_m;
      const double share = (radius_m - previous_m) / (distance_m - previous_m);
      return taxi.profile->TimeAtDistance(marks[at - 1] + share * (marks[at] - marks[at - 1]));
    }
    previous_m = distance_m;
  }
  return taxi.duration_s;
}

double OverPadSeconds(const Aircraft& aircraft, const Route& route, const PilotPolicy& pilot) {
  const Phase& landing = *route.phases[*route.landing_index];
  const bool landing_now = aircraft.route.get() == &route && aircraft.index == static_cast<std::int64_t>(*route.landing_index);
  const double top_m = landing_now ? aircraft.altitude : landing.points.front().altitude_m;
  const double height_m = MaxOf(0.0, top_m - landing.points.back().altitude_m);
  const double rate_mps = MaxOf(0.1, MinOf(pilot.landing_rate_mps, landing.speed_mps));
  const double distance_m = GreatCircleDistance(aircraft.Position(), landing.points.front());
  const double final_s = TerminalSeconds(aircraft, route, pilot, landing, TaxiBehind(route), height_m, rate_mps, 0.0).first;
  return SlowsDownSeconds(distance_m, pilot) + MaxOf(0.0, final_s - height_m / rate_mps);
}

std::pair<double, double> TerminalSeconds(const Aircraft& aircraft, const Route& route, const PilotPolicy& pilot,
                                          const Phase& landing, const Phase* ground, double height_m, double rate_mps,
                                          double route_s) {
  double final_s = VerticalLandingSeconds(height_m, rate_mps);
  const double distance_m = GreatCircleDistance(aircraft.Position(), landing.points.front());
  const double capture_m = MaxOf(0.1, pilot.hover_capture_m);
  const auto& guidance = aircraft.telemetry->guidance;
  if (!(guidance && guidance->reason == "vertical_landing") && ground && ground->points.size() > 1) {
    double yaw_deg = aircraft.heading.value_or(0.0);
    if (!(distance_m <= capture_m) && route.descent_index) {
      const std::vector<Geodetic>& inbound = route.phases[*route.descent_index]->points;
      if (inbound.size() > 1) yaw_deg = Towards(inbound[inbound.size() - 2], inbound.back());
    }
    const double ground_yaw_deg = Towards(ground->points[0], ground->points[1]);
    final_s += std::abs(models::TurnDelta(yaw_deg, ground_yaw_deg)) / kLandingYawDps + pilot.hover_settle_s;
  }
  if (!route.descent_index || aircraft.index < static_cast<std::int64_t>(*route.descent_index)) {
    return {final_s, MaxOf(route_s, final_s)};
  }
  // The observed time takes one speed for the whole approach. The pilot slows down to stop over the pad, at most as fast as a
  // share of the distance. This is the straight way to the pad: a part of it can be in `route_s` already, on the way out of a
  // bay, so it is the least it takes and not an addition.
  return {final_s, MaxOf(route_s, StopsOverPadSeconds(distance_m, pilot) + final_s)};
}

contracts::ArrivalObservation Observe(ScenarioEngine& engine, const AircraftPtr& aircraft, double remaining_s, RoutePtr route) {
  const models::EnergyProfile& profile = *aircraft->energy->profile;
  const double pct_per_kw_s = 100.0 / (profile.capacity_kwh * 3600.0);
  const double load = static_cast<double>(aircraft->passengers);
  const double hover_kw = DemandKw(profile, models::FlightStage::kHold, 0.0, 0.0, 0.0, load);
  const double landing_kw = DemandKw(profile, models::FlightStage::kLanding, 0.0, 0.0, 0.0, load);
  if (!route) route = aircraft->route;
  const std::shared_ptr<const DecisionPolicy> policy = engine.policy;
  const std::size_t landing_index = route->landing_index.value();
  const Phase& landing = *route->phases[landing_index];
  const Phase* const ground = TaxiBehind(*route);
  contracts::ArrivalObservation seen;
  seen.pad_vacate_s = ground ? PadVacateOf(engine, *ground) : 0.0;
  const bool landing_now = aircraft->index == static_cast<std::int64_t>(landing_index);
  const double top_m = landing_now ? aircraft->altitude : landing.points.front().altitude_m;
  const double height_m = MaxOf(0.0, top_m - landing.points.back().altitude_m);
  const double rate_mps = MaxOf(0.1, MinOf(policy->pilot.landing_rate_mps, landing.speed_mps));
  double final_s = height_m / rate_mps;
  if (engine.pilots && !aircraft->external) {
    std::tie(final_s, remaining_s) =
        TerminalSeconds(*aircraft, *route, policy->pilot, landing, ground, height_m, rate_mps, remaining_s);
  }
  const double landing_s = MinOf(final_s, remaining_s);
  double transit_s = 0.0;
  if (route->descent_index && aircraft->index < static_cast<std::int64_t>(*route->descent_index) && aircraft->phase != "hold" &&
      aircraft->phase != "hold_return") {
    // The approach is flown with the rotors up. Only what is left of the corridor draws what the aircraft draws now, at the
    // speed, climb and tilt that are observed: a slow cruise does not count as one on the wing.
    double approach_s = foundation::numeric::Sum(engine.PhaseLegEtas(route->phases[*route->descent_index]));
    if (engine.CountsAsFlown(*aircraft)) {
      approach_s += SlowsDownSeconds(GreatCircleDistance(aircraft->Position(), landing.points.front()), policy->pilot);
    }
    transit_s = MaxOf(0.0, remaining_s - landing_s - approach_s);
  }
  const double transit_kw = Draw(engine, aircraft, route->phases.at(static_cast<std::size_t>(aircraft->index))->stage);
  const double drawn_kw_s =
      transit_kw * transit_s + landing_kw * landing_s + hover_kw * (remaining_s - landing_s - transit_s);
  const double gate_kw = DemandKw(profile, models::FlightStage::kGateIn, 1.0, 0.0, 0.0, load);
  seen.gate_cost_pct = ground ? gate_kw * ground->duration_s * pct_per_kw_s : 0.0;
  seen.unimpeded_touchdown_soc_pct = aircraft->energy->soc_pct - drawn_kw_s * pct_per_kw_s;
  seen.hold_soc_pct_per_s = hover_kw * pct_per_kw_s;
  seen.final_descent_s = final_s;
  seen.unimpeded_duration_s = remaining_s;
  seen.reserve_soc_pct = profile.low_pct;
  seen.critical_soc_pct = profile.critical_pct;
  return seen;
}

}  // namespace aerodt::engine::simulation::scenario_energy
