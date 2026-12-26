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

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/ground_routes.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::NumbersOf;
using foundation::numeric::MaxOf;
using foundation::records::IsOneOf;
using foundation::records::OrNull;
using foundation::records::ProblemKind;

[[nodiscard]] RouteKey KeyOf(const Geodetic& place) {
  return RouteKey::Of({place.latitude_deg, place.longitude_deg, place.altitude_m});
}

// Leads the way that the plan names to another pad. False when it cannot.
[[nodiscard]] bool JoinPad(ScenarioEngine& engine, models::FlightRow& flight) {
  std::vector<std::string> path = *flight.route_path;
  const auto* const supplied = engine.supplied_routes->Find(RouteKey::Of({path.begin(), path.end()}));
  if (!supplied || !*supplied) return false;  // unknown, or known not to resolve
  const auto& places = (*supplied)->waypoints;
  const std::string pad = "fato:" + flight.destination + ":" + flight.arrival_fato;
  if (!engine.network->LinkBetween(places.at(places.size() - 2).id, pad)) return false;
  path.back() = pad;
  try {
    engine.supplied_routes->Set(RouteKey::Of({path.begin(), path.end()}),
                                std::make_shared<const models::ResolvedAirPath>(models::ResolveRoute(
                                    *engine.network, path, path.front(), pad, engine.provisional_names)));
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

[[nodiscard]] std::optional<PlannedFlight> BuildRerouted(ScenarioEngine& engine, const Aircraft& aircraft,
                                                         const std::string& fato, const std::string& stand,
                                                         const Geodetic& anchor) {
  const RoutePtr flown = aircraft.route;
  const std::size_t descent_index = flown->descent_index.value();
  const Phase& descent = *flown->phases.at(descent_index);
  auto flight = std::make_shared<models::FlightRow>(*aircraft.flight);
  flight->arrival_fato = fato;
  flight->arrival_stand = stand;
  if (flight->route_path && !JoinPad(engine, *flight)) return std::nullopt;
  RoutePtr base;
  try {
    base = engine.RouteOf(flight);
  } catch (const std::exception& problem) {
    if (!IsOneOf(problem, {ProblemKind::kValue})) throw;
    return std::nullopt;
  }
  if (!base->descent_index || NumbersOf(base->phases.at(*base->descent_index)->points.front()) != NumbersOf(anchor)) {
    return std::nullopt;
  }
  PhaseList phases(flown->phases.begin(), flown->phases.begin() + static_cast<std::ptrdiff_t>(descent_index));
  phases.insert(phases.end(), base->phases.begin() + static_cast<std::ptrdiff_t>(*base->descent_index), base->phases.end());
  if (descent.detail.psu_rejoin) phases[descent_index] = DescentFromBay(*phases[descent_index], descent, anchor, engine.policy->pilot);
  auto route = std::make_shared<Route>(RouteKey::Of({"arrival-choice", flight->flight_id, fato, stand, KeyOf(anchor)}),
                                       std::move(phases), base->arrival, flown->departure, flown->flight_model);
  route->boarding = flown->boarding;
  route->alighting = base->alighting;
  route->direct = flown->direct;
  return PlannedFlight{std::move(flight), std::move(route)};
}

struct Candidate {
  double score_s{};  // the touchdown and the taxi behind it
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
  Review(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, ObservationsPtr observations, ArrivalReview& state)
      : engine_(engine),
        aircraft_(aircraft),
        clearance_(aircraft->clearance),
        flight_(aircraft->flight),
        route_(aircraft->route),
        now_s_(now_s),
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
    if ((!best.other_fato && !best.other_stand) || best.score_s + kArrivalSwitchGainS >= current_score_s_) {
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
      if (held.vertiport == port && held.holder != flight_->flight_id && engine_.SameFato(port, fato, held.resource_id)) {
        return "해당 FATO 실제 점유";
      }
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
      if (!engine_.GatePathBlockers(aircraft_, *taxi, observations_, std::nullopt, std::nullopt, GeometryOf(route, **taxi))
               .empty()) {
        pad.reason = "착륙 후 게이트 이동 경로 점유";
        continue;
      }
      if (!approach_checked) {
        approach_checked = true;
        if (std::string reason = WhyNotFlown(*plan); !reason.empty()) {
          pad.reason = std::move(reason);
          break;
        }
      }
      // An estimate from lengths and speeds: a tick never flies the route in advance.
      const double eta_s = now_s_ + MaxOf(0.0, remaining_s_ + SecondsFromDescent(route) - old_tail_s_) +
                           engine_.policy->psu.prediction_buffer_s;
      const double landing_s = engine_.psu->Pad({flight_->destination, pad.fato})
                                   .Earliest(eta_s, PadOperation::kArrival, engine_.psu->CurrentTuning().landing_separation_s,
                                             flight_->flight_id);
      const double score_s = landing_s + (*taxi)->duration_s;
      ++pad.available_gates;
      const bool other_fato = pad.fato != clearance_->fato, other_stand = stand != clearance_->stand;
      if (!other_fato && !other_stand) current_score_s_ = score_s;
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
    bool accepted = false;
    try {
      accepted = engine_.psu->ReassignArrival(owner, best.fato, best.stand, best.eta_s, now_s_, [&] {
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
    aircraft_->flight = best.plan.flight;
    aircraft_->route = best.plan.route;
    ++aircraft_->gate_revision;
    engine_.entry_forecasts->Erase(owner);
    engine_.Record(now_s_, "arrival_reassigned", best.plan.flight,
                   {{"previous_fato", fato_before},
                    {"previous_stand", OrNull(stand_before)},
                    {"fato", best.fato},
                    {"stand", best.stand},
                    {"reason", clearance_->reason}});
    Decide("selected", clearance_->reason,
           {{"candidates", RecordOf(pads_)},
            {"arrival_fato", best.fato},
            {"arrival_stand", best.stand},
            {"previous_fato", fato_before},
            {"estimated_in_block_s", foundation::numeric::RoundToDigits(best.score_s, 1)}});
    return true;
  }

  ScenarioEngine& engine_;
  AircraftPtr aircraft_;
  Permit clearance_;
  FlightPtr flight_;
  RoutePtr route_;
  double now_s_;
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

// Whether its pad may still change: it flies, has a permit and has not begun to use it.
[[nodiscard]] bool MayChange(ScenarioEngine& engine, const AircraftPtr& aircraft) {
  const Permit& clearance = aircraft->clearance;
  if (!clearance || !aircraft->IsAirborne() || aircraft->failed || !aircraft->pilot_active ||
      !engine.policy->psu.allocate_fatos || clearance->approach_started_s || clearance->used_s || clearance->released_s ||
      clearance->state == PermitState::kRefused || engine.AtFinalGate(aircraft)) {
    return false;
  }
  const std::string& owner = aircraft->flight->flight_id;
  if (engine.terminal->claims().Contains({owner, TerminalOperation::kArrival})) return false;
  const std::vector<HeldResource> on_pads = engine.ActivePadItems();
  return std::ranges::none_of(on_pads, [&owner](const HeldResource& held) { return held.holder == owner; });
}

}  // namespace

std::optional<PlannedFlight> ReroutedArrival(ScenarioEngine& engine, const Aircraft& aircraft, const std::string& fato,
                                             const std::string& stand, ArrivalReview::Routes& known) {
  const Phase& descent = *aircraft.route->phases.at(aircraft.route->descent_index.value());
  const Geodetic anchor = descent.detail.psu_rejoin.value_or(descent.points.front());
  const ReviewedRouteKey key{fato, stand, NumbersOf(anchor), NumbersOf(descent.points.front())};
  if (const auto* const found = known.Find(key)) return *found;
  known.Set(key, std::nullopt);
  auto plan = BuildRerouted(engine, aircraft, fato, stand, anchor);
  if (plan) known.Set(key, plan);
  return plan;
}

bool ReviewArrival(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, ObservationsPtr observations) {
  // A stand is chosen after the touchdown there; a review would book one before it.
  if (engine.policy->psu.assign_gate_after_touchdown) return false;
  if (!MayChange(engine, aircraft)) return false;
  if (!aircraft->route->descent_index || !engine.NearQueueEntry(aircraft)) return false;
  const std::string& owner = aircraft->flight->flight_id;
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
  return Review(engine, aircraft, now_s, std::move(observations), *state).Run();
}

}  // namespace aerodt::engine::simulation
