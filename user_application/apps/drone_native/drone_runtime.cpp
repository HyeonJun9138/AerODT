#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <numbers>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>

#include "aerodt/digital_twin/runtime/uam_vehicle_runtime.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include "aerodt/digital_twin/simulation/environment/flat_ground_contact_model.hpp"
#include "civil_instruments.hpp"

namespace aerodt::digital_twin::runtime {
// Package-specific loaders generated into the civil DroneSim target.
UamRuntimeConfig LoadCivilHexRuntimeConfig();
UamRuntimeConfig LoadCivilPusherRuntimeConfig();
UamRuntimeConfig LoadKp2MiniRuntimeConfig();
}

namespace aerodt::user_application::drone_native {
namespace runtime = digital_twin::runtime;
namespace flight = digital_twin::simulation::control::simple_flight;
using digital_twin::simulation::environment::FlatGroundContactModel;
using foundation::math::Vector3;
using Triple = std::array<double, 3>;
constexpr double kRadians = std::numbers::pi / 180.0;

struct Profile {
  std::string_view id;
  double mass_kg, motor_diagonal_m, lateral_hub_fraction, body_clearance_m;
  double prop_diameter_m, max_rpm, motor_response_s, max_tilt_deg;
};
constexpr Profile kProfiles[] = {
#include "drone_profiles.inc"
};

struct PilotResponse {
  std::string_view id;
  double acceleration_mps2, brake_mps2, vertical_mps2, yaw_acceleration_deg_s2;
  double cruise_lateral_acceleration_mps2{};
};
constexpr PilotResponse kPilotResponses[] = {
#include "pilot_response.inc"
};

PilotResponse PilotResponseFor(std::string_view id) {
  const auto profile = std::find_if(std::begin(kPilotResponses), std::end(kPilotResponses),
                                    [id](const auto& p) { return p.id == id; });
  if (profile == std::end(kPilotResponses)) throw std::invalid_argument("Unknown civil pilot response.");
  return *profile;
}

struct ImuObservation {
  std::uint64_t sequence{};
  double time_s{};
  std::array<double, 4> orientation_wxyz{};
  Triple angular_velocity_radps{}, specific_force_mps2{};
};
struct GpsObservation {
  std::uint64_t sequence{};
  double time_s{}, latitude_deg{}, longitude_deg{}, altitude_m{};
  Triple velocity_ned_mps{};
  std::int32_t has_3d_fix{};
};
struct DroneObservation {
  double time_s{}, north_m{}, east_m{}, altitude_m{}, north_mps{}, east_mps{}, climb_mps{};
  double heading_deg{}, pitch_deg{}, roll_deg{};
  std::array<double, 4> rotors_rpm{};
  std::int32_t grounded{};
  ImuObservation imu{};
  GpsObservation gps{};
  BarometerObservation barometer{};
  MagnetometerObservation magnetometer{};
  RangeObservation rangefinder{};
};

// Extends the original four-rotor C ABI without changing its buffer layout.
enum class Regime : std::int32_t { hover, transition_to_cruise, cruise, transition_to_hover };
// Left, right in the body frame. All angles increase from vertical towards cruise.
struct FrontHingeObservation {
  std::array<double, 2> actual_deg{}, target_deg{}, rate_deg_s{};
};
struct PropulsionObservation {
  std::array<double, 6> rotors_rpm{};
  double wing_lift_n{};
  std::int32_t rotor_count{};
  Regime flight_regime{};
};
// The control surfaces of a winged VTOL in its package's lifting-surface order (the `links` of model.json that
// carry lift): how far each has turned. The sign is the package's own (`control-surface-cl-per-rad`).
struct SurfaceObservation {
  std::array<double, 4> angle_deg{};
  std::int32_t count{};
};

Triple Components(const Vector3& v) { return {v.x, v.y, v.z}; }
double Seconds(std::chrono::nanoseconds duration) {
  return std::chrono::duration<double>(duration).count();
}

Vector3 Horizontal(Vector3 value) { return {value.x, value.y, 0}; }

Vector3 LimitLength(Vector3 value, double limit) {
  const double norm = value.Norm();
  return norm > limit ? value * (limit / norm) : value;
}

double Slew(double value, double target, double delta) {
  return value + std::clamp(target - value, -delta, delta);
}

double Wrap(double angle) { return std::remainder(angle, 2 * std::numbers::pi); }

double AdvanceHeading(double target, double measured, double increment, double lead_limit) {
  const double error = Wrap(target - measured);
  // Limit additional lead without moving a held reference when wind or
  // the handover between rotors and wing temporarily deflects the nose.
  const double change = std::clamp(increment, std::min(0.0, -lead_limit - error),
                                  std::max(0.0, lead_limit - error));
  return Wrap(target + change);
}

double VelocityResponseTime(const runtime::UamRuntimeConfig& config) {
  const auto& tuning = config.simple_flight;
  if (config.airframe == flight::Airframe::vtol_front_tiltrotor) {
    return 1 / tuning.model_based.horizontal_velocity_gain_per_s;
  }
  const auto& cascade = tuning.multirotor;
  // Linearize horizontal acceleration around hover: a ~= g * bank.
  const double gain = config.fast_physics.gravity_ned_mps2.z *
      cascade.angle_level.maximum[flight::kRollAxis] *
      cascade.velocity.pid[flight::kRollAxis].proportional_gain;
  return 1 / std::max(gain, .75);
}

runtime::UamRuntimeConfig MakeConfig(std::string_view id, double heading,
                                     Triple home, Vector3 wind) {
  auto profile = std::find_if(std::begin(kProfiles), std::end(kProfiles),
                              [id](const Profile& p) { return p.id == id; });
  if (!std::isfinite(heading) || !wind.IsFinite() || !std::isfinite(home[0]) ||
      !std::isfinite(home[1]) || !std::isfinite(home[2]) ||
      std::abs(home[0]) >= 89.99 || std::abs(home[1]) > 180)
    throw std::invalid_argument("Invalid drone heading, wind or GPS origin.");
  runtime::UamRuntimeConfig config;
  if (id == "hex_pro") config = runtime::LoadCivilHexRuntimeConfig();
  else if (id == "vtol_pusher") config = runtime::LoadCivilPusherRuntimeConfig();
  else if (id == "kp2_mini") config = runtime::LoadKp2MiniRuntimeConfig();
  else if (profile != std::end(kProfiles)) config = runtime::LoadAeroDTQuadrotorRuntimeConfig();
  else throw std::invalid_argument("Unknown civil drone model.");
  config.entity_id = std::string(id);
  config.sensors.home_latitude_deg = home[0];
  config.sensors.home_longitude_deg = home[1];
  config.sensors.home_altitude_m = home[2];
  config.initial_orientation_body_to_ned = foundation::math::Quaternion::FromRollPitchYaw(0, 0, heading * kRadians);
  config.contact.physical_impulse_units = true;
  config.contact.collision_offset_m = 0;
  // A slow civil skid landing can touch one side first while countering
  // wind. Use the planar support model inside a modest landing tilt cone.
  config.contact.landing_axis_tolerance = 1 - std::cos(22 * kRadians);
  config.fast_physics.aerodynamic_environment.wind_velocity_ned_mps = wind;
  if (profile == std::end(kProfiles)) return config;
  config.body_ground_clearance_m = profile->body_clearance_m;
  config.initial_position_ned_m.z = -profile->body_clearance_m;
  auto& tilt_limit = config.simple_flight.multirotor.angle_level.maximum;
  tilt_limit[flight::kRollAxis] = tilt_limit[flight::kPitchAxis] = profile->max_tilt_deg * kRadians;
  auto& physics = config.fast_physics;
  const auto& base_hub = config.rotors.at(0).parameters.position_body_m;
  const double span_scale = profile->motor_diagonal_m / (2 * std::hypot(base_hub.x, base_hub.y));
  const double inertia_scale = profile->mass_kg / physics.mass_kg * span_scale * span_scale;
  physics.mass_kg = profile->mass_kg;
  for (double& component : physics.inertia_body_kg_m2.values) component *= inertia_scale;
  for (auto& face : physics.drag_faces) {
    face.position_body_m = face.position_body_m * span_scale;
    face.area_m2 *= span_scale * span_scale;
  }
  const double lateral = profile->motor_diagonal_m * profile->lateral_hub_fraction;
  const double forward = std::sqrt(std::pow(profile->motor_diagonal_m / 2, 2) - lateral*lateral);
  for (auto& rotor : config.rotors) {
    auto& r = rotor.parameters;
    r.position_body_m = {std::copysign(forward, r.position_body_m.x),
                         std::copysign(lateral, r.position_body_m.y), -0.06 * profile->motor_diagonal_m};
    r.propeller_diameter_m = profile->prop_diameter_m;
    r.max_rpm = profile->max_rpm;
    r.smoothing_time_constant_s = profile->motor_response_s;
  }
  return config;
}

class DroneRuntime final {
 public:
  explicit DroneRuntime(runtime::UamRuntimeConfig config)
      : vehicle_(std::move(config)),
        ground_({.ground_plane_down_m = 0, .body_ground_clearance_m = vehicle_.Config().body_ground_clearance_m}),
        response_(PilotResponseFor(vehicle_.Config().entity_id)),
        response_time_s_(VelocityResponseTime(vehicle_.Config())) {
    propulsion_.rotor_count = static_cast<std::int32_t>(vehicle_.Config().rotors.size());
    pilot_heading_rad_ = flight::GroundTruthStateEstimator(vehicle_.State()).RollPitchYawRad().z;
    if (vehicle_.Config().rotors.size() > propulsion_.rotors_rpm.size())
      throw std::invalid_argument("Too many rotors for the civil drone observation.");
    const auto& model = vehicle_.Config();
    if (model.lifting_surfaces.size() > surfaces_.angle_deg.size())
      throw std::invalid_argument("Too many control surfaces for the civil drone observation.");
    surfaces_.count = static_cast<std::int32_t>(model.lifting_surfaces.size());
    if (model.airframe == flight::Airframe::vtol_front_tiltrotor) {
      if (model.tilts.size() != front_indices_.size())
        throw std::invalid_argument("Front tilt requires a left and a right hinge.");
      for (std::size_t i = 0; i < model.tilts.size(); ++i) {
        const auto rotor = std::find_if(model.rotors.begin(), model.rotors.end(),
            [&](const auto& r) { return r.id == model.tilts[i].target_rotor_id; });
        if (rotor == model.rotors.end() || rotor->parameters.position_body_m.x <= 0. ||
            rotor->parameters.position_body_m.y == 0.)
          throw std::invalid_argument("Front hinge must have a forward rotor on one side.");
        front_indices_[rotor->parameters.position_body_m.y < 0. ? 0 : 1] = i;
      }
      if (front_indices_[0] == model.tilts.size() || front_indices_[1] == model.tilts.size())
        throw std::invalid_argument("Both hinges are on the same side.");
    }
  }

  void SetCruise(bool enabled) {
    if (enabled && !vehicle_.Config().simple_flight.fixed_wing_capable)
      throw std::invalid_argument("Cruise requires a winged VTOL.");
    if (enabled && Observe().grounded)
      throw std::invalid_argument("Take off vertically before requesting cruise.");
    if (enabled != cruise_requested_) {
      const auto& state = vehicle_.State();
      pilot_heading_rad_ = flight::GroundTruthStateEstimator(state).RollPitchYawRad().z;
      commanded_yaw_rate_ = 0;
      hover_point_.reset();
      if (!enabled) {
        // Brake from the actual velocity at conversion. The forward cruise
        // bias is an airspeed offset and cannot be reused as a hover speed.
        command_velocity_ = Horizontal(state.linear_velocity_ned_mps) + Vector3{0, 0, command_velocity_.z};
      }
      cruise_requested_ = enabled;
      propulsion_.flight_regime = enabled ? Regime::transition_to_cruise : Regime::transition_to_hover;
    }
  }

  void SetWind(Vector3 wind) { vehicle_.SetWind(wind); }

  ModelIdentification Identify() const noexcept {
    const auto& model = vehicle_.Config();
    return {model.entity_id.c_str(), flight::ToString(model.airframe), model.fast_physics.mass_kg,
            std::chrono::duration_cast<std::chrono::nanoseconds>(model.step).count(),
            static_cast<std::int32_t>(model.rotors.size()), static_cast<std::int32_t>(model.tilts.size())};
  }

  const PropulsionObservation& Propulsion() const noexcept { return propulsion_; }
  double FrontTiltDeg() const noexcept { return front_tilt_deg_; }
  const FrontHingeObservation* FrontHinges() const noexcept {
    return vehicle_.Config().airframe == flight::Airframe::vtol_front_tiltrotor ? &front_hinges_ : nullptr;
  }
  const SurfaceObservation& Surfaces() const noexcept { return surfaces_; }

  void Step(double north, double east, double climb, double yaw_rate, double elapsed) {
    const Vector3 velocity{north, east, -climb};
    if (!velocity.IsFinite() || !std::isfinite(yaw_rate) || !std::isfinite(elapsed) ||
        elapsed < 0 || elapsed > 30 || velocity.Norm() > 100 || std::abs(yaw_rate) > 720)
      throw std::invalid_argument("Drone command outside native bounds.");
    remainder_ += std::chrono::nanoseconds(std::llround(elapsed * 1e9));
    const auto step = vehicle_.Config().step;
    while (remainder_ >= step) {
      auto contact = ground_.Observe(vehicle_.State());
      const bool idle = climb <= 0 && (vehicle_.IsGrounded() || contact.has_collided);
      if (idle) ResetPilot();
      const auto tick = idle ? vehicle_.Advance(
          flight::ControlAxes{.wrench_request = digital_twin::contracts::Wrench{}, .rotor_cutoff = true}, contact)
          : StepVelocity(velocity, yaw_rate * kRadians, contact);
      RecordInstruments(tick);
      remainder_ -= step;
    }
  }

  DroneObservation Observe() const {
    const auto& s = vehicle_.State();
    const auto angles = flight::GroundTruthStateEstimator(s).RollPitchYawRad();
    // A body spawned at rest can already touch the plane before FastPhysics
    // latches its first downward landing collision.
    const bool grounded = vehicle_.IsGrounded() ||
        (ground_.Observe(s).has_collided && s.linear_velocity_ned_mps.NormSquared() < 1e-8);
    return {.time_s = Seconds(s.time.elapsed), .north_m = s.position_ned_m.x,
            .east_m = s.position_ned_m.y,
            .altitude_m = grounded ? 0.0 : std::max(0.0, -s.position_ned_m.z - vehicle_.Config().body_ground_clearance_m),
            .north_mps = s.linear_velocity_ned_mps.x, .east_mps = s.linear_velocity_ned_mps.y,
            .climb_mps = -s.linear_velocity_ned_mps.z,
            .heading_deg = std::fmod(angles.z / kRadians + 360, 360),
            .pitch_deg = angles.y / kRadians, .roll_deg = angles.x / kRadians,
            .rotors_rpm = {propulsion_.rotors_rpm[0], propulsion_.rotors_rpm[1],
                           propulsion_.rotors_rpm[2], propulsion_.rotors_rpm[3]},
            .grounded = grounded, .imu = imu_, .gps = gps_,
            .barometer = instruments_.barometer, .magnetometer = instruments_.magnetometer,
            .rangefinder = instruments_.rangefinder};
  }

 private:
  void ResetPilot() {
    command_velocity_ = {};
    commanded_yaw_rate_ = 0;
    pilot_heading_rad_ = flight::GroundTruthStateEstimator(vehicle_.State()).RollPitchYawRad().z;
    hover_point_.reset();
    altitude_hold_down_m_.reset();
  }

  Vector3 ShapeVelocity(Vector3 requested, double dt) {
    const auto& state = vehicle_.State();
    const auto planar = Horizontal(command_velocity_);
    const auto planar_request = Horizontal(requested);
    const auto change = planar_request - planar;
    const double rate = change.Dot(planar) < 0 ? response_.brake_mps2 : response_.acceleration_mps2;
    const auto next = planar + LimitLength(change, rate * dt);
    command_velocity_ = {next.x, next.y,
                         Slew(command_velocity_.z, requested.z, response_.vertical_mps2 * dt)};
    // Lead the inner velocity loop through its attitude response. Stay within
    // the requested velocity so braking cannot turn into a reverse command.
    const auto preview = LimitLength(planar_request - next, rate * .8 * response_time_s_);

    const bool can_hold_position = !cruise_requested_ && planar_request.NormSquared() <= 1e-8;
    if (!can_hold_position) {
      hover_point_.reset();
    } else if (!hover_point_ && next.NormSquared() < .01) {
      const auto motion = Horizontal(state.linear_velocity_ned_mps);
      // Capture the predicted stopping point even if a stiff wind is still
      // drifting the aircraft faster than the terminal hover tolerance.
      const bool near_stationary = motion.NormSquared() < .06;
      const bool steady_drift = motion.NormSquared() < 1.5 * 1.5 &&
          Horizontal(state.linear_acceleration_ned_mps2).NormSquared() < .01;
      if (near_stationary || steady_drift) {
        hover_point_ = Horizontal(state.position_ned_m) + motion * response_time_s_;
      }
    }
    if (std::abs(requested.z) > 1e-4) {
      altitude_hold_down_m_.reset();
    } else if (!altitude_hold_down_m_ && !vehicle_.IsGrounded() &&
               std::abs(command_velocity_.z) < .06 && std::abs(state.linear_velocity_ned_mps.z) < .16) {
      altitude_hold_down_m_ = state.position_ned_m.z;
    }
    const auto correction = hover_point_ ?
        LimitLength((*hover_point_ - Horizontal(state.position_ned_m)) * .65, 1.5) : Vector3{};
    const double vertical_correction = altitude_hold_down_m_ ?
        std::clamp((*altitude_hold_down_m_ - state.position_ned_m.z) * .65, -.85, .85) : 0.0;
    return command_velocity_ + preview + correction + Vector3{0, 0, vertical_correction};
  }

  runtime::UamTickResult StepVelocity(Vector3 velocity, double yaw_rate,
      const digital_twin::contracts::ContactObservation& contact) {
    const auto& config = vehicle_.Config();
    const auto& state = vehicle_.State();
    const double dt = Seconds(config.step);
    const double heading = flight::GroundTruthStateEstimator(state).RollPitchYawRad().z;
    velocity = ShapeVelocity(velocity, dt);
    if (cruise_requested_) return StepCruise(velocity, yaw_rate, heading, dt, contact);

    commanded_yaw_rate_ = Slew(commanded_yaw_rate_, yaw_rate,
                               response_.yaw_acceleration_deg_s2 * kRadians * dt);
    pilot_heading_rad_ = AdvanceHeading(pilot_heading_rad_, heading, commanded_yaw_rate_ * dt, .55);
    if (config.airframe == flight::Airframe::vtol_quad_pusher) {
      return vehicle_.AdvanceVelocityGoal(flight::VelocityYawRateGoalNed{
          .velocity_ned_mps = velocity, .yaw_rate_body_radps = commanded_yaw_rate_ +
              2 * Wrap(pilot_heading_rad_ - heading)}, false, contact);
    }
    return vehicle_.AdvanceVelocityGoal(flight::VelocityYawAngleGoalNed{
        .velocity_ned_mps = velocity, .yaw_angle_ned_rad = pilot_heading_rad_}, false, contact);
  }

  runtime::UamTickResult StepCruise(
      Vector3 velocity, double yaw_rate, double heading, double dt,
      const digital_twin::contracts::ContactObservation& contact) {
    const auto& config = vehicle_.Config();
    const auto& tuning = config.simple_flight;
    const auto wind = Horizontal(vehicle_.Environment().wind_velocity_ned_mps);
    const auto airflow = Horizontal(vehicle_.State().linear_velocity_ned_mps) - wind;
    const double rate_limit = response_.cruise_lateral_acceleration_mps2 /
        std::max(tuning.fixed_wing_forward_speed_mps, airflow.Norm());
    const double target_rate = std::clamp(yaw_rate, -rate_limit, rate_limit);
    commanded_yaw_rate_ = Slew(commanded_yaw_rate_, target_rate, .30 * dt);
    pilot_heading_rad_ = AdvanceHeading(pilot_heading_rad_, heading, commanded_yaw_rate_ * dt, .66);

    const Vector3 forward{std::cos(heading), std::sin(heading), 0};
    const double speed_bias = velocity.Dot(forward);
    const double airspeed_target = std::clamp(tuning.fixed_wing_forward_speed_mps + speed_bias,
        tuning.fixed_wing_stall_speed_mps, tuning.fixed_wing.velocity.maximum[flight::kPitchAxis]);
    const Vector3 track_right{-std::sin(pilot_heading_rad_), std::cos(pilot_heading_rad_), 0};
    const double crab = std::asin(std::clamp(-wind.Dot(track_right) / airspeed_target, -.60, .60));
    const double nose = Wrap(pilot_heading_rad_ + crab);

    if (config.airframe == flight::Airframe::vtol_quad_pusher) {
      // Feed the rotor attitude loop the bank that supplies centripetal
      // acceleration. The lateral target also cancels crosswind sideslip.
      const double turn = std::clamp(commanded_yaw_rate_ + 1.25 * Wrap(nose - heading),
                                     -rate_limit, rate_limit);
      const double gravity = config.fast_physics.gravity_ned_mps2.z;
      const double roll_for_turn = std::atan2(turn * std::max(0.0, airflow.Dot(forward)), gravity);
      const auto& rotor_control = tuning.multirotor;
      const double bank_per_mps = rotor_control.velocity.pid[flight::kRollAxis].proportional_gain *
                                  rotor_control.angle_level.maximum[flight::kRollAxis];
      const Vector3 right{-forward.y, forward.x, 0};
      const double lateral_velocity = wind.Dot(right) + roll_for_turn / bank_per_mps;
      return vehicle_.AdvanceVelocityGoal(flight::VelocityYawRateGoalNed{
          .velocity_ned_mps = forward * speed_bias + right * lateral_velocity + Vector3{0, 0, velocity.z},
          .yaw_rate_body_radps = turn}, true, contact);
    }
    const Vector3 air_track{std::cos(nose), std::sin(nose), 0};
    return vehicle_.AdvanceVelocityGoal(flight::VelocityYawAngleGoalNed{
        .velocity_ned_mps = air_track * airspeed_target + wind + Vector3{0, 0, velocity.z},
        .yaw_angle_ned_rad = nose}, true, contact);
  }

  void RecordInstruments(const runtime::UamTickResult& tick) {
    instruments_.Sample(tick.state.vehicle, vehicle_.Config().sensors.home_altitude_m);
    // Package definition order matches visual links. Mixer order can differ.
    for (std::size_t i = 0; i < tick.rotors.size(); ++i)
      propulsion_.rotors_rpm[i] = tick.rotors[i].value.rotating_speed_radps * 30 / std::numbers::pi;
    for (std::size_t i = 0; i < tick.control_surfaces.size() && i < surfaces_.angle_deg.size(); ++i)
      surfaces_.angle_deg[i] = tick.control_surfaces[i].value.angle_rad / kRadians;
    propulsion_.wing_lift_n = tick.upward_wing_force_n;
    if (vehicle_.Config().airframe == flight::Airframe::vtol_front_tiltrotor) {
      for (std::size_t side = 0; side < front_indices_.size(); ++side) {
        const auto index = front_indices_[side];
        const auto& hinge = tick.tilts.at(index).value;
        const auto& parameters = vehicle_.Config().tilts[index].parameters;
        front_hinges_.actual_deg[side] = hinge.angle_rad / kRadians;
        front_hinges_.target_deg[side] = parameters.AngleForControl(hinge.mapped_control) / kRadians;
        front_hinges_.rate_deg_s[side] = hinge.rate_radps / kRadians;
      }
      const auto& actual = front_hinges_.actual_deg;
      front_tilt_deg_ = std::clamp(90 - (actual[0] + actual[1]) / 2, 0.0, 90.0);
      if (tick.front_tilt_diagnostics) propulsion_.wing_lift_n = tick.front_tilt_diagnostics->wing_lift_n;
      if (tick.state.is_grounded) cruise_requested_ = false;
      if (cruise_requested_)
        propulsion_.flight_regime = tick.transition.mode == flight::FlightMode::fixed_wing ?
            Regime::cruise : Regime::transition_to_cruise;
      else propulsion_.flight_regime = front_tilt_deg_ > 89.5 ? Regime::hover : Regime::transition_to_hover;
    } else if (vehicle_.Config().airframe == flight::Airframe::vtol_quad_pusher) {
      const auto& physics = vehicle_.Config().fast_physics;
      const double weight_n = physics.mass_kg * physics.gravity_ned_mps2.z;
      if (tick.state.is_grounded) {
        cruise_requested_ = false;
        propulsion_.flight_regime = Regime::hover;
      } else if (cruise_requested_) {
        const double threshold = propulsion_.flight_regime == Regime::cruise ? .35 : .5;
        propulsion_.flight_regime = tick.upward_wing_force_n > weight_n * threshold
            ? Regime::cruise : Regime::transition_to_cruise;
      } else if (propulsion_.flight_regime == Regime::transition_to_hover &&
                 std::abs(tick.upward_wing_force_n) < weight_n * .15 &&
                 propulsion_.rotors_rpm[4] < 1) {
        propulsion_.flight_regime = Regime::hover;
      }
    }
    if (!tick.sensors.imu.empty()) {
      const auto& s = tick.sensors.imu.front();
      const auto& q = s.orientation_sensor_to_ned;
      imu_ = {s.header.sequence, Seconds(s.header.time.elapsed), {q.w,q.x,q.y,q.z},
              Components(s.angular_velocity_sensor_radps), Components(s.specific_force_sensor_mps2)};
    }
    if (!tick.sensors.gps.empty()) {
      const auto& s = tick.sensors.gps.front();
      gps_ = {s.header.sequence, Seconds(s.header.time.elapsed), s.latitude_deg, s.longitude_deg,
              s.altitude_m, Components(s.velocity_ned_mps), s.has_3d_fix};
    }
  }
  runtime::UamVehicleRuntime vehicle_;
  FlatGroundContactModel ground_;
  const PilotResponse response_;
  const double response_time_s_;
  std::chrono::nanoseconds remainder_{};
  PropulsionObservation propulsion_{};
  SurfaceObservation surfaces_{};
  FrontHingeObservation front_hinges_{};
  std::array<std::size_t, 2> front_indices_{2, 2};
  bool cruise_requested_{};
  double front_tilt_deg_{90.0}, pilot_heading_rad_{}, commanded_yaw_rate_{};
  Vector3 command_velocity_{};
  std::optional<Vector3> hover_point_;
  std::optional<double> altitude_hold_down_m_;
  ImuObservation imu_{};
  GpsObservation gps_{};
  CivilInstruments instruments_{};
};
}  // namespace aerodt::user_application::drone_native

namespace dn = aerodt::user_application::drone_native;
namespace { thread_local std::string last_error; }
#ifdef _WIN32
#define DRONE_API extern "C" __declspec(dllexport)
#else
#define DRONE_API extern "C" __attribute__((visibility("default")))
#endif
DRONE_API const char* aerodt_drone_error_v1() { return last_error.c_str(); }
DRONE_API dn::DroneRuntime* aerodt_drone_create_v1(const char* model, double heading,
    double lat, double lon, double altitude, double wind_n, double wind_e, double wind_d) {
  try {
    if (!model) throw std::invalid_argument("Missing drone model.");
    return new dn::DroneRuntime(dn::MakeConfig(model, heading, {lat,lon,altitude}, {wind_n,wind_e,wind_d}));
  } catch (const std::exception& e) { last_error = e.what(); return nullptr; }
}
DRONE_API void aerodt_drone_destroy_v1(dn::DroneRuntime* runtime) { delete runtime; }
DRONE_API int aerodt_drone_set_wind_v1(dn::DroneRuntime* runtime, double north, double east, double down) {
  try {
    if (!runtime) throw std::invalid_argument("Missing drone runtime.");
    runtime->SetWind({north, east, down});
    return 1;
  } catch (const std::exception& e) { last_error = e.what(); return 0; }
}
DRONE_API int aerodt_drone_model_v1(const dn::DroneRuntime* runtime, dn::ModelIdentification* out,
                                    std::size_t size) {
  if (!runtime || !out || size != sizeof(*out)) {
    last_error = "Invalid drone model buffer.";
    return 0;
  }
  *out = runtime->Identify();
  return 1;
}
DRONE_API int aerodt_drone_step_v1(dn::DroneRuntime* runtime, double north, double east,
    double climb, double yaw_rate, double elapsed) {
  try {
    if (!runtime) throw std::invalid_argument("Missing drone runtime.");
    runtime->Step(north, east, climb, yaw_rate, elapsed);
    return 1;
  } catch (const std::exception& e) { last_error = e.what(); return 0; }
}
DRONE_API int aerodt_drone_observe_v1(dn::DroneRuntime* runtime, dn::DroneObservation* out, std::size_t size) {
  try {
    if (!runtime || !out || size != sizeof(*out)) throw std::invalid_argument("Invalid drone observation buffer.");
    *out = runtime->Observe();
    return 1;
  } catch (const std::exception& e) { last_error = e.what(); return 0; }
}
DRONE_API int aerodt_drone_propulsion_v2(dn::DroneRuntime* runtime, dn::PropulsionObservation* out,
    std::size_t size) {
  if (!runtime || !out || size != sizeof(*out)) {
    last_error = "Invalid propulsion observation buffer.";
    return 0;
  }
  *out = runtime->Propulsion();
  return 1;
}
DRONE_API int aerodt_drone_set_cruise_v2(dn::DroneRuntime* runtime, int enabled) {
  try {
    if (!runtime || (enabled != 0 && enabled != 1)) throw std::invalid_argument("Invalid cruise request.");
    runtime->SetCruise(enabled != 0);
    return 1;
  } catch (const std::exception& e) { last_error = e.what(); return 0; }
}
DRONE_API int aerodt_drone_front_tilt_v3(dn::DroneRuntime* runtime, double* degrees) {
  if (!runtime || !degrees) { last_error = "Missing front tilt observation."; return 0; }
  *degrees = runtime->FrontTiltDeg();
  return 1;
}
DRONE_API int aerodt_drone_front_hinges_v4(dn::DroneRuntime* runtime, dn::FrontHingeObservation* out,
                                          std::size_t size) {
  const auto* hinges = runtime ? runtime->FrontHinges() : nullptr;
  if (!hinges || !out || size != sizeof(*out)) {
    last_error = "Invalid front hinge observation.";
    return 0;
  }
  *out = *hinges;
  return 1;
}
DRONE_API int aerodt_drone_surfaces_v5(dn::DroneRuntime* runtime, dn::SurfaceObservation* out, std::size_t size) {
  if (!runtime || !out || size != sizeof(*out)) {
    last_error = "Invalid control surface observation buffer.";
    return 0;
  }
  *out = runtime->Surfaces();
  return 1;
}
