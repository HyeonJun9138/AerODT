#include "aerodt/engine/simulation/mission_phases.hpp"

#include <algorithm>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;

const Geodetic& PointAt(const std::vector<Geodetic>& points, std::size_t at) {
  if (at >= points.size()) throw std::out_of_range("list index out of range");
  return points[at];
}

double Durations(const PhaseList& phases, std::size_t count) {
  std::vector<double> durations;
  durations.reserve(count);
  for (std::size_t at = 0; at < count; ++at) durations.push_back(phases[at]->duration_s);
  return foundation::numeric::Sum(durations);
}

}  // namespace

Phase::Phase(std::string_view stage_text, std::string label_text, std::vector<Geodetic> path, double duration, double speed,
             PhaseDetail facts)
    : stage(models::StageOf(stage_text)),
      stage_name(stage_text),
      label(std::move(label_text)),
      points(std::move(path)),
      duration_s(MaxOf(0.0, duration)),
      speed_mps(speed),
      detail(std::move(facts)) {
  marks.reserve(std::max<std::size_t>(1, points.size()));
  marks.push_back(0.0);
  double total = 0.0;
  for (std::size_t at = 1; at < points.size(); ++at) {
    total += foundation::geodesy::GreatCircleDistance(points[at - 1], points[at]);
    marks.push_back(total);
  }
  distance_m = total;
}

PhasePose Phase::At(double elapsed_s) const {
  if (points.size() == 1) return {points[0], std::nullopt};
  double fraction = duration_s <= 0 ? 0.0 : MinOf(1.0, MaxOf(0.0, elapsed_s / duration_s));
  if (detail.ground_motion) fraction = detail.ground_motion->At(elapsed_s).fraction;
  return AtFraction(fraction, elapsed_s);
}

PhasePose Phase::AtFraction(double fraction, double elapsed_s) const {
  if (points.size() == 1) return {points[0], std::nullopt};
  const double wanted = distance_m * fraction;
  // A vertical or hovering phase covers no ground: the height moves instead.
  if (distance_m <= 0.0) {
    const Geodetic& first = PointAt(points, 0);
    const Geodetic& last = points.back();
    return {{first.latitude_deg, first.longitude_deg, first.altitude_m + (last.altitude_m - first.altitude_m) * fraction},
            std::nullopt};
  }
  // The first mark at or past the wanted distance, or the last segment.
  const auto index = static_cast<std::size_t>(std::lower_bound(marks.begin() + 1, marks.end() - 1, wanted) - marks.begin());
  const Geodetic& start = points[index - 1];
  const Geodetic& end = points[index];
  const double span = marks[index] - marks[index - 1];
  const double share = span <= 0 ? 0.0 : (wanted - marks[index - 1]) / span;
  PhasePose pose{{start.latitude_deg + (end.latitude_deg - start.latitude_deg) * share,
                  start.longitude_deg + (end.longitude_deg - start.longitude_deg) * share,
                  start.altitude_m + (end.altitude_m - start.altitude_m) * share},
                 std::nullopt};
  pose.heading_deg = detail.ground_motion ? detail.ground_motion->HeadingAt(fraction, elapsed_s)
                                          : foundation::geodesy::InitialBearing(start.latitude_deg, start.longitude_deg,
                                                                                end.latitude_deg, end.longitude_deg);
  return pose;
}

Route::Route(RouteKey identity, PhaseList stretches, std::shared_ptr<const RouteEnd> to, std::shared_ptr<const RouteEnd> from,
             std::optional<std::string> model)
    : key(std::move(identity)),
      phases(std::move(stretches)),
      arrival(std::move(to)),
      departure(std::move(from)),
      flight_model(std::move(model)) {
  for (std::size_t at = 0; at < phases.size(); ++at) {
    const auto stage = phases[at]->stage;
    if (stage == FlightStage::kLanding && !landing_index) landing_index = at;
    if (stage == FlightStage::kDescent || stage == FlightStage::kCruise || stage == FlightStage::kClimb) descent_index = at;
  }
  std::vector<double> lengths;
  lengths.reserve(phases.size());
  for (const auto& phase : phases) lengths.push_back(phase->distance_m);
  distance_m = foundation::numeric::Sum(lengths);
  duration_s = Durations(phases, phases.size());
}

double Route::ElapsedAt(std::int64_t index, double elapsed_s) const {
  const auto count = std::clamp<std::int64_t>(index, 0, static_cast<std::int64_t>(phases.size()));
  return Durations(phases, static_cast<std::size_t>(count)) + MaxOf(0.0, elapsed_s);
}

double Route::ShareAt(std::int64_t index, double elapsed_s) const {
  if (duration_s <= 0) return index >= static_cast<std::int64_t>(phases.size()) ? 1.0 : 0.0;
  return MinOf(1.0, MaxOf(0.0, ElapsedAt(index, elapsed_s) / duration_s));
}

double Route::RemainingToTouchdown(std::int64_t index, double elapsed_s) const {
  if (!landing_index || index > static_cast<std::int64_t>(*landing_index)) return 0.0;
  if (index < 0) throw std::out_of_range("no such phase");
  auto at = static_cast<std::size_t>(index);
  double total = MaxOf(0.0, phases[at]->duration_s - elapsed_s);
  for (++at; at <= *landing_index; ++at) total += phases[at]->duration_s;
  return total;
}

}  // namespace aerodt::engine::simulation
