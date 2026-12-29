#include "aerodt/engine/simulation/arrival_allocation.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/ground_routes.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::NumbersOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::records::IsOneOf;
using foundation::records::OrNull;
using foundation::records::ProblemKind;

[[nodiscard]] RouteKey KeyOf(const Geodetic& place) {
  return RouteKey::Of({place.latitude_deg, place.longitude_deg, place.altitude_m});
}

// Leads the way that the plan names to another pad: straight from its last place before the old one, or `any_way` over at most
// two more places. False when it cannot.
[[nodiscard]] bool JoinPad(ScenarioEngine& engine, models::FlightRow& flight, bool any_way) {
  std::vector<std::string> path = *flight.route_path;
  const auto* const supplied = engine.supplied_routes->Find(RouteKey::Of({path.begin(), path.end()}));
  if (!supplied || !*supplied) return false;  // unknown, or known not to resolve
  const auto& places = (*supplied)->waypoints;
  const std::string start = "fato:" + flight.origin + ":" + flight.departure_fato;  // the plan may call it by its name
  const std::string pad = "fato:" + flight.destination + ":" + flight.arrival_fato;
  const std::string& last = places.at(places.size() - 2).id;
  if (engine.network->LinkBetween(last, pad)) {
    path.back() = pad;
  } else {
    const std::optional<models::ResolvedAirPath> on = any_way ? engine.network->AirPath(last, pad) : std::nullopt;
    if (!on || on->waypoints.size() > 4) return false;
    path.pop_back();
    for (auto place = on->waypoints.begin() + 1; place != on->waypoints.end(); ++place) {
      if (place->id != pad && place->id.starts_with("fato:")) return false;
      // Somewhere on the way already: the ways to the two pads part there, not at the last place.
      path.erase(std::ranges::find(path, place->id), path.end());
      path.push_back(place->id);
    }
  }
  try {
    engine.supplied_routes->Set(RouteKey::Of({path.begin(), path.end()}),
                                std::make_shared<const models::ResolvedAirPath>(
                                    models::ResolveRoute(*engine.network, path, start, pad, engine.provisional_names)));
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    return false;
  }
  flight.route_path = std::make_shared<const std::vector<std::string>>(std::move(path));
  return true;
}

// The descent of an aircraft that comes out of its bay. It has the shape of the route it flies, through the entry or straight
// from the bay, so no way back is counted that it would never fly.
[[nodiscard]] PhasePtr DescentFromBay(const Phase& planned, const Phase& flown, const Geodetic& anchor, const PilotPolicy& rules) {
  const Geodetic& bay = flown.points.front();
  const bool direct = flown.detail.psu_direct.value_or(false) && planned.points.size() > 1;
  std::vector<Geodetic> points{bay};
  points.insert(points.end(), planned.points.begin() + (direct ? 1 : 0), planned.points.end());
  const Geodetic& approach = points.at(1);
  double extra_s = foundation::geodesy::GreatCircleDistance(bay, approach) / MaxOf(1.0, rules.approach_horizontal_speed_mps);
  extra_s += std::abs(bay.altitude_m - approach.altitude_m) / MaxOf(0.1, rules.descent_rate_mps);
  PhaseDetail detail = planned.detail;
  detail.psu_rejoin = anchor;
  detail.psu_direct = direct;
  detail.psu_inbound = flown.detail.psu_inbound.value_or(anchor);
  return std::make_shared<const Phase>(planned.stage_name, planned.label, std::move(points), planned.duration_s + extra_s,
                                       planned.speed_mps, std::move(detail));
}

// Whether it was on its way behind its bay already, had to stop and stands in the bay again.
[[nodiscard]] bool StandsInBay(const Aircraft& aircraft) {
  return aircraft.hold && aircraft.clearance && aircraft.clearance->holding_assignment &&
         aircraft.clearance->holding_assignment->state == BayState::kHolding;
}

// Whether the way can still be changed: the leg of the descent that is flown now ends in the bay at the latest. Behind the bay
// the aircraft flies to the pad it has already, also while it brakes for a hold there. Back in its bay it has the choice again.
[[nodiscard]] bool CanBranch(const Aircraft& aircraft, const Phase& descent) {
  const std::optional<std::int64_t> bay_leg = descent.detail.psu_bay_leg;
  const auto descent_index = static_cast<std::int64_t>(aircraft.route->descent_index.value());
  if (!bay_leg || aircraft.index < descent_index) return true;
  const bool leads_on = *bay_leg < static_cast<std::int64_t>(descent.points.size()) - 1;
  const contracts::Telemetry& told = *aircraft.telemetry;
  if (!told.segment_index && told.IsEmpty() && aircraft.phase == "hold") {
    // Some pilots report an aircraft that has settled in its bay without saying which leg it is on.
    return 0 <= *bay_leg && leads_on &&
           NumbersOf(aircraft.Position()) == NumbersOf(descent.points[static_cast<std::size_t>(*bay_leg) + 1]);
  }
  return aircraft.index == descent_index && told.segment_index && 0 <= *told.segment_index && leads_on &&
         *told.segment_index <= *bay_leg + (StandsInBay(aircraft) ? 1 : 0);
}

// The part of the descent that stays when the pad changes: up to the bay, for an arrival that gets its stand after the touchdown.
// Empty when there is no bay to keep, nothing when it is too late for another pad.
[[nodiscard]] std::optional<std::vector<Geodetic>> KeptOf(const Aircraft& aircraft, const Phase& descent) {
  if (!descent.detail.psu_bay_leg || !aircraft.clearance->deferred_stand.value_or(false)) return std::vector<Geodetic>();
  if (!CanBranch(aircraft, descent)) return std::nullopt;
  const std::int64_t count = std::clamp<std::int64_t>(*descent.detail.psu_bay_leg + 2, 0, std::ssize(descent.points));
  return std::vector<Geodetic>(descent.points.begin(), descent.points.begin() + count);
}

// The places the plan names on the way, without the pad at its end.
[[nodiscard]] std::optional<std::vector<std::string>> PlacesBeforePad(const Phase& descent) {
  const auto& named = descent.detail.supplied_waypoints;
  if (!named || named->empty()) return std::nullopt;
  return std::vector<std::string>(named->begin(), named->end() - 1);
}

// The descent to another pad that goes on from the bay. Where the way out of the bay met the old approach says nothing about
// the new one: only the leg that has not been flown joins it. The plan of the new pad comes the same way to the bay, or
// `any_way`. Where roofs stand between the bay and the new pad it goes back over the last stretch of the new lane. Null when it
// does not get there.
[[nodiscard]] PhasePtr DescentBehindBay(ScenarioEngine& engine, const RoutePtr& planned_route, const Phase& flown,
                                        std::vector<Geodetic> points, bool any_way) {
  const PhasePtr planned = planned_route->phases.at(*planned_route->descent_index);
  const std::vector<Geodetic> published = WithoutMerge(*planned);
  if ((!any_way && PlacesBeforePad(flown) != PlacesBeforePad(*planned)) || published.size() < 2) return nullptr;
  const auto size = std::ssize(published);
  const std::int64_t join = engine.obstacles ? engine.HoldingLegIndex(planned_route) + 1 : size - 1;
  if (join >= size) return nullptr;
  std::vector<Geodetic> rest(published.begin() + join, published.end());
  if (!engine.HoldingLegClear(points.back(), rest.front())) {
    const std::vector<Geodetic>& lane_end = planned->detail.lane_merge;
    if (lane_end.empty() || !engine.HoldingLegClear(points.back(), lane_end.front())) return nullptr;
    rest.insert(rest.begin(), lane_end.begin(), lane_end.end());
  }
  PhaseDetail detail = planned->detail;
  const auto keep = [&detail, &flown](auto member) {
    if (flown.detail.*member) detail.*member = flown.detail.*member;
  };
  keep(&PhaseDetail::psu_original_entry);
  keep(&PhaseDetail::psu_inbound);
  keep(&PhaseDetail::psu_direct);
  keep(&PhaseDetail::psu_bay_leg);
  detail.psu_rejoin = rest.front();
  points.insert(points.end(), rest.begin(), rest.end());
  const auto seconds_of = [&](const std::vector<Geodetic>& way) {
    foundation::numeric::CompensatedSum seconds;
    for (std::size_t at = 1; at < way.size(); ++at) seconds.Add(engine.RouteLegEta(way[at - 1], way[at], planned));
    return seconds.Value();
  };
  const double duration_s = MaxOf(0.0, planned->duration_s + seconds_of(points) - seconds_of(published));
  return std::make_shared<const Phase>(planned->stage_name, planned->label, std::move(points), duration_s, planned->speed_mps,
                                       std::move(detail));
}

// The descent to another pad, from the entry of the one that is flown. Two pads of a deck have their entries beside each other,
// each as far before its pad, when the way there is the same. Null when it is another one.
[[nodiscard]] PhasePtr DescentFromEntry(const PhasePtr& planned, const Phase& flown, const Geodetic& entry) {
  if (NumbersOf(planned->points.front()) == NumbersOf(entry)) return planned;
  const std::optional<std::vector<std::string>> way = PlacesBeforePad(flown);
  if (!way || way->empty() || PlacesBeforePad(*planned) != way || NumbersOf(flown.points.front()) != NumbersOf(entry)) return nullptr;
  std::vector<Geodetic> points = planned->points;
  points.front() = entry;
  return std::make_shared<const Phase>(planned->stage_name, planned->label, std::move(points), planned->duration_s,
                                       planned->speed_mps, planned->detail);
}

[[nodiscard]] std::optional<PlannedFlight> BuildRerouted(ScenarioEngine& engine, const Aircraft& aircraft,
                                                         const std::string& fato, const std::string& stand,
                                                         const Geodetic& anchor, const std::vector<Geodetic>& kept,
                                                         bool any_way) {
  const RoutePtr flown = aircraft.route;
  const std::size_t descent_index = flown->descent_index.value();
  const Phase& descent = *flown->phases.at(descent_index);
  auto flight = std::make_shared<models::FlightRow>(*aircraft.flight);
  flight->arrival_fato = fato;
  flight->arrival_stand = stand;
  if (flight->route_path && !JoinPad(engine, *flight, any_way)) return std::nullopt;
  RoutePtr base;
  try {
    base = engine.RouteOf(flight);
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    return std::nullopt;
  }
  if (!base->descent_index) return std::nullopt;
  PhaseList phases(flown->phases.begin(), flown->phases.begin() + static_cast<std::ptrdiff_t>(descent_index));
  phases.insert(phases.end(), base->phases.begin() + static_cast<std::ptrdiff_t>(*base->descent_index), base->phases.end());
  if (!kept.empty()) {
    phases[descent_index] = DescentBehindBay(engine, base, descent, kept, any_way);
  } else {
    phases[descent_index] = DescentFromEntry(phases[descent_index], descent, anchor);
    if (phases[descent_index] && descent.detail.psu_rejoin) {
      phases[descent_index] = DescentFromBay(*phases[descent_index], descent, anchor, engine.policy->pilot);
    }
  }
  if (!phases[descent_index]) return std::nullopt;
  RouteKey::Parts kept_places;
  for (const Geodetic& point : kept) kept_places.push_back(KeyOf(point));
  auto route = std::make_shared<Route>(
      RouteKey::Of({"arrival-choice", flight->flight_id, fato, stand, KeyOf(anchor), RouteKey::Of(std::move(kept_places))}),
      std::move(phases), base->arrival, flown->departure, flown->flight_model);
  route->boarding = flown->boarding;
  route->alighting = base->alighting;
  route->direct = flown->direct;
  return PlannedFlight{std::move(flight), std::move(route)};
}

struct Candidate {
  double score_s{};  // the touchdown, and the taxi behind it when the stand is chosen before
  bool other_fato{};
  bool other_stand{};
  std::string fato;
  std::string stand;
  double eta_s{};
  PlannedFlight plan;

  [[nodiscard]] auto Rank() const { return std::tie(score_s, other_fato, other_stand, fato, stand); }
};

struct PadReport {
  std::string fato;
  std::int64_t available_gates{};
  std::string reason;
};

[[nodiscard]] Json RecordOf(const std::vector<PadReport>& pads) {
  Json::List rows;
  for (const PadReport& pad : pads) {
    rows.push_back(Json::Object({{"fato", pad.fato}, {"available_gates", pad.available_gates}, {"reason", pad.reason}}));
  }
  return Json(std::move(rows));
}

[[nodiscard]] double SecondsFromDescent(const Route& route) {
  foundation::numeric::CompensatedSum seconds;
  for (std::size_t index = route.descent_index.value(); index <= route.landing_index.value(); ++index) {
    seconds.Add(route.phases.at(index)->duration_s);
  }
  return seconds.Value();
}

// One review of one aircraft: what is the same for all pads is looked up once.
class Review {
 public:
  Review(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, bool initial, bool urgent,
         ObservationsPtr observations, ArrivalReview& state)
      : engine_(engine),
        aircraft_(aircraft),
        clearance_(aircraft->clearance),
        flight_(aircraft->flight),
        route_(aircraft->route),
        now_s_(now_s),
        initial_(initial),
        urgent_(urgent),
        deferred_(clearance_->deferred_stand.value_or(false)),
        own_closed_(engine.PadClosed({flight_->destination, clearance_->fato}, now_s)),
        observations_(observations ? std::move(observations) : engine.GroundObservations()),
        traffic_(engine.QueueObservations()),
        state_(state) {
    if (!state.ground_geometry) state.ground_geometry = std::make_shared<ArrivalReview::GroundGeometry>();
    const std::string& port = flight_->destination;
    for (const std::string& stand : engine.StandsOf(port)) {
      if (engine.psu->Stands().Free(port, stand, flight_->flight_id) &&
          (engine.psu->CurrentTuning().reassign_stand || stand == clearance_->planned_stand)) {
        stands_.push_back(stand);
      }
    }
    // Its stand is chosen after the touchdown. That all of them are taken now is no reason to stay with a closed pad.
    if (stands_.empty() && deferred_ && own_closed_) stands_ = engine.StandsOf(port);
    remaining_s_ = engine.Remaining(aircraft);
    old_tail_s_ = SecondsFromDescent(*route_);
  }

  [[nodiscard]] bool Run() {
    const LayoutPtr layout = engine_.Layout(flight_->destination);
    for (const models::LayoutFato& pad : layout->fatos) {
      if (!pad.Serves(models::PadUse::kLanding)) continue;
      pads_.push_back({.fato = pad.id, .reason = "연결 항로 또는 사용 가능한 주기장 없음"});
      LookAt(pads_.back());
    }
    if (candidates_.empty()) {
      Decide("hold", "사용 가능한 FATO, 주기장, 출구 조합 없음", {{"candidates", RecordOf(pads_)}});
      return false;
    }
    const Candidate& best = *std::ranges::min_element(
        candidates_, [](const Candidate& a, const Candidate& b) { return a.Rank() < b.Rank(); });
    if ((!best.other_fato && (deferred_ || !best.other_stand)) || best.score_s + kArrivalSwitchGainS >= current_score_s_) {
      Decide("retained", "현재 착륙 배정 유지, 변경 이득 부족", {{"candidates", RecordOf(pads_)}});
      return false;
    }
    if (!best.other_fato) {
      const bool accepted = engine_.RetargetArrivalGate(aircraft_, best.stand);
      Decide(accepted ? "selected" : "retained", "같은 FATO의 주기장과 출구 재평가",
             {{"candidates", RecordOf(pads_)}, {"arrival_fato", best.fato}, {"arrival_stand", best.stand}});
      return accepted;
    }
    return Take(best);
  }

 private:
  void Decide(const char* outcome, const std::string& reason, DetailRecord detail) {
    engine_.RecordDecision(now_s_, aircraft_->flight, "arrival_allocate", outcome, reason, std::move(detail));
  }

  // What rules the pad out before any route is looked at; empty when nothing does.
  [[nodiscard]] std::string WhyClosed(const std::string& fato) const {
    const std::string& port = flight_->destination;
    if (const VertiportResourceMonitor* const monitor = engine_.psu->ResourceMonitor()) {
      const auto* const reported = monitor->Resource(port, contracts::ResourceType::kFato, fato, now_s_);
      if (!reported || !reported->Usable()) return "버티포트 보고상 FATO 사용 불가";
    }
    for (const HeldResource& held : engine_.ActivePadItems()) {
      if (held.vertiport != port || held.holder == flight_->flight_id || !engine_.SameFato(port, fato, held.resource_id))
        continue;
      // A departure leaves that pad again, as at every first choice. Waiting for one that is free the two could wait for each
      // other: this one stands in the way of the take-offs.
      const auto* const theirs = engine_.flights->Find(held.holder);
      if (!own_closed_ || !theirs || (*theirs)->origin != port) return "해당 FATO 실제 점유";
    }
    return {};
  }

  // Why the approach cannot be flown now. The stand behind the pad makes no difference to it.
  [[nodiscard]] std::string WhyNotFlown(const PlannedFlight& plan) const {
    const RoutePtr approach = engine_.ArrivalAuthorityRoute(plan.route);
    const models::FlightRow& flight = *plan.flight;
    if (!engine_.terminal
             ->Blockers({flight.flight_id, TerminalOperation::kArrival, flight.destination, flight.arrival_fato}, approach)
             .empty()) {
      return "접근 경로 예약 충돌";
    }
    const PilotPolicy& rules = engine_.policy->pilot;
    const Separation separation{rules.traffic_horizontal_m, rules.traffic_vertical_m};
    for (const PhasePtr& phase : approach->phases) {
      if (phase->stage_name != "descent" && phase->stage_name != "landing") continue;
      for (std::size_t end = 1; end < phase->points.size(); ++end) {
        if (!engine_.psu->Waiting().TransferClear(flight_->flight_id, phase->points[end - 1], phase->points[end], traffic_,
                                                  separation, rules.traffic_lookahead_s)) {
          return "접근 경로 관측 교통 충돌";
        }
      }
    }
    return {};
  }

  [[nodiscard]] const models::RouteGeometryPtr& GeometryOf(const Route& route, const Phase& taxi) {
    if (const auto* const known = state_.ground_geometry->Find(route.key)) return *known;
    std::vector<models::GroundPoint> path;
    path.reserve(taxi.points.size());
    for (const Geodetic& point : taxi.points) path.push_back(engine_.GroundXy(flight_->destination, point));
    state_.ground_geometry->Set(route.key, models::MakeRoute(path));
    return *state_.ground_geometry->Find(route.key);
  }

  // Whether its charge lasts on that way, with the last descent and the taxi of it. Only the delay of the slot is flown in a
  // hover.
  [[nodiscard]] bool ReachesStand(const RoutePtr& route, double remaining_s, double delay_s) {
    const contracts::ArrivalObservation seen = scenario_energy::Observe(engine_, aircraft_, remaining_s, route);
    const double left_pct = *seen.unimpeded_touchdown_soc_pct - *seen.gate_cost_pct - delay_s * *seen.hold_soc_pct_per_s;
    return std::isfinite(left_pct) && !(left_pct <= 0.0);
  }

  void LookAt(PadReport& pad) {
    if (std::string closed = WhyClosed(pad.fato); !closed.empty()) {
      pad.reason = std::move(closed);
      return;
    }
    bool approach_checked = false;
    bool any = false;
    for (const std::string& stand : stands_) {
      auto plan = ReroutedArrival(engine_, *aircraft_, pad.fato, stand, *state_.routes);
      if (!plan) continue;
      const Route& route = *plan->route;
      const auto taxi = std::ranges::find(route.phases, "gate_in", [](const PhasePtr& phase) { return phase->stage_name; });
      if (taxi == route.phases.end()) continue;
      // It gets its stand after the touchdown, minutes from now: whoever rolls there at the moment says nothing about it.
      if (!deferred_ &&
          !engine_.GatePathBlockers(aircraft_, *taxi, observations_, std::nullopt, std::nullopt, GeometryOf(route, **taxi))
               .empty()) {
        pad.reason = "착륙 후 게이트 이동 경로 점유";
        continue;
      }
      if (!approach_checked) {
        approach_checked = true;
        // Off a closed pad it takes another one at once: the order over the deck says when it comes down there, and whoever
        // passes now is gone by then.
        const bool in_order = own_closed_ && engine_.SharesDeckAir();
        if (std::string reason = in_order ? std::string() : WhyNotFlown(*plan); !reason.empty()) {
          pad.reason = std::move(reason);
          break;
        }
      }
      // An estimate from lengths and speeds: a tick never flies the route in advance.
      const bool other_fato = pad.fato != clearance_->fato, other_stand = stand != clearance_->stand;
      const double remaining_s =
          urgent_ && !other_fato ? remaining_s_ : MaxOf(0.0, remaining_s_ + SecondsFromDescent(route) - old_tail_s_);
      const double eta_s = now_s_ + remaining_s + engine_.policy->psu.prediction_buffer_s;
      const double landing_s = engine_.psu->Pad({flight_->destination, pad.fato})
                                   .Earliest(eta_s, PadOperation::kArrival, engine_.psu->CurrentTuning().landing_separation_s,
                                             flight_->flight_id);
      if (urgent_ && other_fato && !ReachesStand(plan->route, remaining_s, MaxOf(0.0, landing_s - eta_s))) {
        pad.reason = "변경 경로에서 주기장 도착 전 배터리 소진 예상";
        continue;
      }
      const double score_s = deferred_ ? landing_s : landing_s + (*taxi)->duration_s;
      ++pad.available_gates;
      if (!other_fato && (deferred_ || !other_stand)) current_score_s_ = MinOf(current_score_s_, score_s);
      candidates_.push_back({score_s, other_fato, other_stand, pad.fato, stand, eta_s, std::move(*plan)});
      any = true;
    }
    // The same words every time: a time that moves on is no new decision.
    if (any) pad.reason = "후보 사용 가능";
  }

  [[nodiscard]] bool Take(const Candidate& best) {
    const std::string& owner = flight_->flight_id;
    const std::string fato_before = clearance_->fato;
    const std::optional<std::string> stand_before = clearance_->stand;
    // Before the touchdown no stand is reserved for one that gets it only then.
    const std::optional<std::string> stand = deferred_ ? std::nullopt : std::optional(best.stand);
    bool accepted = false;
    try {
      accepted = engine_.psu->ReassignArrival(owner, best.fato, stand, best.eta_s, now_s_, [&] {
        return engine_.pilots->ReplaceArrival(aircraft_->aircraft_id, best.plan.route);
      });
    } catch (const std::exception& problem) {
      if (!IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kValue, ProblemKind::kSystem})) throw;
      Decide("retained", "착륙 경로 갱신 실패, 기존 배정 유지", {{"error", std::string(problem.what())}});
      return false;
    }
    if (!accepted) {
      Decide("retained", "현재 목표 이후의 접근 경로만 변경 가능", {{"candidates", RecordOf(pads_)}});
      return false;
    }
    if (initial_) {
      // Its claim on the airspace at the pads follows only now that the pilot has taken the new way.
      const models::FlightRow& flight = *best.plan.flight;
      engine_.terminal->Acquire({flight.flight_id, TerminalOperation::kArrival, flight.destination, flight.arrival_fato},
                                engine_.ArrivalAuthorityRoute(best.plan.route));
    }
    aircraft_->flight = best.plan.flight;
    aircraft_->route = best.plan.route;
    const auto* const bay = engine_.psu->Waiting().reservations->Find(owner);
    const auto& rejoin = best.plan.route->phases.at(best.plan.route->descent_index.value())->detail.psu_rejoin;
    if (deferred_ && bay && rejoin) {
      (*bay)->rejoin = *rejoin;
      clearance_->holding_assignment = std::make_shared<const BayReservation>(**bay);
    }
    ++aircraft_->gate_revision;
    engine_.entry_forecasts->Erase(owner);
    DetailRecord change{{"previous_fato", fato_before},
                        {"previous_stand", OrNull(stand_before)},
                        {"fato", best.fato},
                        {"stand", OrNull(stand)},
                        {"reason", clearance_->reason}};
    if (urgent_) change.Set("initial_approach", initial_);
    engine_.Record(now_s_, "arrival_reassigned", best.plan.flight, std::move(change));
    Decide("selected", clearance_->reason,
           {{"candidates", RecordOf(pads_)},
            {"arrival_fato", best.fato},
            {"arrival_stand", OrNull(stand)},
            {"previous_fato", fato_before},
            {deferred_ ? "estimated_touchdown_s" : "estimated_in_block_s", foundation::numeric::RoundToDigits(best.score_s, 1)}});
    return true;
  }

  ScenarioEngine& engine_;
  AircraftPtr aircraft_;
  Permit clearance_;
  FlightPtr flight_;
  RoutePtr route_;
  double now_s_;
  bool initial_;   // it has begun its approach, or holds a claim for it
  bool urgent_;    // its charge runs low, a departure keeps its pad or that is closed, and it gets its stand after the touchdown
  bool deferred_;  // it gets its stand after the touchdown
  bool own_closed_;  // its pad is out of service
  ObservationsPtr observations_;
  std::vector<TrafficObservation> traffic_;
  ArrivalReview& state_;
  std::vector<std::string> stands_;
  double remaining_s_{};
  double old_tail_s_{};
  std::vector<PadReport> pads_;
  std::vector<Candidate> candidates_;
  double current_score_s_{std::numeric_limits<double>::infinity()};
};

// Whether its pad may still change: it flies, has a permit and no final clearance yet.
[[nodiscard]] bool MayChange(ScenarioEngine& engine, const AircraftPtr& aircraft) {
  const Permit& clearance = aircraft->clearance;
  if (!clearance || !aircraft->IsAirborne() || aircraft->failed || !aircraft->pilot_active ||
      !engine.policy->psu.allocate_fatos || clearance->final_authorized_s || clearance->used_s || clearance->released_s ||
      clearance->state == PermitState::kRefused || engine.AtFinalGate(aircraft)) {
    return false;
  }
  const std::string& owner = aircraft->flight->flight_id;
  const std::vector<HeldResource> on_pads = engine.ActivePadItems();
  return std::ranges::none_of(on_pads, [&owner](const HeldResource& held) { return held.holder == owner; });
}

}  // namespace

std::optional<PlannedFlight> ReroutedArrival(ScenarioEngine& engine, const Aircraft& aircraft, const std::string& fato,
                                             const std::string& stand, ArrivalReview::Routes& known) {
  const Phase& descent = *aircraft.route->phases.at(aircraft.route->descent_index.value());
  const Geodetic anchor = descent.detail.psu_rejoin.value_or(descent.points.front());
  const std::optional<std::vector<Geodetic>> kept = KeptOf(aircraft, descent);
  if (!kept) return std::nullopt;
  // With its pad out of service it goes to any that is joined to its way. Else only one with the same approach is worth it.
  const bool any_way =
      aircraft.clearance && engine.PadClosed({aircraft.flight->destination, aircraft.clearance->fato}, engine.time_s);
  ReviewedRouteKey key{fato, stand, NumbersOf(anchor), NumbersOf(descent.points.front()), {}, any_way};
  for (const Geodetic& point : *kept) key.kept.push_back(NumbersOf(point));
  if (const auto* const found = known.Find(key)) return *found;
  known.Set(key, std::nullopt);
  auto plan = BuildRerouted(engine, aircraft, fato, stand, anchor, *kept, any_way);
  if (plan) known.Set(key, plan);
  return plan;
}

bool ReviewArrival(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, ObservationsPtr observations) {
  const Permit clearance = aircraft->clearance;
  const bool urgent = aircraft->flight && clearance && clearance->deferred_stand.value_or(false) &&
                      (engine.psu->Reserve().LevelOf(aircraft->flight->flight_id) != ReserveLevel::kNone ||
                       engine.WaitsForDepartureOnItsPad(*aircraft, now_s) ||
                       engine.PadClosed({aircraft->flight->destination, clearance->fato}, now_s));
  // Where a stand is chosen after the touchdown a flight keeps its pad. Only one that runs low may land on another, one whose
  // pad is kept by a departure, and one whose pad is out of service.
  if (engine.policy->psu.assign_gate_after_touchdown && (!urgent || aircraft->external)) return false;
  if (!MayChange(engine, aircraft)) return false;
  const std::string& owner = aircraft->flight->flight_id;
  const Route& route = *aircraft->route;
  const bool initial = clearance->approach_started_s || engine.terminal->claims().Contains({owner, TerminalOperation::kArrival});
  if ((initial && !urgent) || !route.descent_index) return false;
  if (const auto& guidance = aircraft->telemetry->guidance;
      guidance && (guidance->landing_yaw_mutable == false || guidance->reason == "vertical_landing")) {
    return false;
  }
  if (aircraft->index >= static_cast<std::int64_t>(route.landing_index.value())) return false;
  if (urgent ? !CanBranch(*aircraft, *route.phases.at(*route.descent_index)) : !engine.NearQueueEntry(aircraft)) return false;
  if (!engine.arrival_reviews->Contains(owner)) engine.arrival_reviews->Set(owner, std::make_shared<ArrivalReview>());
  const std::shared_ptr<ArrivalReview> state = *engine.arrival_reviews->Find(owner);
  if (now_s < state->next_s) return false;
  state->next_s = now_s + kArrivalReviewSeconds;
  if (!engine.pilots || !engine.pilots->Abilities().arrival_replacement ||
      !engine.pilots->CanReplaceArrival(aircraft->aircraft_id)) {
    engine.RecordDecision(now_s, aircraft->flight, "arrival_allocate", "retained",
                          "착륙 자원 재평가에는 native ABI 6이 필요합니다");
    return false;
  }
  return Review(engine, aircraft, now_s, initial, urgent, std::move(observations), *state).Run();
}

}  // namespace aerodt::engine::simulation
