#include "aerodt/engine/simulation/manual_takeover.hpp"

#include <algorithm>
#include <cmath>
#include <set>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/contracts/pilot_psu.hpp"
#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/models/flight_schedule_members.hpp"

namespace aerodt::engine::simulation::manual_takeover {

namespace numeric = foundation::numeric;
using contracts::PilotMessageKind;
using manual_procedure::Said;
using foundation::records::OrNull;
using foundation::records::OrderedMap;
using foundation::records::ProblemKind;
using models::TerminalOperation;
using models::schedule_members::ClockValue;

namespace {

constexpr const char* kNobody = "수동 조종 중인 기체가 아닙니다";
constexpr std::size_t kAnswersKept = 64;

// Null: there is no such aircraft, or nobody flies it by hand.
[[nodiscard]] AircraftPtr HandFlown(const ScenarioEngine& engine, const std::string& aircraft_id) {
  const AircraftPtr* const found = engine.fleet->Find(aircraft_id);
  return found && (*found)->external ? *found : nullptr;
}
[[nodiscard]] AircraftPtr HandFlown(const ScenarioEngine& engine, const std::string& aircraft_id, const char* otherwise) {
  AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft) throw std::invalid_argument(otherwise);
  return aircraft;
}
[[nodiscard]] FlightPtr PlannedFlightOf(const ScenarioEngine& engine, const std::string& flight_id) {
  if (const PlannedFlight* const assigned = engine.assigned_plans->Find(flight_id)) return assigned->flight;
  const auto* const found = engine.flights->Find(flight_id);
  return found ? *found : nullptr;
}
[[nodiscard]] const std::string& NextIdOf(const Aircraft& aircraft) {
  return aircraft.flights->at(static_cast<std::size_t>(aircraft.next_flight));
}

[[nodiscard]] Json RecordOf(const std::shared_ptr<std::vector<std::shared_ptr<ManualViolation>>>& violations) {
  Json::List found;
  if (violations)
    for (const auto& violation : *violations) found.push_back(violation->ToRecord());
  return found;
}

// A new leg: the session and the pages tell one pilot from the next by the object.
void BeginLeg(Aircraft& aircraft, const std::string& flight_id, double now_s) {
  const auto leg = std::make_shared<HandLeg>();
  leg->since_s = now_s;
  leg->flight_id = flight_id;
  leg->departed = false;
  if (aircraft.IsParked()) {
    leg->gate = aircraft.Position();
    leg->gate_heading_deg = aircraft.heading;
  }
  leg->violations = std::make_shared<std::vector<std::shared_ptr<ManualViolation>>>();
  if (const LegPtr last = LegOf(aircraft)) leg->sources = last->sources;
  aircraft.external = leg;
}

// A held arrival gets its bay at once, and the bay is reserved while it flies there. Null: it has none.
std::shared_ptr<const BayReservation> EnsureBay(ScenarioEngine& engine, const AircraftPtr& aircraft, const Permit& clearance,
                                                double now_s) {
  if (clearance->Holding() && aircraft->IsAirborne()) engine.ReserveManualBay(aircraft, now_s);
  return clearance->holding_assignment;
}

[[nodiscard]] Permit AskForLanding(ScenarioEngine& engine, const AircraftPtr& aircraft, double earliest_s, double now_s) {
  const models::FlightRow& flight = *aircraft->flight;
  const std::vector<std::string> stands = engine.StandsOf(flight.destination);
  aircraft->clearance = engine.psu->RequestArrival({.flight_id = flight.flight_id,
                                                    .pad = {flight.destination, flight.arrival_fato},
                                                    .stand = flight.arrival_stand,
                                                    .earliest_s = earliest_s,
                                                    .now_s = now_s,
                                                    .stands = stands,
                                                    .defer_stand = engine.policy->psu.assign_gate_after_touchdown});
  return aircraft->clearance;
}

}  // namespace

// ---- which flight ------------------------------------------------------------------------------

FlightPtr FlightOf(const ScenarioEngine& engine, const Aircraft& aircraft) {
  if (const LegPtr leg = LegOf(aircraft); leg && leg->completed) {
    const auto* const flown = engine.flights->Find(leg->flight_id.value_or(""));
    return flown ? *flown : nullptr;
  }
  if (aircraft.flight) return aircraft.flight;
  return aircraft.HasNextFlight() ? PlannedFlightOf(engine, NextIdOf(aircraft)) : nullptr;
}

Json Offer::ToRecord() const {
  return Json::Record{{"flight_id", flight->flight_id},
                      {"aircraft_id", aircraft->aircraft_id},
                      {"asset_id", aircraft->asset_id},
                      {"type_id", aircraft->type_id},
                      {"label", aircraft->label},
                      {"seats", aircraft->seats},
                      {"passengers", flight->passengers},
                      {"origin", flight->origin},
                      {"destination", flight->destination},
                      {"stand", aircraft->stand},
                      {"off_block_s", off_block_s},
                      {"due_in_s", due_in_s},
                      {"ready", ready}};
}

std::vector<Offer> Candidates(const ScenarioEngine& engine, const OfferQuestion& question, std::optional<double> now_s) {
  const double when = now_s.value_or(engine.time_s);
  const auto wanted = [](const std::optional<std::string>& name, const std::string& own) {
    return !name || name->empty() || *name == own;
  };
  std::vector<Offer> offers;
  for (const auto& [aircraft_id, aircraft] : *engine.fleet) {
    if (aircraft->external || aircraft->failed || aircraft->IsFinished() || !aircraft->IsParked() || aircraft->flight) continue;
    const FlightPtr flight = FlightOf(engine, *aircraft);
    if (!flight || !wanted(question.asset_id, aircraft->asset_id) || !wanted(question.vertiport, flight->origin)) continue;
    if (question.seats && aircraft->seats != *question.seats) continue;
    const double off_block = flight->off_block_s;
    if (off_block - when > question.within_s) continue;
    offers.push_back({aircraft, flight, off_block, off_block - when, off_block <= when && aircraft->ready_s <= when});
  }
  std::ranges::stable_sort(offers, {}, &Offer::off_block_s);
  return offers;
}

Json Models(const ScenarioEngine& engine, const OfferQuestion& question, std::optional<double> now_s) {
  struct Model {
    AircraftPtr first;
    std::int64_t flights{};
    std::set<std::string> vertiports;
  };
  std::vector<Model> models;
  for (const Offer& offer : Candidates(engine, question, now_s)) {
    auto model = std::ranges::find(models, offer.aircraft->asset_id, [](const Model& known) { return known.first->asset_id; });
    if (model == models.end()) model = models.insert(models.end(), Model{offer.aircraft, 0, {}});
    ++model->flights;
    model->vertiports.insert(offer.flight->origin);
  }
  std::ranges::stable_sort(models, [](const Model& a, const Model& b) {
    return a.flights != b.flights ? a.flights > b.flights : a.first->asset_id < b.first->asset_id;
  });
  Json::List rows;
  for (const Model& model : models) {
    rows.push_back(Json::Record{{"asset_id", model.first->asset_id},
                                {"label", model.first->label},
                                {"seats", model.first->seats},
                                {"flights", model.flights},
                                {"vertiports", Json::List(model.vertiports.begin(), model.vertiports.end())}});
  }
  return rows;
}

Json NextFlight(const ScenarioEngine& engine, const Aircraft& aircraft, std::optional<double> now_s) {
  const LegPtr leg = LegOf(aircraft);
  if (!leg || !leg->completed || !aircraft.HasNextFlight()) return nullptr;
  const FlightPtr flight = PlannedFlightOf(engine, NextIdOf(aircraft));
  if (!flight) return nullptr;
  const double when = now_s.value_or(engine.time_s);
  const double ready_s = numeric::MaxOf(flight->off_block_s, aircraft.ready_s);
  return Json::Record{{"flight_id", flight->flight_id},
                      {"origin", flight->origin},
                      {"destination", flight->destination},
                      {"off_block_s", ClockValue(flight->off_block_s)},
                      {"ready_s", ready_s},
                      {"wait_s", numeric::MaxOf(0.0, ready_s - when)},
                      {"ready", when >= ready_s},
                      {"departure_fato", flight->departure_fato},
                      {"arrival_fato", flight->arrival_fato},
                      {"arrival_stand", flight->arrival_stand},
                      {"passengers", flight->passengers},
                      {"target_soc_pct", aircraft.energy->profile->charge_target_pct},
                      {"same_location", aircraft.vertiport == flight->origin}};
}

// ---- taking it over ----------------------------------------------------------------------------

Json HandOver(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s) {
  const auto refusal = [&](const char* why) { return std::invalid_argument(aircraft_id + ": " + why); };
  const AircraftPtr* const found = engine.fleet->Find(aircraft_id);
  if (!found) throw refusal("시나리오에 없는 기체입니다");
  const AircraftPtr aircraft = *found;
  if (aircraft->external) throw refusal("이미 수동 조종 중입니다");
  if (aircraft->failed) throw refusal("고장 처리된 기체입니다");
  if (aircraft->IsFinished()) throw refusal("오늘 남은 비행이 없습니다");
  if (!aircraft->IsParked() || aircraft->flight) throw refusal("이미 출발한 기체는 넘겨받을 수 없습니다");
  const FlightPtr flight = FlightOf(engine, *aircraft);
  if (!flight) throw refusal("배정할 비행편이 없습니다");
  const double when = now_s.value_or(engine.time_s);
  BeginLeg(*aircraft, flight->flight_id, when);
  // The new pilot gets a chance to leave first, also in a day that is running. Who taxies or flies already is not stopped: the
  // question is asked only when another parked aircraft wants to start.
  const LegPtr leg = LegOf(*aircraft);
  const double start = numeric::MaxOf(numeric::MaxOf(when, flight->off_block_s), aircraft->ready_s);
  leg->initial_priority_from_s = start;
  leg->initial_priority_until_s = start + kInitialDeparturePriorityS;
  PrepareInitialDeparture(engine, aircraft, when);
  return AssignmentOf(engine, aircraft_id);
}

Json ContinueFlight(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> battery_pct,
                    std::optional<double> now_s) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id, "수동 배정된 기체가 아닙니다");
  const Json upcoming = NextFlight(engine, *aircraft, now_s);
  if (upcoming.IsNull()) throw std::invalid_argument("이 기체에 남은 예정 비행편이 없습니다");
  if (aircraft->IsAirborne() || !aircraft->IsParked())
    throw std::invalid_argument("도착 GATE에 정차한 상태에서만 다음 비행을 준비할 수 있습니다");
  if (!upcoming.At("same_location").AsBool())
    throw std::invalid_argument("다음 비행 출발지와 현재 기체 위치가 다릅니다. 재배치 운항이 필요합니다");
  if (!battery_pct || !std::isfinite(*battery_pct)) throw std::invalid_argument("다음 비행 준비에 배터리 잔량이 필요합니다");
  BatteryState& battery = *aircraft->energy;
  const double target = battery.profile->charge_target_pct;
  if (*battery_pct + 1e-6 < target)
    throw std::invalid_argument("배터리 " + numeric::FixedText(target, 0) + "%까지 충전한 뒤 다음 비행을 준비하세요");

  const double when = now_s.value_or(engine.time_s);
  const std::string next_id = upcoming.At("flight_id").AsText();
  const FlightPtr previous = FlightOf(engine, *aircraft);
  const double before = battery.soc_pct;
  battery.soc_pct = numeric::ClampOf(*battery_pct, 0.0, 100.0);
  if (previous) {
    battery.charged_kwh += numeric::MaxOf(0.0, battery.soc_pct - before) / 100 * battery.profile->capacity_kwh;
    engine.Record(when, "manual_turnaround_complete", previous,
                  {{"next_flight_id", next_id}, {"battery_pct", numeric::RoundToDigits(battery.soc_pct, 3)}});
  }
  BeginLeg(*aircraft, next_id, when);
  aircraft->instruction = std::make_shared<Instruction>();
  aircraft->passengers = upcoming.At("passengers").AsInteger();
  aircraft->clearance = nullptr;
  aircraft->hold = nullptr;
  return AssignmentOf(engine, aircraft_id);
}

namespace {

// A flight that was allowed to leave is flown on by the automatic pilot. Before that the day has no route for the aircraft: it
// would hang where the hand left it, in the air or beside its gate. It stands at its gate again and waits for its turn.
void StandAtGate(Aircraft& aircraft) {
  constexpr double kAtGateM = 2.0;
  const LegPtr leg = LegOf(aircraft);
  if (leg->Departed() || !leg->gate) return;
  const Geodetic here = aircraft.Position();
  if (!aircraft.IsAirborne() &&
      foundation::geodesy::GreatCircleDistance(here.latitude_deg, here.longitude_deg, leg->gate->latitude_deg,
                                               leg->gate->longitude_deg) <= kAtGateM)
    return;
  aircraft.Place(*leg->gate, leg->gate_heading_deg);
  aircraft.phase = Aircraft::kParked;
  aircraft.speed_mps = aircraft.climb_mps = 0.0;
  aircraft.telemetry = std::make_shared<contracts::Telemetry>();
}

}  // namespace

bool Release(ScenarioEngine& engine, const std::string& aircraft_id) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft) return false;
  StandAtGate(*aircraft);
  aircraft->external = nullptr;
  scenario_energy::TakeBack(*aircraft, engine.time_s);
  return true;
}

Json AssignmentOf(const ScenarioEngine& engine, const std::string& aircraft_id) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft) return nullptr;
  const LegPtr leg = LegOf(*aircraft);
  const FlightPtr flight = FlightOf(engine, *aircraft);
  Json mission;
  if (flight) {
    mission = Json::Record{{"flight_id", flight->flight_id},
                           {"origin", flight->origin},
                           {"destination", flight->destination},
                           {"off_block_s", ClockValue(flight->off_block_s)},
                           {"departure_fato", flight->departure_fato},
                           {"arrival_fato", flight->arrival_fato},
                           {"arrival_stand", flight->arrival_stand},
                           {"passengers", flight->passengers}};
  }
  return Json::Record{{"aircraft_id", aircraft->aircraft_id},
                      {"asset_id", aircraft->asset_id},
                      {"type_id", aircraft->type_id},
                      {"label", aircraft->label},
                      {"seats", aircraft->seats},
                      {"stand", aircraft->stand},
                      {"vertiport", aircraft->vertiport},
                      // Where it stands: the page looks for the decks around it before the cockpit is open.
                      {"latitude", aircraft->latitude},
                      {"longitude", aircraft->longitude},
                      {"altitude_m", aircraft->altitude},
                      {"since_s", OrNull(leg->since_s)},
                      {"departed", leg->Departed()},
                      {"flight", std::move(mission)},
                      {"violations", RecordOf(leg->violations)}};
}

void PrepareInitialDeparture(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s) {
  const LegPtr leg = LegOf(*aircraft);
  if (!leg) return;
  if (leg->initial_priority_until_s && now_s >= *leg->initial_priority_until_s && !leg->departure_pending) {
    leg->initial_priority_until_s.reset();
    if (!leg->Departed()) {
      engine.entry_forecasts->Erase(leg->flight_id.value_or(""));
      engine.assigned_plans->Erase(leg->flight_id.value_or(""));
    }
  }
  if (leg->Departed() || now_s >= leg->initial_priority_until_s.value_or(-1) || now_s < leg->initial_prepare_s.value_or(-1)) return;
  leg->initial_prepare_s = now_s + 1.;
  const FlightPtr flight = FlightOf(engine, *aircraft);
  if (!flight || engine.entry_forecasts->Contains(flight->flight_id)) return;
  const double when = numeric::MaxOf(now_s, leg->initial_priority_from_s.value_or(now_s));
  try {
    const auto from_here = std::make_shared<models::FlightRow>(*flight);
    from_here->departure_stand = aircraft->stand;
    const PlannedFlight selected = engine.SelectFatos(from_here, when);
    engine.assigned_plans->Set(flight->flight_id, selected);
    engine.MeterArrivalEntry(aircraft, selected.flight, selected.route, when);
  } catch (const std::exception& problem) {
    if (!foundation::records::IsOneOf(problem, {ProblemKind::kValue})) throw;
    aircraft->instruction = std::make_shared<Instruction>();
    aircraft->instruction->action = "departure_wait";
    aircraft->instruction->reason = problem.what();
  }
}

std::optional<std::string> InitialDepartureOwner(const ScenarioEngine& engine, const std::string& origin, double now_s,
                                                 const std::optional<std::string>& destination,
                                                 const std::optional<std::string>& arrival_fato,
                                                 const std::vector<AircraftPtr>* fleet) {
  const auto owns = [&](const Aircraft& aircraft) {
    const LegPtr leg = LegOf(aircraft);
    if (!leg || leg->Departed() || aircraft.failed) return false;
    if (!(leg->initial_priority_from_s && *leg->initial_priority_from_s <= now_s)) return false;
    if (!(now_s < leg->initial_priority_until_s.value_or(-1)) && !leg->departure_pending) return false;
    const FlightPtr flight = FlightOf(engine, aircraft);
    return flight && (flight->origin == origin || (flight->destination == destination && flight->arrival_fato == arrival_fato &&
                                                   !engine.entry_forecasts->Contains(flight->flight_id)));
  };
  if (fleet) {
    for (const AircraftPtr& aircraft : *fleet)
      if (owns(*aircraft)) return aircraft->aircraft_id;
  } else {
    for (const auto& [aircraft_id, aircraft] : *engine.fleet)
      if (owns(*aircraft)) return aircraft->aircraft_id;
  }
  return std::nullopt;
}

// ---- where it is -------------------------------------------------------------------------------

bool Place(ScenarioEngine& engine, const std::string& aircraft_id, const ManualPose& pose) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft) return false;
  const auto& [latitude, longitude, reported_altitude] = pose.place;
  if (std::isnan(latitude) || std::isnan(longitude) || std::isnan(reported_altitude)) return false;
  // No automatic pilot is left who would tell attitude and velocity.
  contracts::Telemetry& known = *aircraft->telemetry;
  const MeasuredChannels& measured = pose.measured;
  const auto take = [](auto& channel, const auto& value) {
    if (value) channel = value;
  };
  take(known.pitch_deg, measured.pitch_deg);
  take(known.roll_deg, measured.roll_deg);
  take(known.tilt_deg, measured.tilt_deg);
  take(known.rotor_radps, measured.rotor_radps);
  take(known.control_surface_deg, measured.control_surface_deg);
  take(known.velocity_ned_mps, measured.velocity_ned_mps);
  double altitude = reported_altitude;
  if (pose.contact_heights) {
    const FlightPtr flight = FlightOf(engine, *aircraft);
    const auto registered = [&](double at_latitude, double at_longitude, double at_altitude) {
      return RegisteredAltitude(engine, flight.get(), at_latitude, at_longitude, at_altitude, *pose.contact_heights);
    };
    altitude = registered(latitude, longitude, reported_altitude);
    if (measured.sent_velocity && known.velocity_ned_mps) {
      // The vertical speed goes through the same change of heights, as its slope at this place.
      const auto [north, east, down] = *known.velocity_ned_mps;
      constexpr double kStepS = .01, kMetresPerDegree = 111320;
      const double future =
          registered(latitude + north * kStepS / kMetresPerDegree,
                     longitude + east * kStepS / (kMetresPerDegree * numeric::MaxOf(1e-9, std::cos(numeric::Radians(latitude)))),
                     reported_altitude - down * kStepS);
      known.velocity_ned_mps = {north, east, -(future - altitude) / kStepS};
    }
  }
  const bool was_airborne = aircraft->IsAirborne();
  aircraft->Place({latitude, longitude, altitude}, pose.heading_deg, pose.step_s);
  if (pose.speed_mps && !std::isnan(*pose.speed_mps)) aircraft->speed_mps = numeric::MaxOf(0.0, *pose.speed_mps);
  if (pose.airborne) {
    const LegPtr leg = LegOf(*aircraft);
    aircraft->phase = *pose.airborne                           ? std::string(kPhaseInAir)
                      : leg->Departed() && !leg->completed     ? std::string(kPhaseOnGround)
                                                               : std::string(Aircraft::kParked);
  }
  manual_procedure::Observe(engine, aircraft, FlightOf(engine, *aircraft), was_airborne, engine.time_s);
  aircraft->Remember(engine.time_s);
  return true;
}

// ---- asking the service ------------------------------------------------------------------------

namespace {

// The gates a flight of the model passes too. The answer is a slot, or a reason and whom to wait for.
[[nodiscard]] Answer AskForDeparture(ScenarioEngine& engine, const AircraftPtr& aircraft, double when) {
  const LegPtr leg = LegOf(*aircraft);
  if (leg->Departed()) return Said("granted", "이미 출발 허가를 사용했습니다");
  const FlightPtr flight = FlightOf(engine, *aircraft);
  if (!flight) throw std::invalid_argument("배정된 비행편이 없습니다");
  const double ready_s = manual_procedure::EarliestDeparture(engine, *aircraft, *flight);
  if (when < ready_s) {
    return {{"state", "hold"},
            {"reason", "계획 출발, 회항 준비, 도착 진입 순서 시각 대기"},
            {"ready_s", ready_s},
            {"wait_s", ready_s - when}};
  }
  if (aircraft->vertiport != flight->origin) return Said("refused", "기체의 현재 버티포트와 출발지가 다릅니다");
  PlannedFlight prepared;
  try {
    const auto from_here = std::make_shared<models::FlightRow>(*flight);
    from_here->departure_stand = aircraft->stand;
    prepared = engine.SelectFatos(from_here, when);
  } catch (const std::exception& problem) {
    if (!foundation::records::IsOneOf(problem, {ProblemKind::kValue})) throw;
    return Said("refused", problem.what());
  }
  const Route& route = *prepared.route;
  const std::string& flight_id = prepared.flight->flight_id;
  const std::optional<std::string>& chosen = route.departure->fato;
  const PadKey pad{prepared.flight->origin, chosen && !chosen->empty() ? *chosen : prepared.flight->departure_fato};
  if (engine.pilots && !engine.MeterArrivalEntry(aircraft, prepared.flight, prepared.route, when)) {
    const Instruction& told = *aircraft->instruction;
    return {{"state", "hold"},
            {"reason", told.reason.value_or("도착 진입 순서 대기")},
            {"ready_s", OrNull(told.ready_s)}};
  }
  const std::vector<PermitBlocker> blockers = engine.DepartureBlockers(prepared.flight, prepared.route);
  if (!blockers.empty()) {
    std::set<std::string> owners;
    for (const PermitBlocker& blocker : blockers) {
      const auto* const other = engine.flights->Find(blocker.flight_id);
      owners.insert(other ? (*other)->aircraft_id : blocker.flight_id);
    }
    std::string names;
    for (const std::string& owner : owners) names += (names.empty() ? "" : ", ") + owner;
    return {{"state", "hold"},
            {"reason", pad.vertiport + " " + pad.fato + " 출발 경로 확보 대기, 선행 기체 " + names},
            {"vertiport", pad.vertiport},
            {"fato", pad.fato},
            {"blocked_by", Json::List(owners.begin(), owners.end())}};
  }
  const bool taxies = !route.phases.empty() && route.phases[0]->stage_name == "gate_out";
  const double at_pad_s = when + (taxies ? route.phases[0]->duration_s : 0.0);
  const Permit permit =
      engine.psu->RequestDeparture({.flight_id = flight_id, .pad = pad, .earliest_s = at_pad_s, .now_s = when});
  const double free_s = engine.psu->Pad(pad).Earliest(at_pad_s, PadOperation::kDeparture,
                                                      engine.psu->CurrentTuning().departure_separation_s, flight_id);
  const double slot_s = numeric::MaxOf(permit->cleared_s, free_s);
  if (at_pad_s < slot_s) {
    return {{"state", "hold"},          {"reason", "공용 패드 운항 간격"}, {"vertiport", pad.vertiport}, {"fato", pad.fato},
            {"cleared_s", slot_s}, {"wait_s", slot_s - at_pad_s}};
  }
  // Granted: the flight is this aircraft's as after a start of the model, and the pad is taken.
  engine.terminal->Acquire({flight_id, TerminalOperation::kDeparture, prepared.flight->origin, prepared.flight->departure_fato},
                           prepared.route);
  engine.ObservePadOccupied(pad, flight_id, engine.time_s);
  engine.assigned_plans->Erase(flight_id);
  aircraft->flight = prepared.flight;
  aircraft->route = prepared.route;
  aircraft->index = 0;
  aircraft->elapsed = 0.0;
  aircraft->clearance = nullptr;
  aircraft->hold = nullptr;
  aircraft->instruction = std::make_shared<Instruction>();
  aircraft->passengers = prepared.flight->passengers;
  aircraft->trail = std::make_shared<std::vector<TrailPoint>>();
  aircraft->trail_flight = flight_id;
  aircraft->unloading = nullptr;
  aircraft->departed_s.reset();
  aircraft->phase = kPhaseOnGround;
  ++aircraft->next_flight;
  leg->departed = true;
  aircraft->Remember(when);
  engine.Record(when, "taxi_requested", prepared.flight, {{"direct", route.direct}});
  return {{"state", "granted"},
          {"vertiport", pad.vertiport},
          {"fato", pad.fato},
          {"cleared_s", permit->cleared_s},
          {"reason", "지상 이동 허가, 배정 FATO 정차 후 이륙 허가를 요청하세요"}};
}

}  // namespace

Answer RequestDeparture(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s) {
  const double when = now_s.value_or(engine.time_s);
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id, kNobody);
  Answer answer = AskForDeparture(engine, aircraft, when);
  const LegPtr leg = LegOf(*aircraft);
  leg->departure_pending = answer.At("state").AsText() == "hold";
  if (leg->departure_pending && !leg->departure_requested_s) leg->departure_requested_s = when;
  return answer;
}

void AdvanceRequest(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s) {
  PrepareInitialDeparture(engine, aircraft, now_s);
  const LegPtr leg = LegOf(*aircraft);
  if (!leg || !leg->departure_pending || leg->Departed()) return;
  if (leg->departure_check_s && now_s < *leg->departure_check_s) return;
  leg->departure_check_s = now_s + 1.;
  if (!FlightOf(engine, *aircraft)) {
    leg->departure_pending = false;
    return;
  }
  Answer answer;
  if (!manual_procedure::IsFresh(*aircraft)) {
    answer = Said("hold", "출발 요청 유지, 기체 위치 수신 대기");
  } else {
    try {
      answer = RequestDeparture(engine, aircraft->aircraft_id, now_s);
    } catch (const std::exception& problem) {
      if (!foundation::records::IsOneOf(problem, {ProblemKind::kValue})) throw;
      leg->departure_pending = false;
      answer = Said("refused", problem.what());
    }
  }
  // The PSU answers by itself here; no request of the pilot is made up for it.
  const bool changed = std::ranges::any_of(std::initializer_list<const char*>{"state", "reason", "blocked_by"}, [&](const char* name) {
    const Json* const now = answer.Find(name);
    return (now ? *now : Json()) != (leg->last_answer ? leg->last_answer->Get(name) : Json());
  });
  manual_procedure::Respond(engine, aircraft, FlightOf(engine, *aircraft), PilotMessageKind::kDeparture, std::move(answer), now_s,
                            changed);
}

Answer RequestArrival(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> eta_s,
                      std::optional<double> now_s) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id, kNobody);
  if (!aircraft->flight) return Said("refused", "출발 허가를 먼저 받으세요");
  const double when = now_s.value_or(engine.time_s);
  const Permit clearance =
      AskForLanding(engine, aircraft, when + (eta_s ? numeric::MaxOf(0.0, *eta_s) : 120.0), when);
  Answer answer{{"state", clearance->Holding() ? "holding" : "granted"}};
  const Json told = clearance->ToRecord();
  for (const auto& [name, value] : told.AsRecord().Members()) answer.Set(name, value);
  return answer;
}

Answer RequestHold(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id, kNobody);
  const LegPtr leg = LegOf(*aircraft);
  if (!leg->Departed() && leg->departure_pending) {
    const FlightPtr flight = FlightOf(engine, *aircraft);
    leg->departure_pending = false;
    leg->departure_requested_s.reset();
    if (flight) {
      engine.entry_forecasts->Erase(flight->flight_id);
      engine.assigned_plans->Erase(flight->flight_id);
      engine.psu->Forget(flight->flight_id);
    }
    aircraft->instruction = std::make_shared<Instruction>();
    return Said("accepted", "출발 요청 취소, GATE 대기 유지");
  }
  if (!aircraft->flight) return Said("refused", "출발 허가를 먼저 받으세요");
  const double when = now_s.value_or(engine.time_s);
  const Permit held = engine.psu->FindClearance(aircraft->flight->flight_id, PadOperation::kArrival);
  // From where it is now, not from an estimate the pilot gave minutes ago.
  const Permit clearance = AskForLanding(engine, aircraft, when, when);
  const bool has_bay = EnsureBay(engine, aircraft, clearance, when) != nullptr;
  const Json told = clearance->ToRecord();
  if (clearance->Holding()) {
    Answer answer = told.AsRecord();
    std::string reason = clearance->reason;
    if (has_bay) {
      reason = "지정 대기점 배정, " + reason;
      while (reason.ends_with(',') || reason.ends_with(' ')) reason.pop_back();
    } else if (reason.empty()) {
      reason = "대기 순번 유지, 배정 가능한 대기점 없음";
    }
    answer.Set("state", "holding");
    answer.Set("reason", std::move(reason));
    answer.Set("hold", aircraft->hold ? aircraft->hold->ToRecord() : Json());
    return answer;
  }
  Answer answer{{"state", "granted"}, {"reason", ""}, {"was_holding", held && held->Holding()}};
  for (const auto& [name, value] : told.AsRecord().Members()) answer.Set(name, value);  // state and reason are the permit's
  return answer;
}

namespace {

[[nodiscard]] PilotMessageKind RequestKindOf(std::string_view name) {
  using enum PilotMessageKind;
  for (const PilotMessageKind kind : {kDeparture, kArrival, kHold, kTakeoff, kApproach, kLanding, kReportAirborne, kReportLanded,
                                      kReportGate})
    if (contracts::NameOf(kind) == name) return kind;
  throw std::invalid_argument(std::string(name) + ": 알 수 없는 요청입니다");
}

// The pilot's own estimate, however the page writes a number.
[[nodiscard]] std::optional<double> EstimateOf(const Json& sent) {
  if (sent.IsNull()) return std::nullopt;
  const std::optional<double> seconds = foundation::records::LooseReal(sent);
  if (!seconds && sent.IsText())
    throw std::invalid_argument("could not convert string to float: " + foundation::text::Quoted(sent.AsText()));
  return seconds.value();  // a list or a record is no number at all: TypeError
}

[[nodiscard]] PilotMessagePtr MessageOf(const Aircraft& aircraft, const std::string& flight_id, PilotMessageKind kind,
                                        double now_s, const RequestDetail& detail) {
  HandLeg& leg = *LegOf(aircraft);
  const std::int64_t last = leg.pilot_message_sequence.value_or(0);
  const std::int64_t sequence = detail.sequence.IsNull() ? last + 1 : detail.sequence.AsInteger();
  const std::string message_id = detail.message_id.empty() ? leg.sources->new_message_id("pilot") : detail.message_id;
  const std::string pilot_id = "pilot:" + aircraft.aircraft_id;
  const auto checked = [](auto message) {
    message.Validate();
    return std::make_shared<const PilotMessage>(std::move(message));
  };
  const PilotMessagePtr message =
      contracts::IsReport(kind)
          ? checked(contracts::PilotPsuReport{.message_id = message_id,
                                              .flight_id = flight_id,
                                              .aircraft_id = aircraft.aircraft_id,
                                              .pilot_id = pilot_id,
                                              .psu_id = "psu:scenario",
                                              .kind = kind,
                                              .issued_at_s = now_s,
                                              .sequence = sequence,
                                              .reference_message_id = detail.reference_message_id,
                                              .reason = detail.reason})
          : checked(contracts::PilotPsuRequest{.message_id = message_id,
                                               .flight_id = flight_id,
                                               .aircraft_id = aircraft.aircraft_id,
                                               .pilot_id = pilot_id,
                                               .psu_id = "psu:scenario",
                                               .kind = kind,
                                               .issued_at_s = now_s,
                                               .sequence = sequence,
                                               .eta_s = EstimateOf(detail.eta_s)});
  leg.pilot_message_sequence = std::max(last, sequence);
  return message;
}

// The pilot breaks off. What was cleared for the landing is given back, but not a pad that is kept for it already.
[[nodiscard]] Answer BreakOff(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight) {
  const LegPtr leg = LegOf(*aircraft);
  leg->landing_cleared_s.reset();
  leg->approach_cleared_s.reset();
  const Permit clearance = aircraft->clearance;
  if (aircraft->IsAirborne() && clearance) {
    if (clearance->final_authorized_s) {
      const char* const reason = "최종 FATO 독점 유지, 현 위치 안전 대기";
      const auto told = std::make_shared<Instruction>(*aircraft->instruction);
      told->clearance = "hold";
      told->clearance_reason = reason;
      aircraft->instruction = told;
      return Said("holding", reason);
    }
    clearance->approach_started_s.reset();
    engine.terminal->Release(flight->flight_id, TerminalOperation::kArrival);
    for (const HeldResource& held : engine.ActivePadItems()) {
      if (held.vertiport == flight->destination && held.holder == flight->flight_id)
        engine.ReleasePadObservation({held.vertiport, held.resource_id}, std::nullopt, engine.time_s);
    }
  }
  return RequestHold(engine, aircraft->aircraft_id);
}

}  // namespace

Answer Request(ScenarioEngine& engine, const std::string& aircraft_id, std::string_view kind_name, const RequestDetail& detail) {
  const PilotMessageKind kind = RequestKindOf(kind_name);
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id, "수동 배정된 기체가 아닙니다");
  const FlightPtr flight = FlightOf(engine, *aircraft);
  if (!flight) throw std::invalid_argument("배정 비행편이 없습니다");
  const LegPtr leg = LegOf(*aircraft);
  const double when = engine.time_s;
  if (!leg->answered) leg->answered = std::make_shared<OrderedMap<std::string, AnsweredMessage>>();
  OrderedMap<std::string, AnsweredMessage>& answered = *leg->answered;
  Json::List inputs{kind_name, detail.sequence, detail.eta_s, OrNull(detail.reference_message_id), detail.reason};
  if (!detail.message_id_is_name) throw std::invalid_argument("조종사 메시지 ID는 문자열이어야 합니다");
  if (const AnsweredMessage* const known = detail.message_id.empty() ? nullptr : answered.Find(detail.message_id)) {
    if (known->inputs != inputs) throw std::invalid_argument("같은 메시지 ID를 다른 내용에 다시 사용할 수 없습니다");
    return known->answer;
  }
  if (!detail.sequence.IsNull()) {
    if (!detail.sequence.IsInteger() || detail.sequence.AsInteger() <= 0)
      throw std::invalid_argument("조종사 메시지 순서는 양의 정수여야 합니다");
    if (detail.sequence.AsInteger() <= leg->pilot_message_sequence.value_or(0))
      throw std::invalid_argument("이미 처리했거나 순서가 지난 조종사 메시지입니다");
  }
  const PilotMessagePtr message = MessageOf(*aircraft, flight->flight_id, kind, when, detail);
  Answer answer;
  if (leg->completed) {
    answer = Said("accepted", "운항 보고가 완료되었습니다");
  } else if (kind == PilotMessageKind::kDeparture) {
    answer = RequestDeparture(engine, aircraft_id);
  } else if (kind == PilotMessageKind::kArrival) {
    if (!leg->HasReported(PilotMessageKind::kReportAirborne)) {
      answer = Said("hold", "이륙 완료 보고를 먼저 보내세요");
    } else {
      const contracts::ArrivalRequestDecision decision =
          manual_procedure::ArrivalRequestReadiness(engine, aircraft, flight, when);
      answer = decision.due ? RequestArrival(engine, aircraft_id, EstimateOf(detail.eta_s)) : Said("hold", decision.reason);
    }
  } else if (kind == PilotMessageKind::kHold) {
    answer = BreakOff(engine, aircraft, flight);
  } else {
    answer = manual_procedure::Act(engine, aircraft, flight, kind, when);
  }
  Answer result = manual_procedure::Exchange(engine, aircraft, flight, kind, std::move(answer), when, message);
  if (!detail.message_id.empty()) {
    answered.Set(detail.message_id, {std::move(inputs), result});
    while (answered.Size() > kAnswersKept) answered.Erase(std::string(answered.begin()->first));
  }
  return result;
}

// ---- what it is told ---------------------------------------------------------------------------

Json Advisory(ScenarioEngine& engine, const std::string& aircraft_id, std::optional<double> now_s) {
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft) return nullptr;
  const LegPtr leg = LegOf(*aircraft);
  const double when = now_s.value_or(engine.time_s);
  const FlightPtr flight = FlightOf(engine, *aircraft);
  Permit departure, arrival;
  if (flight) {
    departure = engine.psu->FindClearance(flight->flight_id, PadOperation::kDeparture);
    arrival = engine.psu->FindClearance(flight->flight_id, PadOperation::kArrival);
  }
  if (arrival && !leg->completed) {
    const bool gate_later = arrival->deferred_stand.value_or(false);
    if (!arrival->stand && gate_later && arrival->used_s) engine.AssignLandedGates(when);
    if (!arrival->stand && !gate_later) engine.psu->ReconsiderArrival(flight->flight_id, when);
    EnsureBay(engine, aircraft, arrival, when);
  }
  Json upcoming = NextFlight(engine, *aircraft, when);
  Json procedure = flight ? manual_procedure::Guidance(engine, aircraft, flight, when) : Json();
  const std::int64_t left = static_cast<std::int64_t>(aircraft->flights->size()) - aircraft->next_flight;
  return Json::Record{{"time_s", when},
                      {"procedure", std::move(procedure)},
                      {"flight_id", flight ? Json(flight->flight_id) : Json()},
                      {"departed", leg->Departed()},
                      {"completed", leg->completed},
                      {"airborne", aircraft->IsAirborne()},
                      {"instruction", aircraft->instruction->ToRecord()},
                      {"departure", departure ? departure->ToRecord() : Json()},
                      {"arrival", arrival ? arrival->ToRecord() : Json()},
                      {"hold", aircraft->hold ? aircraft->hold->ToRecord() : Json()},
                      {"violations", RecordOf(leg->violations)},
                      {"next_flight", std::move(upcoming)},
                      {"remaining_flights", std::max<std::int64_t>(0, left)}};
}

std::vector<std::shared_ptr<ManualViolation>> Check(ScenarioEngine& engine, const std::string& aircraft_id,
                                                    std::optional<double> now_s) {
  std::vector<std::shared_ptr<ManualViolation>> found;
  const AircraftPtr aircraft = HandFlown(engine, aircraft_id);
  if (!aircraft || !aircraft->IsAirborne()) return found;
  const LegPtr leg = LegOf(*aircraft);
  const double when = now_s.value_or(engine.time_s);
  // One of a kind for each flight: somebody flies through a hold for minutes, and a line for every look would only be noise.
  const auto note = [&](const char* kind, const char* reason) {
    const FlightPtr flight = FlightOf(engine, *aircraft);
    const std::optional<std::string> flight_id = flight ? std::optional(flight->flight_id) : std::nullopt;
    if (!leg->violations) leg->violations = std::make_shared<std::vector<std::shared_ptr<ManualViolation>>>();
    const auto last = std::ranges::find_if(leg->violations->rbegin(), leg->violations->rend(),
                                           [&](const auto& violation) { return violation->kind == kind; });
    if (last != leg->violations->rend() && (*last)->flight_id == flight_id) {
      (*last)->time_s = when;
      found.push_back(*last);
      return;
    }
    found.push_back(std::make_shared<ManualViolation>(ManualViolation{kind, reason, when, flight_id}));
    leg->violations->push_back(found.back());
    if (flight) engine.Record(when, "manual_violation", flight, {{"violation", kind}, {"detail", reason}});
  };
  if (!leg->Departed()) {
    note("departure_unauthorised", "출발 허가 없이 이륙했습니다");
  } else if (!leg->takeoff_cleared_s) {
    note("takeoff_unauthorised", "지상 이동 허가만으로 이륙했습니다. 이륙 허가가 별도로 필요합니다");
  }
  const Permit clearance = aircraft->clearance;
  if (clearance && clearance->Holding() && !clearance->released_s && aircraft->flight) {
    const std::optional<Geodetic> pad = manual_procedure::PadPoint(engine, *aircraft->flight, PadOperation::kArrival);
    if (pad && manual_procedure::Distance(*aircraft, *pad) < 50 && aircraft->altitude < pad->altitude_m + 30)
      note("hold_ignored", "대기 지시 중 접근을 계속하고 있습니다");
  }
  return found;
}

}  // namespace aerodt::engine::simulation::manual_takeover
