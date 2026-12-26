#include "aerodt/engine/control/electric_design.hpp"

#include <algorithm>
#include <cmath>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::control {

using foundation::math::Vector3;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::records::Json;
using models::electric_lab::DesignMotor;
using models::electric_lab::DesignReport;
using models::electric_lab::ElectricDesign;

namespace {

// The weights of the mixer's rows: the moments about roll and pitch and the lift come before the thrust ahead and the yaw.
constexpr DesignController::Wrench kRowWeights{1.5, 9., 10., 10., 2.};
constexpr double kGamma = 120.;

// Of a wanted moment, the part the surfaces leave to the drives.
double Remainder(double wanted, double trim, double limit) {
  using foundation::numeric::LargerOf;
  using foundation::numeric::SmallerOf;
  return wanted - SmallerOf(LargerOf(wanted - trim, -limit), limit);
}

}  // namespace

double HeldWithin(double value, double limit) { return MinOf(limit, MaxOf(-limit, value)); }

double WrappedHeading(double heading_rad) { return foundation::numeric::FloorModulo(heading_rad + kPi, 2 * kPi) - kPi; }

double SmoothShare(double share) {
  const double x = MaxOf(0., MinOf(1., share));
  return x * x * (3. - 2. * x);
}

DesignGains GainsOf(const ElectricDesign& design, const Vector3& inertia_kgm2) {
  // Match a damped second order response. Inertia multiplies angular acceleration before allocation. Keep crossover below the
  // identified motor lag bandwidth.
  const double lag = MinOf(.15, .027 + .035 * design.diameter_m);
  const double omega = design.response * MinOf(10., .72 / lag);
  const Vector3 w{omega, .93 * omega, .61 * omega};
  const double damping = 2 * design.damping;
  const Vector3& inertia = inertia_kgm2;
  return {.kp = {inertia.x * w.x * w.x, inertia.y * w.y * w.y, inertia.z * w.z * w.z},
          .kd = {damping * inertia.x * w.x, damping * inertia.y * w.y, damping * inertia.z * w.z},
          .omega_radps = omega,
          .lag_s = lag,
          .velocity_gain = design.velocity_gain};
}

Json DesignGains::ToRecord() const {
  return Json::Object({{"kp", Json::Array({kp.x, kp.y, kp.z})},
                       {"kd", Json::Array({kd.x, kd.y, kd.z})},
                       {"omega", omega_radps},
                       {"lag_s", lag_s},
                       {"velocity_gain", velocity_gain}});
}

DesignController::DesignController(const ElectricDesign& design, const DesignReport& report, double heading_rad)
    : design_(design),
      wing_(report.coefficients),
      surfaces_(report.derivatives),
      stall_mps_(report.wingborne ? report.wingborne->stall_mps : 0.),
      weight_n_(9.80665 * design.mtow_kg),
      gains_(GainsOf(design, report.geometry.inertia_kgm2)),
      scale_{1., 1., 2. / design.span_m, 2. / MaxOf(design.length_m, .32 * design.span_m), 3. / design.span_m},
      heading_(heading_rad) {
  for (const DesignMotor& motor : report.geometry.motors) {
    arms_.push_back({motor.x_m - report.geometry.cg_m, motor.y_m, -motor.z_m, motor.spin * .024 * design.diameter_m});
  }
  const std::size_t n = arms_.size();
  forward_.assign(n, 0.);
  upward_.assign(n, 1.);
  if (design.drives.pusher) {
    forward_.back() = 1.;
    upward_.back() = 0.;
  }
  effect_.assign(scale_.size() * n, 0.);
  scaled_effect_.resize(effect_.size());
  preferred_.resize(n);
  lower_.assign(n, 0.);
}

DesignController::Goal DesignController::Steer(double dt_s, const VelocityDemand& demand, const Motion& motion) {
  const double dt = dt_s;
  const auto& [roll, pitch, yaw] = motion.attitude_rad;
  const Vector3& velocity = motion.velocity_ned_mps;
  const Vector3& air = motion.air_force_n;
  const double airspeed = motion.airspeed_mps;
  // Do not wind up a heading demand when the available reaction torque is exhausted.
  heading_ = WrappedHeading(yaw + HeldWithin(WrappedHeading(heading_ - yaw) + Radians(demand.yaw_rate_deg_s) * dt, .34));
  const double gain = gains_.velocity_gain;
  const double cy = std::cos(yaw), sy = std::sin(yaw);
  const double dvn = demand.north_mps - velocity.x, dve = demand.east_mps - velocity.y;
  const double ax = HeldWithin(gain * (cy * dvn + sy * dve), 3.8);
  const double ay = HeldWithin(gain * (cy * dve - sy * dvn), 4.1);
  const double dz = demand.climb_mps + velocity.z;
  trim_ = HeldWithin(trim_ + dz * dt * .62, 1.6);
  const double az = HeldWithin(2.05 * gain * dz + trim_, 5.2);
  const double mass = design_.mtow_kg;
  const double up = weight_n_ + az * mass;
  const double desired_roll = HeldWithin(std::atan2(ay - air.y / mass, 9.81), .42);
  const double forward = ax * mass - air.x;
  double desired_pitch = HeldWithin(-std::atan2(forward, MaxOf(up, .5 * weight_n_)), .55);
  double wing_mix = 0.;
  if (design_.area_m2 > 0) {
    const double qs = .5 * motion.rho_kgpm3 * Power(MaxOf(airspeed, 0.), 2) * design_.area_m2;
    // Keep vertical authority until the wing has a margin above stall.
    wing_mix = SmoothShare((airspeed / stall_mps_ - .60) / .80);
    // Adjust the angle of attack as the wing takes load, leaving the rest to the rotors.
    const double cl = MinOf(.84 * wing_.max_lift, MaxOf(0., up * wing_mix / MaxOf(qs, .01) / MaxOf(.82, std::cos(roll))));
    // Incidence follows the air mass. Altitude feedback above stays ground-referenced, even in a sustained updraft.
    const double flight_angle = std::atan2(motion.wind_down_mps - velocity.z, MaxOf(5., airspeed));
    const double pitch_trim = (cl - wing_.lift_at_zero_alpha) / wing_.lift_slope + flight_angle;
    const double brake = MinOf(.40, MaxOf(0., -forward / weight_n_));
    desired_pitch = (1 - wing_mix) * brake + wing_mix * HeldWithin(pitch_trim, .25);
  }
  const double slew = MinOf(1., dt / (gains_.lag_s * 1.35));
  command_roll_ += HeldWithin((desired_roll - command_roll_) * slew, dt * 1.15);
  command_pitch_ += HeldWithin((desired_pitch - command_pitch_) * slew, dt * .94);
  const Vector3 &kp = gains_.kp, &kd = gains_.kd, &rates = motion.rates_radps;
  Vector3 moment{kp.x * (command_roll_ - roll) - kd.x * rates.x,    //
                 kp.y * (command_pitch_ - pitch) - kd.y * rates.y,  //
                 kp.z * WrappedHeading(heading_ - yaw) - kd.z * rates.z};
  moment.z += kd.z * Radians(demand.yaw_rate_deg_s);
  moment_request_ = moment - motion.air_moment_nm;
  // aerodynamic servo limits are finite and scale with dynamic pressure
  const double authority = Power(MaxOf(0., airspeed), 2) * .5 * motion.rho_kgpm3 * design_.area_m2;
  surface_limits_ = {authority * (surfaces_.roll_control * design_.span_m), authority * surfaces_.pitch_control_m,
                     authority * (surfaces_.yaw_control * design_.span_m)};
  const double cp = std::cos(pitch), sp = std::sin(pitch);
  const double x = MaxOf(0., forward * cp + (up + air.z) * sp);
  const double vertical = MaxOf(0., ((up + air.z) * cp - forward * sp) / MaxOf(.72, std::cos(roll)));
  double tilt = motion.tilt_rad;
  const auto& drives = design_.drives;
  if (drives.tilt_count) {
    const double supported = MaxOf(vertical, up * (1 - wing_mix));
    double target = std::atan2(x, supported * (static_cast<double>(drives.tilt_count) / drives.lift_count));
    target = MinOf(target, Radians(46. + 44. * SmoothShare((airspeed / stall_mps_ - .92) / .40)));
    if (forward < 0) target = 0.;
    tilt += HeldWithin(target - tilt, Radians(design_.tilt_rate) * dt);
  }
  // Reserve elevator authority for the thrust line above the centre of mass.
  const double thrust_line_trim = (drives.pusher ? arms_.back() : arms_.front()).down_m * x;
  return {.tilt_rad = tilt,
          .wrench = {x, vertical, Remainder(moment_request_.x, 0., surface_limits_.x),
                     Remainder(moment_request_.y, thrust_line_trim, surface_limits_.y),
                     Remainder(moment_request_.z, 0., surface_limits_.z)}};
}

const std::vector<double>& DesignController::Mix(double tilt_rad, const Wrench& goal, std::span<const double> upper_n) {
  const std::size_t n = arms_.size();
  const int tilting = design_.drives.tilt_count, lifting = design_.drives.lift_count;
  std::fill_n(forward_.begin(), tilting, std::sin(tilt_rad));
  std::fill_n(upward_.begin(), tilting, std::cos(tilt_rad));
  for (std::size_t i = 0; i < n; ++i) {
    const double forward = forward_[i], up = upward_[i];
    const DriveArm& arm = arms_[i];
    effect_[i] = forward;
    effect_[n + i] = up;
    effect_[2 * n + i] = -arm.right_m * up + arm.reaction_m * forward;
    effect_[3 * n + i] = arm.forward_m * up + arm.down_m * forward;
    effect_[4 * n + i] = -arm.right_m * forward - arm.reaction_m * up;
    preferred_[i] = goal[1] * up / lifting + goal[0] * forward / std::max(tilting, 1);
  }
  Wrench target;
  for (std::size_t row = 0; row < scale_.size(); ++row) {
    target[row] = goal[row] * scale_[row];
    for (std::size_t i = 0; i < n; ++i) scaled_effect_[row * n + i] = effect_[row * n + i] * scale_[row];
  }
  const ThrustRequest request{.effect = scaled_effect_,
                              .wrench = target,
                              .wrench_weights = kRowWeights,
                              .lower = lower_,
                              .upper = upper_n,
                              .preferred = preferred_,
                              .thrust_weights = {},  // all one
                              .gamma = kGamma};
  // An answer that was not the best one is no place to start from.
  last_ = last_.converged ? AllocateThrusts(request, last_.thrust, last_.holds) : AllocateThrusts(request);
  return last_.thrust;
}

DesignController::Wrench DesignController::WrenchOf(std::span<const double> thrust_n) const {
  const std::size_t n = arms_.size();
  Wrench wrench;
  for (std::size_t row = 0; row < wrench.size(); ++row) {
    wrench[row] = foundation::numeric::Dot(std::span(effect_).subspan(row * n, n), thrust_n);
  }
  return wrench;
}

}  // namespace aerodt::engine::control
