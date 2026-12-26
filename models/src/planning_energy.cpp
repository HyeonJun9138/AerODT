#include "aerodt/models/planning_energy.hpp"

#include <algorithm>
#include <array>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::MaxOf;

struct EnergyCurve {
  double capacity_kwh;
  double intercept_kwh;
  double slope_kwh_per_s;
  double residual_kwh;  // the P80 of what flights took beyond the line
};

// The air taxi, KP-2A and AMVLab, fitted when they were the 4, 6 and 8-seat classes.
constexpr std::array<EnergyCurve, 3> kEnergyCurves{{
    {110.0, 41.92, 0.0438, 4.88},
    {150.0, 75.82, 0.0200, 9.35},
    {200.0, 83.61, 0.0333, 14.26},
}};

constexpr double kLongestChargeS = 6 * 3600.0;
constexpr int kHalvings = 44;  // of six hours: a nanosecond
constexpr double kSocTolerancePct = 1e-7;

}  // namespace

double EstimateFlightKwh(const EnergyProfile& pack, double airborne_reference_s) {
  const auto fitted = std::find_if(kEnergyCurves.begin(), kEnergyCurves.end(),
                                   [&](const EnergyCurve& curve) { return curve.capacity_kwh == pack.capacity_kwh; });
  const EnergyCurve& curve = fitted == kEnergyCurves.end() ? kEnergyCurves.front() : *fitted;
  const double fitted_kwh =
      curve.intercept_kwh + curve.slope_kwh_per_s * MaxOf(0.0, airborne_reference_s) + curve.residual_kwh;
  return MaxOf(0.0, fitted_kwh * pack.capacity_kwh / curve.capacity_kwh);
}

std::optional<double> ChargeWaitSeconds(const EnergyProfile& pack, double soc_pct, double required_pct) {
  if (required_pct <= soc_pct) return 0.0;
  if (required_pct > pack.charge_target_pct + kSocTolerancePct) return std::nullopt;
  const auto soc_after = [&](double seconds) { return ChargeStep(pack, soc_pct, seconds).soc_pct; };
  if (soc_after(kLongestChargeS) + kSocTolerancePct < required_pct) return std::nullopt;
  double low = 0.0;
  double high = kLongestChargeS;
  for (int i = 0; i < kHalvings; ++i) {
    const double middle = (low + high) / 2;
    (soc_after(middle) < required_pct ? low : high) = middle;
  }
  return high;
}

}  // namespace aerodt::models
