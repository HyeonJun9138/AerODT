#include "aerodt/engine/dynamics/vdt/vdt_rotor_drive.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <variant>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;

constexpr double kTwoPi = 2.0 * kPi;
constexpr double kNoLimit = std::numeric_limits<double>::infinity();

// The correction on the rotor speed: proportional and integral, on the error as a share of the speed asked. The speed of a
// motor follows its voltage within one step of the plant (back EMF), so the loop gain of the proportional term is about
// kSpeedGain / throttle: at 0.6 it set the KP-2A front pair swinging +-25 % in thrust every other step in the cruise
// (2026-12-09). The feedforward carries the speed and these only trim it.
constexpr double kSpeedGain = 0.1;
constexpr double kSpeedIntegralPerS = 4.0;
constexpr double kIntegralLimit = 0.25;

constexpr int kSearchSteps = 22;
constexpr double kScheduleStepMps = 1.0;
constexpr double kScheduleTopMps = 90.0;
constexpr double kPitchStepDeg = 0.5;

// Zero, or another value, stands in for a missing row, for a text and for what is not a number.
[[nodiscard]] double Rating(const ParameterTable& table, std::string_view name, double missing = 0.0) {
  const ParameterTable::Value* const value = table.Find(name);
  const double* const number = value ? std::get_if<double>(value) : nullptr;
  return number && !std::isnan(*number) ? *number : missing;
}

[[nodiscard]] double OrElse(double value, double instead) { return value != 0.0 ? value : instead; }

[[nodiscard]] double SmallestAboveZero(std::initializer_list<double> values, double without) {
  std::optional<double> smallest;
  for (const double value : values) {
    if (value > 0) smallest = smallest ? MinOf(*smallest, value) : value;
  }
  return smallest.value_or(without);
}

[[nodiscard]] bool StrictlyAscending(const std::vector<double>& axis) {
  return std::ranges::all_of(axis, [](double node) { return std::isfinite(node); }) &&
         std::ranges::adjacent_find(axis, [](double a, double b) { return a >= b; }) == axis.end();
}

[[nodiscard]] bool ShareAxes(const LookupTable& first, const LookupTable& second) {
  return first.Kind() == LookupTable::Shape::kSurface && second.Kind() == LookupTable::Shape::kSurface && first.Answers() &&
         second.Answers() && first.XAxis() == second.XAxis() && first.YAxis() == second.YAxis() &&
         StrictlyAscending(first.XAxis()) && StrictlyAscending(first.YAxis());
}

}  // namespace

RotorDrive::RotorDrive(std::shared_ptr<const DriveDatabase> database) : database_(std::move(database)) {
  const ParameterTable& motor = database_->motor;
  const ParameterTable& inverter = database_->inverter;
  const ParameterTable& propeller = database_->propeller;
  speed_constant_rpm_per_v_ = Rating(motor, "kv");
  resistance_ohm_ = Rating(motor, "resistance");
  torque_constant_nm_per_a_ = Rating(motor, "kt");
  gear_ratio_ = OrElse(Rating(propeller, "gear_ratio", 1.0), 1.0);
  diameter_m_ = Rating(propeller, "diameter");
  diameter_4_ = Power(diameter_m_, 4);
  diameter_5_ = Power(diameter_m_, 5);
  const double peak_current_a = OrElse(Rating(motor, "current_peak"), kNoLimit);
  if (database_->kind == MotorKind::kPmsm) {
    gear_efficiency_ = OrElse(Rating(motor, "gear_efficiency", 1.0), 1.0);
    friction_nm_s_ = Rating(motor, "fric_coeff");
    current_limit_a_ = MinOf(peak_current_a, OrElse(Rating(inverter, "current_max"), kNoLimit));
    voltage_cap_v_ = SmallestAboveZero({Rating(inverter, "voltage_nominal"), Rating(motor, "voltage_max")}, kNoLimit);
  } else {
    idle_current_a_ = Rating(motor, "current_idle");
    current_limit_a_ = peak_current_a;
    voltage_cap_v_ = kNoLimit;
    controller_resistance_ohm_ = Rating(inverter, "resistance");
  }
  motor_speed_max_rpm_ = SmallestAboveZero({Rating(propeller, "max_rpm") * gear_ratio_, Rating(motor, "rpm_max")}, 1e5);
  if (speed_constant_rpm_per_v_ == 0.0 || torque_constant_nm_per_a_ == 0.0 || diameter_m_ == 0.0 ||
      resistance_ohm_ + controller_resistance_ohm_ == 0.0) {
    throw std::invalid_argument("VDT 전동기의 kv, kt, 저항과 프로펠러 지름을 확인하세요.");
  }
  const LookupTable& thrust = database_->thrust_coefficient;
  const LookupTable& power = database_->power_coefficient;
  if (database_->kind != MotorKind::kPmsm || !ShareAxes(thrust, power)) return;
  search_ = {.rows = thrust.XAxis().size(),
             .columns = thrust.YAxis().size(),
             .advance = thrust.XAxis().data(),
             .pitch = thrust.YAxis().data(),
             .ct = thrust.Values().data(),
             .cp = power.Values().data(),
             .diameter = diameter_m_,
             .diameter4 = diameter_4_,
             .diameter5 = diameter_5_,
             .gear = gear_ratio_,
             .efficiency = gear_efficiency_,
             .rpm_limit = motor_speed_max_rpm_,
             .kv = speed_constant_rpm_per_v_,
             .kt = torque_constant_nm_per_a_,
             .resistance = resistance_ohm_,
             .friction = friction_nm_s_,
             .current_limit = current_limit_a_};
  if (!search_->Valid()) search_.reset();
}

// ---- steady relations ---------------------------------------------------------------------------------------------------

double RotorDrive::ThrustN(double speed_rps, const RotorPoint& point) const {
  if (speed_rps <= 0.0) return 0.0;
  const double coefficient =
      database_->thrust_coefficient.At(point.inflow_mps / (speed_rps * diameter_m_), point.blade_pitch_deg);
  return coefficient * point.air_density_kg_m3 * speed_rps * speed_rps * diameter_4_;
}

double RotorDrive::LoadTorqueNm(double speed_rps, const RotorPoint& point) const {
  if (speed_rps <= 0.0) return 0.0;
  const double coefficient =
      database_->power_coefficient.At(point.inflow_mps / (speed_rps * diameter_m_), point.blade_pitch_deg);
  const double torque = coefficient * point.air_density_kg_m3 * speed_rps * speed_rps * diameter_5_ / kTwoPi;
  return MaxOf(0.0, torque) / (gear_ratio_ * gear_efficiency_);
}

double RotorDrive::CurrentA(double speed_rps, const RotorPoint& point) const {
  const double omega = speed_rps * gear_ratio_ * kTwoPi;
  return (LoadTorqueNm(speed_rps, point) + friction_nm_s_ * omega) / torque_constant_nm_per_a_ + idle_current_a_;
}

double RotorDrive::SupplyV(double bus_voltage_v) const {
  return voltage_cap_v_ < bus_voltage_v ? voltage_cap_v_ : bus_voltage_v;
}

double RotorDrive::Feedforward(double speed_rps, const RotorPoint& point, double bus_voltage_v) const {
  if (speed_rps <= 0.0 || bus_voltage_v <= 1e-6) return 0.0;
  const double current_a = MinOf(CurrentA(speed_rps, point), current_limit_a_);
  double motor_v = speed_rps * gear_ratio_ * 60.0 / speed_constant_rpm_per_v_ + resistance_ohm_ * current_a;
  if (database_->kind == MotorKind::kBldc) motor_v += controller_resistance_ohm_ * current_a;
  const double supply_v = SupplyV(bus_voltage_v);
  return supply_v > 1e-6 ? motor_v / supply_v : 0.0;
}

bool RotorDrive::Holds(double speed_rps, const RotorPoint& point, const DriveSupply& supply) const {
  const double motor_rpm = speed_rps * gear_ratio_ * 60.0;
  if (motor_rpm > motor_speed_max_rpm_) return false;
  const double voltage_v = supply.throttle_limit * SupplyV(supply.bus_voltage_v);
  const double current_a =
      (voltage_v - motor_rpm / speed_constant_rpm_per_v_) / (resistance_ohm_ + controller_resistance_ohm_);
  return MinOf(current_a, current_limit_a_) >= CurrentA(speed_rps, point);
}

double RotorDrive::MaxSpeedRps(const RotorPoint& point, const DriveSupply& supply) const {
  if (search_) {
    if (!(supply.throttle_limit > 0.0)) return 0.0;
    return search_->Limit(point.inflow_mps, point.blade_pitch_deg, point.air_density_kg_m3,
                          supply.throttle_limit * SupplyV(supply.bus_voltage_v));
  }
  if (supply.throttle_limit <= 0.0 || !Holds(1e-3, point, supply)) return 0.0;
  double low = 0.0;
  double high = motor_speed_max_rpm_ / (60.0 * gear_ratio_);
  if (Holds(high, point, supply)) return high;
  for (int i = 0; i < kSearchSteps; ++i) {
    const double middle = 0.5 * (low + high);
    (Holds(middle, point, supply) ? low : high) = middle;
  }
  return low;
}

double RotorDrive::SpeedForRps(double thrust_n, const RotorPoint& point, double top_rps) const {
  if (search_) {
    return search_->SpeedFor(thrust_n, point.inflow_mps, point.blade_pitch_deg, point.air_density_kg_m3, top_rps);
  }
  if (thrust_n <= 0.0 || top_rps <= 0.0) return 0.0;
  if (ThrustN(top_rps, point) <= thrust_n) return top_rps;
  double low = 0.0;
  double high = top_rps;
  for (int i = 0; i < kSearchSteps; ++i) {
    const double middle = 0.5 * (low + high);
    (ThrustN(middle, point) < thrust_n ? low : high) = middle;
  }
  return 0.5 * (low + high);
}

// ---- in flight ----------------------------------------------------------------------------------------------------------

double RotorDrive::CapacityN(const RotorPoint& point, const DriveSupply& supply) {
  capacity_ = {point, supply, MaxSpeedRps(point, supply)};
  return ThrustN(capacity_->speed_rps, point);
}

void RotorDrive::Demand(double thrust_n, const RotorPoint& point, const DriveSupply& supply) {
  target_thrust_n_ = MaxOf(0.0, thrust_n);
  // The bound the allocation worked with counts once, and only for the same condition.
  const bool known = capacity_ && capacity_->point == point && capacity_->supply == supply;
  const double top_rps = known ? capacity_->speed_rps : MaxSpeedRps(point, supply);
  capacity_.reset();
  target_rps_ = SpeedForRps(target_thrust_n_, point, top_rps);
}

double RotorDrive::Advance(double measured_rps, const RotorPoint& point, const DriveSupply& supply, double step_s) {
  if (target_rps_ <= 0.0 || supply.throttle_limit <= 0.0) {
    integral_ *= 0.9;
    throttle_ = 0.0;
    limited_ = false;
    return 0.0;
  }
  const double base = Feedforward(target_rps_, point, supply.bus_voltage_v);
  const double error = (target_rps_ - measured_rps) / MaxOf(target_rps_, 1e-6);
  const double wanted = base + kSpeedGain * error + integral_;
  const double top = MinOf(1.0, supply.throttle_limit);
  // Integrates only while the throttle can still move the way the error asks.
  if (!((wanted >= top && error > 0) || (wanted <= 0.0 && error < 0))) {
    integral_ = MinOf(MaxOf(integral_ + kSpeedIntegralPerS * error * step_s, -kIntegralLimit), kIntegralLimit);
  }
  throttle_ = MinOf(MaxOf(wanted, 0.0), top);
  limited_ = wanted >= top;
  return throttle_;
}

void RotorDrive::Reset() {
  capacity_.reset();
  integral_ = target_rps_ = target_thrust_n_ = throttle_ = 0.0;
  limited_ = false;
}

// ---- the blades ---------------------------------------------------------------------------------------------------------

PitchSchedule::PitchSchedule(RotorDrive& drive, double lowest_deg, double highest_deg, double bus_voltage_v)
    : lowest_deg_(lowest_deg) {
  if (highest_deg <= lowest_deg) return;
  const std::int64_t pitches = foundation::numeric::RoundToInteger((highest_deg - lowest_deg) / kPitchStepDeg) + 1;
  for (double speed_mps = 0.0; speed_mps <= kScheduleTopMps + 1e-9; speed_mps += kScheduleStepMps) {
    double best_deg = lowest_deg;
    std::optional<double> most_n;
    for (std::int64_t k = 0; k < pitches; ++k) {
      const double pitch_deg = lowest_deg + static_cast<double>(k) * kPitchStepDeg;
      const double thrust_n = drive.CapacityN({speed_mps, pitch_deg, kSeaLevelAirDensity}, {bus_voltage_v});
      if (!most_n || thrust_n > *most_n) {
        most_n = thrust_n;
        best_deg = pitch_deg;
      }
    }
    pitches_deg_.push_back(best_deg);
  }
}

double PitchSchedule::At(double inflow_mps) const {
  if (pitches_deg_.empty()) return lowest_deg_;
  const double last = static_cast<double>(pitches_deg_.size()) - 1.0;
  const double place = MinOf(MaxOf(inflow_mps / kScheduleStepMps, 0.0), last);
  const auto i = static_cast<std::size_t>(place);
  if (i + 1 >= pitches_deg_.size()) return pitches_deg_.back();
  const double share = place - static_cast<double>(i);
  return pitches_deg_[i] + share * (pitches_deg_[i + 1] - pitches_deg_[i]);
}

}  // namespace aerodt::engine::dynamics::vdt
