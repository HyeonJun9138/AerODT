// How long an aircraft still needs to its touchdown.
//
// The pilots estimate it from what they fly, if they can; otherwise the legs that are left are added up at the speeds of the
// plan. An aircraft flown by hand is put onto its route first, and that never goes back: the question itself moves its
// progress.

#include <algorithm>
#include <cmath>
#include <span>
#include <utility>

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::Between;
using foundation::geodesy::NumbersOf;
using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::Sum;


}  // namespace

// The whole column of air of somebody who descends is protected, not only the height it has now.
bool ScenarioEngine::UnderActiveFinal(const AircraftPtr& aircraft, const PadKey& pad) {
  const std::optional<std::string> owner_id = ActivePadOwner(pad);
  if (!owner_id) return false;
  const auto* const flight = flights->Find(*owner_id);
  const AircraftPtr* const found = flight ? fleet->Find((*flight)->aircraft_id) : nullptr;
  if (!found) return false;
  const AircraftPtr owner = *found;
  if (owner == aircraft || !owner->IsAirborne() || !owner->clearance || !owner->clearance->final_authorized_s ||
      owner->clearance->released_s || !owner->flight || owner->flight->flight_id != *owner_id) {
    return false;
  }
  // Different approach routes can end at very different heights over the same pad. A lower aircraft may already be underneath
  // the owner before its time to touchdown reaches the normal final guard. Brake outside the protected radius, with one
  // traffic-clear interval for the capture.
  const PilotPolicy& rules = policy->pilot;
  if (aircraft->altitude >= owner->altitude + rules.traffic_vertical_m) return false;
  RequireRoute(*aircraft);
  const RoutePtr route = aircraft->route;
  const Geodetic& touchdown = route->phases.at(route->landing_index.value())->points.back();
  const double distance = Hypot((aircraft->latitude - touchdown.latitude_deg) * kMetresPerDegree,
                                (aircraft->longitude - touchdown.longitude_deg) * kMetresPerDegree *
                                    std::cos(Radians(touchdown.latitude_deg)));
  const double speed = MaxOf(aircraft->speed_mps, rules.approach_horizontal_speed_mps);
  return distance <= rules.traffic_horizontal_m + speed * rules.traffic_clear_s;
}

// The time in the queue is a forecast of the schedule, not progress of an approach. A last bay stays latched until its rejoin
// is really over.
bool ScenarioEngine::AtFinalGate(const AircraftPtr& aircraft) {
  RequireFlight(*aircraft);
  const auto* const bay = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
  if (bay && (*bay)->final_gate.value_or(false)) return true;
  RequireRoute(*aircraft);
  if (aircraft->index >= static_cast<std::int64_t>(aircraft->route->landing_index.value())) return true;
  return UnimpededRemaining(aircraft) <= policy->psu.final_guard_s;
}

bool ScenarioEngine::CountsAsFlown(const Aircraft& aircraft) const {
  return !aircraft.external && SharesDeckAir() && pilots->Abilities().remaining_route_estimate;
}

double ScenarioEngine::UnimpededRemaining(const AircraftPtr& aircraft) { return KeptRemaining(aircraft, false); }

double ScenarioEngine::Remaining(const AircraftPtr& aircraft, bool include_queue) {
  return KeptRemaining(aircraft, include_queue);
}

double ScenarioEngine::KeptRemaining(const AircraftPtr& aircraft, bool include_queue) {
  if (!remaining_times || (aircraft->external && aircraft->IsAirborne())) return ComputeRemaining(aircraft, include_queue);
  std::optional<std::array<double, 3>> rejoin;
  if (include_queue && aircraft->flight) {
    const auto* const bay = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
    if (bay && (*bay)->state != BayState::kEnroute) rejoin = NumbersOf((*bay)->rejoin);
  }
  const contracts::Telemetry& observed = *aircraft->telemetry;
  RemainingQuestion question{aircraft->route,           aircraft->index,         NumbersOf(aircraft->Position()),
                             observed.segment_index.value_or(0), observed.velocity_ned_mps, observed.tilt_deg,
                             aircraft->heading,         policy->pilot,           pilots,
                             rejoin};
  const std::size_t place = rejoin || (include_queue && CountsAsFlown(*aircraft)) ? 1 : 0;
  const auto& kept = (*remaining_times)[aircraft->aircraft_id][place];
  if (kept && kept->question == question) return kept->seconds;
  const double seconds = ComputeRemaining(aircraft, include_queue);
  // Looked up again: a function in the place of the calculation may have asked for other aircraft or ended the step.
  if (remaining_times) {
    (*remaining_times)[aircraft->aircraft_id][place] = RemainingAnswer{std::move(question), seconds};
  }
  return seconds;
}

double ScenarioEngine::ComputeRemaining(const AircraftPtr& aircraft, bool include_queue) {
  const RoutePtr route = aircraft->route;
  if (!route || !route->landing_index || aircraft->index > static_cast<std::int64_t>(*route->landing_index)) return 0.0;
  const auto landing = static_cast<std::int64_t>(*route->landing_index);
  Geodetic current = aircraft->Position();
  const contracts::Telemetry& observed = *aircraft->telemetry;
  const std::int64_t segment = observed.segment_index.value_or(0);
  const auto along_the_route = [&] {
    return pilots->RemainingRouteEstimate(*route, policy->pilot,
                                          {aircraft->index, segment, aircraft->Position(), observed.velocity_ned_mps,
                                           aircraft->heading, observed.tilt_deg, landing + 1});
  };
  // The route leads through its bay already: neither the way back from there nor the approach behind it comes on top.
  if (include_queue && CountsAsFlown(*aircraft)) {
    return along_the_route() + scenario_energy::OverPadSeconds(*aircraft, *route, policy->pilot);
  }
  double total = 0.0;
  std::int64_t first_index = aircraft->index;
  std::shared_ptr<const BayReservation> bay;
  if (include_queue) {
    RequireFlight(*aircraft);
    const auto* const found = psu->Waiting().reservations->Find(aircraft->flight->flight_id);
    if (found && (*found)->state != BayState::kEnroute) bay = *found;
  }
  if (bay) {
    const PilotPolicy& rules = policy->pilot;
    const LocalOffset delta = Relative(current, bay->rejoin);
    total = (Hypot(delta[0], delta[1]) / MaxOf(1.0, rules.approach_horizontal_speed_mps) +
             std::abs(delta[2]) / MaxOf(0.1, rules.descent_rate_mps)) +
            25.0;
    current = bay->rejoin;
    first_index = std::max(first_index, static_cast<std::int64_t>(route->descent_index.value()));
  } else if (aircraft->external && aircraft->IsAirborne()) {
    return ManualRemainingRouteEta(aircraft);
  }
  if (!bay && pilots && pilots->Abilities().remaining_route_estimate) return along_the_route();
  for (std::int64_t index = first_index; index <= landing; ++index) {
    const PhasePtr& phase = route->phases.at(static_cast<std::size_t>(index));
    const std::vector<double> legs = PhaseLegEtas(phase);
    std::size_t first_leg = 0;
    if (index == aircraft->index) {
      const std::vector<Geodetic>& points = phase->points;
      const auto count = static_cast<std::int64_t>(points.size());
      if (count) {
        const auto next = static_cast<std::size_t>(std::min(segment + 1, count - 1));
        total += RouteLegEta(current, points.at(next), phase);
        first_leg = next;
      }
    }
    for (std::size_t leg = first_leg; leg < legs.size(); ++leg) total += legs[leg];
  }
  return total;
}

// One planned leg, the same for automatic and for manual pilots.
double ScenarioEngine::RouteLegEta(const Geodetic& from, const Geodetic& to, const PhasePtr& phase) const {
  const PilotPolicy& rules = policy->pilot;
  const double horizontal =
      Hypot((to.latitude_deg - from.latitude_deg) * kMetresPerDegree,
            (to.longitude_deg - from.longitude_deg) * kMetresPerDegree * std::cos(Radians(from.latitude_deg)));
  double speed = MaxOf(1.0, phase->speed_mps);
  if (phase->stage == models::FlightStage::kDescent) speed = MinOf(speed, rules.approach_horizontal_speed_mps);
  const double vertical_speed = phase->stage == models::FlightStage::kLanding ? rules.landing_rate_mps
                                : to.altitude_m < from.altitude_m             ? rules.descent_rate_mps
                                                                              : rules.climb_rate_mps;
  return MaxOf(horizontal / speed, std::abs(to.altitude_m - from.altitude_m) / MaxOf(0.1, vertical_speed));
}

std::vector<double> ScenarioEngine::PhaseLegEtas(const PhasePtr& phase) {
  std::vector<double> legs;
  const std::vector<Geodetic>& points = phase->points;
  if (points.size() > 1) legs.reserve(points.size() - 1);
  for (std::size_t at = 1; at < points.size(); ++at) legs.push_back(RouteLegEta(points[at - 1], points[at], phase));
  return legs;
}

// The place on the rest of the planned route that is nearest to an aircraft flown by hand.
std::optional<RouteProjection> ScenarioEngine::ManualRouteProjection(const AircraftPtr& aircraft) {
  RequireRoute(*aircraft);
  struct Candidate {
    double error2;
    std::int64_t phase_index;
    std::int64_t segment_index;
    double fraction;
    Geodetic point;
    PhasePtr phase;
  };
  const RoutePtr route = aircraft->route;
  std::vector<Candidate> candidates;
  const std::size_t end = route->landing_index.value() + 1;
  for (std::size_t phase_index = 0; phase_index < std::min(end, route->phases.size()); ++phase_index) {
    const PhasePtr& phase = route->phases[phase_index];
    if (IsGroundPhase(phase->stage)) continue;
    for (std::size_t leg = 0; leg + 1 < phase->points.size(); ++leg) {
      const Geodetic& a = phase->points[leg];
      const Geodetic& b = phase->points[leg + 1];
      const double scale_lon =
          kMetresPerDegree * std::cos(Radians((a.latitude_deg + b.latitude_deg + aircraft->latitude) / 3.0));
      const double north = (b.latitude_deg - a.latitude_deg) * kMetresPerDegree;
      const double east = (b.longitude_deg - a.longitude_deg) * scale_lon;
      const double up = b.altitude_m - a.altitude_m;
      const double from_north = (aircraft->latitude - a.latitude_deg) * kMetresPerDegree;
      const double from_east = (aircraft->longitude - a.longitude_deg) * scale_lon;
      const double from_up = aircraft->altitude - a.altitude_m;
      const double length2 = Sum({north * north, east * east, up * up});
      const double fraction =
          length2 > 1e-9
              ? MaxOf(0.0, MinOf(1.0, Sum({from_north * north, from_east * east, from_up * up}) / length2))
              : 0.0;
      using foundation::numeric::Power;
      const double error2 = Sum({Power(from_north - north * fraction, 2.0), Power(from_east - east * fraction, 2.0),
                                 Power(from_up - up * fraction, 2.0)});
      candidates.push_back({error2, static_cast<std::int64_t>(phase_index), static_cast<std::int64_t>(leg), fraction,
                            Between(a, b, fraction), phase});
    }
  }
  if (candidates.empty()) return std::nullopt;

  std::optional<RouteProgress> progress;
  if (aircraft->external) progress = aircraft->external->Progress();
  if (progress && !(progress->route_key == route->key)) progress.reset();
  if (progress) {
    const auto behind = [&](const Candidate& candidate) {
      return std::pair(candidate.phase_index, candidate.segment_index) <
             std::pair(progress->phase_index, progress->segment_index);
    };
    if (!std::all_of(candidates.begin(), candidates.end(), behind)) std::erase_if(candidates, behind);
  }
  // At a shared waypoint the later segment wins: no step back for one tick. The real progress on the route never goes back.
  Candidate chosen = *std::min_element(candidates.begin(), candidates.end(), [](const Candidate& a, const Candidate& b) {
    if (a.error2 != b.error2) return a.error2 < b.error2;
    if (a.phase_index != b.phase_index) return a.phase_index > b.phase_index;
    return a.segment_index > b.segment_index;
  });
  if (progress && chosen.phase_index == progress->phase_index && chosen.segment_index == progress->segment_index) {
    chosen.fraction = MaxOf(chosen.fraction, progress->fraction);
    const auto leg = static_cast<std::size_t>(chosen.segment_index);
    chosen.point = Between(chosen.phase->points[leg], chosen.phase->points[leg + 1], chosen.fraction);
  }
  if (aircraft->external) {
    aircraft->external->SetProgress({route->key, chosen.phase_index, chosen.segment_index, chosen.fraction});
  }
  return RouteProjection{chosen.phase_index, chosen.segment_index, chosen.point, chosen.phase};
}

// From where the aircraft really is, along the part of its route that it has not flown.
double ScenarioEngine::ManualRemainingRouteEta(const AircraftPtr& aircraft) {
  RequireRoute(*aircraft);
  const std::optional<RouteProjection> projected = ManualRouteProjection(aircraft);
  const RoutePtr route = aircraft->route;
  if (!projected) return route->RemainingToTouchdown(aircraft->index, aircraft->elapsed);
  const Geodetic current = aircraft->Position();
  const std::size_t end = route->landing_index.value() + 1;
  if (pilots && pilots->Abilities().remaining_route_estimate) {
    const contracts::Telemetry& observed = *aircraft->telemetry;
    return pilots->RemainingRouteEstimate(*route, policy->pilot,
                                          {projected->phase_index, projected->segment_index, current, observed.velocity_ned_mps,
                                           aircraft->heading, observed.tilt_deg, static_cast<std::int64_t>(end)});
  }
  const auto legs_of = [this](std::span<const Geodetic> points, const PhasePtr& phase) {
    foundation::numeric::CompensatedSum sum;
    for (std::size_t at = 1; at < points.size(); ++at) sum.Add(RouteLegEta(points[at - 1], points[at], phase));
    return sum.Value();
  };
  const PhasePtr& phase = projected->phase;
  double total = RouteLegEta(current, projected->point, phase);
  std::vector<Geodetic> ahead{projected->point};
  ahead.insert(ahead.end(), phase->points.begin() + projected->segment_index + 1, phase->points.end());
  total += legs_of(ahead, phase);
  const std::size_t last = std::min(end, route->phases.size());
  for (auto at = static_cast<std::size_t>(projected->phase_index) + 1; at < last; ++at) {
    total += legs_of(route->phases[at]->points, route->phases[at]);
  }
  return total;
}

}  // namespace aerodt::engine::simulation
