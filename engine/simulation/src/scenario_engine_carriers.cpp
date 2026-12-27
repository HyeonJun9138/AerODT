// The robots that carry aircraft on skids between their stands and the pads.

#include <algorithm>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::OrNull;

constexpr const char* kCarrier = "KADA 지상 이동장비";
constexpr const char* kCarrierPasses = "KADA 지상 이동장비 통과 대기";

[[nodiscard]] std::shared_ptr<Instruction> Told(std::string action, std::string reason, double now_s) {
  auto instruction = std::make_shared<Instruction>();
  instruction->action = std::move(action);
  instruction->reason = std::move(reason);
  instruction->updated_s = now_s;
  return instruction;
}

[[nodiscard]] std::string Doing(CarrierPhase phase) { return "carrier_" + std::string(NameOf(phase)); }

// It drives alone, to an aircraft or back into its bay.
[[nodiscard]] bool DrivesAlone(const SkidTransfer& job) {
  return job.phase == CarrierPhase::kApproach || job.phase == CarrierPhase::kClear;
}

[[nodiscard]] bool WantsCarrier(const Aircraft& aircraft) {
  return aircraft.ground && aircraft.ground->carrier_gate && !aircraft.ground->carrier_gate->empty();
}

[[nodiscard]] Json PlaceOf(double east_m, double north_m) { return Json::Array({east_m, north_m}); }

class MetOnTheWay : public CarrierTrafficSource {
 public:
  explicit MetOnTheWay(std::vector<CarrierTraffic> met) : met_(std::move(met)) {}
  [[nodiscard]] std::optional<CarrierTraffic> Next() override {
    return at_ < met_.size() ? std::optional(met_[at_++]) : std::nullopt;
  }

 private:
  std::vector<CarrierTraffic> met_;
  std::size_t at_{};
};

// Everybody a robot on the way to `aircraft` could meet.
[[nodiscard]] std::vector<CarrierTraffic> TrafficAround(const ScenarioEngine& engine, const AircraftPtr& aircraft,
                                                        const ObservationsPtr& observations) {
  const std::string& port = aircraft->ground->vertiport;
  std::vector<CarrierTraffic> met;
  if (observations) {
    for (const contracts::GroundObservation& seen : *observations) {
      if (seen.vertiport_id != port || seen.aircraft_id == aircraft->aircraft_id) continue;
      met.push_back({seen.aircraft_id, models::MakeRoute(std::span(&seen.point_m, 1)), seen.radius_m, 0.0, 0.0});
    }
  }
  for (const auto& [id, other] : *engine.fleet) {
    const PartPtr<GroundJob>& ground = other->ground;
    if (!ground || other == aircraft || ground->vertiport != port) continue;
    if (ground->taxi_grant) {
      met.push_back({other->aircraft_id, ground->Geometry(), engine.GroundRadius(other), ground->taxi_grant->from_m,
                     ground->taxi_grant->to_m});
    }
    if (const PartPtr<SkidTransfer>& job = ground->carrier; job && DrivesAlone(*job)) {
      const models::ArcInterval left = job->Run()->Remaining(job->elapsed_s);
      met.push_back({"KADA:" + job->Equipment(), job->Run()->Corridor(), kEmptyCarrierRadiusM, left.low_m, left.high_m});
    }
  }
  return met;
}

}  // namespace

std::unique_ptr<CarrierTrafficSource> ScenarioEngine::CarrierTrafficOf(const AircraftPtr& aircraft,
                                                                       const ObservationsPtr& observations) {
  return std::make_unique<MetOnTheWay>(TrafficAround(*this, aircraft, observations));
}

std::shared_ptr<const CarrierHomes> ScenarioEngine::CarrierHomesOf(const std::string& vertiport) {
  if (const auto* const known = carrier_bays->Find(vertiport)) return *known;
  const LayoutPtr layout = Layout(vertiport);
  auto homes = std::make_shared<const CarrierHomes>(CarrierBays(vertiport, {layout->ground, layout->taxiways}));
  carrier_bays->Set(vertiport, homes);
  return homes;
}

models::RouteGeometryPtr ScenarioEngine::RobotWay(const std::string& vertiport, const std::string& equipment,
                                                  const Aircraft& arrival) {
  const auto [known, is_new] = robot_ways_.try_emplace({equipment, arrival.clearance->fato});
  if (is_new) {
    const LayoutPtr layout = Layout(vertiport);
    const Geodetic& pad = arrival.route->phases.at(arrival.route->landing_index.value())->points.back();
    known->second = WayToPad({layout->ground, layout->taxiways}, CarrierHomesOf(vertiport)->At(equipment), GroundXy(vertiport, pad));
  }
  return known->second;
}

// Those on a pad first, then those on a stand, each in the order in which they asked.
std::vector<AircraftPtr> ScenarioEngine::CarrierRequests(const std::optional<std::string>& vertiport) const {
  std::vector<AircraftPtr> requests;
  for (const auto& [id, aircraft] : *fleet) {
    if (WantsCarrier(*aircraft) && (!vertiport || aircraft->ground->vertiport == *vertiport)) requests.push_back(aircraft);
  }
  const auto rank = [](const AircraftPtr& aircraft) {
    return std::tuple(aircraft->phase != "gate_in", aircraft->ground->requested_s, std::string_view(aircraft->aircraft_id));
  };
  std::stable_sort(requests.begin(), requests.end(),
                   [&](const AircraftPtr& a, const AircraftPtr& b) { return rank(a) < rank(b); });
  return requests;
}

// Sends the nearest free robot whose way is clear. One that is blocked is not kept for the aircraft and holds nobody else up.
void ScenarioEngine::DispatchCarriers(double now_s, const ObservationsPtr& observations) {
  const std::vector<AircraftPtr> requests = CarrierRequests();
  std::set<std::string> busy;
  for (const AircraftPtr& aircraft : requests) {
    if (HasRobotAtWork(*aircraft)) busy.insert(aircraft->ground->equipment.value());
  }
  for (const AircraftPtr& aircraft : requests) {
    const PartPtr<GroundJob> ground = aircraft->ground;
    if (ground->carrier || !ground->authority || aircraft->failed) continue;
    const std::string port = ground->vertiport;
    const std::shared_ptr<const CarrierHomes> homes = CarrierHomesOf(port);
    if (!ground->candidates) ground->candidates = std::make_shared<Table<SkidTransfer>>();
    const PartPtr<Table<SkidTransfer>> jobs = ground->candidates;
    std::vector<std::pair<double, std::string>> choices;
    for (const auto& [equipment, home] : *homes) {
      if (busy.contains(equipment)) continue;
      if (!jobs->Contains(equipment)) {
        std::shared_ptr<SkidTransfer> job;
        try {
          const LayoutPtr layout = Layout(port);
          job = std::make_shared<SkidTransfer>(SkidAssignment{equipment, ground->path_m, aircraft->phase == "gate_in",
                                                              aircraft->heading.value_or(0.0), ground->boarding_s.value() > 0.0},
                                               CarrierDeck{layout->ground, layout->taxiways}, home);
        } catch (const CarrierRouteUnavailable&) {
          job = nullptr;  // it has no way to this one
        }
        jobs->Set(equipment, std::move(job));
      }
      if (const PartPtr<SkidTransfer>& job = jobs->At(equipment)) {
        choices.emplace_back(job->Run()->Corridor()->LengthM(), equipment);
      }
    }
    std::sort(choices.begin(), choices.end());
    const std::vector<CarrierTraffic> traffic =
        choices.empty() ? std::vector<CarrierTraffic>() : TrafficAround(*this, aircraft, observations);
    std::set<std::string> blockers;
    bool sent = false;
    for (const auto& [length_m, equipment] : choices) {
      const PartPtr<SkidTransfer> job = jobs->At(equipment);
      const std::vector<std::string> blocked = job->Run()->BlockedBy(traffic, carrier_overlaps_);
      if (!blocked.empty()) {
        blockers.insert(blocked.begin(), blocked.end());
        continue;
      }
      ground->equipment = equipment;
      ground->carrier = job;
      ground->carrier_assigned_s = now_s;
      ground->candidates = nullptr;
      busy.insert(equipment);
      aircraft->instruction = Told("carrier_approach", kCarrier, now_s);
      Record(now_s, "carrier_dispatch", aircraft->flight,
             {{"equipment", equipment}, {"vertiport", port}, {"wait_s", RoundToDigits(ground->carrier_wait_s.value(), 1)}});
      sent = true;
      break;
    }
    if (sent) continue;
    std::string reason = blockers.empty() ? "KADA 지상 이동장비 배차 대기" : kCarrierPasses;
    const bool no_way = std::none_of(jobs->begin(), jobs->end(), [](const auto& job) { return job.second != nullptr; });
    if (jobs->size() == homes->size() && no_way) reason = "장비 출동과 복귀 유도로 연결을 확인하세요.";
    if (blockers.empty()) {
      for (const std::string& equipment : busy) {
        if (homes->Contains(equipment)) blockers.insert(equipment);
      }
    }
    auto instruction = Told("ground_wait", std::move(reason), now_s);
    instruction->blocked_by = std::vector<std::string>(blockers.begin(), blockers.end());
    aircraft->instruction = std::move(instruction);
  }
}

// The robot that is on its way to a landed aircraft, or holds it already, takes it to the other stand. Sent home, it would leave
// the aircraft on the pad for another minute.
void ScenarioEngine::GoOnWithCarrier(const AircraftPtr& aircraft, const GroundJob& before) {
  const PartPtr<SkidTransfer>& held = before.carrier;
  if (!held || held->phase > CarrierPhase::kLoaded || !SharesDeckAir()) return;
  const std::string port = before.vertiport;
  const std::shared_ptr<const CarrierHomes> homes = CarrierHomesOf(port);
  const auto* const home = homes->Find(*before.equipment);
  if (!home) return;
  StartGround(aircraft, time_s);
  const PartPtr<GroundJob> ground = aircraft->ground;
  std::shared_ptr<SkidTransfer> job;
  try {
    const LayoutPtr layout = Layout(port);
    job = std::make_shared<SkidTransfer>(
        SkidAssignment{*before.equipment, ground->path_m, true, aircraft->heading.value_or(0.0), false},
        CarrierDeck{layout->ground, layout->taxiways}, *home);
  } catch (const std::exception& problem) {
    if (!foundation::records::IsOneOf(problem, {foundation::records::ProblemKind::kValue})) throw;
    return;  // it has no way to that stand: another one is sent
  }
  job->phase = held->phase;
  job->elapsed_s = held->phase == CarrierPhase::kApproach ? MinOf(held->elapsed_s, job->Run()->DurationS()) : held->elapsed_s;
  ground->equipment = before.equipment;
  ground->carrier = std::move(job);
  ground->carrier_assigned_s = before.carrier_assigned_s;
  ground->carrier_wait_s = before.carrier_wait_s;
}

bool ScenarioEngine::HasRobotAtWork(const Aircraft& aircraft) const {
  const PartPtr<GroundJob>& ground = aircraft.ground;
  return ground && ground->carrier && (ground->carrier->phase != CarrierPhase::kParked || !SharesDeckAir());
}

// The robots of a deck for the screens, read from the same jobs that move the aircraft.
Json ScenarioEngine::CarrierStatus(const std::string& vertiport) {
  Json::List waiting;
  std::map<std::string, Json::Record> working;
  for (const AircraftPtr& aircraft : CarrierRequests(vertiport)) {
    const PartPtr<GroundJob> ground = aircraft->ground;
    if (ground->carrier && !HasRobotAtWork(*aircraft)) continue;
    const bool inbound = aircraft->phase == "gate_in";
    const PartPtr<const RouteEnd>& end = inbound ? aircraft->route->arrival : aircraft->route->departure;
    const std::string& planned = inbound ? aircraft->flight->arrival_fato : aircraft->flight->departure_fato;
    const Instruction& told = *aircraft->instruction;
    Json::Record row{{"flight_id", aircraft->flight->flight_id},
                     {"aircraft_id", aircraft->aircraft_id},
                     {"gate", *ground->carrier_gate},
                     {"fato", end && end->fato && !end->fato->empty() ? *end->fato : planned},
                     {"inbound", inbound},
                     {"wait_s", RoundToDigits(ground->carrier_wait_s.value(), 1)},
                     {"reason", told.WaitsOnGround() ? OrNull(told.reason) : Json()}};
    const PartPtr<SkidTransfer>& job = ground->carrier;
    if (!job) {
      waiting.emplace_back(std::move(row));
      continue;
    }
    const CarrierOnDeck place =
        job->DeckPosition(GroundXy(vertiport, aircraft->Position()), aircraft->heading.value_or(0.0), ground->distance_m);
    Json::List remaining;
    for (const models::EastNorth& point : place.remaining) remaining.push_back(PlaceOf(point.east_m, point.north_m));
    row.Set("phase", std::string(NameOf(job->phase)));
    row.Set("busy_s", RoundToDigits(time_s - ground->carrier_assigned_s.value(), 1));
    row.Set("position_m", PlaceOf(place.position.east_m, place.position.north_m));
    row.Set("heading_deg", place.heading_deg);
    row.Set("remaining_m", std::move(remaining));
    working[job->Equipment()] = std::move(row);
  }
  Json::List units;
  for (const auto& [equipment, home] : *CarrierHomesOf(vertiport)) {
    const Json bay = PlaceOf(home.bay_m.east_m, home.bay_m.north_m);
    Json::Record unit{{"equipment", equipment}, {"home_m", bay}};
    if (const auto found = working.find(equipment); found != working.end()) {
      for (const auto& [name, value] : found->second.Members()) unit.Set(name, value);
    } else {
      unit.Set("phase", "parked");
      unit.Set("position_m", bay);
      unit.Set("heading_deg", home.heading_deg);
      unit.Set("remaining_m", Json::Array());
    }
    units.emplace_back(std::move(unit));
  }
  return Json::Object({{"units", std::move(units)}, {"queue", std::move(waiting)}});
}

// Moves the robot of an aircraft. True: the aircraft itself does not move in this step.
bool ScenarioEngine::ServiceSkids(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations) {
  const PartPtr<GroundJob> ground = aircraft->ground;
  const PartPtr<SkidTransfer> job = ground->carrier;
  if (!job) {
    ground->carrier_wait_s = ground->carrier_wait_s.value() + step_s;
    ground->wait_s += step_s;
    return true;
  }
  if (job->phase == CarrierPhase::kLoaded || job->phase == CarrierPhase::kParked) return false;
  const std::string equipment = job->Equipment();
  if (job->phase == CarrierPhase::kSecured) {
    // It holds the skids at the height of the deck. Before it lifts, everybody is aboard and the doors are closed.
    ground->ready_s = MinOf(ground->boarding_s.value(), ground->ready_s + step_s);
    aircraft->elapsed = ground->ready_s;
    if (ground->ready_s >= *ground->boarding_s) {
      job->phase = CarrierPhase::kLift;
      Record(now_s, "carrier_lift", aircraft->flight, {{"equipment", equipment}});
    }
    aircraft->instruction = Told(Doing(job->phase), kCarrier, now_s);
    return true;
  }
  if (job->phase == CarrierPhase::kRelease && job->elapsed_s + step_s >= job->DurationS()) {
    std::vector<std::string> blocked = job->Run()->BlockedBy(TrafficAround(*this, aircraft, observations), carrier_overlaps_);
    if (!blocked.empty()) {
      job->elapsed_s = job->DurationS();
      ground->wait_s += step_s;
      auto instruction = Told("ground_wait", kCarrierPasses, now_s);
      instruction->blocked_by = std::move(blocked);
      aircraft->instruction = std::move(instruction);
      return true;
    }
  }
  std::vector<GroundObstacle> in_the_way;
  if (observations) {
    for (const contracts::GroundObservation& seen : *observations) {
      if (seen.vertiport_id == ground->vertiport && seen.aircraft_id != aircraft->aircraft_id) {
        in_the_way.push_back({seen.point_m, seen.radius_m});
      }
    }
  }
  for (const auto& [id, other] : *fleet) {
    const PartPtr<GroundJob>& theirs = other->ground;
    if (!theirs || !theirs->carrier || theirs == ground || theirs->vertiport != ground->vertiport) continue;
    if (DrivesAlone(*theirs->carrier)) {
      in_the_way.push_back({theirs->carrier->Run()->At(theirs->carrier->elapsed_s).point_m, kEmptyCarrierRadiusM});
    }
  }
  const CarrierPhase before = job->phase;
  job->Advance(step_s, in_the_way);
  aircraft->instruction = Told(Doing(job->phase), kCarrier, now_s);
  if (job->phase != before) Record(now_s, Doing(job->phase), aircraft->flight, {{"equipment", equipment}});
  return true;
}

}  // namespace aerodt::engine::simulation
