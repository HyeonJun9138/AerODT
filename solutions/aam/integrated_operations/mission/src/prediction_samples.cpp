#include "aerodt/solutions/aam/mission/prediction_samples.hpp"

#include <algorithm>
#include <string_view>

#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/intelligence/prediction/uam_features.hpp"
#include "aerodt/solutions/aam/mission/fleet_frame.hpp"
#include "aerodt/solutions/aam/mission/manual_reference.hpp"

namespace aerodt::solutions::aam::mission {

using engine::contracts::PredictionWaypoint;
using engine::contracts::TwinEntity;
using engine::contracts::UamPredictionIntent;
using engine::simulation::Aircraft;
using engine::simulation::AircraftNow;
using engine::simulation::AircraftPtr;
using engine::simulation::LogLine;
using engine::simulation::PilotPolicy;
using engine::simulation::ScenarioEngine;
using foundation::geodesy::NumbersOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

namespace {

constexpr std::string_view kPrefix = "scenario:";
constexpr std::size_t kMostHandFlown = 8;

// Ground and rehearsal routes have a known phase clock. The projection begins in the active phase, at the segment that clock
// has reached, before it walks the remaining ones.
[[nodiscard]] std::vector<PredictionWaypoint> ByThePhaseClock(const Aircraft& aircraft, const AircraftNow& now) {
  std::vector<PredictionWaypoint> ahead;
  const auto& phases = aircraft.route->phases;
  const bool taxies = now.phase == "gate_in" || now.phase == "gate_out";
  const auto active = static_cast<std::size_t>(std::max<std::int64_t>(0, aircraft.index));
  for (std::size_t index = active; index < phases.size(); ++index) {
    const engine::simulation::Phase& phase = *phases[index];
    if (taxies && (index != active || now.speed_mps.Real() < 0.05)) break;
    if (phase.stage_name == "parked" || phase.stage_name == "charge") break;
    const std::size_t segments = phase.points.empty() ? 0 : phase.points.size() - 1;
    std::size_t first = 0;
    if (index == active && segments) {
      const double share = MinOf(1.0, aircraft.elapsed / MaxOf(0.001, phase.duration_s));
      const double flown_m = share * phase.distance_m;
      while (first + 1 < segments && !(phase.marks.at(first + 1) >= flown_m)) ++first;
    }
    for (std::size_t i = first; i < segments; ++i)
      ahead.push_back({NumbersOf(phase.points[i]), NumbersOf(phase.points[i + 1]), phase.speed_mps, phase.stage_name});
    if (phase.stage_name == "landing") break;
  }
  return ahead;
}

// `legs[from:]`: a number below zero counts from the end.
[[nodiscard]] std::vector<PredictionWaypoint> From(std::vector<PredictionWaypoint> legs, std::int64_t from) {
  const auto size = static_cast<std::int64_t>(legs.size());
  const std::int64_t first = from < 0 ? std::max<std::int64_t>(0, size + from) : std::min(size, from);
  legs.erase(legs.begin(), legs.begin() + first);
  return legs;
}

// The speeds and margins of the pilot. Without one, and where nobody gave him a climb or a holding speed, those of the record stay.
void TakeRules(const PilotPolicy& policy, UamPredictionIntent& intent) {
  if (policy.climb_rate_given) intent.climb_rate_mps = policy.climb_rate_mps;
  intent.descent_rate_mps = policy.descent_rate_mps;
  intent.landing_rate_mps = policy.landing_rate_mps;
  intent.approach_speed_mps = policy.approach_horizontal_speed_mps;
  if (policy.hold_speed_given) intent.hold_speed_mps = policy.hold_speed_mps;
  intent.brake_mps2 = policy.approach_brake_mps2;
  intent.reverse_speed_mps = policy.reverse_speed_mps;
  intent.reverse_transition_s = policy.reverse_transition_s;
  intent.reverse_margin_m = policy.reverse_margin_m;
  intent.wing_recover_mps = policy.wing_recover_mps;
}

}  // namespace

void PredictionSamples::Forget() {
  ++generation_;
  history_.Clear();
  hand_flown_.clear();
  watches_.clear();
}

SampleContext PredictionSamples::ContextOf(const PredictionInput& input, const std::string& scenario_id) const {
  return {generation_, scenario_id, input.intent.mission_id, input.entity.continuity_id};
}

// The automatic phase clock deliberately stops during manual control. The remaining route comes from the observed pose, as in a
// single manual flight; the old automatic target behind it is never taken up again.
const UamPredictionIntent& PredictionSamples::ReferenceOf(const Aircraft& aircraft, const TwinEntity& entity) {
  auto known = std::find_if(hand_flown_.begin(), hand_flown_.end(),
                            [&](const HandFlown& one) { return one.aircraft_id == aircraft.aircraft_id; });
  const bool goes_on = known != hand_flown_.end() && known->route == aircraft.route && known->leg == aircraft.external;
  std::vector<PlannedLeg> legs;
  legs.reserve(aircraft.route->phases.size());
  for (const auto& phase : aircraft.route->phases) legs.push_back({phase->stage_name, phase->speed_mps, phase->points});
  // Kept only once it is found: a leg nothing could be found for must not push another aircraft out.
  HandFlown now{aircraft.aircraft_id, aircraft.route, aircraft.external,
                ManualReference(entity, legs, goes_on ? &known->found : nullptr)};
  if (known != hand_flown_.end()) {
    *known = std::move(now);
    return known->found;
  }
  if (hand_flown_.size() == kMostHandFlown) hand_flown_.erase(hand_flown_.begin());
  return hand_flown_.emplace_back(std::move(now)).found;
}

std::optional<PredictionInput> PredictionSamples::Input(ScenarioEngine& engine, const std::string& entity_id, double epoch_s) {
  if (!entity_id.starts_with(kPrefix)) return std::nullopt;
  const AircraftPtr* const found = engine.fleet->Find(entity_id.substr(kPrefix.size()));
  if (!found) return std::nullopt;
  const AircraftPtr aircraft = *found;
  const AircraftNow now = engine.Now(aircraft);

  PredictionInput input{ToEntity(now, epoch_s), {}};
  UamPredictionIntent& intent = input.intent;
  intent.entity_id = input.entity.entity_id;
  intent.state_time = input.entity.state_time.Real();
  intent.mission_id = now.flight_id;
  intent.phase = now.phase;
  if (aircraft->external && aircraft->route) {
    const UamPredictionIntent& reference = ReferenceOf(*aircraft, input.entity);
    intent.waypoints = reference.waypoints;
    intent.target_index = reference.target_index;
  } else if (aircraft->pilot_active) {
    if (auto plan = engine.pilots ? engine.pilots->PlanOf(aircraft->aircraft_id) : std::nullopt) {
      intent.target_index = aircraft->telemetry->route_target_index.value_or(0);
      intent.waypoints = From(std::move(plan->legs), intent.target_index);
      if (plan->policy) TakeRules(*plan->policy, intent);
    }
  } else if (aircraft->route) {
    intent.waypoints = ByThePhaseClock(*aircraft, now);
  }
  intent.holding = aircraft->hold || now.holding;
  if (intent.holding) {
    const std::array<double, 3> here{input.entity.latitude_deg.Real(), input.entity.longitude_deg.Real(),
                                     input.entity.altitude_m.Real()};
    const bool has_fix = aircraft->hold && aircraft->hold->fix;
    intent.waypoints = {{here, has_fix ? NumbersOf(*aircraft->hold->fix) : here, intent.hold_speed_mps, "hold"}};
  }
  intent.max_speed_mps = 1.0;
  for (const PredictionWaypoint& leg : intent.waypoints) intent.max_speed_mps = MaxOf(intent.max_speed_mps, leg.speed_mps);
  return input;
}

std::optional<std::pair<PredictionInput, SampleContext>> PredictionSamples::Sample(ScenarioEngine& engine,
                                                                                   const std::string& entity_id,
                                                                                   const std::string& scenario_id, double epoch_s,
                                                                                   bool always) {
  std::optional<PredictionInput> input = Input(engine, entity_id, epoch_s);
  if (!input) return std::nullopt;
  const UamPredictionIntent& intent = input->intent;
  SampleContext context = ContextOf(*input, scenario_id);
  const auto* const kept = history_.Find(entity_id, context);
  std::optional<intelligence::prediction::PreviousFeatures> previous;
  if (kept && !kept->samples.empty()) previous.emplace(kept->samples.back().time_s, kept->samples.back().values);
  if (always || !previous || input->entity.state_time.Real() - previous->time_s >= kEveryS) {
    // The last time it really left the stand: not the planned time, the time of the selection or that of the wall.
    const LogLine left = intent.mission_id ? engine.LastEvent(intent.mission_id, "off_block") : nullptr;
    if (left) {
      const auto sample = intelligence::prediction::FeatureSample(input->entity, intent,
                                                                  engine.time_s - left->At("time_s").AsReal(), previous);
      if (sample) {
        const PredictionWaypoint& target = intent.waypoints.front();
        history_.Append(entity_id, context, input->entity.state_time.Real(), *sample,
                        {intent.target_index, target.start, target.end, target.speed_mps});
      }
    }
  }
  return std::pair(std::move(*input), std::move(context));
}

void PredictionSamples::Capture(ScenarioEngine& engine, double epoch_s, double now_s) {
  std::erase_if(watches_, [&](const Watch& watch) { return watch.until_s < now_s; });
  // Watched flights only: no extra step of the dynamics and no forecast here.
  for (const Watch& watch : watches_) Sample(engine, watch.entity_id, watch.scenario_id, epoch_s, false);
}

std::optional<LearnedInput> PredictionSamples::Learned(ScenarioEngine& engine, const std::string& entity_id,
                                                       const std::string& scenario_id, double epoch_s, double now_s) {
  auto sample = Sample(engine, entity_id, scenario_id, epoch_s, true);
  if (!sample) return std::nullopt;
  std::erase_if(watches_, [&](const Watch& watch) { return watch.entity_id == entity_id; });
  watches_.push_back({entity_id, scenario_id, now_s + kWatchS});
  if (watches_.size() > kMostWatched) watches_.erase(watches_.begin());
  auto& [input, context] = *sample;
  const auto window = [&](double step_s) { return history_.Window(entity_id, context, input.entity.state_time.Real(), step_s); };
  LearnedInput learned{{}, {}, window(0.4), window(1.2), {}};
  learned.long_window = learned.mid_window;
  learned.input = std::move(input);
  learned.context = std::move(context);
  return learned;
}

}  // namespace aerodt::solutions::aam::mission
