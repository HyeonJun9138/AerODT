#include "aerodt/engine/dynamics/vdt/vdt_rigid_body.hpp"

#include <array>
#include <cmath>
#include <cstddef>
#include <exception>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::dynamics::vdt {

using foundation::math::Vector3;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Radians;
using models::ControlSurface;

namespace {

[[nodiscard]] double FiniteOrZero(double value) { return std::isfinite(value) ? value : 0.0; }

// The angle with this sine. Refuses what is none, as `math.asin` does: two sides of a vector so short that its length is
// rounded below them.
[[nodiscard]] double ArcSine(double sine) {
  if (std::abs(sine) > 1.0) throw std::domain_error("math domain error");
  return std::asin(sine);
}

}  // namespace

FlightStart FlightStart::FromCsv(std::string_view text, std::string* fault) {
  FlightStart start;
  auto& [velocity, rates, attitude, position] = start.motion;
  struct Entry {
    std::string_view name;
    double* place;
    bool in_degrees{false};
  };
  const std::array<Entry, 15> entries{{
      {"u", &velocity.x},
      {"v", &velocity.y},
      {"w", &velocity.z},
      {"p", &rates.x, true},
      {"q", &rates.y, true},
      {"r", &rates.z, true},
      {"phi", &attitude.x, true},
      {"theta", &attitude.y, true},
      {"psi", &attitude.z, true},
      {"x", &position.x},
      {"y", &position.y},
      {"z", &position.z},
      {"lat_deg", &start.origin.latitude_deg},
      {"lon_deg", &start.origin.longitude_deg},
      {"alt_m", &start.origin.altitude_m},
  }};
  try {
    const DataTable table = DataTable::FromCsv(text);
    for (std::size_t row = 0; row < table.RowCount(); ++row) {
      const std::string_view name = foundation::text::Stripped(table.Cell(row, "parameter").value_or("nan"));
      const double value = table.Number(row, "value");
      for (const Entry& entry : entries) {
        if (entry.name == name) *entry.place = entry.in_degrees ? Radians(value) : value;
      }
    }
  } catch (const std::exception& error) {
    if (fault) *fault = error.what();
  }
  return start;
}

RigidBody::Inertia::Inertia(const MassProperties& mass)
    : xx_(mass.inertia_xx_kg_m2), yy_(mass.inertia_yy_kg_m2), zz_(mass.inertia_zz_kg_m2), xz_(mass.inertia_xz_kg_m2) {
  // An aircraft without inertia in its files is flown all the same.
  constexpr double kNone = 1e-6;
  const double xz2 = Power(xz_, 2);
  determinant_ = xx_ * zz_ - xz2;
  if (determinant_ == 0) determinant_ = kNone;
  if (yy_ == 0) yy_ = kNone;
  roll_by_qr_ = zz_ * (zz_ - yy_) + xz2;
  yaw_by_pq_ = xx_ * (xx_ - yy_) + xz2;
  roll_yaw_coupling_ = xz_ * (xx_ - yy_ + zz_);
}

Vector3 RigidBody::Inertia::Acceleration(const Vector3& moment_body_nm, const Vector3& rates_radps) const {
  const auto& [p, q, r] = rates_radps;
  const auto& [roll, pitch, yaw] = moment_body_nm;
  return {(zz_ * roll + xz_ * yaw - roll_by_qr_ * q * r + roll_yaw_coupling_ * p * q) / determinant_,
          (pitch + (zz_ - xx_) * p * r - xz_ * (Power(p, 2) - Power(r, 2))) / yy_,
          (xz_ * roll + xx_ * yaw + yaw_by_pq_ * p * q - roll_yaw_coupling_ * q * r) / determinant_};
}

RigidBody::RigidBody(Airframe airframe, double step_s, const FlightStart& start)
    : airframe_(std::move(airframe)), inertia_(airframe_.mass), frame_(start.origin), step_s_(step_s), turn_(Vector3{}) {
  if (!airframe_.aerodynamics) throw std::invalid_argument("a rigid body without aerodynamics");
  Initialize(start);
}

void RigidBody::Initialize(const FlightStart& start) {
  frame_ = LocalEarthFrame(start.origin);
  wind_ned_mps_ = {};
  commands_ = {};
  servo_tilt_deg_ = {};
  readings_ = {};
  readings_.motion = start.motion;
  Publish();
}

PropulsionConditions RigidBody::BeginStep() {
  readings_.servos = LoadServos();
  const Vector3 air_velocity = readings_.motion.velocity_body_mps - turn_.ToBody(wind_ned_mps_);
  return {.air_velocity_body_mps = air_velocity,
          .inflow_mps = air_velocity.Norm(),
          .servo_current_a = readings_.servos->current_a,
          .environment = readings_.environment};
}

void RigidBody::FinishStep(const BodyLoads& propulsion) {
  const AeroCoefficients increments = airframe_.aerodynamics->SurfaceIncrements(commands_.surfaces_deg);
  const auto stage_at = [&](const BodyMotion& motion) {
    return StageAt(motion, AttitudeTurn(motion.attitude_rad), propulsion, increments);
  };
  const BodyMotion start = readings_.motion;
  const BodyMotion k1 = StageAt(start, turn_, propulsion, increments).rate;
  const BodyMotion k2 = stage_at(start + 0.5 * step_s_ * k1).rate;
  const BodyMotion k3 = stage_at(start + 0.5 * step_s_ * k2).rate;
  const MotionStage last = stage_at(start + step_s_ * k3);
  readings_.motion = start + step_s_ / 6.0 * (k1 + 2.0 * k2 + 2.0 * k3 + last.rate);

  readings_.last_stage = last;
  readings_.propulsion = propulsion;
  readings_.thrust_n = propulsion.force_body_n.z < 0 ? -propulsion.force_body_n.z : propulsion.force_body_n.x;
  readings_.commands = commands_;
  Publish();
  readings_.time_s += step_s_;
}

MotionStage RigidBody::StageAt(const BodyMotion& motion, const BodyLoads& propulsion) const {
  return StageAt(motion, AttitudeTurn(motion.attitude_rad), propulsion,
                 airframe_.aerodynamics->SurfaceIncrements(commands_.surfaces_deg));
}

MotionStage RigidBody::StageAt(const BodyMotion& motion, const AttitudeTurn& turn, const BodyLoads& propulsion,
                               const AeroCoefficients& increments) const {
  const Vector3& velocity = motion.velocity_body_mps;
  const Vector3& rates = motion.rates_radps;
  const Aerodynamics& aerodynamics = *airframe_.aerodynamics;
  const double mass = airframe_.mass.mass_kg;
  const double altitude = AltitudeAt(motion);
  MotionStage stage;

  const Vector3 air_velocity = velocity - turn.ToBody(wind_ned_mps_);
  const Airflow flow = aerodynamics.FlowAt(air_velocity, rates, AirDensity(altitude), rate_blend_);
  stage.aerodynamic = aerodynamics.LoadsIn(flow, increments);
  const Vector3 weight = turn.ToBody({0.0, 0.0, mass * NormalGravity(frame_.Origin().latitude_deg, altitude)});
  BodyLoads ground;
  for (const LandingGear& wheel : airframe_.wheels) {
    if (const std::optional<BodyLoads> reaction = wheel.Reaction(motion, turn, step_s_)) {
      stage.on_wheels = true;
      ground.force_body_n = ground.force_body_n + reaction->force_body_n;
      ground.moment_body_nm = ground.moment_body_nm + reaction->moment_body_nm;
    }
  }
  stage.wheel_force_body_n = ground.force_body_n;
  stage.total = {stage.aerodynamic.force_body_n + propulsion.force_body_n + weight + ground.force_body_n,
                 stage.aerodynamic.moment_body_nm + propulsion.moment_body_nm + ground.moment_body_nm};

  // With the nose straight up or down, roll and yaw turn about the same axis and yaw has no rate of its own.
  const double cos_pitch = std::abs(turn.cos_pitch) < 1e-4 ? std::copysign(1e-4, turn.cos_pitch) : turn.cos_pitch;
  const auto& [p, q, r] = rates;
  const double turning = q * turn.sin_roll + r * turn.cos_roll;
  stage.rate = {.velocity_body_mps = stage.total.force_body_n / mass - rates.Cross(velocity),
                .rates_radps = inertia_.Acceleration(stage.total.moment_body_nm, rates),
                .attitude_rad = {p + turning * std::tan(motion.attitude_rad.y), q * turn.cos_roll - r * turn.sin_roll,
                                 turning / cos_pitch},
                .position_ned_m = turn.ToNed(velocity)};
  return stage;
}

ServoReadings RigidBody::LoadServos() {
  const double airspeed = FiniteOrZero(readings_.airspeed_mps);
  const auto deflection = [&](ControlSurface surface) { return std::abs(FiniteOrZero(commands_.Surface(surface))); };
  const double deflections = deflection(ControlSurface::kAileron) + deflection(ControlSurface::kLeftRuddervator) +
                             deflection(ControlSurface::kRightRuddervator);
  ServoReadings servos;
  servos.surface_load_pct = ClampOf(0.035 * airspeed * airspeed + 0.75 * deflections, 0.0, 100.0);
  servos.surface_current_a = 0.10 + 0.018 * servos.surface_load_pct;

  // More in fast air, away from the middle position and on the move.
  const double holding = 0.12 + 0.002 * airspeed;
  const auto tilt_current = [&](double command_deg, double& last_deg) {
    const double tilt = FiniteOrZero(command_deg);
    const double rate = std::abs(tilt - last_deg) / MaxOf(step_s_, 1e-9);
    last_deg = tilt;
    return MinOf(8.0, MaxOf(0.0, holding + 0.003 * std::abs(tilt - 45.0) + 0.006 * rate));
  };
  servos.tilt_left_current_a = tilt_current(commands_.tilt_deg.left, servo_tilt_deg_.left);
  servos.tilt_right_current_a = tilt_current(commands_.tilt_deg.right, servo_tilt_deg_.right);
  servos.current_a = servos.surface_current_a + servos.tilt_left_current_a + servos.tilt_right_current_a;
  return servos;
}

void RigidBody::Publish() {
  RigidBodyReadings& now = readings_;
  const BodyMotion& motion = now.motion;
  turn_ = AttitudeTurn(motion.attitude_rad);
  now.step_s = step_s_;
  now.wind_ned_mps = wind_ned_mps_;
  now.wind_body_mps = turn_.ToBody(wind_ned_mps_);
  now.air_velocity_body_mps = motion.velocity_body_mps - now.wind_body_mps;
  now.velocity_ned_mps = turn_.ToNed(motion.velocity_body_mps);
  now.air_velocity_ned_mps = turn_.ToNed(now.air_velocity_body_mps);

  const auto& [u, v, w] = motion.velocity_body_mps;
  const Vector3& air = now.air_velocity_body_mps;
  const Vector3& ground = now.velocity_ned_mps;
  now.speed_mps = std::sqrt(Power(u, 2) + Power(v, 2) + Power(w, 2));
  now.airspeed_mps = air.Norm();
  now.ground_speed_mps = std::sqrt(Power(ground.x, 2) + Power(ground.y, 2));
  now.course_deg = now.ground_speed_mps > 1e-9 ? Degrees(std::atan2(ground.y, ground.x)) : 0.0;
  now.alpha_deg = air.x != 0 ? Degrees(std::atan2(air.z, air.x)) : 0.0;
  now.beta_deg = now.airspeed_mps > 0 ? Degrees(ArcSine(air.y / now.airspeed_mps)) : 0.0;
  now.environment = EnvironmentAt(AltitudeAt(motion), frame_.Origin().latitude_deg);
}

}  // namespace aerodt::engine::dynamics::vdt
