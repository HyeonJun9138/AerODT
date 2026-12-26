#include "aerodt/engine/runtime/electric_lab_motion.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>

#include "aerodt/foundation/math/rotation.hpp"
#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::runtime {

using control::DesignController;
using control::VelocityDemand;
using foundation::math::Matrix3;
using foundation::math::Quaternion;
using foundation::math::RollPitchYaw;
using foundation::math::RotationMatrix;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::records::Json;
using foundation::records::OrNull;
using models::electric_lab::ElectricDesign;
using models::electric_lab::kGravityMps2;

namespace {

// Between the body and the ground. Added from 0.0, so that nothing at rest becomes a negative zero.
Vector3 ToNed(const Matrix3& m, const Vector3& body) {
  return {0. + m(0, 0) * body.x + m(0, 1) * body.y + m(0, 2) * body.z,  //
          0. + m(1, 0) * body.x + m(1, 1) * body.y + m(1, 2) * body.z,  //
          0. + m(2, 0) * body.x + m(2, 1) * body.y + m(2, 2) * body.z};
}
Vector3 ToBody(const Matrix3& m, const Vector3& ned) {
  return {0. + m(0, 0) * ned.x + m(1, 0) * ned.y + m(2, 0) * ned.z,  //
          0. + m(0, 1) * ned.x + m(1, 1) * ned.y + m(2, 1) * ned.z,  //
          0. + m(0, 2) * ned.x + m(1, 2) * ned.y + m(2, 2) * ned.z};
}

Quaternion Level(double heading_rad) { return {std::cos(heading_rad / 2), 0., 0., std::sin(heading_rad / 2)}; }

}  // namespace

std::string_view NameOf(ElectricFlightRegime regime) {
  constexpr std::string_view kNames[]{"hover", "transition", "cruise"};
  return kNames[static_cast<std::size_t>(regime)];
}

std::string_view NameOf(ElectricFlightFailure failure) {
  return failure == ElectricFlightFailure::kAttitude ? "attitude" : "battery";
}

ElectricFlight::ElectricFlight(const ElectricDesign& design, const ElectricFlightStart& start)
    : design_(design),
      report_(models::electric_lab::ReportOf(design, start.rho_kgpm3)),
      drive_(models::electric_lab::PowerLimitsOf(design, start.rho_kgpm3)),
      attitude_(Level(Radians(start.heading_deg))),
      rotation_(RotationMatrix(attitude_)),
      heading_rad_(Radians(start.heading_deg)),
      position_ned_m_{0., 0., -start.altitude_m},
      grounded_(start.altitude_m <= 0.),
      controller_(design_, report_, heading_rad_),
      thrust_n_(controller_.DriveCount()),
      induced_mps_(controller_.DriveCount()),
      battery_pct_(start.battery_pct),
      wind_ned_mps_(start.wind_ned_mps),
      axial_mps_(controller_.DriveCount()),
      upper_n_(controller_.DriveCount()),
      watts_(controller_.DriveCount()) {}

void ElectricFlight::SetLostDrive(std::optional<int> drive) {
  if (drive && (*drive < 0 || static_cast<std::size_t>(*drive) >= thrust_n_.size())) {
    throw std::out_of_range("the aircraft has no drive " + std::to_string(*drive));
  }
  lost_drive_ = drive;
}

void ElectricFlight::Integrate(double dt_s) {
  // Translate the previous actuator wrench into earth axes. Euler rigid-body equations include the gyroscopic term w x Iw.
  // Update quaternion at mid-rate.
  const double dt = dt_s;
  Vector3 acceleration = ToNed(rotation_, force_n_) / design_.mtow_kg;
  acceleration.z += kGravityMps2;
  const Vector3 before = position_ned_m_;
  position_ned_m_ = position_ned_m_ + (velocity_ned_mps_ + .5 * dt * acceleration) * dt;
  velocity_ned_mps_ = velocity_ned_mps_ + acceleration * dt;
  const auto& [ix, iy, iz] = report_.geometry.inertia_kgm2;
  const Vector3 rates = rates_radps_;
  const Vector3 gyro{(iz - iy) * rates.y * rates.z, (ix - iz) * rates.z * rates.x, (iy - ix) * rates.x * rates.y};
  const Vector3 excess = moment_nm_ - gyro;
  const Vector3 change{excess.x / ix * dt, excess.y / iy * dt, excess.z / iz * dt};
  const auto [p, r, s] = (rates + .5 * change) * (.5 * dt);
  rates_radps_ = rates + change;
  const auto [w, x, y, z] = attitude_;
  Quaternion& q = attitude_;
  q = {w + (-x * p - y * r - z * s), x + (w * p + y * s - z * r), y + (w * r + z * p - x * s), z + (w * s + x * r - y * p)};
  const double length = std::sqrt(0. + q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z);
  q = {q.w / length, q.x / length, q.y / length, q.z / length};
  rotation_ = RotationMatrix(q);
  heading_rad_ = std::atan2(rotation_(1, 0), rotation_(0, 0));
  if (!(position_ned_m_.z >= 0.)) {
    grounded_ = false;
    return;
  }
  if (!grounded_) {
    impact_mps_ = MaxOf(0., velocity_ned_mps_.z);
  } else {
    position_ned_m_.x = before.x;
    position_ned_m_.y = before.y;
  }
  position_ned_m_.z = 0.;
  velocity_ned_mps_ = {};
  rates_radps_ = {};
  q = Level(heading_rad_);
  rotation_ = RotationMatrix(q);
  controller_.SetHeading(heading_rad_);
  grounded_ = true;
}

void ElectricFlight::Rest(double dt_s) {
  force_n_ = {};
  moment_nm_ = {};
  std::fill(thrust_n_.begin(), thrust_n_.end(), 0.);
  std::fill(induced_mps_.begin(), induced_mps_.end(), 0.);
  controller_.ClearTrim();
  power_kw_ = downwash_mps_ = 0.;
  lift_n_ = drag_n_ = alpha_rad_ = saturation_ = 0.;
  tilt_rad_ = MaxOf(0., tilt_rad_ - dt_s * Radians(design_.tilt_rate));
}

void ElectricFlight::Advance(double dt_s, const VelocityDemand& demand) {
  const double dt = dt_s;
  time_s_ += dt;
  Integrate(dt);
  const Vector3 angles = RollPitchYaw(rotation_);
  const Vector3& rates = rates_radps_;
  if (MaxOf(std::fabs(angles.x), std::fabs(angles.y)) > Radians(70.) ||
      0. + rates.x * rates.x + rates.y * rates.y + rates.z * rates.z > 18 * 18 || !attitude_.IsFinite()) {
    aborted_ = ElectricFlightFailure::kAttitude;
    return;
  }
  if (grounded_ && demand.climb_mps <= 0) {
    Rest(dt);
    return;
  }
  const double rho = report_.rho_kgpm3;
  const Vector3 air = ToBody(rotation_, velocity_ned_mps_ - wind_ned_mps_);
  const double ch = std::cos(heading_rad_), sh = std::sin(heading_rad_);
  // Horizontal velocity commands are ground-referenced. Headwind raises dynamic pressure, but does not count as overspeed.
  const double excess = (velocity_ned_mps_.x - demand.north_mps) * ch + (velocity_ned_mps_.y - demand.east_mps) * sh;
  brake_ += (MinOf(1., MaxOf(0., (excess - 1.) / 6.)) - brake_) * MinOf(1., dt * 3.);
  const simulation::AirLoads loads = simulation::AirLoadsOf(design_, report_, air, rates, brake_);
  lift_n_ = loads.lift_n;
  drag_n_ = loads.drag_n;
  alpha_rad_ = loads.alpha_rad;
  // Remove body pitch/roll from force feedback to get a horizontal heading frame.
  const Vector3 force = ToNed(rotation_, loads.force_n);
  // Banking turns both the wing lift and propulsive lift. Feed forward the sideslip force only. Subtracting banked lift again
  // halves roll authority.
  const Vector3 level_force{ch * force.x + sh * force.y, std::cos(angles.x) * loads.force_n.y, force.z};
  const auto [tilt, wrench] = controller_.Steer(dt, demand,
                                                {.attitude_rad = angles,
                                                 .rates_radps = rates,
                                                 .velocity_ned_mps = velocity_ned_mps_,
                                                 .airspeed_mps = air.x,
                                                 .rho_kgpm3 = rho,
                                                 .air_moment_nm = loads.moment_nm,
                                                 .air_force_n = level_force,
                                                 .tilt_rad = tilt_rad_,
                                                 .wind_down_mps = wind_ned_mps_.z});
  tilt_rad_ = tilt;

  const std::size_t drives = thrust_n_.size();
  for (std::size_t i = 0; i < drives; ++i) {
    axial_mps_[i] = foundation::numeric::LargerOf(0., air.x * controller_.Forward()[i] - air.z * controller_.Upward()[i]);
    upper_n_[i] = simulation::AvailableThrust(drive_, axial_mps_[i], rho);
  }
  if (lost_drive_) {
    upper_n_[static_cast<std::size_t>(*lost_drive_)] = 0.;
    thrust_n_[static_cast<std::size_t>(*lost_drive_)] = 0.;
  }
  if (battery_pct_ <= 0) {
    std::fill(thrust_n_.begin(), thrust_n_.end(), 0.);
    std::fill(induced_mps_.begin(), induced_mps_.end(), 0.);
    aborted_ = ElectricFlightFailure::kBattery;
    return;
  }
  const std::vector<double>& wanted = controller_.Mix(tilt_rad_, wrench, upper_n_);
  const double reached = 1 - std::exp(-dt / controller_.Gains().lag_s);
  double busiest = 0.;
  for (std::size_t i = 0; i < drives; ++i) {
    thrust_n_[i] += (wanted[i] - thrust_n_[i]) * reached;
    thrust_n_[i] = foundation::numeric::SmallerOf(thrust_n_[i], upper_n_[i]);
    const auto [electric, induced] = simulation::PowerOf(drive_, rho, thrust_n_[i], axial_mps_[i]);
    watts_[i] = electric;
    induced_mps_[i] = induced;
    busiest = i == 0 ? electric : MaxOf(busiest, electric);
  }
  const DesignController::Wrench given = controller_.WrenchOf(thrust_n_);
  const Vector3 drive_moment{given[2], given[3], given[4]};
  const Vector3 missing = controller_.MomentRequest() - drive_moment;
  const Vector3& limits = controller_.SurfaceLimits();
  const auto surface = [](double wanted_nm, double limit_nm) {
    return foundation::numeric::SmallerOf(foundation::numeric::LargerOf(wanted_nm, -limit_nm), limit_nm);
  };
  const Vector3 surfaces{surface(missing.x, limits.x), surface(missing.y, limits.y), surface(missing.z, limits.z)};
  force_n_ = loads.force_n + Vector3{given[0], 0., -given[1]};
  moment_nm_ = loads.moment_nm + surfaces + drive_moment;

  power_kw_ = foundation::numeric::PairwiseSum(watts_) * .001;
  saturation_ = busiest / drive_.watts;
  downwash_mps_ = foundation::numeric::PairwiseMean(
      std::span<const double>(induced_mps_).first(static_cast<std::size_t>(report_.geometry.lift_count)));
  energy_wh_ += power_kw_ * dt / 3.6;
  battery_pct_ = MaxOf(0., battery_pct_ - power_kw_ * dt / (36 * design_.battery_kwh));
}

ElectricFlightState ElectricFlight::Step(const VelocityDemand& demand, double elapsed_s) {
  if (closed_) throw std::invalid_argument("종료한 시험입니다.");
  if (!(0 <= elapsed_s && elapsed_s <= 2)) throw std::invalid_argument("시간 간격이 올바르지 않습니다.");
  waiting_s_ += elapsed_s;
  VelocityDemand now = demand;
  while (waiting_s_ + 1e-10 >= kStepS && !aborted_) {
    if (cruise_) {
      const double v = design_.cruise_mps;
      now.north_mps = v * std::cos(heading_rad_);
      now.east_mps = v * std::sin(heading_rad_);
    }
    Advance(kStepS, now);
    waiting_s_ -= kStepS;
  }
  return Observe();
}

ElectricFlightState ElectricFlight::Observe() const {
  const auto [roll, pitch, yaw] = RollPitchYaw(rotation_);
  const auto& [north, east, down] = velocity_ned_mps_;
  const double speed = Hypot(north, east);
  ElectricFlightState state{.time_s = foundation::numeric::RoundToDigits(time_s_, 5),
                            .north_m = position_ned_m_.x,
                            .east_m = position_ned_m_.y,
                            .altitude_m = -position_ned_m_.z,
                            .north_mps = north,
                            .east_mps = east,
                            .climb_mps = -down,
                            .speed_mps = speed,
                            .roll_deg = Degrees(roll),
                            .pitch_deg = Degrees(pitch),
                            .heading_deg = foundation::numeric::FloorModulo(Degrees(yaw), 360.),
                            .grounded = grounded_,
                            .front_tilt_deg = 90 - Degrees(tilt_rad_),
                            .tilt_deg = Degrees(tilt_rad_),
                            .wing_lift_n = lift_n_,
                            .drag_n = drag_n_,
                            .alpha_deg = speed > 2. ? Degrees(alpha_rad_) : 0.,
                            .battery_pct = battery_pct_,
                            .power_kw = power_kw_,
                            .energy_wh = energy_wh_,
                            .downwash_mps = downwash_mps_,
                            .saturation = saturation_,
                            .failed_motor = lost_drive_,
                            .aborted = aborted_,
                            .impact_mps = impact_mps_};
  const double tip = MinOf(192., 122. + 2 * design_.diameter_m);
  const double turns = 60 * tip / (3.141593 * design_.diameter_m);
  state.rotors_rpm.reserve(thrust_n_.size());
  for (const double thrust : thrust_n_) state.rotors_rpm.push_back(std::sqrt(thrust / drive_.thrust_n) * turns);
  if (report_.wingborne && (tilt_rad_ > .05 || speed > report_.wingborne->stall_mps * .65)) {
    state.regime =
        lift_n_ > .85 * design_.mtow_kg * kGravityMps2 ? ElectricFlightRegime::kCruise : ElectricFlightRegime::kTransition;
  }
  return state;
}

Json ElectricFlightState::ToRecord() const {
  Json::Record record;
  record.Append("time_s", time_s);
  record.Append("north_m", north_m);
  record.Append("east_m", east_m);
  record.Append("altitude_m", altitude_m);
  record.Append("north_mps", north_mps);
  record.Append("east_mps", east_mps);
  record.Append("climb_mps", climb_mps);
  record.Append("speed_mps", speed_mps);
  record.Append("roll_deg", roll_deg);
  record.Append("pitch_deg", pitch_deg);
  record.Append("heading_deg", heading_deg);
  record.Append("grounded", grounded);
  record.Append("front_tilt_deg", front_tilt_deg);
  record.Append("tilt_deg", tilt_deg);
  record.Append("rotors_rpm", Json::List(rotors_rpm.begin(), rotors_rpm.end()));
  record.Append("flight_regime", NameOf(regime));
  record.Append("wing_lift_n", wing_lift_n);
  record.Append("drag_n", drag_n);
  record.Append("alpha_deg", alpha_deg);
  record.Append("battery_pct", battery_pct);
  record.Append("power_kw", power_kw);
  record.Append("energy_wh", energy_wh);
  record.Append("downwash_mps", downwash_mps);
  record.Append("saturation", saturation);
  record.Append("failed_motor", OrNull(failed_motor));
  record.Append("aborted", aborted ? Json(NameOf(*aborted)) : Json());
  record.Append("impact_mps", impact_mps);
  record.Append("sensors", Json::Record());
  return record;
}

}  // namespace aerodt::engine::runtime
