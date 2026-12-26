#include "aerodt/engine/live_twin/state_synchronization.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/live_twin/kinematics_motion.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin {

using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

void RequireMoment(double target_time) {
  if (!std::isfinite(target_time)) throw std::invalid_argument("Invalid synchronization time");
}

double CarrySeconds(const TwinEntity& entity, double target_time) {
  if (!entity.valid_until) return 0.0;
  const double valid_until = *entity.valid_until;
  return MaxOf(0.0, MinOf(target_time, valid_until) - MinOf(entity.state_time, valid_until));
}

CarriedMotion PredictedState(const TwinEntity& entity, double target_time, std::optional<double> turn_rate_dps,
                             bool extrapolate) {
  const double dt = extrapolate ? CarrySeconds(entity, target_time) : 0.0;
  if (dt == 0 || !entity.velocity_ecef_mps) return {entity.position_ecef_m, entity.velocity_ecef_mps};
  const Motion moved = AdvanceState(entity.position_ecef_m, *entity.velocity_ecef_mps,
                                    UpAt(entity.latitude_deg, entity.longitude_deg), turn_rate_dps, dt);
  return {moved.position_m, moved.velocity_mps};
}

TwinEntity AdvancePrevious(const TwinEntity& entity, Number target_time, std::optional<double> turn_rate_dps, bool extrapolate) {
  const CarriedMotion moved = PredictedState(entity, target_time, turn_rate_dps, extrapolate);
  const auto place = foundation::geodesy::FromEcef(moved.position_ecef_m);
  const double turned_s = extrapolate ? CarrySeconds(entity, target_time) : 0.0;
  TwinEntity next = entity;
  next.position_ecef_m = moved.position_ecef_m;
  next.velocity_ecef_mps = moved.velocity_ecef_mps;
  next.latitude_deg = place.latitude_deg;
  next.longitude_deg = place.longitude_deg;
  next.altitude_m = place.altitude_m;
  next.state_time = target_time;
  if (entity.kind == "aircraft" && turn_rate_dps.value_or(0.0) != 0 && turned_s != 0 && entity.heading_deg) {
    next.heading_deg = FloorModulo(*entity.heading_deg + *turn_rate_dps * turned_s, 360.0);
  }
  // A discontinuity marks the single tick where continuity changed; carrying an old prior forward is not a new discontinuity.
  next.discontinuity = false;
  if (!entity.valid_until || target_time.Real() > entity.valid_until->Real()) next.quality = "stale";
  // Carrying a state forward is what makes it an estimate. With the estimator off nothing is carried, so the state is still the
  // observation.
  if (entity.kind == "aircraft" && extrapolate) next.derivation = "estimated";
  return next;
}

std::optional<Number> BlendHeading(std::optional<Number> previous, std::optional<Number> candidate, double gain) {
  if (!previous || !candidate) return candidate;
  const double delta = FloorModulo(*candidate - *previous + 180, 360.0) - 180;
  return FloorModulo(*previous + gain * delta, 360.0);
}

LiveSynchronizer::LiveSynchronizer(std::shared_ptr<data::ingestion::AircraftPredictionHistory> history)
    : history_(std::move(history)) {}

std::optional<double> LiveSynchronizer::TurnRate(const std::string& entity_id) const {
  const std::scoped_lock locked(turns_lock_);
  const auto found = turns_dps_.find(entity_id);
  return found == turns_dps_.end() ? std::nullopt : std::optional(found->second);
}

std::map<std::string, double> LiveSynchronizer::TurnRates() const {
  const std::scoped_lock locked(turns_lock_);
  return {turns_dps_.begin(), turns_dps_.end()};
}

}  // namespace aerodt::engine::live_twin
