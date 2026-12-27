// The day on the ground: where everybody stands, which way an aircraft taxies, and how far it may go.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::engine::simulation {

namespace {

using contracts::GroundObservation;
using contracts::GroundPoint;
using contracts::GroundRequest;
using contracts::MovementAuthority;
using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::IsOneOf;
using foundation::records::ProblemKind;
using models::GroundMotionProfile;

constexpr double kBesideTheDeckM = 20.0;    // an aircraft in the air this far outside of a platform still counts as on it
constexpr double kOverTheDeckM = 15.0;      // and this far above or below
constexpr double kPushbackHoldS = 8.0;
constexpr double kPadFirstS = 240.0;        // so much longer a departure has to have waited to roll before somebody who has landed
constexpr double kShutInS = 60.0;           // so long after a touchdown a departure may still be in the way
constexpr double kRobotWaitsS = 15.0;       // the same in the way of the robot that comes for it: it sets out only when all of it is clear
constexpr double kSoonOverPadM = 8000.0;    // the next one for a pad is on its way there: about four minutes of flight
constexpr double kTurnedDeg = 0.1;          // parked otherwise than the plan thought
constexpr double kStandRadiusM = 7.2;       // of a stand, and
constexpr double kChargerRadiusM = 1.0;     // of a cabinet, whose radius nobody drew

// `previous` with another phase at `index`. It keeps its key: it is the same way, driven from where the aircraft really is.
[[nodiscard]] std::shared_ptr<Route> WithPhase(const Route& previous, std::int64_t index, PhasePtr phase) {
  PhaseList phases = previous.phases;
  phases.at(static_cast<std::size_t>(index)) = std::move(phase);
  auto route = std::make_shared<Route>(previous.key, std::move(phases), previous.arrival, previous.departure, previous.flight_model);
  route->boarding = previous.boarding;
  route->alighting = previous.alighting;
  route->direct = previous.direct;
  return route;
}

[[nodiscard]] const PhasePtr& PhaseNow(const Aircraft& aircraft) {
  return aircraft.route->phases.at(static_cast<std::size_t>(aircraft.index));
}

// From where the aircraft stands along the rest of `line`.
[[nodiscard]] std::vector<Geodetic> FromHere(const Aircraft& aircraft, const std::vector<Geodetic>& line) {
  std::vector<Geodetic> points{{aircraft.latitude, aircraft.longitude, 0.0}};
  for (std::size_t i = 1; i < line.size(); ++i) points.push_back({line[i].latitude_deg, line[i].longitude_deg, 0.0});
  return points;
}

[[nodiscard]] std::vector<Geodetic> AtHeight(std::vector<Geodetic> path, double altitude_m) {
  for (Geodetic& point : path) point.altitude_m = altitude_m;
  return path;
}

[[nodiscard]] PhasePtr Driven(const Phase& planned, std::vector<Geodetic> path, double duration_s,
                              std::optional<GroundMotionProfile> profile) {
  PhaseDetail detail = planned.detail;
  detail.ground_motion = profile ? std::make_shared<const GroundMotionProfile>(*std::move(profile)) : nullptr;
  return std::make_shared<const Phase>(planned.stage_name, planned.label, std::move(path), duration_s, planned.speed_mps,
                                       std::move(detail));
}

// The passengers' way for an aircraft that is parked otherwise than the plan was drawn for: its door is somewhere else.
[[nodiscard]] std::shared_ptr<const PassengerWalk> BoardingAsParked(const models::VertiportLayout& layout,
                                                                    const models::AircraftDoor& door, const Aircraft& aircraft,
                                                                    const std::vector<Geodetic>& taxi,
                                                                    const std::shared_ptr<const PassengerWalk>& planned) {
  const Json& told = planned->record;
  const std::optional<std::string> gate = told.TextIf("gate");
  const auto count = static_cast<int>(told.At("count").AsInteger());
  if (!gate || count == 0) return nullptr;
  models::BoardingRequest request;
  request.gate = *gate;
  request.count = count;
  request.taxi.from = {taxi.at(0).longitude_deg, taxi.at(0).latitude_deg};
  request.taxi.to = {taxi.at(1).longitude_deg, taxi.at(1).latitude_deg};
  const Json& datum = told.At("datum");
  if (!datum.IsNull()) request.taxi.datum = datum.AsText();
  request.stand_position = models::LonLat{aircraft.longitude, aircraft.latitude};
  request.parked_heading_deg = aircraft.heading.value_or(0.0);
  auto walk = std::make_shared<PassengerWalk>();
  try {
    const auto schedule = models::PrepareBoarding(layout.boarding, door, request);
    if (!schedule) return nullptr;
    walk->record = schedule->ToRecord();
    walk->duration_s = schedule->duration_s;
  } catch (const models::UnknownStand&) {
    throw;
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    // The door opens onto a way that is blocked. The passengers and the time they need stay, nobody is shown walking.
    walk->record = told;
    walk->record.AsRecord().Set("walk_visible", false);
    walk->duration_s = planned->duration_s;
  }
  return walk;
}

// What the operator reads for the reason a pilot gives.
[[nodiscard]] const char* ReasonToWait(std::string_view reason) {
  if (reason == "entry_merge") return "진입 지점 도착 간격 확보 대기";
  if (reason == "pad_merge") return "같은 착륙장의 접지 간격 확보 대기";
  if (reason == "approach_crossing") return "하강 중인 도착편의 상승 경로 이탈 대기";
  if (reason == "arrival_fix") return "상승 종료 지점 도착 교통 분리 대기";
  if (reason == "route_crossing" || reason == "shared_leg") return "비행경로 교차 시각 분리 대기";
  return "공통 상승 경로 선행기 이탈 대기";
}

[[nodiscard]] std::optional<Geodetic> ClimbEnd(const Route& route) {
  for (const PhasePtr& phase : route.phases) {
    if (phase->stage == FlightStage::kClimb && !phase->points.empty()) return phase->points.back();
  }
  return std::nullopt;
}

}  // namespace

// ---- where everybody is ------------------------------------------------------------------------

// Everything the picture of the ground is made of. While it is the same the picture is.
struct ScenarioEngine::GroundPicture {
  struct Place {
    bool airborne{};
    bool flying{};  // it has a flight, with these two ends
    std::string phase, vertiport, origin, destination;
    double latitude{}, longitude{}, altitude{};

    [[nodiscard]] bool IsOf(const Aircraft& aircraft) const {
      return latitude == aircraft.latitude && longitude == aircraft.longitude && altitude == aircraft.altitude &&
             phase == aircraft.phase && airborne == aircraft.IsAirborne() && vertiport == aircraft.vertiport &&
             flying == (aircraft.flight != nullptr) &&
             (!flying || (origin == aircraft.flight->origin && destination == aircraft.flight->destination));
    }
    void Take(const Aircraft& aircraft) {
      airborne = aircraft.IsAirborne();
      flying = aircraft.flight != nullptr;
      phase = aircraft.phase;
      vertiport = aircraft.vertiport;
      origin = flying ? aircraft.flight->origin : std::string();
      destination = flying ? aircraft.flight->destination : std::string();
      latitude = aircraft.latitude;
      longitude = aircraft.longitude;
      altitude = aircraft.altitude;
    }
  };
  std::vector<std::string> aircraft;
  std::vector<Place> places;
  ObservationsPtr observations;
};

// A taxi path in metres on its deck. Paths and decks can be edited, so it is only good for the same points and frame.
struct ScenarioEngine::ProjectedPhase {
  std::weak_ptr<const Phase> phase;
  double latitude_deg{};
  double longitude_deg{};
  std::vector<Geodetic> points;
  models::RouteGeometryPtr geometry;

  [[nodiscard]] bool IsOf(const PhasePtr& asked, const models::LayoutFrame& frame) const {
    return phase.lock() == asked && latitude_deg == *frame.latitude_deg && longitude_deg == *frame.longitude_deg &&
           std::equal(points.begin(), points.end(), asked->points.begin(), asked->points.end(),
                      [](const Geodetic& a, const Geodetic& b) {
                        return a.latitude_deg == b.latitude_deg && a.longitude_deg == b.longitude_deg && a.altitude_m == b.altitude_m;
                      });
  }
};

// The footprint of the largest aircraft, whatever size a screen draws it in.
double ScenarioEngine::GroundRadius(const AircraftPtr& /*aircraft*/) const { return 7.0; }

GroundPoint ScenarioEngine::GroundXy(const std::string& vertiport, const Geodetic& point) const {
  const LayoutPtr layout = Layout(vertiport);
  const models::LayoutFrame& frame = *layout->boarding.frame;
  const double latitude = *frame.latitude_deg;
  constexpr double kMetresPerDegree = foundation::numeric::kPi * foundation::geodesy::kSphereRadiusM / 180.0;
  return {(point.latitude_deg - latitude) * kMetresPerDegree,
          (point.longitude_deg - *frame.longitude_deg) * kMetresPerDegree * std::cos(foundation::numeric::Radians(latitude))};
}

models::RouteGeometryPtr ScenarioEngine::PhaseGroundGeometry(const std::string& vertiport, const PhasePtr& phase) {
  constexpr std::size_t kKept = 1024;
  const LayoutPtr layout = Layout(vertiport);
  const models::LayoutFrame& frame = *layout->boarding.frame;
  if (const auto known = projected_phases_.find(phase.get()); known != projected_phases_.end() && known->second->IsOf(phase, frame)) {
    return known->second->geometry;
  }
  std::vector<GroundPoint> path;
  path.reserve(phase->points.size());
  for (const Geodetic& point : phase->points) path.push_back(GroundXy(vertiport, point));
  models::RouteGeometryPtr geometry = models::MakeRoute(path);
  if (projected_phases_.size() >= kKept) {
    std::erase_if(projected_phases_, [](const auto& kept) { return kept.second->phase.expired(); });
  }
  projected_phases_[phase.get()] = std::make_shared<const ProjectedPhase>(
      ProjectedPhase{phase, *frame.latitude_deg, *frame.longitude_deg, phase->points, geometry});
  return geometry;
}

ObservationsPtr ScenarioEngine::GroundObservations() {
  const std::shared_ptr<AircraftTable> everybody = fleet;
  if (ground_picture_ && ground_picture_->places.size() == everybody->size()) {
    std::size_t at = 0;
    const bool same = std::all_of(everybody->begin(), everybody->end(), [&](const auto& entry) {
      const std::size_t i = at++;
      return ground_picture_->aircraft[i] == entry.second->aircraft_id && ground_picture_->places[i].IsOf(*entry.second);
    });
    if (same) return ground_picture_->observations;
  }
  auto picture = std::make_shared<GroundPicture>();
  picture->places.reserve(everybody->size());
  for (const auto& [id, aircraft] : *everybody) {
    picture->aircraft.push_back(aircraft->aircraft_id);
    picture->places.emplace_back().Take(*aircraft);
  }
  picture->observations = GroundObservationsNow();
  ground_picture_ = picture;
  return picture->observations;
}

ObservationsPtr ScenarioEngine::GroundObservationsNow() {
  auto seen = std::make_shared<Observations>();
  const std::shared_ptr<AircraftTable> everybody = fleet;
  seen->reserve(everybody->size());
  for (const auto& [id, aircraft] : *everybody) {
    const Geodetic place = aircraft->Position();
    const FlightPtr flight = aircraft->flight;
    std::string port;
    if (!aircraft->IsAirborne()) {
      port = !flight ? aircraft->vertiport : aircraft->phase == "gate_in" ? flight->destination : flight->origin;
    } else {
      // An aircraft low over a deck is in the way there, whatever its phase is called: just taking off, or failed.
      if (!flight) continue;
      std::optional<std::pair<double, std::string>> nearest;
      for (const std::string& candidate : {flight->origin, flight->destination}) {
        const GroundPoint point = GroundXy(candidate, place);
        const LayoutPtr layout = Layout(candidate);
        const double radius = Hypot(layout->platform_width_m, layout->platform_length_m) / 2.0 + kBesideTheDeckM;
        if (!(std::abs(aircraft->altitude - DeckHeightOf(candidate)) <= kOverTheDeckM)) continue;
        const double distance = Hypot(point.north_m, point.east_m);
        if (!(distance <= radius)) continue;
        std::pair<double, std::string> found(distance, candidate);
        if (!nearest || found < *nearest) nearest = std::move(found);
      }
      if (!nearest) continue;
      port = std::move(nearest->second);
    }
    GroundObservation& observation = seen->emplace_back();
    observation.aircraft_id = aircraft->aircraft_id;
    observation.point_m = GroundXy(port, place);
    observation.vertiport_id = std::move(port);
    observation.radius_m = GroundRadius(aircraft);
    observation.Validate();
  }
  return seen;
}

// ---- the way -----------------------------------------------------------------------------------

// Whether an aircraft that is pushed back out of the middle of its lane stays on the platform and clear of what stands there.
bool ScenarioEngine::PushbackFits(const AircraftPtr& aircraft, const std::vector<Geodetic>& path, const std::string& vertiport) {
  const LayoutPtr layout = Layout(vertiport);
  const std::vector<models::EastNorth>& corners = layout->ground.corners;
  if (corners.size() < 3) return false;
  const double radius = GroundRadius(aircraft);
  std::vector<GroundPoint> points;
  points.reserve(path.size());
  for (const Geodetic& point : path) points.push_back(GroundXy(vertiport, point));
  const auto next = [&](std::size_t i) -> const models::EastNorth& { return corners[i + 1 < corners.size() ? i + 1 : 0]; };
  foundation::numeric::CompensatedSum area;
  for (std::size_t i = 0; i < corners.size(); ++i) {
    const auto &a = corners[i], &b = next(i);
    area.Add(a.east_m * b.north_m - b.east_m * a.north_m);
  }
  const double sign = area.Value() > 0.0 ? 1.0 : -1.0;
  for (const GroundPoint& point : points) {
    for (std::size_t i = 0; i < corners.size(); ++i) {
      const auto &a = corners[i], &b = next(i);
      const double edge = foundation::numeric::Distance(std::array{a.east_m, a.north_m}, std::array{b.east_m, b.north_m});
      if (edge < 1e-6) return false;
      const double inward =
          sign * ((b.east_m - a.east_m) * (point.east_m - a.north_m) - (b.north_m - a.north_m) * (point.north_m - a.east_m)) / edge;
      if (inward < radius) return false;
    }
  }
  const models::RouteGeometryPtr geometry = models::MakeRoute(points);
  const auto hits = [&](const models::EastNorth& centre, double size) {
    return !geometry->OccupiedIntervals(GroundPoint{centre.east_m, centre.north_m}, radius + size, geometry->Whole()).empty();
  };
  for (const auto& object : layout->boarding.boarding_points) {
    if (hits(*object.center, Hypot(object.size->x_m, object.size->y_m) / 2.0)) return false;
  }
  for (const auto& charger : layout->ground.chargers) {
    if (hits(*charger.center, charger.radius_m.value_or(kChargerRadiusM))) return false;
  }
  return true;
}

// Lays the way from where the aircraft really stands and opens its job on the ground.
void ScenarioEngine::StartGround(const AircraftPtr& aircraft, double now_s) {
  PhasePtr phase = PhaseNow(*aircraft);
  PartPtr<const GroundMotionProfile> motion = phase->detail.ground_motion;
  const double heading = aircraft->heading.value_or(0.0);
  if (phase->stage_name == "gate_out" && motion) {
    const std::vector<Geodetic> points = FromHere(*aircraft, phase->points);
    const std::string port = aircraft->flight->origin;
    PartPtr<const PassengerWalk> boarding = aircraft->route->boarding;
    if (boarding && std::abs(models::TurnDelta(heading, motion->headings_deg.at(0))) > kTurnedDeg) {
      const LayoutPtr layout = Layout(port);
      boarding = BoardingAsParked(*layout, TypeOf(aircraft->asset_id)->door, *aircraft, points, boarding);
    }
    const double hold = boarding ? boarding->duration_s : 0.0;
    PhasePtr fresh;
    // The corners are rounded once, from the centreline. Rounded again, a drawn bend becomes hundreds of tiny ones, each of them
    // taken at a crawl.
    const auto& nodes = phase->detail.taxi_waypoints;
    const std::vector<Geodetic> centreline = nodes && !nodes->empty() ? FromHere(*aircraft, *nodes) : points;
    for (const double side : {1.0, -1.0}) {
      std::optional<models::PreparedTaxi> candidate =
          models::PreparePushback(centreline, heading, MaxOf(0.1, phase->speed_mps), kPushbackHoldS, side);
      if (!candidate) break;
      if (!PushbackFits(aircraft, candidate->path, port)) continue;
      GroundMotionProfile& prepared = candidate->profile.value();
      const double delay = MaxOf(0.0, hold - prepared.times_s.at(0));
      for (double& time : prepared.times_s) time += delay;
      fresh = Driven(*phase, AtHeight(std::move(candidate->path), aircraft->altitude), candidate->duration_s + delay,
                     std::move(candidate->profile));
      break;
    }
    if (!fresh) {
      // Its passengers and its wait on the stand stay in the profile: it may not roll before they are aboard.
      GroundMotionProfile turned = *motion;
      const double duration = turned.headings_deg.empty() ? phase->duration_s : turned.AlignStart(heading, phase->duration_s, hold);
      fresh = Driven(*phase, phase->points, duration, std::move(turned));
    }
    const std::shared_ptr<Route> route = WithPhase(*aircraft->route, aircraft->index, fresh);
    route->boarding = std::move(boarding);
    aircraft->route = route;
    phase = std::move(fresh);
    motion = phase->detail.ground_motion;
  }
  if (!motion || aircraft->phase == "gate_in") {
    // It touched down a little beside the middle of the pad: the way begins there, the aircraft does not jump onto it. The
    // centreline is smoothed once, here; the way that was shown before is a smoothed one already.
    const auto& nodes = phase->detail.taxi_waypoints;
    models::PreparedTaxi taxi = models::Prepare(FromHere(*aircraft, nodes && !nodes->empty() ? *nodes : phase->points),
                                                MaxOf(0.1, phase->speed_mps), models::kTaxiStartStopHoldS);
    double duration = taxi.duration_s;
    if (taxi.profile && !taxi.profile->headings_deg.empty()) duration = taxi.profile->AlignStart(heading, duration);
    PhasePtr fresh = Driven(*phase, AtHeight(std::move(taxi.path), aircraft->altitude), duration, std::move(taxi.profile));
    ReplaceGroundPhase(aircraft, fresh);
    phase = std::move(fresh);
  }
  const bool inbound = phase->stage_name == "gate_in";
  auto ground = std::make_shared<GroundJob>();
  ground->vertiport = inbound ? aircraft->flight->destination : aircraft->flight->origin;
  std::vector<GroundPoint> path;
  path.reserve(phase->points.size());
  for (const Geodetic& point : phase->points) path.push_back(GroundXy(ground->vertiport, point));
  ground->route_id = aircraft->flight->flight_id + ":" + phase->stage_name + ":" + std::to_string(aircraft->gate_revision);
  ground->SetPath(std::move(path));
  ground->length_m = ground->Geometry()->LengthM();
  ground->requested_s = now_s;
  if (inbound && aircraft->clearance && aircraft->clearance->used_s && SharesDeckAir()) {
    ground->requested_s = *aircraft->clearance->used_s;  // another stand is no new request: it asks since it has landed
  }
  if (OnSkids(aircraft->asset_id, aircraft->aircraft_id)) {
    if (!inbound) {
      ground->carrier_gate = aircraft->flight->departure_stand;
    } else if (aircraft->clearance && aircraft->clearance->stand && !aircraft->clearance->stand->empty()) {
      ground->carrier_gate = aircraft->clearance->stand;
    } else {
      ground->carrier_gate = aircraft->flight->arrival_stand;
    }
    ground->carrier_wait_s = 0.0;
    ground->boarding_s = inbound || !aircraft->route->boarding ? 0.0 : aircraft->route->boarding->duration_s;
  }
  aircraft->ground = std::move(ground);
  aircraft->speed_mps = 0.0;
}

void ScenarioEngine::ReplaceGroundPhase(const AircraftPtr& aircraft, const PhasePtr& phase) {
  aircraft->route = WithPhase(*aircraft->route, aircraft->index, phase);
}

// ---- how far it may go -------------------------------------------------------------------------

// Who stands on its pad, or comes down onto it now, and could not leave it for the next one if this departure rolled now. The
// departure waits on its stand and uses no charge; over a pad that is not cleared the next arrival uses up its own.
std::optional<std::string> ScenarioEngine::ShutsIn(const AircraftPtr& departure, double now_s) {
  const PartPtr<GroundJob> ground = departure->ground;
  const auto& motion = PhaseNow(*departure)->detail.ground_motion;
  if (!motion || ground->length_m <= 0.0) return std::nullopt;
  const std::string& port = ground->vertiport;
  const models::RouteGeometryPtr& way = ground->Geometry();
  // Until when it is in that part of the way of the other one, counted from now; nothing when they never meet.
  const auto in_the_way_s = [&](const models::RouteGeometryPtr& theirs, double from_m,
                                double their_radius_m) -> std::optional<double> {
    const double radius_m = GroundRadius(departure) + their_radius_m;
    const std::vector<models::ArcInterval> shared =
        carrier_overlaps_.OccupiedIntervals(way, theirs, radius_m, way->Whole(), {from_m, theirs->LengthM()});
    if (shared.empty()) return std::nullopt;
    const double end_m = std::ranges::max(shared, {}, &models::ArcInterval::high_m).high_m;
    return motion->TimeAtDistance(end_m / way->LengthM() * motion->distances_m.back()) - motion->times_s.at(0);
  };
  std::set<std::string> busy;
  for (const auto& [id, other] : *fleet) {
    if (HasRobotAtWork(*other) && other->ground->vertiport == port) busy.insert(other->ground->equipment.value());
  }
  const auto robots_left = [&] { return busy.size() < CarrierHomesOf(port)->size(); };
  // Until when it keeps every free robot in its bay that could come for that one.
  const auto robots_wait_s = [&](const Aircraft& lands) {
    std::optional<double> least_s;
    for (const auto& [equipment, home] : *CarrierHomesOf(port)) {
      if (busy.contains(equipment)) continue;
      const models::RouteGeometryPtr robots = RobotWay(port, equipment, lands);
      if (!robots) continue;
      const double until_s = in_the_way_s(robots, 0.0, kEmptyCarrierRadiusM).value_or(0.0);
      least_s = least_s ? MinOf(*least_s, until_s) : until_s;
    }
    return least_s.value_or(0.0);
  };
  const auto is_awaited = [&](const AircraftPtr& holder) {
    const Geodetic& pad = holder->route->phases.at(holder->route->landing_index.value())->points.back();
    return std::ranges::any_of(*fleet, [&](const auto& entry) {
      const AircraftPtr& next = entry.second;
      return next != holder && next->IsAirborne() && next->flight && next->clearance && next->flight->destination == port &&
             SameFato(port, next->clearance->fato, holder->clearance->fato) &&
             GreatCircleDistance(next->Position(), pad) < kSoonOverPadM;
    });
  };
  for (const auto& [id, other] : *fleet) {
    const Permit& permit = other->clearance;
    if (other == departure || other->failed || other->external || !other->flight || !other->route || !permit ||
        permit->released_s || other->flight->destination != port) {
      continue;
    }
    if (other->phase == "gate_in" && permit->used_s && !other->ground) {
      // It has touched down in this step.
      if (OnSkids(other->asset_id, other->aircraft_id) && robots_wait_s(*other) > kRobotWaitsS && is_awaited(other)) {
        return other->aircraft_id;
      }
    } else if (other->phase == "gate_in" && permit->used_s) {
      const PartPtr<GroundJob>& theirs = other->ground;
      if (ground->requested_s < *permit->used_s - kPadFirstS) continue;
      const bool carried = theirs->carrier_gate && !theirs->carrier_gate->empty();
      if (carried && !theirs->carrier && !robots_left()) continue;  // the robot it needs is under somebody who has to roll first
      const auto& rolls = PhaseNow(*other)->detail.ground_motion;
      const double total = rolls ? rolls->distances_m.back() : 0.0;
      const double from_m = total != 0.0 ? theirs->distance_m / total * theirs->length_m : 0.0;
      const bool in_the_way = in_the_way_s(theirs->Geometry(), from_m, GroundRadius(other)) ||
                              (carried && !theirs->carrier && robots_wait_s(*other) > kRobotWaitsS);
      if (in_the_way && is_awaited(other)) return other->aircraft_id;
    } else if (other->phase == "landing" && other->IsAirborne()) {
      const Phase& down = *PhaseNow(*other);
      const double above_m = down.points.front().altitude_m - down.points.back().altitude_m;
      const double left_m = MaxOf(0.0, other->altitude - down.points.back().altitude_m);
      const double lands_in_s = above_m > 0.0 ? left_m / above_m * down.duration_s : 0.0;
      if (ground->requested_s < now_s + lands_in_s - kPadFirstS) continue;
      bool shut = false;
      for (const std::string& stand : StandsOf(port)) {
        if (!psu->Stands().Free(port, stand, other->flight->flight_id)) continue;
        const PhasePtr candidate = ArrivalCandidate(other, stand);
        if (!candidate) continue;
        const std::optional<double> until_s = in_the_way_s(PhaseGroundGeometry(port, candidate), 0.0, GroundRadius(other));
        shut = until_s && *until_s > lands_in_s + kShutInS;
        if (!shut) break;
      }
      if (!shut && OnSkids(other->asset_id, other->aircraft_id)) shut = robots_wait_s(*other) > lands_in_s + kRobotWaitsS;
      if (shut && is_awaited(other)) return other->aircraft_id;
    }
  }
  return std::nullopt;
}

void ScenarioEngine::GroundPermissions(double now_s, const ObservationsPtr& given) {
  ObservationsPtr observations = given ? given : GroundObservations();
  AssignLandedGates(now_s, observations);
  const std::shared_ptr<AircraftTable> everybody = fleet;
  std::vector<GroundRequest> requests;
  std::map<std::string, std::string> kept;  // departures at their stand, and for whom
  for (const auto& [id, aircraft] : *everybody) {
    // Where a person flies it is not how far it is along the way of the plan. It is seen, but gets no authority.
    if (aircraft->external) {
      ground_control->Release(aircraft->aircraft_id);
      aircraft->ground = nullptr;
      continue;
    }
    const bool arrives = aircraft->phase == "gate_in";
    if ((!arrives && aircraft->phase != "gate_out") || aircraft->failed || !aircraft->route || !aircraft->flight) continue;
    if (arrives && aircraft->speed_mps < 0.01 && aircraft->clearance) EnsureArrivalGate(aircraft, now_s, observations);
    if (arrives && aircraft->clearance && !aircraft->clearance->stand) {
      auto told = std::make_shared<Instruction>();
      told->action = "ground_wait";
      told->reason = "접지 순서 GATE 배정 대기";
      told->updated_s = now_s;
      aircraft->instruction = std::move(told);
      continue;
    }
    if (!aircraft->ground) StartGround(aircraft, now_s);
    const PartPtr<GroundJob> ground = aircraft->ground;
    const PhasePtr phase = PhaseNow(*aircraft);
    const auto& motion = phase->detail.ground_motion;
    const double total = motion ? motion->distances_m.back() : 0.0;
    bool ready = !motion || ground->ready_s >= motion->times_s.at(0);
    double limit = phase->speed_mps;
    double requested_s = ground->requested_s;
    const bool carried = ground->carrier_gate && !ground->carrier_gate->empty();
    if (carried) {
      ready = ready && ground->carrier && ground->carrier->phase == CarrierPhase::kLoaded;
      limit = MinOf(limit, kCarryMps);
    }
    if (arrives && SharesDeckAir()) {
      // The next one in the air wants the pad, and nobody the stand: its lane is kept from the touchdown on, so that no departure
      // rolls into it while the robot is on the way. Without a robot it keeps nothing, or it would shut out the one it needs.
      ready = !carried || ground->carrier != nullptr;
      requested_s -= kPadFirstS;
    } else if (ready && ground->distance_m <= 0.0 && SharesDeckAir()) {
      if (std::optional<std::string> whom = ShutsIn(aircraft, now_s)) {
        ready = false;
        kept.emplace(aircraft->aircraft_id, *std::move(whom));
      }
    }
    GroundRequest& request = requests.emplace_back();
    request.aircraft_id = aircraft->aircraft_id;
    request.flight_id = aircraft->flight->flight_id;
    request.vertiport_id = ground->vertiport;
    request.route_id = ground->route_id;
    request.route = ground->Geometry();
    request.distance_m = total != 0.0 ? ground->distance_m / total * ground->length_m : 0.0;
    request.speed_mps = aircraft->speed_mps;
    request.max_speed_mps = ready ? limit : 0.0;
    request.radius_m = GroundRadius(aircraft);
    request.requested_s = requested_s;
    request.arrival = arrives;
    request.Validate();
  }
  // A robot on its own is traffic like any other. Under the aircraft it is inside of its footprint.
  std::vector<GroundObservation> robots;
  for (const auto& [id, aircraft] : *everybody) {
    const PartPtr<GroundJob> ground = aircraft->ground;
    const PartPtr<SkidTransfer> job = ground ? ground->carrier : nullptr;
    if (!job || (job->phase != CarrierPhase::kApproach && job->phase != CarrierPhase::kClear)) continue;
    const models::ArcInterval left = job->Run()->Remaining(job->elapsed_s);
    robots.push_back({"KADA:" + job->Equipment(), ground->vertiport, job->Run()->At(job->elapsed_s).point_m, kEmptyCarrierRadiusM,
                      job->Run()->Corridor(), left.low_m, left.high_m});
    robots.back().Validate();
  }
  if (!robots.empty()) {
    auto with_robots = std::make_shared<Observations>(*observations);
    with_robots->insert(with_robots->end(), robots.begin(), robots.end());
    observations = std::move(with_robots);
  }
  const auto authorities = ground_control->Authorize(requests, *observations, now_s);
  // What was granted now counts for a robot that asks for the same lane later in this step, though the aircraft has moved.
  for (const GroundRequest& request : requests) {
    const PartPtr<GroundJob>& ground = everybody->At(request.aircraft_id)->ground;
    const MovementAuthority* const authority = authorities.Find(request.aircraft_id);
    ground->taxi_asked = true;
    ground->taxi_grant.reset();
    if (authority && (authority->speed_limit_mps > 0.0 || request.speed_mps > 0.0)) {
      ground->taxi_grant = TaxiGrant{request.distance_m, authority->stop_distance_m};
    }
  }
  for (const auto& [id, aircraft] : *everybody) {
    if (!aircraft->ground) continue;
    const MovementAuthority* const authority = authorities.Find(aircraft->aircraft_id);
    aircraft->ground->authority = authority ? std::optional(*authority) : std::nullopt;
    if (const auto whom = kept.find(aircraft->aircraft_id); authority && whom != kept.end()) {
      MovementAuthority& stays = *aircraft->ground->authority;
      stays.stop_distance_m = 0.0;
      stays.blocked_by = {whom->second};
      stays.reason = "지상 경로 막힘: " + whom->second;
    }
  }
  DispatchCarriers(now_s, observations);
}

// Only where departures and arrivals are taken as separated: there nobody else compares the two columns, and the taxi to the pad
// can outlast the forecast the departure was cleared with. A landing on the pad the aircraft stands on is no reason to stay: it
// has to vacate that one.
std::vector<contracts::DepartureBlocker> ScenarioEngine::ArrivalColumnBlockers(const AircraftPtr& aircraft, const Geodetic& pad) {
  std::vector<contracts::DepartureBlocker> blockers;
  if (!terminal->rules.enabled || !terminal->rules.assume_mixed_separated || !policy->psu.assign_gate_after_touchdown) {
    return blockers;
  }
  const PhaseList& phases = aircraft->route->phases;
  const auto takeoff = std::ranges::find(phases, "takeoff", [](const PhasePtr& phase) { return phase->stage_name; });
  if (takeoff == phases.end() || (*takeoff)->points.empty()) return blockers;
  const std::string port = aircraft->flight->origin;
  const double top_m = (*takeoff)->points.back().altitude_m;
  const double horizontal_m = policy->pilot.traffic_horizontal_m;
  const double vertical_m = policy->pilot.traffic_vertical_m;
  for (const auto& [id, other] : *fleet) {
    if (other == aircraft || !other->IsAirborne() || !other->flight || !other->route || other->external ||
        other->flight->destination != port) {
      continue;
    }
    const Permit permit = other->clearance;
    const bool inside = pad.altitude_m - vertical_m < other->altitude && other->altitude < top_m + vertical_m &&
                        GreatCircleDistance(pad, other->Position()) < horizontal_m;
    if (!psu->Reserve().ProtectsApproach(permit.get(), inside) ||
        SameFato(port, aircraft->flight->departure_fato, permit->fato) || !other->route->descent_index ||
        other->index < static_cast<std::int64_t>(*other->route->descent_index)) {
      continue;
    }
    const Geodetic& touchdown = other->route->phases.at(other->route->landing_index.value())->points.back();
    if (!inside && (GreatCircleDistance(pad, touchdown) >= horizontal_m || touchdown.altitude_m >= top_m + vertical_m ||
                    other->altitude <= pad.altitude_m - vertical_m)) {
      continue;
    }
    blockers.push_back({.flight_id = permit->flight_id,
                        .aircraft_id = other->aircraft_id,
                        .operation = "arrival",
                        .reason = inside ? "occupied_column" : "priority_arrival_column"});
  }
  return blockers;
}

// The other departures of the vertiport, and where the rules forecast arrivals and give stands after the touchdown also everybody
// whose way leads across or into that of the departure.
std::vector<contracts::TrafficInSight> ScenarioEngine::TrafficFor(const Aircraft& aircraft, const Geodetic& pad) const {
  const PsuPolicy& rules = policy->psu;
  const models::FlightRow& flight = *aircraft.flight;
  const PhaseList& phases = aircraft.route->phases;
  const auto takeoff = std::ranges::find(phases, FlightStage::kTakeoff, [](const PhasePtr& phase) { return phase->stage; });
  const bool in_order = rules.arrival_sequence_policy == "balanced" || rules.arrival_sequence_policy == "reserve";
  const bool forecast = terminal->rules.enabled && rules.predictive_arrivals && rules.assign_gate_after_touchdown && in_order &&
                        aircraft.route->descent_index && takeoff != phases.end();
  const contracts::OutboundFlight departure{aircraft.route, takeoff - phases.begin(), aircraft.heading};
  double spacing_s = 0.0;
  bool vacating = false;
  std::vector<Geodetic> climb{pad};
  if (forecast) {
    spacing_s = EntrySpacing(rules, psu->CurrentTuning().landing_separation_s);
    vacating = std::ranges::any_of(psu->Clearances(PadOperation::kArrival, PermitScope::kActive), [&](const Permit& permit) {
      return permit->vertiport == flight.origin && permit->fato == flight.departure_fato && !permit->used_s &&
             psu->Reserve().LevelOf(permit->flight_id) != ReserveLevel::kNone;
    });
    for (const PhasePtr& phase : phases) {
      if (phase->stage == FlightStage::kClimb) climb.insert(climb.end(), phase->points.begin(), phase->points.end());
    }
  }
  std::vector<contracts::TrafficInSight> traffic;
  for (const auto& [id, other] : *fleet) {
    if (other.get() == &aircraft || !other->flight || !other->route) continue;
    const models::FlightRow& theirs = *other->flight;
    const bool same_climb = (other->phase == "takeoff" || other->phase == "climb") && (other->pilot_active || other->external) &&
                            theirs.origin == flight.origin;
    const bool observed = forecast && other->IsAirborne() && !other->failed;
    const bool inbound =
        observed && theirs.destination == flight.origin && !SameFato(flight.origin, flight.departure_fato, theirs.arrival_fato);
    const bool holding = inbound && other->phase == "hold";
    const bool alone = observed && !other->external && other->route->descent_index;  // its route says where it goes on
    const auto descent = static_cast<std::int64_t>(other->route->descent_index.value_or(0));
    const bool before_descent = alone && other->index < descent;
    const bool comes_down = alone && inbound && other->index == descent;
    if (!same_climb && !before_descent && !holding && !comes_down) continue;

    contracts::TrafficInSight& seen = traffic.emplace_back();
    seen.aircraft_id = other->aircraft_id;
    seen.flight_id = theirs.flight_id;
    seen.position = other->Position();
    if (same_climb) seen.climb_end = ClimbEnd(*other->route);
    seen.inbound = inbound;
    seen.holding = holding;
    const std::int64_t segment = other->telemetry->segment_index.value_or(0);
    if (comes_down) {
      const Phase& phase = *other->route->phases.at(static_cast<std::size_t>(other->index));
      const std::int64_t next = std::max<std::int64_t>(0, segment) + 1;  // the point it flies to
      contracts::DescentInSight& approach = seen.descent.emplace();
      approach.way.push_back(seen.position);
      const auto rest = phase.points.begin() + std::min<std::int64_t>(next, std::ssize(phase.points));
      approach.way.insert(approach.way.end(), rest, phase.points.end());
      approach.heading_deg = other->heading;
      if (!holding && phase.detail.psu_bay_leg == next && psu->Reserve().LevelOf(theirs.flight_id) == ReserveLevel::kNone) {
        approach.to_bay = {other->telemetry->velocity_ned_mps, departure};
      }
      approach.vacating = vacating;
      approach.entry_spacing_s = spacing_s;
      approach.climb = climb;
    }
    if (before_descent) {
      seen.flight = contracts::FlightInSight{.departure = departure,
                                             .same_origin = theirs.origin == flight.origin,
                                             .same_fato = theirs.arrival_fato == flight.arrival_fato,
                                             .shared_entry = theirs.destination == flight.destination,
                                             .entry_spacing_s = spacing_s,
                                             .route = other->route,
                                             .observed = {.first_index = other->index,
                                                          .segment_index = segment,
                                                          .position = seen.position,
                                                          .velocity_ned_mps = other->telemetry->velocity_ned_mps,
                                                          .heading_deg = other->heading,
                                                          .tilt_deg = other->telemetry->tilt_deg,
                                                          .end_index = std::nullopt}};
    }
  }
  return traffic;
}

// Asks the pilot on the pad, before the take-off clearance is used up.
bool ScenarioEngine::DepartureMergeClear(const AircraftPtr& aircraft, double now_s) {
  if (!pilots || !pilots->Abilities().departure_traffic || aircraft->external) return true;
  const std::optional<Geodetic> end = ClimbEnd(*aircraft->route);
  if (!end) return true;
  const Geodetic pad = PhaseNow(*aircraft)->points.back();
  const bool in_turn = SharesDeckAir();
  const std::vector<contracts::DepartureBlocker> landing =
      in_turn ? DeckBlockers(aircraft, PadOperation::kDeparture, now_s) : ArrivalColumnBlockers(aircraft, pad);
  const std::vector<contracts::DepartureBlocker> leaving =
      in_turn ? std::vector<contracts::DepartureBlocker>()
              : pilots->DepartureTraffic(pad, *end, TrafficFor(*aircraft, pad), policy->pilot);
  const std::shared_ptr<const Instruction> previous = aircraft->instruction;
  if (!landing.empty() || !leaving.empty()) {
    std::vector<std::string> ids;
    Json::List told;
    for (const contracts::DepartureBlocker& blocker : landing) {
      ids.push_back(blocker.aircraft_id);
      told.push_back(Json::Object({{"aircraft_id", blocker.aircraft_id},
                                   {"flight_id", blocker.flight_id},
                                   {"operation", blocker.operation},
                                   {"reason", blocker.reason}}));
    }
    for (const contracts::DepartureBlocker& blocker : leaving) {
      ids.push_back(blocker.aircraft_id);
      told.push_back(blocker.ToRecord());
    }
    const std::string reason = landing.empty() ? ReasonToWait(leaving.front().reason)
                               : in_turn       ? "데크 상공 이용 순서 대기"
                                               : "착륙편과 이륙 경로 분리 대기";
    if (previous->merge_traffic != ids) {
      Record(now_s, "traffic_advisory", aircraft->flight,
             {{"role", "pic"}, {"action", "yield"}, {"outcome", "hold"}, {"traffic_id", ids[0]}, {"reason", reason},
              {"blockers", std::move(told)}});
    }
    auto instruction = std::make_shared<Instruction>();
    instruction->action = "departure_wait";
    instruction->reason = reason;
    instruction->blocked_by = ids;
    instruction->merge_traffic = std::move(ids);
    instruction->updated_s = now_s;
    aircraft->instruction = std::move(instruction);
    return false;
  }
  if (in_turn) psu->Deck().Leave(aircraft->flight->flight_id, now_s);
  if (previous->merge_traffic && !previous->merge_traffic->empty()) {
    Record(now_s, "traffic_advisory", aircraft->flight,
           {{"role", "pic"}, {"action", "clear"}, {"reason", "공통 상승 경로 출발 간격 확보"}});
    aircraft->instruction = std::make_shared<Instruction>();
  }
  return true;
}

// ---- the taxi ----------------------------------------------------------------------------------

void ScenarioEngine::FlyGround(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations) {
  const PartPtr<GroundJob> ground = aircraft->ground;
  const PhasePtr phase = PhaseNow(*aircraft);
  if (!ground || !ground->authority || ground->authority->route_id != ground->route_id) return;  // waits for the next permission
  const MovementAuthority authority = *ground->authority;
  if (ground->carrier_gate && !ground->carrier_gate->empty() && ServiceSkids(aircraft, now_s, step_s, observations)) return;
  const auto& motion = phase->detail.ground_motion;
  const PartPtr<SkidTransfer> carrier = ground->carrier;
  bool done = false;
  if (carrier && carrier->phase == CarrierPhase::kParked) {
    done = true;
  } else if (aircraft->instruction->merge_traffic && !aircraft->instruction->merge_traffic->empty()) {
    done = true;  // it has taxied and waits on the pad
  } else if (!motion) {
    ground->end_s += step_s;
    done = ground->end_s >= phase->duration_s;
  } else {
    const double total = motion->distances_m.back();
    const double initial_hold = motion->times_s.at(0);
    if (ground->ready_s < initial_hold) {
      ground->ready_s = MinOf(initial_hold, ground->ready_s + step_s);
      aircraft->elapsed = ground->ready_s;
      if (const auto heading = motion->HeadingAt(0.0, ground->ready_s)) aircraft->heading = heading;
      return;
    }
    const double stop = authority.stop_distance_m / MaxOf(ground->length_m, 1e-12) * total;
    const auto told = [&](const char* action, std::string reason) {
      auto instruction = std::make_shared<Instruction>();
      instruction->action = action;
      instruction->reason = std::move(reason);
      instruction->blocked_by = authority.blocked_by;
      return instruction;
    };
    try {
      const models::TaxiState moved =
          motion->Advance({ground->distance_m, aircraft->speed_mps}, stop, authority.speed_limit_mps, step_s);
      ground->distance_m = moved.distance_m;
      aircraft->speed_mps = moved.speed_mps;
    } catch (const std::exception& problem) {
      if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
      // An authority that contradicts itself is not hidden by a jump: the aircraft stops for good.
      aircraft->failed = true;
      auto instruction = told("ground_wait", std::string("지상 이동권 불일치: ") + problem.what());
      instruction->updated_s = now_s;
      aircraft->instruction = std::move(instruction);
      problems->push_back(aircraft->aircraft_id + ": " + problem.what());
      Record(now_s, "ground_control_failed", aircraft->flight, {{"reason", problem.what()}});
      return;
    }
    const double fraction = foundation::numeric::Quotient(ground->distance_m, total);
    aircraft->elapsed = motion->TimeAtDistance(ground->distance_m);
    const PhasePose pose = phase->AtFraction(fraction, aircraft->elapsed);
    aircraft->Place(pose.place, pose.heading_deg, step_s);
    ObserveGroundDeparture(aircraft, now_s);
    const bool limited = stop < total - 1e-5;
    if (limited && aircraft->speed_mps < 0.1) ground->wait_s += step_s;
    const char* const action = limited ? "ground_wait" : "ground_taxi";
    const std::string reason = !authority.reason.empty() ? authority.reason : "허가된 지상 경로 이동";
    const std::shared_ptr<const Instruction> previous = aircraft->instruction;
    auto instruction = told(action, reason);
    instruction->stop_distance_m = RoundToDigits(stop, 2);
    instruction->distance_m = RoundToDigits(ground->distance_m, 2);
    instruction->wait_seconds = RoundToDigits(ground->wait_s, 1);
    instruction->route_id = ground->route_id;
    instruction->updated_s = now_s;
    aircraft->instruction = std::move(instruction);
    if (previous->action != action || previous->reason != reason) {
      Record(now_s, "ground_decision", aircraft->flight,
             {{"role", "verti_c"}, {"action", action}, {"reason", reason}, {"blocked_by", TextsOf(authority.blocked_by)},
              {"route_id", ground->route_id}});
    }
    if (ground->distance_m >= total - 1e-7 && aircraft->speed_mps < 0.001) ground->end_s += step_s;
    aircraft->elapsed += ground->end_s;
    done = ground->end_s >= MaxOf(0.1, phase->duration_s - motion->times_s.back());
  }
  aircraft->Remember(now_s);
  AskPsu(aircraft, now_s);
  if (!done) return;
  if (carrier && carrier->phase == CarrierPhase::kLoaded) {
    carrier->Unload(aircraft->heading.value_or(0.0));
    return;
  }
  if (phase->stage_name == "gate_out" && !DepartureMergeClear(aircraft, now_s)) return;
  ground_control->Release(aircraft->aircraft_id, ground->route_id);
  aircraft->ground = nullptr;
  aircraft->instruction = std::make_shared<Instruction>();
  if (aircraft->index + 1 >= static_cast<std::int64_t>(aircraft->route->phases.size())) {
    Arrive(aircraft, now_s);
    return;
  }
  aircraft->index += 1;
  aircraft->elapsed = 0.0;
  aircraft->phase = PhaseNow(*aircraft)->stage_name;
  if (pilots && aircraft->IsAirborne()) FlyNative(aircraft, now_s, 0.0, observations);
}

// It sets off with the first centimetre, and has cleared the stand only when nothing of it is left there.
void ScenarioEngine::ObserveGroundDeparture(const AircraftPtr& aircraft, double now_s) {
  if (aircraft->phase != "gate_out" || !aircraft->flight) return;
  const FlightPtr flight = aircraft->flight;
  const std::string port = flight->origin, stand = flight->departure_stand;
  const LayoutPtr layout = Layout(port);
  const auto& gates = layout->ground.gates;
  const auto gate = std::find_if(gates.begin(), gates.end(), [&](const models::DeckPlace& place) { return *place.id == stand; });
  if (gate == gates.end()) throw std::invalid_argument(port + ": Gate " + stand + "가 실제 레이아웃에 없습니다");
  const Geodetic centre = models::LocalToGlobal(*layout->boarding.frame, gate->center->east_m, gate->center->north_m);
  const double distance = GreatCircleDistance(centre, aircraft->Position());
  if (!aircraft->departed_s && distance > 0.01) {
    aircraft->departed_s = now_s;
    DetailRecord detail{{"delay_s", RoundToDigits(now_s - flight->off_block_s, 1)}};
    if (const auto ground = aircraft->ground; ground && ground->equipment && !ground->equipment->empty()) {
      detail.Set("carrier_wait_s", RoundToDigits(ground->carrier_wait_s.value(), 1));
      detail.Set("equipment", *ground->equipment);
    }
    detail.Set("direct", aircraft->route->direct);
    Record(now_s, "off_block", flight, std::move(detail));
  }
  if (distance >= gate->radius_m.value_or(kStandRadiusM) + GroundRadius(aircraft) &&
      psu->Stands().Occupant(port, stand) == aircraft->aircraft_id) {
    psu->LeaveStand(port, stand, aircraft->aircraft_id);
    Record(now_s, "stand_cleared", flight, {{"stand", stand}});
  }
}

}  // namespace aerodt::engine::simulation
