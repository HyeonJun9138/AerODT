#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <numbers>

namespace aerodt::digital_twin::simulation::actuation {

// Non-owning view of one loaded PMSM drive. The thrust and power tables
// share their axes, with blade pitch varying fastest. All speeds are
// propeller revolutions per second except the motor limit and kv (rpm/V).
// Keep the operation order, endpoint rules and 22 decisions of RotorDrive.
struct VariablePitchRotor {
  std::size_t rows, columns;
  const double *advance, *pitch, *ct, *cp;
  double diameter, diameter4, diameter5, gear, efficiency;
  double rpm_limit, kv, kt, resistance, friction, current_limit;

  bool Valid() const {
    return rows >= 2 && columns >= 2 && advance && pitch && ct && cp &&
           diameter > 0 && gear > 0 && efficiency > 0 && kv > 0 && kt > 0 && resistance > 0;
  }

  double Limit(double speed, double angle, double density, double voltage) const {
    const auto blade = Interval(pitch, columns, angle);
    const auto available = [&](double n) {
      const double rpm = n * gear * 60.;
      if (rpm > rpm_limit) return false;
      const double current = std::min((voltage - rpm / kv) / resistance, current_limit);
      const double power = Lookup(cp, speed / (n * diameter), blade) * density * n * n * diameter5;
      const double torque = std::max(0., power / kTwoPi) / (gear * efficiency);
      const double omega = n * gear * kTwoPi;
      return current >= (torque + friction * omega) / kt;
    };
    if (!available(1.e-3)) return 0.;
    double low = 0., high = rpm_limit / (60. * gear);
    if (available(high)) return high;
    for (int i = 0; i < kIterations; ++i) {
      const double mid = .5 * (low + high);
      if (available(mid)) low = mid;
      else high = mid;
    }
    return low;
  }

  double SpeedFor(double thrust, double speed, double angle, double density, double top) const {
    if (thrust <= 0 || top <= 0) return 0.;
    const auto blade = Interval(pitch, columns, angle);
    const auto force = [&](double n) {
      return Lookup(ct, speed / (n * diameter), blade) * density * n * n * diameter4;
    };
    if (force(top) <= thrust) return top;
    double low = 0., high = top;
    for (int i = 0; i < kIterations; ++i) {
      const double mid = .5 * (low + high);
      if (force(mid) < thrust) low = mid;
      else high = mid;
    }
    return .5 * (low + high);
  }

 private:
  static constexpr int kIterations = 22;
  static constexpr double kTwoPi = 2. * std::numbers::pi;
  struct Segment {
    std::size_t start;
    double fraction;
  };

  static Segment Interval(const double* axis, std::size_t size, double value) {
    value = std::max(axis[0], std::min(value, axis[size - 1]));
    const std::size_t i = std::lower_bound(axis + 1, axis + size, value) - axis - 1;
    return {i, (value - axis[i]) / (axis[i + 1] - axis[i])};
  }

  double Lookup(const double* table, double ratio, Segment blade) const {
    const auto row = Interval(advance, rows, ratio);
    const double t = row.fraction, u = blade.fraction;
    const double* v = table + row.start * columns + blade.start;
    return (1. - t) * (1. - u) * v[0] + t * (1. - u) * v[columns] +
           (1. - t) * u * v[1] + t * u * v[columns + 1];
  }
};

}  // namespace aerodt::digital_twin::simulation::actuation
