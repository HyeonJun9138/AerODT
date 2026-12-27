// A stand for an arrival: which one it can reach, who is in the way there, and when it changes to another one.
//
// The permit to land covers the pad. Whether the stand comes with it or only after the touchdown is a rule of the traffic
// manager; both ways end in RetargetArrivalGate, which gives the aircraft its new way in.
//
// On a stand stands an AIRCRAFT, reserved it is by a FLIGHT: StandTable::Free compares with a flight, so a stand somebody
// stands on is free for nobody, not even for the flight whose aircraft that is.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iterator>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/ground_motion.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::numeric::FixedText;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;
using foundation::records::IsOneOf;
using foundation::records::OrNull;
using foundation::records::ProblemKind;

// How the reason for a stand begins while it is still in doubt. EnsureArrivalGate writes another one as soon as the way is
// free, and knows by these words that it was one of them: the traffic manager writes reasons of its own into the same place.
constexpr std::string_view kWaitsForExit = "착륙 출구 확보 대기";
constexpr std::string_view kWaitsForStand = "사용 가능한 주기장 확보 대기";
constexpr std::string_view kBehindDeparture = "출발편 뒤 게이트 선예약";
constexpr std::string_view kWaitsOnPad = "선착륙 후 FATO 대기";

[[nodiscard]] bool IsInDoubt(const std::optional<std::string>& reason) {
  if (!reason) return false;
  const auto begins = [&](std::string_view words) { return reason->starts_with(words); };
  return begins(kWaitsForExit) || begins(kWaitsForStand) || begins(kBehindDeparture) || begins(kWaitsOnPad);
}

[[nodiscard]] bool IsSet(const std::optional<std::string>& text) { return text && !text->empty(); }

[[nodiscard]] PhasePtr PhaseOf(const Route& route, FlightStage stage) {
  const auto found = std::ranges::find(route.phases, stage, [](const PhasePtr& phase) { return phase->stage; });
  return found == route.phases.end() ? nullptr : *found;
}

[[nodiscard]] PhasePtr PhaseAt(const Route& route, std::int64_t index) {
  return route.phases.at(static_cast<std::size_t>(index));
}

// The same flight to another stand.
[[nodiscard]] FlightPtr ToStand(const models::FlightRow& flight, const std::string& stand) {
  auto copy = std::make_shared<models::FlightRow>(flight);
  copy->arrival_stand = stand;
  return copy;
}

[[nodiscard]] std::vector<Geodetic> AtHeight(std::span<const Geodetic> path, double altitude_m) {
  std::vector<Geodetic> points(path.begin(), path.end());
  for (Geodetic& point : points) point.altitude_m = altitude_m;
  return points;
}

[[nodiscard]] double DistanceBetween(const models::GroundPoint& a, const models::GroundPoint& b) {
  return foundation::numeric::Distance(std::array{a.north_m, a.east_m}, std::array{b.north_m, b.east_m});
}

// Whether a disc that follows the route from `start_m` on touches the spot.
[[nodiscard]] bool Touches(const models::RouteGeometry& route, const models::GroundPoint& spot, double radius_m,
                           double start_m = 0.0) {
  return start_m <= route.LengthM() && !route.OccupiedIntervals(spot, radius_m, {start_m, route.LengthM()}).empty();
}

// An aircraft that has landed and waits for its stand on the pad.
[[nodiscard]] std::shared_ptr<Instruction> GroundWait(const std::string& reason, double now_s) {
  auto wait = std::make_shared<Instruction>();
  wait->action = "ground_wait";
  wait->reason = reason;
  wait->updated_s = now_s;
  return wait;
}

}  // namespace

// ---- what a stand would mean -------------------------------------------------------------------

PhasePtr ScenarioEngine::ArrivalCandidate(const AircraftPtr& aircraft, const std::string& stand) {
  try {
    const RoutePtr route = RouteOf(ToStand(*aircraft->flight, stand));
    if (route->arrival->fato != aircraft->route->arrival->fato) return nullptr;
    return PhaseOf(*route, FlightStage::kGateIn);
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    return nullptr;
  }
}

// When a taxi that is seen moving, with permission, will have left a corridor that others share. Movement is never taken from
// a schedule, no permission is extended and nobody who is there is thought away. The way has to end outside of the corridor.
std::optional<double> ScenarioEngine::TaxiClearTime(const std::string& aircraft_id, const models::RouteGeometryPtr& geometry,
                                                    double radius_m, double now_s) {
  const AircraftPtr* const found = fleet->Find(aircraft_id);
  if (!found) return std::nullopt;
  const Aircraft& other = **found;
  const bool leaves = other.phase == "gate_out";
  if (other.failed || !(leaves || other.phase == "gate_in") || other.speed_mps <= .05 || !other.ground || !other.flight)
    return std::nullopt;
  if (leaves && !terminal->claims().Contains({other.flight->flight_id, TerminalOperation::kDeparture})) return std::nullopt;
  const GroundJob& ground = *other.ground;
  if (!ground.authority || ground.authority->route_id != ground.route_id || ground.authority->speed_limit_mps <= 0)
    return std::nullopt;
  const contracts::MovementAuthority& authority = *ground.authority;
  const PhasePtr phase = PhaseAt(*other.route, other.index);
  const auto& motion = phase->detail.ground_motion;
  if (!motion || ground.length_m == 0.0) return std::nullopt;
  const models::RouteGeometryPtr& own = ground.Geometry();
  const double total = motion->distances_m.back();
  const double start = ground.distance_m / MaxOf(total, 1e-12) * own->LengthM();
  models::RouteOverlapTable once;  // the same pair is asked about for a few seconds at most: nobody keeps the answer
  const std::vector<models::ArcInterval> occupied =
      once.OccupiedIntervals(own, geometry, radius_m, {start, own->LengthM()}, geometry->Whole());
  if (occupied.empty()) return std::nullopt;
  const double exit_m = std::ranges::max(occupied, {}, &models::ArcInterval::high_m).high_m + .25;
  if (exit_m >= own->LengthM() || exit_m > authority.stop_distance_m) return std::nullopt;
  const double end = exit_m / own->LengthM() * total;
  double seconds = motion->TimeAtDistance(end) - motion->TimeAtDistance(ground.distance_m);
  seconds *= MaxOf(1., phase->speed_mps / authority.speed_limit_mps);
  seconds += authority.speed_limit_mps / models::kTaxiAccelerationMps2 + policy->psu.prediction_buffer_s;
  return now_s + seconds;
}

bool ScenarioEngine::TaxiClearsBefore(const std::string& aircraft_id, const models::RouteGeometryPtr& geometry, double radius_m,
                                      double now_s, double deadline_s) {
  const std::optional<double> release_s = TaxiClearTime(aircraft_id, geometry, radius_m, now_s);
  return release_s && *release_s <= deadline_s;
}

// The approach without its last part, so that nobody locks the volume over the pad long before it is needed.
//
// A departure that has been let go may protect the end that nobody has touched yet. The arrival has to be outside of it by the
// distances of the terminal and by the way it needs to brake. Every step asks again before it moves: a late departure makes
// the arrival stop in front of the shared volume and is no new deadline.
RoutePtr ScenarioEngine::ArrivalEntryRoute(const AircraftPtr& aircraft, double remaining_s) {
  const RoutePtr route = ArrivalAuthorityRoute(aircraft->route);
  const PsuPolicy& rules = policy->psu;
  const double guard = rules.final_guard_s + rules.prediction_buffer_s;
  if (remaining_s <= guard || !rules.progressive_approach) return nullptr;

  struct Leg {
    double speed_mps;
    Geodetic from;
    Geodetic to;
    double seconds;
  };
  std::vector<Leg> legs;
  for (const PhasePtr& phase : route->phases) {
    if (phase->stage != FlightStage::kDescent && phase->stage != FlightStage::kLanding) continue;
    for (std::size_t i = 1; i < phase->points.size(); ++i) {
      const Geodetic &from = phase->points[i - 1], &to = phase->points[i];
      legs.push_back({phase->speed_mps, from, to, RouteLegEta(from, to, phase)});
    }
  }
  // The whole is a compensated sum, the way to each leg a plain one: a leg may straddle the cut by the last bit.
  const double cutoff = foundation::numeric::SumOf(legs, [](const Leg& leg) { return leg.seconds; }) - guard;
  if (cutoff <= 0) return nullptr;

  const auto part = [](std::string label, const Geodetic& from, const Geodetic& to, double seconds, double speed_mps) {
    return std::make_shared<const Phase>("descent", std::move(label), std::vector<Geodetic>{from, to}, seconds, speed_mps);
  };
  PhaseList prefix;
  PhaseList suffix;
  double elapsed = 0.;
  for (const Leg& leg : legs) {
    const double end = elapsed + leg.seconds;
    if (end <= cutoff) {
      prefix.push_back(part("initial approach", leg.from, leg.to, leg.seconds, leg.speed_mps));
    } else if (elapsed >= cutoff) {
      suffix.push_back(part("protected final", leg.from, leg.to, leg.seconds, leg.speed_mps));
    } else {
      const double share = (cutoff - elapsed) / MaxOf(leg.seconds, 1e-12);
      const auto between = [&](double a, double b) { return a + (b - a) * share; };
      const Geodetic split{between(leg.from.latitude_deg, leg.to.latitude_deg),
                           between(leg.from.longitude_deg, leg.to.longitude_deg),
                           between(leg.from.altitude_m, leg.to.altitude_m)};
      prefix.push_back(part("initial approach", leg.from, split, cutoff - elapsed, leg.speed_mps));
      suffix.push_back(part("protected final", split, leg.to, end - cutoff, leg.speed_mps));
    }
    elapsed = end;
  }

  const Geodetic current = aircraft->Position();
  const double brake = MaxOf(.1, policy->pilot.approach_brake_mps2);
  const double stopping = foundation::numeric::Power(aircraft->speed_mps, 2) / (2 * brake) + aircraft->speed_mps * 2;
  std::vector<models::TerminalSegment> tail;
  for (const PhasePtr& phase : suffix) models::AddTerminalSegments(tail, phase->stage, phase->points, TerminalOperation::kArrival);
  if (!models::IsClearOf(tail, current, terminal->rules.horizontal_m + stopping,
                         terminal->rules.vertical_m + std::abs(aircraft->climb_mps) * 2))
    return nullptr;
  // The place where it is seen belongs to it: a departure that is let go now has to respect the aircraft just before the
  // planned descent begins as well.
  const bool before_descent = aircraft->index < static_cast<std::int64_t>(route->descent_index.value_or(0));
  RouteKey seen_at;
  if (before_descent) {
    const Geodetic& entry = prefix.at(0)->points.front();
    prefix.insert(prefix.begin(), part("approach entry", current, entry, 0, aircraft->speed_mps));
    seen_at = RouteKey::Of({current.latitude_deg, current.longitude_deg, current.altitude_m});
  }
  return std::make_shared<const Route>(RouteKey::Of({route->key, "entry", guard, seen_at}), std::move(prefix), route->arrival,
                                       route->departure, route->flight_model);
}

// ---- a stand somebody is about to leave --------------------------------------------------------

// A pad of its own that is really empty can hold one aircraft that has landed. It must not stand in the way of the departure
// it waits for, neither on the ground nor at the take-off. The usual checks of pad and terminal come before the descent, and
// the ground control alone moves the aircraft once it is down.
bool ScenarioEngine::ArrivalStagingClear(const AircraftPtr& aircraft, const AircraftPtr& departure,
                                         const ObservationsPtr& observations) {
  if (!departure->route || !departure->flight) return false;
  const Permit c = aircraft->clearance;
  const std::string port = aircraft->flight->destination;
  const std::string flight_id = aircraft->flight->flight_id;
  const std::optional<std::string>& its_pad = departure->route->departure->fato;
  if (SameFato(port, c->fato, IsSet(its_pad) ? *its_pad : departure->flight->departure_fato)) return false;
  if (psu->ResourceMonitor()) {
    if (!psu->FatoUsable({port, c->fato}, flight_id, time_s)) return false;
  } else {
    const std::optional<std::string> owner = ActivePadOwner({port, c->fato});
    if (owner && *owner != flight_id) return false;
  }
  const PhasePtr landing = aircraft->route->phases.at(aircraft->route->landing_index.value());
  const models::GroundPoint point = GroundXy(port, landing->points.back());
  const double own_radius_m = GroundRadius(aircraft);
  for (const contracts::GroundObservation& seen : *observations) {
    if (seen.aircraft_id != aircraft->aircraft_id && seen.vertiport_id == port &&
        DistanceBetween(seen.point_m, point) <= own_radius_m + seen.radius_m)
      return false;
  }
  const PhasePtr taxi = PhaseOf(*departure->route, FlightStage::kGateOut);
  if (!taxi) return false;
  if (Touches(*PhaseGroundGeometry(port, taxi), point, own_radius_m + GroundRadius(departure))) return false;
  return !terminal->Overlap(*aircraft->route, TerminalOperation::kArrival, *departure->route, TerminalOperation::kDeparture);
}

// Reserves a stand behind the aircraft that is seen leaving it. What is reserved for later belongs to one flight alone and is
// kept apart from who stands there now. A short wait on the pad is allowed only on a free pad that is in nobody's way. When
// the departure stops, the next decision takes the arrival back.
bool ScenarioEngine::ForecastArrivalGate(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations,
                                         std::optional<double> clear_by_s, bool native_final) {
  const PsuPolicy& rules = policy->psu;
  const Permit c = aircraft->clearance;
  const FlightPtr flight = aircraft->flight;
  if (!rules.predictive_ground || !rules.predictive_arrivals || !aircraft->IsAirborne() || aircraft->failed || !ground_control)
    return false;
  const ObservationsPtr seen = observations ? observations : GroundObservations();
  const double remaining =
      pilots ? Remaining(aircraft) : aircraft->route->RemainingToTouchdown(aircraft->index, aircraft->elapsed);
  const bool final = !clear_by_s;
  const double deadline =
      MinOf(final ? now_s + remaining + rules.landing_staging_wait_s : *clear_by_s, now_s + rules.ground_lookahead_s);
  const std::string& port = flight->destination;
  std::vector<std::string> stands = StandsOf(port);
  std::ranges::stable_sort(stands, {}, [&](const std::string& stand) {
    return std::tuple(c->stand != stand, stand != flight->arrival_stand, std::string_view(stand));
  });
  for (const std::string& stand : stands) {
    if (!psu->CurrentTuning().reassign_stand && stand != flight->arrival_stand) continue;
    if (native_final && c->stand != stand) continue;
    const std::optional<std::string> owner = psu->Stands().Occupant(port, stand);
    const AircraftPtr* const found = owner ? fleet->Find(*owner) : nullptr;
    if (!found) continue;
    const AircraftPtr departure = *found;
    if (!departure->flight || departure->phase != "gate_out" || departure->flight->origin != port ||
        departure->flight->departure_stand != stand)
      continue;
    const std::optional<std::string> reserved = psu->Stands().Reservation(port, stand);
    if (reserved && *reserved != flight->flight_id) continue;
    const PhasePtr candidate = ArrivalCandidate(aircraft, stand);
    if (!candidate) continue;
    const models::RouteGeometryPtr geometry = PhaseGroundGeometry(port, candidate);
    const double its_radius_m = GroundRadius(departure);
    const double radius = GroundRadius(aircraft) + its_radius_m;
    // It is off the stand when it has left the circle that is drawn around it.
    constexpr double kUnmarkedStandM = 7.2;
    const models::BoardingDeck::Stand* const marked = Layout(port)->boarding.StandOf(stand);
    const double stand_radius_m = marked && marked->radius_m != 0.0 ? marked->radius_m : kUnmarkedStandM;
    const models::RouteGeometryPtr spot = models::MakeRoute(std::array{GroundXy(port, StandPlaceOf(port, stand).position)});
    const std::optional<double> gate_s = TaxiClearTime(*owner, spot, MaxOf(radius, stand_radius_m + its_radius_m), now_s);
    const std::optional<double> exit_s = TaxiClearTime(*owner, geometry, radius, now_s);
    if (!gate_s || !exit_s) continue;
    const double release = MaxOf(*gate_s, *exit_s);
    if (release > deadline) continue;
    if (!GatePathBlockers(aircraft, candidate, seen, now_s, deadline).empty()) continue;
    if (final && (rules.landing_staging_wait_s <= 0 || !ArrivalStagingClear(aircraft, departure, seen))) continue;
    if (c->stand != stand || aircraft->route->arrival->gate != stand) {
      if (!RetargetArrivalGate(aircraft, stand, {.expected_departure = owner})) continue;
    } else {
      psu->Stands().ReserveFuture(port, stand, flight->flight_id, owner);
    }
    c->gate_release_aircraft_id = owner;
    c->gate_available_s = release;
    c->landing_staging = final;
    const std::string reason = std::string(final ? kWaitsOnPad : kBehindDeparture) + ", " + *owner + " → " + stand;
    c->gate_reason = reason;
    RecordDecision(now_s, flight, "arrival_resources", final ? "staging" : "forecast", reason,
                   {{"vertiport", port},
                    {"fato", c->fato},
                    {"stand", stand},
                    {"gate_release_aircraft_id", *owner},
                    {"gate_available_s", RoundToDigits(release, 1)},
                    {"landing_staging", final}});
    return true;
  }
  return false;
}

// Who is on the rest of the way to the stand, unless he will have left it in time.
std::vector<std::string> ScenarioEngine::GatePathBlockers(const AircraftPtr& aircraft, const PhasePtr& phase,
                                                          const ObservationsPtr& observations, std::optional<double> now_s,
                                                          std::optional<double> clear_by_s,
                                                          const models::RouteGeometryPtr& geometry) {
  const std::string port = aircraft->flight->destination;
  const models::RouteGeometryPtr path = geometry ? geometry : PhaseGroundGeometry(port, phase);
  double start_m = 0.0;
  if (aircraft->phase == "gate_in" && aircraft->ground && phase == PhaseAt(*aircraft->route, aircraft->index)) {
    const auto& motion = phase->detail.ground_motion;
    const double total = motion ? motion->distances_m.back() : 1.0;
    start_m = aircraft->ground->distance_m / MaxOf(total, 1e-12) * path->LengthM();
  }
  const ObservationsPtr everybody = observations ? observations : GroundObservations();
  const double own_radius_m = GroundRadius(aircraft);
  std::vector<std::string> blockers;
  for (const contracts::GroundObservation& seen : *everybody) {
    if (seen.aircraft_id == aircraft->aircraft_id || seen.vertiport_id != port) continue;
    const double radius_m = own_radius_m + seen.radius_m;
    if (!Touches(*path, seen.point_m, radius_m, start_m)) continue;
    if (clear_by_s && now_s && TaxiClearsBefore(seen.aircraft_id, path, radius_m, *now_s, *clear_by_s)) continue;
    blockers.push_back(seen.aircraft_id);
  }
  std::ranges::sort(blockers);
  return blockers;
}

// ---- a stand after the touchdown ---------------------------------------------------------------

namespace {

struct LandedAircraft {
  double touchdown_s;
  std::int64_t sequence;
  std::string flight_id;
  AircraftPtr aircraft;
};

// One stand with one way to it, and what decides between them: nobody in the way, a short taxi, the planned stand.
struct RankedOffer {
  contracts::ArrivalGateOffer offer;
  double distance_m;
  bool other_stand;
  int rank;

  [[nodiscard]] auto Order() const {
    return std::tuple(offer.exit_access, offer.expected_taxi_s, distance_m, other_stand, rank, std::string_view(offer.stand));
  }
};

}  // namespace

// Stands in the order of the touchdowns, and then a way to each.
//
// The permit to land covers the pad and nothing else. Who has landed first gets the first usable stand. The vertiport offers
// up to two ways to each of them, the traffic manager takes the stand and the way together, and the ground control says later
// how far the aircraft may really roll on it.
void ScenarioEngine::AssignLandedGates(double now_s, const ObservationsPtr& observations) {
  if (!policy->psu.assign_gate_after_touchdown) return;
  const ObservationsPtr seen = observations ? observations : GroundObservations();
  std::vector<LandedAircraft> waiting;
  for (const auto& [id, aircraft] : *fleet) {
    const Permit& c = aircraft->clearance;
    if (!aircraft->flight || !c || !c->deferred_stand.value_or(false) || c->stand || !c->used_s || c->released_s ||
        aircraft->failed)
      continue;
    waiting.push_back({*c->used_s, c->sequence, c->flight_id, aircraft});
  }
  std::ranges::stable_sort(waiting, {}, [](const LandedAircraft& one) {
    return std::tuple(one.touchdown_s, one.sequence, std::string_view(one.flight_id));
  });

  for (const LandedAircraft& landed : waiting) {
    const AircraftPtr& aircraft = landed.aircraft;
    const Permit c = aircraft->clearance;
    const FlightPtr flight = aircraft->flight;
    const std::string planned = IsSet(c->planned_stand) ? *c->planned_stand : flight->arrival_stand;
    const bool needs_charge = aircraft->energy->soc_pct <= aircraft->energy->profile->low_pct;
    const bool wants_charge = aircraft->energy->soc_pct < aircraft->energy->profile->charge_target_pct;
    const PhasePtr way_in = PhaseOf(*aircraft->route, FlightStage::kGateIn);
    if (!way_in) throw std::out_of_range("the route of " + aircraft->aircraft_id + " has no way to a stand");
    std::vector<std::string> stands = StandsOf(c->vertiport);
    if (psu->CurrentTuning().reassign_stand) {
      std::ranges::stable_sort(stands, {}, [&](const std::string& s) { return std::pair(s != planned, std::string_view(s)); });
    } else {
      std::erase_if(stands, [&](const std::string& stand) { return stand != planned; });
    }

    std::vector<RankedOffer> ranked;
    Json::List report;
    for (const std::string& stand : stands) {
      if (!psu->Stands().Free(c->vertiport, stand, c->flight_id)) {
        report.push_back(Json::Object({{"stand", stand}, {"reason", "점유 또는 예약 중"}, {"routes", Json::List()}}));
        continue;
      }
      TaxiRoutes proposals = ArrivalGroundProposals(aircraft, stand, seen);
      if (proposals.empty()) {
        // A ground control that offers no ways leaves the one that is drawn.
        if (const PhasePtr candidate = ArrivalCandidate(aircraft, stand)) {
          std::vector<std::string> blocked = GatePathBlockers(aircraft, candidate, seen);
          auto drawn = std::make_shared<models::TaxiRoute>();
          drawn->rank = 1;
          drawn->points = AtHeight(candidate->points, 0.0);
          drawn->distance_m = candidate->distance_m;
          drawn->clear_distance_m = blocked.empty() ? candidate->distance_m : 0.0;
          drawn->blocked_by = std::move(blocked);
          proposals.push_back(std::move(drawn));
        }
      }
      const auto charger = scenario_energy::UsableCharger(*this, c->vertiport, stand, *aircraft, now_s);
      const std::optional<std::string> charger_id = charger ? std::optional(charger->id) : std::nullopt;
      Json::List rows;
      for (const std::shared_ptr<const models::TaxiRoute>& proposal : proposals) {
        if (proposal->points.size() < 2) continue;
        const std::vector<std::string> blocked = proposal->blocked_by.value_or(std::vector<std::string>());
        const double clear_distance = proposal->clear_distance_m.value_or(0.0);
        std::vector<Geodetic> from_here = proposal->points;
        from_here.front() = {aircraft->latitude, aircraft->longitude, 0.0};
        models::PreparedTaxi taxi = models::Prepare(from_here, way_in->speed_mps, models::kTaxiStartStopHoldS);
        const double taxi_s =
            taxi.profile ? taxi.profile->AlignStart(aircraft->heading.value_or(0.), taxi.duration_s) : taxi.duration_s;
        rows.push_back(Json::Object({{"route_id", OrNull(proposal->route_id)},
                                     {"rank", OrNull(proposal->rank)},
                                     {"distance_m", RoundToDigits(proposal->distance_m, 2)},
                                     {"clear_distance_m", RoundToDigits(clear_distance, 2)},
                                     {"expected_taxi_s", RoundToDigits(taxi_s, 1)},
                                     {"blocked_by", TextsOf(blocked)}}));
        const bool clear = blocked.empty() && clear_distance >= proposal->distance_m - 1e-7;
        const int rank = proposal->rank.value_or(1);
        ranked.push_back({{stand, proposal, {!clear, clear ? 0. : -clear_distance}, taxi_s, charger_id},
                          proposal->distance_m, stand != planned, rank == 0 ? 1 : rank});
      }
      const bool connected = !rows.empty();
      report.push_back(Json::Object({{"stand", stand},
                                     {"reason", connected ? "경로 후보 있음" : "연결 경로 없음"},
                                     {"charger_id", OrNull(charger_id)},
                                     {"routes", std::move(rows)}}));
    }
    const auto wait = [&](const std::string& reason) {
      c->gate_reason = reason;
      aircraft->instruction = GroundWait(reason, now_s);
      RecordDecision(now_s, flight, "arrival_gate_after_touchdown", "hold", reason,
                     {{"touchdown_s", OrNull(c->used_s)}, {"candidates", report}});
    };
    if (ranked.empty()) {
      wait("접지 순서 GATE 대기, 사용 가능한 GATE 또는 연결 경로 없음");
      continue;
    }

    std::ranges::stable_sort(ranked, {}, &RankedOffer::Order);
    std::vector<contracts::ArrivalGateOffer> offers;
    offers.reserve(ranked.size());
    for (RankedOffer& one : ranked) offers.push_back(std::move(one.offer));
    const bool asks_operator = vertiport_operators && vertiport_operators->Abilities().recommend_arrival_gate;
    int reserve_arrivals = 0;
    if (asks_operator && !needs_charge) {
      for (const auto& [id, other] : *fleet) {
        const Permit& pending = other->clearance;
        if (other == aircraft || !pending || other->failed || pending->vertiport != c->vertiport || IsSet(pending->stand) ||
            pending->released_s || pending->state == PermitState::kRefused || !other->flight ||
            !(other->IsAirborne() || pending->used_s))
          continue;
        const std::optional<double> expected =
            pending->arrival_forecast ? pending->arrival_forecast->touchdown_soc_pct : std::nullopt;
        const double reserve = other->energy->profile->low_pct;
        if (other->energy->soc_pct <= reserve || (expected && *expected <= reserve)) ++reserve_arrivals;
      }
    }
    contracts::ArrivalGateChoice choice;
    if (asks_operator) {
      choice = vertiport_operators->RecommendArrivalGate(c->vertiport, offers, needs_charge, wants_charge, reserve_arrivals);
    }
    const contracts::ArrivalGateOffer& chosen = offers.at(choice.offer);
    const models::TaxiRoute& way = *chosen.proposal;
    const int rank = way.rank.value_or(1);
    std::string reason = "접지 순서 GATE 배정 " + chosen.stand + ", 지상경로 " + std::to_string(rank == 0 ? 1 : rank) +
                         "안, 예상 지상 주행 " + FixedText(chosen.expected_taxi_s, 0) + "초";
    if (!choice.service_reason.empty()) reason += ", " + choice.service_reason;
    bool accepted = false;
    try {
      accepted = RetargetArrivalGate(aircraft, chosen.stand,
                                     {.ground_route = chosen.proposal, .post_touchdown = true, .reason = reason});
    } catch (const std::exception& problem) {
      if (!IsOneOf(problem, {ProblemKind::kValue, ProblemKind::kRuntime})) throw;
      wait(std::string("접지 후 GATE 배정 재검토, ") + problem.what());
      continue;
    }
    if (!accepted) continue;
    if (aircraft->instruction->WaitsOnGround()) aircraft->instruction = std::make_shared<Instruction>();
    Record(now_s, "arrival_gate_assigned", flight,
           {{"role", "psu"},
            {"direction", "psu_to_pilot"},
            {"stand", chosen.stand},
            {"touchdown_s", OrNull(c->used_s)},
            {"route_id", OrNull(way.route_id)},
            {"route_rank", OrNull(way.rank)},
            {"blocked_by", TextsOf(way.blocked_by.value_or(std::vector<std::string>()))},
            {"expected_taxi_s", RoundToDigits(chosen.expected_taxi_s, 1)},
            {"charger_id", OrNull(chosen.charger_id)},
            {"needs_charge", needs_charge},
            {"reserve_arrivals", reserve_arrivals},
            {"reason", reason}});
    RecordDiagnostic(now_s, "vertiport_ground_control", "arrival_route_proposals",
                     {{"flight_id", c->flight_id},
                      {"aircraft_id", aircraft->aircraft_id},
                      {"vertiport", c->vertiport},
                      {"touchdown_s", OrNull(c->used_s)},
                      {"selected_stand", chosen.stand},
                      {"selected_route_id", OrNull(way.route_id)},
                      {"candidates", std::move(report)}});
    RecordDecision(now_s, flight, "arrival_gate_after_touchdown", "assigned", reason,
                   {{"touchdown_s", OrNull(c->used_s)},
                    {"stand", chosen.stand},
                    {"route_id", OrNull(way.route_id)},
                    {"route_rank", OrNull(way.rank)}});
  }
}

// ---- before the final approach -----------------------------------------------------------------

// Whether there is a stand this arrival can reach and leave the pad to. A valid one that it has already wins. An aircraft that
// rolls keeps its way until it stands, and one in the last part of its landing is not turned any more.
bool ScenarioEngine::EnsureArrivalGate(const AircraftPtr& aircraft, double now_s, const ObservationsPtr& observations,
                                       std::optional<double> clear_by_s, const ClearBy& clear_by) {
  const Permit c = aircraft->clearance;
  const FlightPtr flight = aircraft->flight;
  if (!c || !flight || c->state == PermitState::kRefused) return false;
  if (c->deferred_stand.value_or(false)) {
    // Before the touchdown, the pad, the approach and the distances are the decision to land. The stand comes after it.
    if (!c->used_s) return true;
    if (!c->stand) {
      AssignLandedGates(now_s, observations);
      return c->stand.has_value();
    }
  }
  if (clear_by) clear_by_s = clear_by();
  const std::string& port = flight->destination;
  const std::optional<std::string> current = c->stand;
  const bool has_stand = IsSet(current);
  c->gate_release_aircraft_id = std::nullopt;
  c->gate_available_s = std::nullopt;
  c->landing_staging = std::nullopt;
  PhasePtr phase = PhaseOf(*aircraft->route, FlightStage::kGateIn);
  if (has_stand && current != aircraft->route->arrival->gate) phase = ArrivalCandidate(aircraft, *current);
  const bool free = has_stand && psu->Stands().Free(port, *current, flight->flight_id);
  const std::vector<std::string> blocked =
      phase ? GatePathBlockers(aircraft, phase, observations, now_s, clear_by_s) : std::vector<std::string>();
  if (free && phase && blocked.empty()) {
    if (aircraft->route->arrival->gate != current) return RetargetArrivalGate(aircraft, *current);
    // The permit alone reserves nothing: the stand is reserved again before a way out is promised.
    psu->Stands().Reserve(port, *current, flight->flight_id);
    if (IsInDoubt(c->gate_reason)) {
      c->gate_reason = *current == flight->arrival_stand ? "계획 주기장 유지" : "배정 주기장 " + *current + " 유지";
    }
    return true;
  }

  const auto& guidance = aircraft->telemetry->guidance;
  const bool native_final = guidance && guidance->landing_yaw_mutable == false;  // nothing said: it may still turn
  const bool rolls_in = aircraft->phase == "gate_in";
  if (!native_final && (!free || !blocked.empty()) && (!rolls_in || aircraft->speed_mps < .01)) {
    std::vector<std::tuple<bool, bool, double, std::string>> candidates;
    for (const std::string& stand : StandsOf(port)) {
      if (!psu->CurrentTuning().reassign_stand && stand != flight->arrival_stand) continue;
      if (!psu->Stands().Free(port, stand, flight->flight_id)) continue;
      PhasePtr candidate = ArrivalCandidate(aircraft, stand);
      if (!candidate) continue;
      if (rolls_in) {
        try {
          const models::TaxiRoute taxi = Layout(port)->taxiways.From({aircraft->latitude, aircraft->longitude, 0.0}, stand);
          candidate = std::make_shared<const Phase>("gate_in", "재배정", AtHeight(taxi.points, aircraft->altitude), 0, 0);
        } catch (const std::exception& problem) {
          if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
          continue;
        }
      }
      if (!GatePathBlockers(aircraft, candidate, observations, now_s, clear_by_s).empty()) continue;
      candidates.emplace_back(current != stand, stand != flight->arrival_stand, candidate->distance_m, stand);
    }
    std::ranges::sort(candidates);
    for (const auto& candidate : candidates) {
      try {
        if (RetargetArrivalGate(aircraft, std::get<std::string>(candidate))) return true;
      } catch (const std::exception& problem) {
        if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
      }
    }
  }
  if (ForecastArrivalGate(aircraft, now_s, observations, clear_by_s, native_final)) return true;
  std::string reason(blocked.empty() ? kWaitsForStand : kWaitsForExit);
  for (std::size_t i = 0; i < blocked.size(); ++i) reason += (i == 0 ? ": " : ", ") + blocked[i];
  c->gate_reason = std::move(reason);
  return false;
}

// Another stand: only the way in and the walk off the aircraft change. Everything that can fail comes first, the traffic
// manager's reservation and the route of the aircraft change together at the end.
bool ScenarioEngine::RetargetArrivalGate(const AircraftPtr& aircraft, const std::string& stand, const GateChange& change) {
  const bool rolls_in = aircraft->phase == "gate_in";
  if (rolls_in && aircraft->speed_mps > .01) return false;
  // A person has read the number of the stand and is walking the aircraft to it. An automatic arrival plans its taxi again
  // within the step and loses nothing; a pilot has to be told, and another number after the landing is how a taxi ends at the
  // wrong stand. Once down, the stand he was given stays, also while he stops to read the panel. Before he leaves and in the
  // air it may still change: there the service is meant to settle it.
  if (aircraft->external && aircraft->external->Departed() && !aircraft->IsAirborne() && !change.post_touchdown) return false;

  const FlightPtr flight = aircraft->flight;
  const std::string& port = flight->destination;
  const RoutePtr previous = aircraft->route;
  const RoutePtr replacement = RouteOf(ToStand(*flight, stand));
  if (replacement->arrival->fato != previous->arrival->fato)
    throw std::invalid_argument("배정 변경이 다른 FATO 접근을 요구합니다");
  PhasePtr ground = PhaseOf(*replacement, FlightStage::kGateIn);
  if (!ground) throw std::out_of_range("the route to " + stand + " has no way to the stand");
  const auto drive = [&](const std::vector<Geodetic>& points, double altitude_m, PhaseDetail detail) {
    models::PreparedTaxi taxi = models::Prepare(points, ground->speed_mps, 8);
    detail.ground_motion =
        taxi.profile ? std::make_shared<const models::GroundMotionProfile>(*std::move(taxi.profile)) : nullptr;
    return std::make_shared<const Phase>("gate_in", ground->label, AtHeight(taxi.path, altitude_m), taxi.duration_s,
                                         ground->speed_mps, std::move(detail));
  };
  if (change.ground_route) {
    const models::TaxiRoute& given = *change.ground_route;
    if (given.points.size() < 2) throw std::invalid_argument("도착 지상경로가 FATO와 GATE를 연결하지 않습니다");
    PhaseDetail detail = ground->detail;
    detail.taxi_waypoints = AtHeight(given.points, 0.0);
    detail.taxi_nodes = given.nodes;
    detail.vertiport_route_id = given.route_id;
    detail.vertiport_route_rank = given.rank;
    ground = drive(given.points, ground->points.at(0).altitude_m, std::move(detail));
  } else if (rolls_in) {
    models::TaxiRoute taxi = Layout(port)->taxiways.From({aircraft->latitude, aircraft->longitude, 0.0}, stand);
    PhaseDetail detail = ground->detail;
    detail.taxi_nodes = std::move(taxi.nodes);
    ground = drive(taxi.points, aircraft->altitude, std::move(detail));
  }

  PhaseList phases = previous->phases;
  std::ranges::replace_if(phases, [](const PhasePtr& phase) { return phase->stage == FlightStage::kGateIn; }, ground);
  auto rebuilt = std::make_shared<Route>(previous->key, std::move(phases), replacement->arrival, previous->departure,
                                         previous->flight_model);  // the old key: it names what was asked for
  rebuilt->direct = previous->direct;
  rebuilt->boarding = previous->boarding;
  rebuilt->alighting = replacement->alighting;
  std::string reason = IsSet(change.reason)
                           ? *change.reason
                           : "도착 경로 재배정 " +
                                 (IsSet(previous->arrival->gate) ? *previous->arrival->gate : flight->arrival_stand) + " → " +
                                 stand;
  if (aircraft->clearance && !psu->Stands().Free(port, stand, flight->flight_id)) {
    const auto follows = [&] {
      if (!change.expected_departure || psu->Stands().Occupant(port, stand) != change.expected_departure) return false;
      const std::optional<std::string> reserved = psu->Stands().Reservation(port, stand);
      return !reserved || *reserved == flight->flight_id;
    };
    if (!follows()) throw std::invalid_argument("도착 주기장이 이미 점유 또는 예약되어 있습니다");
  }
  if (!change.post_touchdown && aircraft->pilot_active && pilots && pilots->Abilities().landing_yaw) {
    const std::optional<double> heading = ground->AtFraction(0).heading_deg;
    if (heading && !pilots->SetLandingYaw(aircraft->aircraft_id, *heading)) reason += ", 접지 후 지상 정렬";
  }
  if (aircraft->clearance) psu->AssignArrivalStand(flight->flight_id, stand, reason, change.expected_departure);
  // A stand may change early, while the aircraft still taxies out: only the way in was replaced, and what it has done of its
  // departure stays.
  const PartPtr<GroundJob> before = rolls_in ? aircraft->ground : nullptr;
  if (rolls_in) {
    if (ground_control && aircraft->ground) ground_control->Release(aircraft->aircraft_id, aircraft->ground->route_id);
    aircraft->ground = nullptr;
  }
  aircraft->gate_revision += 1;
  if (aircraft->clearance) aircraft->clearance->gate_reason = reason;
  aircraft->route = std::move(rebuilt);
  if (rolls_in) aircraft->elapsed = 0.0;
  if (before) GoOnWithCarrier(aircraft, *before);
  Record(time_s, "gate_reassigned", flight,
         {{"stand", stand},
          {"planned_stand", flight->arrival_stand},
          {"reason", reason},
          {"gate_revision", aircraft->gate_revision}});
  return true;
}

}  // namespace aerodt::engine::simulation
