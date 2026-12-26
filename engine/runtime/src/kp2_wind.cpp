#include "aerodt/engine/runtime/kp2_wind.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::runtime {

using foundation::numeric::DivMod;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

int TicksPerControl(double dt_s) {
  const double ratio = std::isfinite(dt_s) && dt_s > 0.0 ? kKp2ControlStepS / dt_s : 0.0;
  const double whole = std::nearbyint(ratio);
  if (!std::isfinite(ratio) || ratio < 1.0 || std::abs(ratio - whole) > 1e-10 || whole > std::numeric_limits<int>::max()) {
    throw std::invalid_argument("물리 계산 주기가 20 ms 제어 주기를 정확히 나눠야 합니다.");
  }
  return static_cast<int>(whole);
}

PhysicsSteps StepsWithin(double dt_s, double remainder_s, double elapsed_s) {
  const double total = remainder_s + elapsed_s;
  const double steps = std::trunc(Quotient(total + 1e-12, dt_s));
  if (std::isnan(steps)) throw std::invalid_argument("cannot convert float NaN to integer");
  if (std::abs(steps) >= 9.0e18) throw std::overflow_error("too many steps of the plant");
  return {static_cast<std::int64_t>(steps), MaxOf(0.0, total - steps * dt_s)};
}

std::optional<GustProfile> GustProfileNamed(std::string_view name) {
  if (name == "steady") return GustProfile::kSteady;
  if (name == "gust") return GustProfile::kGust;
  if (name == "veer") return GustProfile::kVeer;
  return std::nullopt;
}

WindVelocity WindAt(const WindVelocity& base_mps, GustProfile profile, double time_s) {
  if (profile == GustProfile::kSteady || time_s <= 4.0) return base_mps;
  const auto [event, phase] = DivMod(time_s - 4.0, 24.0);
  // Four seconds to peak, four at peak, four to recover, twelve at baseline.
  const double ramp = MaxOf(0.0, MinOf(MinOf(1.0, phase / 4.0), (12.0 - phase) / 4.0));
  const double envelope = 0.5 * (1.0 - std::cos(kPi * ramp));
  const auto& [north, east, down] = base_mps;
  const double speed = 1.0 + 0.5 * envelope;
  if (profile == GustProfile::kGust) return {north * speed, east * speed, down};
  const double side = std::fmod(event, 2.0) == 0.0 ? envelope : -envelope;
  const double angle = Radians(45.0) * side;
  return {speed * (north * std::cos(angle) - east * std::sin(angle)), speed * (north * std::sin(angle) + east * std::cos(angle)),
          down - 0.2 * Hypot(north, east) * side};
}

double GustOf(const WindVelocity& base_mps, GustProfile profile) {
  constexpr double kPeakS = 10.0;  // of the first gust, and of every other one
  const WindVelocity peak = WindAt(base_mps, profile, kPeakS);
  return Hypot(peak[0] - base_mps[0], peak[1] - base_mps[1]);
}

WindVelocity Kp2Wind::At(double time_s, double agl_m) const {
  if (field) return field->AtHeight(time_s, agl_m);
  return WindAt(base_mps, GustProfileNamed(profile).value_or(GustProfile::kVeer), time_s);
}

void Kp2Wind::RequireForStart() const {
  if (!field && !GustProfileNamed(profile)) {
    throw std::invalid_argument("일정풍, 돌풍 또는 풍향 변화 돌풍을 선택하세요.");
  }
  if (!std::ranges::all_of(base_mps, [](double part) { return std::isfinite(part); })) {
    throw std::invalid_argument("북, 동, 하 방향 풍속이 필요합니다.");
  }
}

}  // namespace aerodt::engine::runtime
