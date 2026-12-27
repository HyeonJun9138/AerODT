// What others are shown of the day: the rows of the aircraft, the summary, the track and the page of one flight.
//
// The names of a row, their order and what is a whole number are the contract with the browser and the recorded days.
#include "aerodt/engine/simulation/scenario_engine.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/engine/contracts/actuator_observation.hpp"
#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/engine/simulation/skid_transport.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::engine::simulation {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::ListOf;
using foundation::records::OrNull;

namespace {

constexpr std::int64_t kSchemaVersion = 1;
constexpr std::size_t kEventsOfAFlight = 20;
constexpr double kDoorMovesS = 2.0;
constexpr double kStandsMps = 0.1;
constexpr double kMostPlanShare = 1.5;  // of the planned time: a flight can be late

[[nodiscard]] bool IsHolding(const std::string& phase) { return phase == "hold_exit" || phase == "hold" || phase == "hold_return"; }

[[nodiscard]] Json Rounded(const std::optional<double>& value, int digits) {
  return value ? Json(RoundToDigits(*value, digits)) : Json();
}
[[nodiscard]] Json RecordOf(const contracts::GuidanceStatus& guidance) {
  return Json::Object({{"available", guidance.available},
                       {"reason", guidance.reason},
                       {"waypoint_index", OrNull(guidance.waypoint_index)},
                       {"landing_yaw_mutable", OrNull(guidance.landing_yaw_mutable)}});
}

[[nodiscard]] Json RecordOf(const contracts::SkidCarrierPose& pose) {
  return Json::Object({{"equipment", pose.equipment},
                       {"phase", pose.phase},
                       {"north_m", pose.north_m.Real()},
                       {"east_m", pose.east_m.Real()},
                       {"heading_deg", pose.heading_deg.Real()},
                       {"reverse", pose.reverse},
                       {"lift_m", pose.lift_m.Real()},
                       {"grip", pose.grip.Real()},
                       {"travel_m", pose.travel_m.Real()}});
}

[[nodiscard]] Json DoorState(const Json& flow) {
  if (flow.IsNull()) return "CLOSED";
  const auto phase = flow.At("phase").AsText();
  if (phase != "boarding" && phase != "alighting") return "CLOSED";
  const double elapsed_s = flow.At("elapsed_s").AsReal();
  if (elapsed_s < kDoorMovesS) return "OPENING";
  return elapsed_s > flow.At("duration_s").AsReal() - kDoorMovesS ? "CLOSING" : "OPEN";
}

// What moves the aircraft.
[[nodiscard]] std::string EngineOf(const ScenarioEngine& engine, const Aircraft& aircraft) {
  if (!engine.pilots) return "kinematic-rehearsal";
  return aircraft.IsAirborne() ? std::string(engine.pilots->Mode()) : "kinematic-ground";
}

[[nodiscard]] bool WaitsOnGround(const Aircraft& aircraft) {
  return (aircraft.phase == "gate_out" || aircraft.phase == "gate_in") && aircraft.instruction->WaitsOnGround() &&
         aircraft.speed_mps < kStandsMps;
}

[[nodiscard]] std::optional<contracts::SkidCarrierPose> CarrierOf(const ScenarioEngine& engine, const Aircraft& aircraft) {
  const PartPtr<GroundJob> job = aircraft.ground;
  if (!engine.HasRobotAtWork(aircraft)) return std::nullopt;
  const contracts::GroundPoint place = engine.GroundXy(job->vertiport, {aircraft.latitude, aircraft.longitude, 0.0});
  return job->carrier->Sample(place, aircraft.heading.value_or(0.0), job->distance_m);
}

// A name of a sample that holds nothing is nothing; one that no sample has written yet is zero.
[[nodiscard]] std::optional<double> Measured(const contracts::Telemetry& telemetry, const std::optional<double>& value) {
  return value || telemetry.whole ? value : std::optional(0.0);
}

// Connected, or waiting for the cable.
[[nodiscard]] bool IsCharging(const Aircraft& aircraft) {
  return aircraft.energy->charge_state == ChargeState::kConnecting || aircraft.energy->charge_state == ChargeState::kCharging;
}

[[nodiscard]] std::vector<LogLine> Since(const std::vector<LogLine>& lines, const char* name, std::int64_t sequence) {
  const auto first = std::partition_point(lines.begin(), lines.end(),
                                          [&](const LogLine& line) { return line->At(name).AsInteger() <= sequence; });
  return {first, lines.end()};
}

}  // namespace

// ---- one aircraft ------------------------------------------------------------------------------

// How far through its phase the aircraft is, 0 to 1.
double ScenarioEngine::PhaseShare(const AircraftPtr& aircraft) const {
  const RoutePtr route = aircraft->route;
  if (!route || aircraft->index < 0 || aircraft->index >= static_cast<std::int64_t>(route->phases.size())) return 1.0;
  const Phase& phase = *route->phases[static_cast<std::size_t>(aircraft->index)];
  if (phase.duration_s <= 0.0) return 1.0;
  return MinOf(1.0, MaxOf(0.0, aircraft->elapsed / phase.duration_s));
}

// Where the rotors point: as measured when a pilot flies it, else as planned.
double ScenarioEngine::Tilt(const AircraftPtr& aircraft) const {
  if (!aircraft->IsAirborne()) return 0.0;
  const std::optional<double> measured = aircraft->telemetry->tilt_deg;
  if (measured && !std::isnan(*measured)) return *measured;
  return models::TiltFor(models::StageOf(aircraft->phase), PhaseShare(aircraft));
}

// The times of a route are those of its legs alone, they leave out that an aircraft gains and loses speed. With pilots it is
// their forecast of the flight, and before the take-off the way to the pad as well.
double ScenarioEngine::TimeToTouchdown(const AircraftPtr& aircraft) {
  const RoutePtr route = aircraft->route;
  const double on_route_s = route->RemainingToTouchdown(aircraft->index, aircraft->elapsed);
  if (!pilots || aircraft->external || !route->landing_index || !pilots->Abilities().remaining_route_estimate) return on_route_s;
  if (aircraft->IsAirborne()) return UnimpededRemaining(aircraft);
  const auto leaves = std::ranges::find(route->phases, models::FlightStage::kTakeoff, &Phase::stage);
  if (leaves == route->phases.end() || aircraft->index >= leaves - route->phases.begin()) return on_route_s;
  const std::int64_t first = leaves - route->phases.begin();
  const auto landing = static_cast<std::int64_t>(*route->landing_index);
  return on_route_s - route->RemainingToTouchdown(first, 0.0) +
         pilots->RemainingRouteEstimate(
             *route, policy->pilot,
             {first, 0, (*leaves)->points.front(), std::nullopt, aircraft->heading, std::nullopt, landing + 1});
}

// The flight against its plan. `progress` is how much of its time is over, with its holds, `plan_share` how much of the planned
// time: the two together say whether it keeps up.
Json ScenarioEngine::Adherence(const AircraftPtr& aircraft, double now_s) {
  const FlightPtr flight = aircraft->flight;
  const RoutePtr route = aircraft->route;
  if (!flight || !route) return {};
  // A plan that names only the touchdown still says how long the flight was meant to take.
  const auto known = [](const std::optional<double>& time) { return time && *time != 0.0; };
  const std::optional<double> ends = known(flight->in_block_s) ? flight->in_block_s : flight->touchdown_s;
  const std::optional<double> planned_s = ends ? std::optional(*ends - flight->off_block_s) : std::nullopt;
  const double since_s = now_s - flight->off_block_s;
  std::optional<double> plan_share;
  if (planned_s && *planned_s != 0.0 && !(*planned_s <= 0.0)) {
    plan_share = MinOf(kMostPlanShare, MaxOf(0.0, since_s / *planned_s));
  }
  const double remaining_s = TimeToTouchdown(aircraft);
  const double expected_s = now_s + remaining_s;
  double progress = route->ShareAt(aircraft->index, aircraft->elapsed);
  if (pilots && !aircraft->external && route->landing_index) {
    const auto lands = static_cast<std::int64_t>(*route->landing_index) + 1;
    const double gone_s = aircraft->departed_s ? MaxOf(0.0, now_s - *aircraft->departed_s) : 0.0;
    const double on_route_s = route->ElapsedAt(MaxOf(aircraft->index, lands), aircraft->index < lands ? 0.0 : aircraft->elapsed);
    const double rest_s = remaining_s + MaxOf(0.0, route->duration_s - on_route_s);
    progress = gone_s > 0.0 ? gone_s / (gone_s + rest_s) : 0.0;
  }
  const std::optional<double> touchdown_s = flight->touchdown_s;
  // Late is positive, against the touchdown that the PSU and the deck were told.
  const std::optional<double> delay_s = touchdown_s ? std::optional(expected_s - *touchdown_s) : std::nullopt;
  return Json::Object({{"progress", RoundToDigits(progress, 4)},
                       {"plan_share", Rounded(plan_share, 4)},
                       {"planned_block_s", Rounded(planned_s, 1)},
                       {"elapsed_s", RoundToDigits(MaxOf(0.0, since_s), 1)},
                       {"remaining_s", RoundToDigits(remaining_s, 1)},
                       {"delay_s", Rounded(delay_s, 1)},
                       {"planned_touchdown_s", Rounded(touchdown_s, 1)},
                       {"expected_touchdown_s", RoundToDigits(expected_s, 1)}});
}

// Who gets on or off right now, and how far along they are.
Json ScenarioEngine::PassengerFlow(const AircraftPtr& aircraft, double now_s) const {
  const auto share_of = [](double elapsed_s, double span_s) {
    return span_s <= 0.0 ? 1.0 : MinOf(1.0, MaxOf(0.0, elapsed_s / span_s));
  };
  if (const PartPtr<Unloading> unloading = aircraft->unloading) {
    const double span_s = MaxOf(0.0, unloading->duration_s);
    const double elapsed_s = now_s - unloading->from_s;
    const std::int64_t left =
        unloading->schedule ? models::PeopleAboard(unloading->schedule->record, elapsed_s, true) : 0;
    return Json::Object({{"phase", "alighting"},
                         {"count", unloading->count},
                         {"moved", unloading->count - left},
                         {"on_board", left},
                         {"elapsed_s", RoundToDigits(MaxOf(0.0, elapsed_s), 1)},
                         {"duration_s", RoundToDigits(span_s, 1)},
                         {"share", RoundToDigits(share_of(elapsed_s, span_s), 3)},
                         {"vertiport", unloading->vertiport},
                         {"stand", unloading->stand}});
  }
  const FlightPtr flight = aircraft->flight;
  const std::int64_t count = aircraft->passengers;
  if (!flight || count == 0) return {};
  const bool leaves = aircraft->phase == "gate_out";
  if (leaves && ground_control && OnSkids(aircraft->asset_id, aircraft->aircraft_id)) {
    // Nobody gets on before the robot has the aircraft.
    const PartPtr<SkidTransfer> carrier = aircraft->ground ? aircraft->ground->carrier : nullptr;
    if (!carrier || carrier->phase == CarrierPhase::kApproach || carrier->phase == CarrierPhase::kEngage) return {};
  }
  // Boarding ends with the walk and not with the taxi: the aircraft stays on its stand for it and rolls afterwards.
  const PartPtr<const PassengerWalk> walk = aircraft->route ? aircraft->route->boarding : nullptr;
  const double span_s = walk ? MaxOf(0.0, walk->duration_s) : 0.0;
  if (leaves && walk && aircraft->elapsed < span_s) {
    const std::int64_t seated = models::PeopleAboard(walk->record, aircraft->elapsed, false);
    return Json::Object({{"phase", "boarding"},
                         {"count", count},
                         {"moved", seated},
                         {"on_board", seated},
                         {"elapsed_s", RoundToDigits(aircraft->elapsed, 1)},
                         {"duration_s", RoundToDigits(span_s, 1)},
                         {"share", RoundToDigits(share_of(aircraft->elapsed, span_s), 3)},
                         {"vertiport", flight->origin},
                         {"stand", flight->departure_stand}});
  }
  return Json::Object({{"phase", "aboard"},
                       {"count", count},
                       {"moved", count},
                       {"on_board", count},
                       {"elapsed_s", nullptr},
                       {"duration_s", nullptr},
                       {"share", 1.0},
                       {"vertiport", nullptr},
                       {"stand", nullptr}});
}

Json ScenarioEngine::GateAssignment(const AircraftPtr& aircraft) {
  const FlightPtr flight = aircraft->flight;
  if (!flight) return {};
  const Permit clearance = aircraft->clearance;
  return Json::Object({{"planned_stand", flight->arrival_stand},
                       {"assigned_stand", clearance ? OrNull(clearance->stand) : Json()},
                       {"revision", aircraft->gate_revision},
                       {"reason", clearance ? OrNull(clearance->gate_reason) : Json("도착 주기장 미배정")}});
}

Json ScenarioEngine::State(const AircraftPtr& aircraft) {
  const FlightPtr flight = aircraft->flight;
  const RoutePtr route = aircraft->route;
  const Permit clearance = aircraft->clearance;
  const std::shared_ptr<BatteryState> battery = aircraft->energy;
  const std::shared_ptr<const contracts::Telemetry> telemetry = aircraft->telemetry;
  const PartPtr<GroundJob> job = aircraft->ground;
  const bool airborne = aircraft->IsAirborne();
  const double tilt_deg = Tilt(aircraft);
  const Json flow = PassengerFlow(aircraft, time_s);
  const models::FlightMode mode = models::ModeOf(models::StageOf(aircraft->phase), tilt_deg, PhaseShare(aircraft));

  Json connection;
  if (battery->connection) {
    connection = battery->connection->ToRecord();
    connection.Set("state", NameOf(battery->charge_state));
  }
  Json::Record row{
      {"aircraft_id", aircraft->aircraft_id},
      {"flight_id", flight ? Json(flight->flight_id) : Json()},
      {"battery_pct", RoundToDigits(battery->soc_pct, 3)},
      {"energy", battery->Snapshot()},
      {"charging_connection", std::move(connection)},
      {"latitude_deg", aircraft->latitude},
      {"longitude_deg", aircraft->longitude},
      {"altitude_m", aircraft->altitude},
      {"heading_deg", OrNull(aircraft->heading)},
      {"speed_mps", aircraft->speed_mps},
      {"velocity_ned_mps", (aircraft->pilot_active || aircraft->external) && telemetry->velocity_ned_mps
                               ? ListOf(*telemetry->velocity_ned_mps)
                               : Json()},
      {"climb_mps", RoundToDigits(aircraft->climb_mps, 3)},
      {"pitch_deg", OrNull(Measured(*telemetry, telemetry->pitch_deg))},
      {"roll_deg", OrNull(Measured(*telemetry, telemetry->roll_deg))},
      {"tilt_deg", tilt_deg},
      {"flight_mode", models::NameOf(mode)},
      {"flight_mode_label", models::LabelOf(mode)},
      {"adherence", Adherence(aircraft, time_s)},
      {"passenger_flow", flow},
      {"door_state", DoorState(flow)},
      {"on_board", flow.IsNull() ? Json(0) : flow.At("on_board")},
      {"track_points", static_cast<std::int64_t>(aircraft->trail->size())},
      {"control_surface_deg", airborne && telemetry->control_surface_deg ? ListOf(*telemetry->control_surface_deg) : Json()},
      {"rotor_radps", OrNull(Measured(*telemetry, telemetry->rotor_radps))},
      {"actuator_observation",
       airborne && telemetry->actuator_observation ? Json::Parse(*telemetry->actuator_observation) : Json()},
      {"flight_model", route ? OrNull(route->flight_model) : Json()},
      {"engine", EngineOf(*this, *aircraft)},
      {"pilot_failed", aircraft->failed},
      {"instruction", aircraft->instruction->ToRecord()}};
  const std::optional<contracts::SkidCarrierPose> carrier = CarrierOf(*this, *aircraft);
  if (job && job->carrier_gate) {
    row.Append("carrier_wait_s", RoundToDigits(job->carrier_wait_s.value_or(0.0), 1));
    row.Append("carrier_pending", !job->carrier);
  }
  if (carrier) row.Append("skid_carrier", RecordOf(*carrier));
  row.Append("ground_waiting", WaitsOnGround(*aircraft));
  row.Append("ground_radius_m", GroundRadius(aircraft));
  row.Append("ground_footprint_source", "conservative_fallback");
  row.Append("gate_assignment", GateAssignment(aircraft));
  row.Append("guidance", telemetry->guidance ? RecordOf(*telemetry->guidance)
                                             : Json::Object({{"available", false}, {"reason", "unavailable"}}));
  row.Append("clearance", clearance ? clearance->ToRecord() : Json());
  row.Append("phase", aircraft->phase);
  row.Append("airborne", airborne);
  row.Append("seats", aircraft->seats);
  row.Append("seat_class", aircraft->seat_class);
  row.Append("asset_id", aircraft->asset_id);
  row.Append("type_id", aircraft->type_id);
  row.Append("passengers", aircraft->passengers);
  row.Append("vertiport", aircraft->vertiport);
  row.Append("stand", aircraft->stand);
  row.Append("origin", flight ? flight->origin : aircraft->vertiport);
  row.Append("destination", flight ? Json(flight->destination) : Json());
  row.Append("holding", IsHolding(aircraft->phase));
  row.Append("direct", route && route->direct);
  row.Append("hold_seconds", RoundToDigits(aircraft->hold_seconds, 1));
  row.Append("sequence", clearance ? Json(clearance->sequence) : Json());
  return Json(std::move(row));
}

// Every aircraft, also those that are parked: a deck with nothing on it looks broken.
std::vector<Json> ScenarioEngine::States() {
  std::vector<Json> rows;
  rows.reserve(fleet->Size());
  for (const auto& [id, aircraft] : *fleet) rows.push_back(State(aircraft));
  return rows;
}

// ---- the day -----------------------------------------------------------------------------------

Json ScenarioEngine::Summary() {
  struct {
    std::int64_t airborne, holding, parked, active, finished, failed, completed, cancelled, carried;
  } count{};
  for (const auto& [id, aircraft] : *fleet) {
    if (aircraft->IsAirborne()) {
      ++count.airborne;
      count.holding += IsHolding(aircraft->phase);
      count.carried += aircraft->passengers;
    }
    count.parked += aircraft->IsParked();
    count.active += aircraft->flight != nullptr;
    count.finished += aircraft->IsFinished();
    count.failed += aircraft->failed;
    count.completed += aircraft->completed;
    count.cancelled += aircraft->cancelled;
  }
  const auto all = static_cast<std::int64_t>(flights->Size());
  const std::int64_t begun = count.completed + count.active;
  return Json::Object(
      {{"schema_version", kSchemaVersion},
       {"flight_engine", pilots ? std::string(pilots->Mode()) : "kinematic-rehearsal"},
       {"pilot_failures", count.failed},
       {"time_s", RoundToDigits(time_s, 1)},
       {"clock", models::ClockText(time_s)},
       {"opens_s", opens_s},
       {"closes_s", closes_s},
       {"progress", closes_s <= opens_s ? 0.0 : MinOf(1.0, MaxOf(0.0, (time_s - opens_s) / (closes_s - opens_s)))},
       {"aircraft", static_cast<std::int64_t>(fleet->Size())},
       {"airborne", count.airborne},
       {"parked", count.parked},
       {"active", count.active},      // on a flight, the taxi included
       {"finished", count.finished},  // nothing left to fly today
       {"holding", count.holding},
       {"flights", all},
       {"flights_started", begun},
       {"flights_completed", count.completed},
       {"flights_remaining", std::max<std::int64_t>(0, all - begun)},
       {"passengers_carried", count.carried},
       {"cancelled", count.cancelled},
       {"direct_flights", direct_flights},  // on a line nobody drew, because the network does not join the two decks
       {"psu", psu->Statistics().ToRecord()},
       {"problems", static_cast<std::int64_t>(problems->size())}});
}

// The way this airframe has flown on its flight, oldest point first: longitude, latitude, height and time. It belongs to the
// flight, so there is none between two of them. An id with its kind before it (`aircraft:A1`) is understood too.
Json ScenarioEngine::Track(const std::string& aircraft_id) {
  const AircraftPtr* found = fleet->Find(aircraft_id);
  if (!found) {
    const std::size_t colon = aircraft_id.find(':');
    if (colon != std::string::npos) found = fleet->Find(aircraft_id.substr(colon + 1));
  }
  if (!found) return {};
  const Aircraft& aircraft = **found;
  const auto* const flown = aircraft.trail_flight ? flights->Find(*aircraft.trail_flight) : nullptr;
  Json::List points;
  points.reserve(aircraft.trail->size());
  for (const TrailPoint& point : *aircraft.trail) {
    points.push_back(Json::Array({RoundToDigits(point.longitude, 7), RoundToDigits(point.latitude, 7),
                                  RoundToDigits(point.altitude, 2), point.time_s}));
  }
  return Json::Object({{"aircraft_id", aircraft.aircraft_id},
                       {"flight_id", OrNull(aircraft.trail_flight)},
                       {"flying", aircraft.flight != nullptr},
                       {"origin", flown ? Json((*flown)->origin) : Json()},
                       {"destination", flown ? Json((*flown)->destination) : Json()},
                       {"departed_s", OrNull(aircraft.departed_s)},
                       {"time_s", RoundToDigits(time_s, 1)},
                       {"points", Json(std::move(points))}});
}

Json ScenarioEngine::FlightDetail(const std::string& flight_id) {
  const auto* const flight = flights->Find(flight_id);
  if (!flight) return {};
  AircraftPtr flies;
  for (const auto& [id, aircraft] : *fleet) {
    if (aircraft->flight && aircraft->flight->flight_id == flight_id) {
      flies = aircraft;
      break;
    }
  }
  const Permit clearance = psu->FindClearance(flight_id);
  Json::List lines;
  for (auto line = events->rbegin(); line != events->rend() && lines.size() < kEventsOfAFlight; ++line) {
    if ((*line)->At("flight_id").AsText() == flight_id) lines.push_back(**line);
  }
  std::reverse(lines.begin(), lines.end());
  Json row = (*flight)->ToRecord();
  return Json::Object({{"flight", std::move(row)},
                       {"state", flies ? State(flies) : Json()},
                       {"clearance", clearance ? clearance->ToRecord() : Json()},
                       {"events", Json(std::move(lines))}});
}

// ---- for the session ---------------------------------------------------------------------------

namespace {

// The same values as in the rows of States, without the texts around them.
class FleetRows {
 public:
  explicit FleetRows(ScenarioEngine& engine) : engine_(engine) {}

  [[nodiscard]] AircraftNow Of(const AircraftPtr& aircraft) {
    const std::shared_ptr<const contracts::Telemetry> telemetry = aircraft->telemetry;
    const std::shared_ptr<BatteryState> battery = aircraft->energy;
    AircraftNow now;
    now.aircraft_id = aircraft->aircraft_id;
    if (aircraft->flight) now.flight_id = aircraft->flight->flight_id;
    now.phase = aircraft->phase;
    now.asset_id = aircraft->asset_id;
    now.engine = EngineOf(engine_, *aircraft);
    now.latitude_deg = aircraft->latitude;
    now.longitude_deg = aircraft->longitude;
    now.altitude_m = aircraft->altitude;
    now.heading_deg = aircraft->heading;
    now.speed_mps = aircraft->speed_mps;
    now.climb_mps = RoundToDigits(aircraft->climb_mps, 3);
    now.airborne = aircraft->IsAirborne();
    if (const auto& velocity = telemetry->velocity_ned_mps;
        velocity && (aircraft->pilot_active || aircraft->external) &&
        std::all_of(velocity->begin(), velocity->end(), [](double part) { return std::isfinite(part); })) {
      now.velocity_ned_mps = velocity;
    }
    now.pitch_deg = Measured(*telemetry, telemetry->pitch_deg);
    now.roll_deg = Measured(*telemetry, telemetry->roll_deg);
    now.tilt_deg = engine_.Tilt(aircraft);
    now.rotor_radps = Measured(*telemetry, telemetry->rotor_radps);
    if (now.airborne) {
      if (telemetry->control_surface_deg) now.control_surface_deg = *telemetry->control_surface_deg;
      if (telemetry->actuator_observation) {
        now.actuator_observation = contracts::ActuatorObservation::FromRecord(Json::Parse(*telemetry->actuator_observation));
      }
    }
    if (const auto carrier = CarrierOf(engine_, *aircraft)) now.skid_carrier = *carrier;
    if (battery->connection) {
      const ChargingConnection& cable = *battery->connection;
      now.charging_connection = contracts::ChargingConnection{.charger_id = cable.charger_id,
                                                              .vertiport_id = cable.vertiport_id,
                                                              .longitude_deg = cable.longitude_deg,
                                                              .latitude_deg = cable.latitude_deg,
                                                              .altitude_m = cable.altitude_m,
                                                              .port_right_m = cable.port_right_m,
                                                              .port_height_m = cable.port_height_m,
                                                              .state = std::string(NameOf(battery->charge_state)),
                                                              .port_forward_m = cable.port_forward_m};
    }
    const FlightPtr flight = aircraft->flight;
    std::vector<std::string> ends{flight ? flight->origin : aircraft->vertiport};
    if (flight) ends.push_back(flight->destination);
    if (const auto deck = NearestDeck(ends, aircraft->latitude, aircraft->longitude)) now.surface_reference = *deck;
    now.holding = IsHolding(aircraft->phase);
    now.ground_waiting = WaitsOnGround(*aircraft);
    now.ground_action = aircraft->instruction->action;
    now.hold_s = RoundToDigits(aircraft->hold_seconds, 1);
    now.battery_pct = RoundToDigits(battery->soc_pct, 3);
    now.power_kw = RoundToDigits(battery->power_kw, 3);
    now.charge_state = std::string(NameOf(battery->charge_state));
    return now;
  }

  // Of the two ends of a flight the one that is nearer, by the place and not by the phase: a kept sample of a take-off or a
  // landing still has the right deck. Of two that are as near the one whose name comes first.
  std::optional<contracts::SurfaceReference> NearestDeck(const std::vector<std::string>& ends, double latitude_deg, double longitude_deg) {
    const std::string* nearest = nullptr;
    double least = 0.0;
    for (const std::string& port : ends) {
      const std::optional<Place>& place = PlaceOf(port);
      if (!place) continue;
      const double north = latitude_deg - place->latitude_deg;
      const double east = (longitude_deg - place->longitude_deg) * place->cosine;
      const double distance = north * north + east * east;
      if (!nearest || distance < least || (distance == least && port < *nearest)) {
        nearest = &port;
        least = distance;
      }
    }
    if (!nearest) return std::nullopt;
    return contracts::SurfaceReference{*nearest, engine_.DeckHeightOf(*nearest)};
  }

 private:
  struct Place {
    double latitude_deg, longitude_deg, cosine;
  };

  // Where a deck is: nothing for one without a place.
  const std::optional<Place>& PlaceOf(const std::string& port) {
    const auto [known, is_new] = places_.try_emplace(port);
    const LayoutPtr layout = is_new ? engine_.Layout(port) : nullptr;
    if (layout && layout->boarding.frame && layout->boarding.frame->latitude_deg && layout->boarding.frame->longitude_deg) {
      const double latitude_deg = *layout->boarding.frame->latitude_deg;
      known->second = Place{latitude_deg, *layout->boarding.frame->longitude_deg,
                            std::cos(foundation::numeric::Radians(latitude_deg))};
    }
    return known->second;
  }

  ScenarioEngine& engine_;
  std::unordered_map<std::string, std::optional<Place>> places_;  // each port is looked up once
};

}  // namespace

std::vector<AircraftNow> ScenarioEngine::Fleet() {
  FleetRows row(*this);
  std::vector<AircraftNow> rows;
  rows.reserve(fleet->Size());
  for (const auto& [id, held] : *fleet) rows.push_back(row.Of(AircraftPtr(held)));
  return rows;
}

AircraftNow ScenarioEngine::Now(const AircraftPtr& aircraft) { return FleetRows(*this).Of(aircraft); }

std::optional<contracts::SurfaceReference> ScenarioEngine::NearestDeck(const std::vector<std::string>& ends, double latitude_deg,
                                                                       double longitude_deg) {
  return FleetRows(*this).NearestDeck(ends, latitude_deg, longitude_deg);
}

bool ScenarioEngine::DayDone() const {
  return time_s >= closes_s && std::all_of(fleet->begin(), fleet->end(), [](const auto& entry) {
           return entry.second->IsFinished() && !IsCharging(*entry.second);
         });
}

bool ScenarioEngine::AnyFailed() const {
  return std::any_of(fleet->begin(), fleet->end(), [](const auto& entry) { return entry.second->failed; });
}

std::int64_t ScenarioEngine::ChargingCount() const {
  return std::count_if(fleet->begin(), fleet->end(), [](const auto& entry) { return IsCharging(*entry.second); });
}

std::vector<LogLine> ScenarioEngine::DiagnosticsSince(std::int64_t sequence) const {
  return Since(*diagnostics, "diagnostic_sequence", sequence);
}

LogLine ScenarioEngine::LastEvent(const std::optional<std::string>& flight_id, std::string_view kind) const {
  const auto found = std::find_if(events->rbegin(), events->rend(), [&](const LogLine& line) {
    return line->At("kind").AsText() == kind && (!flight_id || line->At("flight_id").AsText() == *flight_id);
  });
  return found == events->rend() ? nullptr : *found;
}

}  // namespace aerodt::engine::simulation
