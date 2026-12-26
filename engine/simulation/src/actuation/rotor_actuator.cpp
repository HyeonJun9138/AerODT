#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"

#include "aerodt/engine/simulation/actuation/settled_nacelle.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <stdexcept>

namespace aerodt::engine::simulation::actuation {
namespace {

constexpr double kBaseAirDensityKgM3 = 1.225;
constexpr double kTurn = 2.0 * std::numbers::pi;

void RequirePrediction(double control, double density_ratio, const foundation::math::Quaternion& rotation) {
  if (!std::isfinite(control) || control < 0.0 || control > 1.0 ||
      !std::isfinite(density_ratio) || density_ratio < 0.0 || !rotation.IsFinite()) {
    throw std::invalid_argument("Rotor prediction input is invalid.");
  }
}

}  // namespace

RotorActuator::RotorActuator(RotorParameters parameters)
    : parameters_(parameters), lag_(parameters.smoothing_time_constant_s) {
  const double normal_norm = parameters_.normal_rotor.Norm();
  if (normal_norm <= 1e-12 || !parameters_.normal_rotor.IsFinite()) {
    throw std::invalid_argument("Rotor normal must be finite and non-zero.");
  }
  if (parameters_.tilt_hinge_body_m && !parameters_.tilt_hinge_body_m->IsFinite())
    throw std::invalid_argument("Rotor tilt hinge must be finite.");
  if (parameters_.coefficient_of_thrust < 0.0 ||
      parameters_.coefficient_of_torque < 0.0 || parameters_.max_rpm < 0.0 ||
      parameters_.propeller_diameter_m < 0.0 ||
      parameters_.smoothing_time_constant_s < 0.0) {
    throw std::invalid_argument("Rotor parameters cannot be negative.");
  }
  parameters_.normal_rotor = parameters_.normal_rotor / normal_norm;
  const double revolutions_per_second = parameters_.max_rpm / 60.0;
  const double angular_speed = revolutions_per_second * 2.0 * std::numbers::pi;
  max_speed_squared_ = angular_speed * angular_speed;
  max_thrust_n_ = parameters_.coefficient_of_thrust * kBaseAirDensityKgM3 *
                  revolutions_per_second * revolutions_per_second *
                  std::pow(parameters_.propeller_diameter_m, 4);
  max_torque_nm_ = parameters_.coefficient_of_torque * kBaseAirDensityKgM3 *
                   revolutions_per_second * revolutions_per_second *
                   std::pow(parameters_.propeller_diameter_m, 5) /
                   (2.0 * std::numbers::pi);
  const auto hinge = parameters_.tilt_hinge_body_m.value_or(parameters_.position_body_m);
  settles_ = settled::MayBeTakenAsUpright(parameters_.normal_rotor, hinge, parameters_.position_body_m - hinge, max_thrust_n_, max_torque_nm_);
  settled_ = settles_;
}

void RotorActuator::Reset() {
  filtered_control_ = 0.0;
  angle_rad_ = 0.0;
  faulted_ = false;
  given_tilt_ = tilt_rotation_ = {};
  nacelle_.reset();
  settled_ = settles_;
  air_density_ratio_ = 1.0;
}

void RotorActuator::SetTilt(
    const foundation::math::Quaternion& body_rotation_from_rotor) {
  if (foundation::math::SameBits(body_rotation_from_rotor, given_tilt_)) return;  // a nacelle at rest
  tilt_rotation_ = body_rotation_from_rotor.Normalized();
  given_tilt_ = body_rotation_from_rotor;
  nacelle_.reset();
  settled_ = settles_ && settled::IsSettled(tilt_rotation_);
}

RotorActuator::Nacelle RotorActuator::NacelleAt(const foundation::math::Quaternion& rotation) const {
  Nacelle nacelle{.rotation = foundation::math::UnitRotation(rotation), .hub_body_m = parameters_.position_body_m};
  if (const auto& hinge = parameters_.tilt_hinge_body_m)
    nacelle.hub_body_m = *hinge + nacelle.rotation.Of(parameters_.position_body_m - *hinge);
  return nacelle;
}

void RotorActuator::SetAirDensityRatio(double ratio) {
  if (!std::isfinite(ratio) || ratio < 0.0) {
    throw std::invalid_argument("Rotor air density ratio is invalid.");
  }
  air_density_ratio_ = ratio;
}

void RotorActuator::SetFaulted(bool faulted) noexcept { faulted_ = faulted; }

RotorOutput RotorActuator::Update(double control, std::chrono::nanoseconds step, Loads loads) {
  const double dt = std::chrono::duration<double>(step).count();
  if (!std::isfinite(control) || dt <= 0.0) {
    throw std::invalid_argument("Rotor update input is invalid.");
  }
  const double clamped = std::clamp(control, 0.0, 1.0);
  filtered_control_ = lag_.Follow(filtered_control_, clamped, dt);

  const double running = Running();
  RequirePrediction(running, air_density_ratio_, tilt_rotation_);
  if (!nacelle_) nacelle_ = NacelleAt(tilt_rotation_);  // refuses a rotation that is left without length
  auto output = SteadyOutput(running, loads == Loads::exact ? *nacelle_ : Nacelle{.hub_body_m = nacelle_->hub_body_m}, air_density_ratio_);
  angle_rad_ += output.rotating_speed_radps * dt * static_cast<int>(parameters_.turning_direction);
  if (!(std::abs(angle_rad_) < kTurn)) angle_rad_ = std::fmod(angle_rad_, kTurn);  // which leaves smaller ones as they are
  if (angle_rad_ < 0.0) angle_rad_ += kTurn;

  output.filtered_control = filtered_control_;
  output.angle_rad = angle_rad_;
  return output;
}

double RotorActuator::MaxThrustN() const noexcept { return max_thrust_n_; }
double RotorActuator::MaxTorqueNm() const noexcept { return max_torque_nm_; }

RotorOutput RotorActuator::PredictSteadyOutput(
    double control, const foundation::math::Quaternion& rotation,
    double density_ratio) const {
  RequirePrediction(control, density_ratio, rotation);
  return SteadyOutput(control, NacelleAt(rotation), density_ratio);
}

RotorOutput RotorActuator::SteadyOutput(double control, const Nacelle& nacelle, double density_ratio) const {
  const double thrust = control * max_thrust_n_;
  const double torque = control * max_torque_nm_ *
                        static_cast<int>(parameters_.turning_direction);
  const double speed = std::sqrt(control * max_speed_squared_);
  return {.filtered_control = control,
          .rotating_speed_radps = speed,
          .thrust_n = thrust * density_ratio,
          .reaction_torque_nm = torque * density_ratio,
          .power_w = std::abs(torque * density_ratio * speed),
          .position_body_m = nacelle.hub_body_m,
          .force_body_n = nacelle.rotation.Of(parameters_.normal_rotor * thrust * density_ratio),
          .torque_body_nm = nacelle.rotation.Of(parameters_.normal_rotor * torque * density_ratio)};
}

contracts::Wrench AggregateRotorWrench(
    const RotorOutput* outputs, std::size_t count,
    const foundation::math::Quaternion& body_to_ned) {
  RotorWrenchSum sum;
  for (std::size_t i = 0; i < count; ++i) sum.Add(outputs[i]);
  return sum.Resolve(body_to_ned);
}

}  // namespace aerodt::engine::simulation::actuation
