#include "aerodt/engine/control/multirotor_controller.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::control {
namespace {

using dynamics::multirotor::kGravityMps2;
using dynamics::multirotor::RotorLoad;
using foundation::math::Matrix3;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::Dot;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::LargerOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::PairwiseMean;
using foundation::numeric::PairwiseSum;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using foundation::numeric::SmallerOf;
using foundation::numeric::Sum;
using foundation::records::Json;
using foundation::records::RecordWriter;

constexpr double kSaturationMarginN = 1e-6;

[[nodiscard]] double Wrapped(double angle_rad) { return std::remainder(angle_rad, 2.0 * kPi); }

// ClampOf asks for the upper bound first. These two bounds can cross while a limit is being changed.
[[nodiscard]] double Limited(double value, double low, double high) { return value < low ? low : value > high ? high : value; }

// DroneSim's heading reference: it turns with the command but leads the nose by no more than `lead`, and a gust that swings the
// nose does not drag a held reference along.
[[nodiscard]] double AdvancedHeading(double target, double measured, double increment, double lead) {
  const double error = Wrapped(target - measured);
  return Wrapped(target + Limited(increment, MinOf(0.0, -lead - error), MaxOf(0.0, lead - error)));
}

[[nodiscard]] Matrix3 BodyToNed(const Vector3& attitude_rad) {
  const double cr = std::cos(attitude_rad.x), sr = std::sin(attitude_rad.x);
  const double cp = std::cos(attitude_rad.y), sp = std::sin(attitude_rad.y);
  const double cy = std::cos(attitude_rad.z), sy = std::sin(attitude_rad.z);
  return {{{cp * cy, sr * sp * cy - cr * sy, cr * sp * cy + sr * sy,  //
            cp * sy, sr * sp * sy + cr * cy, cr * sp * sy - sr * cy,  //
            -sp, sr * cp, cr * cp}}};
}

// Of a vector along one body axis, its three parts added with the rounding of each addition carried on.
[[nodiscard]] double AlongAxis(const Matrix3& body_to_ned, int axis, const Vector3& ned) {
  return Sum({body_to_ned(0, axis) * ned.x, body_to_ned(1, axis) * ned.y, body_to_ned(2, axis) * ned.z});
}

}  // namespace

Vector3 RigidBodyAttitudeLaw::Torque(const Vector3& errors_rad, const Vector3& rate_goal_radps, const Vector3& rates_radps,
                                     const AttitudeGains& gains) const {
  const double wn = gains.attitude_radps, yaw_wn = gains.yaw_radps, damping = gains.damping;
  const Vector3& w = rates_radps;
  const Vector3 acceleration{wn * wn * Wrapped(errors_rad.x) + 2 * damping * wn * (rate_goal_radps.x - w.x),
                             wn * wn * Wrapped(errors_rad.y) + 2 * damping * wn * (rate_goal_radps.y - w.y),
                             yaw_wn * yaw_wn * Wrapped(errors_rad.z) + 2 * damping * yaw_wn * (rate_goal_radps.z - w.z)};
  const Vector3 needed = inertia_kgm2_ * acceleration;
  const Vector3 momentum = inertia_kgm2_ * w;
  return {needed.x + w.y * momentum.z - w.z * momentum.y, needed.y + w.z * momentum.x - w.x * momentum.z,
          needed.z + w.x * momentum.y - w.y * momentum.x};
}

MultirotorGains MultirotorGains::FromRecord(const Json& record) {
  return {.velocity_gain = record.At("velocity_gain").AsReal(),
          .vertical_gain = record.At("vertical_gain").AsReal(),
          .attitude_radps = record.At("attitude_radps").AsReal(),
          .yaw_radps = record.At("yaw_radps").AsReal(),
          .damping = record.At("damping").AsReal()};
}

void MultirotorGains::WriteTo(RecordWriter& record) const {
  record.Set("velocity_gain", velocity_gain);
  record.Set("vertical_gain", vertical_gain);
  record.Set("attitude_radps", attitude_radps);
  record.Set("yaw_radps", yaw_radps);
  record.Set("damping", damping);
}

MultirotorLimits MultirotorLimits::FromRecord(const Json& record) {
  return {.max_airspeed_mps = record.At("max_airspeed_mps").AsReal(),
          .max_climb_mps = record.At("max_climb_mps").AsReal(),
          .max_sink_mps = record.At("max_sink_mps").AsReal(),
          .max_tilt_deg = record.At("max_tilt_deg").AsReal(),
          .horizontal_accel_mps2 = record.At("horizontal_accel_mps2").AsReal(),
          .climb_accel_mps2 = record.At("climb_accel_mps2").AsReal(),
          .sink_accel_mps2 = record.At("sink_accel_mps2").AsReal(),
          .yaw_rate_deg_s = record.At("yaw_rate_deg_s").AsReal(),
          .heading_lead_rad = record.At("heading_lead_rad").AsReal()};
}

void MultirotorDiagnostics::WriteTo(RecordWriter& record) const {
  record.SetList("attitude_ref_deg", attitude_ref_deg);
  record.SetList("acceleration_ned_mps2", acceleration_ned_mps2);
  record.Set("collective_n", collective_n);
  record.Set("download_share", download_share);
  record.SetList("torque_nm", torque_nm);
  record.SetList("achieved_torque_nm", achieved_torque_nm);
  record.Set("saturated", saturated);
  record.Set("solved", solved);
  record.Set("known_failed", Json::List(known_failed.begin(), known_failed.end()));
}

MultirotorController::MultirotorController(std::shared_ptr<const dynamics::multirotor::Airframe> airframe,
                                           std::unique_ptr<const AttitudeLaw> law, double heading_rad)
    : gains(MultirotorGains::FromRecord(airframe->profile.At("gains"))),
      limits(MultirotorLimits::FromRecord(airframe->profile.At("limits"))),
      airframe_(std::move(airframe)),
      law_(law ? std::move(law) : std::make_unique<RigidBodyAttitudeLaw>(airframe_->inertia_kgm2)),
      rotor_count_(airframe_->RotorCount()),
      heading_rad_(heading_rad),
      failed_(rotor_count_, false),
      thrusts_n_(rotor_count_, 0.0),
      speeds_radps_(rotor_count_, 0.0) {
  const Json& allocation = airframe_->profile.At("allocation");
  moment_arm_m_ = allocation.At("moment_arm_m").AsReal();
  wrench_weights_ = {allocation.At("weight_force").AsReal(), allocation.At("weight_roll").AsReal(),
                     allocation.At("weight_pitch").AsReal(), allocation.At("weight_yaw").AsReal()};
  gamma_ = allocation.At("gamma").AsReal();
  idle_speed_radps_ = allocation.At("idle_speed_share").AsReal() * airframe_->HoverSpeed();
  aero_coefficient_ = airframe_->AeroTorqueCoefficient();
  const auto& [hubs, axes, spin] = airframe_->layout;
  for (std::size_t i = 0; i < rotor_count_; ++i) unit_moments_.push_back(hubs[i].Cross(axes[i]));
  allocation_.effect.resize(Allocation::kRows * rotor_count_);
  for (auto* values : {&allocation_.lower_n, &allocation_.upper_n, &allocation_.preferred_n}) values->resize(rotor_count_);
}

void MultirotorController::SetFailedRotors(const std::vector<bool>& failed) {
  if (failed.size() != rotor_count_) throw std::invalid_argument("a failure is reported for every rotor or for none");
  if (failed != failed_) holds_.clear();
  failed_ = failed;
}

void MultirotorController::ResetHeading(double heading_rad) {
  heading_rad_ = heading_rad;
  last_yaw_rate_radps_ = 0.0;
}

MultirotorController::AirLoad MultirotorController::AirframeLoad(const Matrix3& body_to_ned, const Vector3& air_ned_mps,
                                                                 double density_kgm3) const {
  const Vector3 air{AlongAxis(body_to_ned, 0, air_ned_mps), AlongAxis(body_to_ned, 1, air_ned_mps),
                    AlongAxis(body_to_ned, 2, air_ned_mps)};
  const double q = -0.5 * density_kgm3 * air.Norm();
  const Vector3& area = airframe_->drag_area_m2;
  const Vector3 drag{q * area.x * air.x, q * area.y * air.y, q * area.z * air.z};
  return {.drag_ned_n = body_to_ned * drag,
          .moment_body_nm = airframe_->drag_centre_m.Cross(drag),
          .download_share = airframe_->download_share /
                            (1.0 + (air.x * air.x + air.y * air.y) / Power(airframe_->download_fade_mps, 2))};
}

// The velocity loops. The horizontal command is held within the airspeed limit for the wind of the moment.
Vector3 MultirotorController::AccelerationFor(const MultirotorFeedback& feedback,
                                              const contracts::VelocityCommand& command) const {
  double north = command.north_mps, east = command.east_mps;
  const Vector3& wind = feedback.wind_ned_mps;
  const double air_north = north - wind.x, air_east = east - wind.y;
  if (const double airspeed = Hypot(air_north, air_east); airspeed > limits.max_airspeed_mps) {
    const double scale = limits.max_airspeed_mps / airspeed;
    north = wind.x + air_north * scale;
    east = wind.y + air_east * scale;
  }
  const double climb = Limited(command.climb_mps, -limits.max_sink_mps, limits.max_climb_mps);
  const Vector3& velocity = feedback.velocity_ned_mps;
  double ask_north = gains.velocity_gain * (north - velocity.x), ask_east = gains.velocity_gain * (east - velocity.y);
  if (const double level = Hypot(ask_north, ask_east); level > limits.horizontal_accel_mps2) {
    ask_north = ask_north * limits.horizontal_accel_mps2 / level;
    ask_east = ask_east * limits.horizontal_accel_mps2 / level;
  }
  const double up =
      Limited(gains.vertical_gain * (climb + velocity.z), -limits.sink_accel_mps2, limits.climb_accel_mps2);
  return {ask_north, ask_east, -up};
}

MultirotorController::ForceReference MultirotorController::ReferenceFor(const Vector3& acceleration_ned_mps2,
                                                                        const AirLoad& air, const Matrix3& body_to_ned,
                                                                        double yaw_rad) const {
  const double mass = airframe_->mass_kg;
  // Per kilogram, NED.
  Vector3 force{acceleration_ned_mps2.x - air.drag_ned_n.x / mass, acceleration_ned_mps2.y - air.drag_ned_n.y / mass,
                acceleration_ned_mps2.z - kGravityMps2 - air.drag_ned_n.z / mass};
  const double cy = std::cos(yaw_rad), sy = std::sin(yaw_rad);
  double forward = force.x * cy + force.y * sy, right = -force.x * sy + force.y * cy;
  const double level = Hypot(forward, right), steepest = std::tan(Radians(limits.max_tilt_deg));
  if (level > -force.z * steepest) {  // keep the vertical, lean no further than the tilt limit
    const double kept = -force.z * steepest / level;
    forward = forward * kept;
    right = right * kept;
    force.x = force.x * kept;
    force.y = force.y * kept;
  }
  const double total = std::sqrt(forward * forward + right * right + force.z * force.z);
  const Vector3 thrust_axis{-body_to_ned(0, 2), -body_to_ned(1, 2), -body_to_ned(2, 2)};
  const double along = MaxOf(force.Dot(thrust_axis), 0.7 * total);
  return {.roll_rad = std::atan2(right, Hypot(forward, force.z)),
          .pitch_rad = std::atan2(-forward, -force.z),
          .collective_n = mass * along / (1.0 - air.download_share)};
}

Vector3 MultirotorController::TorqueFor(const MultirotorFeedback& feedback, const ForceReference& reference,
                                        const AirLoad& air, double yaw_rate_radps, double dt_s) {
  const auto& [roll, pitch, yaw] = feedback.attitude_rad;
  const double sr = std::sin(roll), cr = std::cos(roll), sp = std::sin(pitch), cp = std::cos(pitch);
  const Vector3 torque = law_->Torque({reference.roll_rad - roll, reference.pitch_rad - pitch, heading_rad_ - yaw},
                                      {-yaw_rate_radps * sp, yaw_rate_radps * sr * cp, yaw_rate_radps * cr * cp},
                                      feedback.rates_radps, {gains.attitude_radps, gains.yaw_radps, gains.damping});
  // The commanded turn's own angular acceleration (the pilot layer slews the yaw rate): without it the heading lags a starting
  // turn by alpha / yaw_radps^2 and overshoots as the turn stops.
  const double yaw_acceleration = dt_s > 0 ? (yaw_rate_radps - last_yaw_rate_radps_) / dt_s : 0.0;
  last_yaw_rate_radps_ = yaw_rate_radps;
  // Less the moment the airframe's own drag already gives: it acts above the centre of gravity.
  const Matrix3& inertia = airframe_->inertia_kgm2;
  return {torque.x - air.moment_body_nm.x + inertia(0, 2) * yaw_acceleration,
          torque.y - air.moment_body_nm.y + inertia(1, 2) * yaw_acceleration,
          torque.z - air.moment_body_nm.z + inertia(2, 2) * yaw_acceleration};
}

// Each rotor's least and most thrust now, and what a newton of it does to the aircraft.
void MultirotorController::RateRotors(const MultirotorFeedback& feedback) {
  const auto& [hubs, axes, spin] = airframe_->layout;
  const double top_speed = airframe_->motors.TopSpeed(feedback.bus_v, aero_coefficient_);
  std::vector<double> torque_share(rotor_count_);  // reaction torque per newton
  std::vector<double> healthy_shares;
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    const auto loads = [&](double speed) {
      return airframe_->rotors.Loads(speed, feedback.rotor_axial_mps[i], feedback.rotor_edge_mps[i], feedback.density_kgm3);
    };
    const RotorLoad top = loads(top_speed);
    allocation_.upper_n[i] = failed_[i] ? 0.0 : top.thrust_n;
    allocation_.lower_n[i] = failed_[i] ? 0.0 : loads(idle_speed_radps_).thrust_n;
    torque_share[i] = allocation_.upper_n[i] > 1.0 ? top.torque_nm / allocation_.upper_n[i] : 0.0;
    if (!failed_[i]) healthy_shares.push_back(torque_share[i]);
  }
  // Rows in comparable units: roll and pitch per the array's arm, yaw per the rotors' own torque-to-thrust ratio (a fraction of
  // a metre). On one scale a feasible yaw request would lose to the equal-share preference.
  allocation_.yaw_arm_m = healthy_shares.empty() ? 1.0 : PairwiseMean(healthy_shares);
  double* const effect = allocation_.effect.data();
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    const Vector3 moment = unit_moments_[i] - spin[i] * torque_share[i] * axes[i];
    effect[i] = axes[i].z;
    effect[rotor_count_ + i] = moment.x / moment_arm_m_;
    effect[2 * rotor_count_ + i] = moment.y / moment_arm_m_;
    effect[3 * rotor_count_ + i] = moment.z / allocation_.yaw_arm_m;
  }
}

// A failed rotor keeps turning for a while and still lifts. What it gives (from its measured speed) is part of the wrench
// already, not the law's to allocate; its stopped motor gives no reaction torque.
double MultirotorController::TakeOffFailed(const MultirotorFeedback& feedback,
                                           std::array<double, Allocation::kRows>& wrench) const {
  std::vector<double> lifts;
  double down = 0.0;
  Vector3 moment;
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    if (!failed_[i]) continue;
    const double lift = airframe_->rotors
                            .Loads(feedback.rotor_speed_radps[i], feedback.rotor_axial_mps[i], feedback.rotor_edge_mps[i],
                                   feedback.density_kgm3)
                            .thrust_n;
    lifts.push_back(lift);
    down += airframe_->layout.axes[i].z * lift;
    moment = moment + unit_moments_[i] * lift;
  }
  wrench[0] -= down;
  wrench[1] -= moment.x / moment_arm_m_;
  wrench[2] -= moment.y / moment_arm_m_;
  wrench[3] -= moment.z / allocation_.yaw_arm_m;
  return PairwiseSum(lifts);
}

const std::vector<double>& MultirotorController::Update(const MultirotorFeedback& feedback,
                                                        const contracts::VelocityCommand& command, double dt_s) {
  if (feedback.rotor_axial_mps.size() != rotor_count_ || feedback.rotor_edge_mps.size() != rotor_count_ ||
      (!feedback.rotor_speed_radps.empty() && feedback.rotor_speed_radps.size() != rotor_count_)) {
    throw std::invalid_argument("the law reads the air and the speed of every rotor");
  }
  const Matrix3 body_to_ned = BodyToNed(feedback.attitude_rad);
  const double yaw = feedback.attitude_rad.z;
  // The commanded turn, never far ahead of the nose: the yaw authority of a large multirotor is small.
  const double yaw_rate = Radians(Limited(command.yaw_rate_deg_s, -limits.yaw_rate_deg_s, limits.yaw_rate_deg_s));
  heading_rad_ = AdvancedHeading(heading_rad_, yaw, yaw_rate * dt_s, limits.heading_lead_rad);

  const Vector3 acceleration = AccelerationFor(feedback, command);
  const AirLoad air = AirframeLoad(body_to_ned, feedback.velocity_ned_mps - feedback.wind_ned_mps, feedback.density_kgm3);
  const ForceReference reference = ReferenceFor(acceleration, air, body_to_ned, yaw);
  const Vector3 torque = TorqueFor(feedback, reference, air, yaw_rate, dt_s);

  RateRotors(feedback);
  const auto healthy = static_cast<int>(std::ranges::count(failed_, false));
  const double yaw_arm = allocation_.yaw_arm_m;
  std::array<double, Allocation::kRows> wrench{-reference.collective_n, torque.x / moment_arm_m_, torque.y / moment_arm_m_,
                                               torque.z / yaw_arm};
  const bool some_failed = healthy < static_cast<int>(rotor_count_);
  const double residual = some_failed && !feedback.rotor_speed_radps.empty() ? TakeOffFailed(feedback, wrench) : 0.0;
  const double share = (reference.collective_n - residual) / std::max(1, healthy);
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    allocation_.preferred_n[i] =
        failed_[i] ? 0.0 : SmallerOf(LargerOf(share, allocation_.lower_n[i]), allocation_.upper_n[i]);
  }
  ThrustAllocation shared = AllocateThrusts({.effect = allocation_.effect,
                                             .wrench = wrench,
                                             .wrench_weights = wrench_weights_,
                                             .lower = allocation_.lower_n,
                                             .upper = allocation_.upper_n,
                                             .preferred = allocation_.preferred_n,
                                             .thrust_weights = {},
                                             .gamma = gamma_},
                                            thrusts_n_, holds_);
  holds_ = std::move(shared.holds);
  thrusts_n_ = std::move(shared.thrust);

  MultirotorDiagnostics seen{
      .attitude_ref_deg = {Degrees(reference.roll_rad), Degrees(reference.pitch_rad),
                           FloorModulo(Degrees(heading_rad_), 360.0)},
      .acceleration_ned_mps2 = {acceleration.x, acceleration.y, acceleration.z},
      .collective_n = reference.collective_n,
      .download_share = air.download_share,
      .torque_nm = {torque.x, torque.y, torque.z},
      .saturated = healthy - static_cast<int>(rotor_count_),
      .solved = shared.converged,
      .known_failed = {},
  };
  const std::span<const double> effect(allocation_.effect);
  const std::array<double, 3> arms{moment_arm_m_, moment_arm_m_, yaw_arm};
  for (std::size_t axis = 0; axis < arms.size(); ++axis) {
    seen.achieved_torque_nm[axis] = Dot(effect.subspan((axis + 1) * rotor_count_, rotor_count_), thrusts_n_) * arms[axis];
  }
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    speeds_radps_[i] = failed_[i] ? 0.0
                                  : airframe_->rotors.SpeedFor(thrusts_n_[i], feedback.rotor_axial_mps[i],
                                                               feedback.rotor_edge_mps[i], feedback.density_kgm3);
    if (thrusts_n_[i] >= allocation_.upper_n[i] - kSaturationMarginN) ++seen.saturated;
    if (failed_[i]) seen.known_failed.push_back(static_cast<int>(i));
  }
  diagnostics_ = std::move(seen);
  return speeds_radps_;
}

}  // namespace aerodt::engine::control
