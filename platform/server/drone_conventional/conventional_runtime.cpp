#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <numbers>
#include <stdexcept>
#include <string>

#include "aerodt/digital_twin/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/digital_twin/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/digital_twin/simulation/aerodynamics/fixed_wing_aerodynamics.hpp"
#include "aerodt/digital_twin/simulation/control/simple_flight/ground_truth_state_estimator.hpp"
#include "aerodt/digital_twin/simulation/fast_physics/fast_physics_engine.hpp"
#include "aerodt/digital_twin/simulation/sensors/native_sensor_suite.hpp"
#include "civil_instruments.hpp"

namespace aerodt::user_application::drone_conventional {
namespace sim = digital_twin::simulation;
namespace aero = sim::aerodynamics;
namespace sensors = sim::sensors;
using digital_twin::contracts::VehicleState;
using digital_twin::contracts::Wrench;
using drone_native::ModelIdentification;
using foundation::math::Matrix3;
using foundation::math::Quaternion;
using foundation::math::Vector3;
using Triple = std::array<double, 3>;
using namespace std::chrono_literals;
constexpr auto kStep = 2ms;
constexpr double kDt = std::chrono::duration<double>(kStep).count();
constexpr double kRad = std::numbers::pi / 180.0;
constexpr double kGravity = 9.80665;
constexpr double kSeaLevelDensity = 1.225;
constexpr double kPitchStickTravelRad = 28 * kRad;

// Nosewheel steering is a yaw-rate demand. It reverses when rolling backwards.
double WheelYawRate(double pedal, double forward_speed) {
  return pedal * std::clamp(forward_speed * .22, -1.0, 1.0);
}

struct Profile {
  const char* id;
  double mass_kg, wingspan_m, length_m, body_clearance_m, wing_area_m2;
  double incidence_deg, stall_alpha_deg, lift_slope_per_rad, zero_lift_drag;
  double span_efficiency, servo_response_s;
  double roll_stability, pitch_stability, yaw_stability, roll_damping, pitch_damping, yaw_damping;
  double aileron_moment, elevator_moment, rudder_moment;
  int runway_powered_prop_count;
  double prop_diameter_m, max_rpm, thrust_coefficient, motor_response_s;
  double prop_pitch_speed_mps, rotation_speed_mps, approach_speed_mps, cruise_speed_mps;
  double battery_wh, max_power_w;
  double wheelbase_m{.5 * length_m}, nose_load_fraction{.20};
};
constexpr Profile kProfiles[] = {
#include "conventional_profiles.inc"
};

struct Imu {
  std::uint64_t sequence{};
  double time_s{};
  std::array<double, 4> orientation_wxyz{};
  Triple angular_velocity_radps{}, specific_force_mps2{};
};
struct Gps {
  std::uint64_t sequence{};
  double time_s{}, latitude_deg{}, longitude_deg{}, altitude_m{};
  Triple velocity_ned_mps{};
  std::int32_t has_3d_fix{};
};
struct Observation {
  double time_s{}, north_m{}, east_m{}, altitude_m{}, north_mps{}, east_mps{}, climb_mps{};
  double heading_deg{}, pitch_deg{}, roll_deg{}, prop_rpm{}, throttle{}, airspeed_mps{};
  double ground_speed_mps{}, along_runway_m{}, cross_runway_m{}, battery_pct{}, alpha_deg{};
  std::int32_t grounded{}, on_runway{}, stalled{}, flight_phase{}, prop_count{};
  Imu imu{};
  Gps gps{};
  drone_native::BarometerObservation barometer{};
  drone_native::MagnetometerObservation magnetometer{};
  drone_native::RangeObservation rangefinder{};
};

// Optional, size-checked supplement. Preserve the layout of the v1 observation.
struct RunwayLoads {
  double aileron_deg{}, elevator_deg{}, rudder_deg{}, thrust_n{};
  double normal_n{}, longitudinal_n{}, lateral_n{}, grip_n{};
};

double Seconds(std::chrono::nanoseconds t) { return std::chrono::duration<double>(t).count(); }
Triple Components(const Vector3& v) { return {v.x, v.y, v.z}; }

Matrix3 Inertia(const Profile& p) {
  // Radius of gyration estimates for a lightweight wing and a centrally loaded fuselage.
  const double roll = p.mass_kg * std::pow(.22 * p.wingspan_m, 2);
  const double pitch = p.mass_kg * std::pow(.27 * p.length_m, 2);
  return Matrix3::Diagonal(roll, pitch, roll + pitch);
}

double PressureArea(const Profile& p, double speed) {
  return .5 * kSeaLevelDensity * speed * speed * p.wing_area_m2;
}

double CruiseAlpha(const Profile& p) {
  return p.mass_kg * kGravity / (PressureArea(p, p.cruise_speed_mps) * p.lift_slope_per_rad);
}

aero::FixedWingParameters AerodynamicParameters(const Profile& p) {
  return {.area_m2 = p.wing_area_m2,
          .span_m = p.wingspan_m,
          .incidence_rad = p.incidence_deg * kRad,
          .stall_rad = p.stall_alpha_deg * kRad,
          .lift_slope_per_rad = p.lift_slope_per_rad,
          .zero_lift_drag = p.zero_lift_drag,
          .span_efficiency = p.span_efficiency,
          .trim_alpha_rad = CruiseAlpha(p),
          .stability_per_rad = {p.roll_stability, p.pitch_stability, p.yaw_stability},
          .rate_damping = {p.roll_damping, p.pitch_damping, p.yaw_damping},
          .surface_moment_per_rad = {p.aileron_moment, p.elevator_moment, p.rudder_moment}};
}

sensors::NativeSensorSuiteParameters SensorParameters(Triple home) {
  return {.home_latitude_deg = home[0],
          .home_longitude_deg = home[1],
          .home_altitude_m = home[2],
          .imu = {{.id = "imu", .sample_interval = 4ms}},
          .gps = {{.id = "gps", .sample_interval = 100ms}}};
}

struct Controls {
  double throttle, pitch, roll, yaw;
};

class ConventionalRuntime {
 public:
  ConventionalRuntime(const Profile& profile, double heading, Triple home, Vector3 wind, double length,
                      double width)
      : p_(profile),
        inertia_(Inertia(p_)),
        wing_(AerodynamicParameters(p_)),
        environment_{.air_density_kgpm3 = kSeaLevelDensity, .wind_velocity_ned_mps = wind},
        physics_({.mass_kg = p_.mass_kg, .inertia_body_kg_m2 = inertia_}),
        instruments_(SensorParameters(home)),
        prop_({.normal_rotor = {1, 0, 0},
               .coefficient_of_thrust = p_.thrust_coefficient,
               .max_rpm = p_.max_rpm,
               .propeller_diameter_m = p_.prop_diameter_m,
               .smoothing_time_constant_s = p_.motor_response_s}),
        aileron_({.rotation_rate_rad_per_unit = 22 * kRad, .smoothing_time_constant_s = p_.servo_response_s}),
        elevator_({.rotation_rate_rad_per_unit = 25 * kRad, .smoothing_time_constant_s = p_.servo_response_s}),
        rudder_({.rotation_rate_rad_per_unit = 24 * kRad, .smoothing_time_constant_s = p_.servo_response_s}),
        runway_{std::cos(heading * kRad), std::sin(heading * kRad), 0},
        length_(length),
        width_(width) {
    if (!std::isfinite(heading) || !wind.IsFinite() || !std::isfinite(home[0]) ||
        !std::isfinite(home[1]) || !std::isfinite(home[2]) || std::abs(home[0]) >= 89.99 ||
        std::abs(home[1]) > 180 || !std::isfinite(length) || !std::isfinite(width) || length <= 0 ||
        width <= 0)
      throw std::invalid_argument("Invalid runway, wind or geographic origin.");
    if (!(p_.wheelbase_m > 0 && p_.nose_load_fraction > 0 && p_.nose_load_fraction < 1))
      throw std::invalid_argument("Invalid runway landing gear geometry.");
    VehicleState initial;
    initial.position_ned_m.z = -p_.body_clearance_m;
    initial.orientation_body_to_ned = Quaternion::FromRollPitchYaw(0, 0, heading * kRad);
    physics_.Reset(initial);
    instruments_.Reset(initial);
    previous_.force_ned_n.z = -p_.mass_kg * kGravity;
    loads_.normal_n = -previous_.force_ned_n.z;
    loads_.grip_n = .88 * loads_.normal_n;
  }

  RunwayLoads Loads() const noexcept { return loads_; }

  void SetWind(Vector3 wind) {
    if (!wind.IsFinite()) throw std::invalid_argument("Invalid wind velocity.");
    environment_.wind_velocity_ned_mps = wind;
  }

  void Step(Controls input, double elapsed) {
    if (!std::isfinite(elapsed) || elapsed < 0 || elapsed > 30 || !std::isfinite(input.throttle) ||
        input.throttle < 0 || input.throttle > 1 ||
        !Vector3{input.pitch, input.roll, input.yaw}.IsFinite() ||
        std::max({std::abs(input.pitch), std::abs(input.roll), std::abs(input.yaw)}) > 1)
      throw std::invalid_argument("Expected throttle 0..1, axes -1..1 and elapsed 0..30 seconds.");
    remainder_ += std::chrono::nanoseconds(std::llround(elapsed * 1e9));
    while (remainder_ >= kStep) {
      physics_.Advance(kStep, previous_);
      ResolveContact();
      Sample();
      previous_ = Forces(input);
      remainder_ -= kStep;
    }
  }

  ModelIdentification Identify() const noexcept {
    return {p_.id, "fixed-wing", p_.mass_kg,
            std::chrono::duration_cast<std::chrono::nanoseconds>(kStep).count(),
            p_.runway_powered_prop_count, 0};
  }

  Observation Observe() const {
    const auto& s = physics_.State();
    const auto angles = sim::control::simple_flight::GroundTruthStateEstimator(s).RollPitchYawRad();
    const auto air = wing_.Measure(s, environment_);
    const double alpha = air.alpha_rad / kRad;
    const double speed = std::hypot(s.linear_velocity_ned_mps.x, s.linear_velocity_ned_mps.y);
    const double along = runway_.Dot(s.position_ned_m);
    const double cross = runway_.x * s.position_ned_m.y - runway_.y * s.position_ned_m.x;
    return {.time_s = Seconds(s.time.elapsed),
            .north_m = s.position_ned_m.x,
            .east_m = s.position_ned_m.y,
            .altitude_m = std::max(0.0, -s.position_ned_m.z - p_.body_clearance_m),
            .north_mps = s.linear_velocity_ned_mps.x,
            .east_mps = s.linear_velocity_ned_mps.y,
            .climb_mps = -s.linear_velocity_ned_mps.z,
            .heading_deg = std::fmod(360 + angles.z / kRad, 360),
            .pitch_deg = angles.y / kRad,
            .roll_deg = angles.x / kRad,
            .prop_rpm = rpm_,
            .throttle = throttle_,
            .airspeed_mps = air.speed_mps,
            .ground_speed_mps = speed,
            .along_runway_m = along,
            .cross_runway_m = cross,
            .battery_pct = battery_pct_,
            .alpha_deg = alpha,
            .grounded = grounded_,
            .on_runway = (along >= -.001 && along <= length_ && std::abs(cross) <= width_ * .5),
            .stalled = (!grounded_ && (air.velocity_body_mps.x <= 0 || std::abs(alpha) > p_.stall_alpha_deg)),
            .flight_phase = (!grounded_      ? 2
                             : speed < .15   ? 0
                             : landing_roll_ ? 3
                                             : 1),
            .prop_count = p_.runway_powered_prop_count,
            .imu = imu_,
            .gps = gps_,
            .barometer = civil_.barometer,
            .magnetometer = civil_.magnetometer,
            .rangefinder = civil_.rangefinder};
  }

 private:
  void ResolveContact() {
    const auto& current = physics_.State();
    if (current.position_ned_m.z < -p_.body_clearance_m - 1e-8) {
      grounded_ = false;
      return;
    }
    if (!grounded_) landing_roll_ = true;
    grounded_ = true;
    // An inelastic normal impulse leaves both tangential velocity components intact.
    if (current.position_ned_m.z > -p_.body_clearance_m || current.linear_velocity_ned_mps.z > 0) {
      auto projected = current;
      projected.position_ned_m.z = -p_.body_clearance_m;
      projected.linear_velocity_ned_mps.z = std::min(0.0, projected.linear_velocity_ned_mps.z);
      projected.linear_acceleration_ned_mps2.z = std::min(0.0, projected.linear_acceleration_ned_mps2.z);
      physics_.Reset(projected);
    }
  }

  double RotatePitch(const Controls& input, const aero::FixedWingAirflow& air) const {
    const double airflow = std::clamp(air.velocity_body_mps.x / p_.rotation_speed_mps, 0.0, 1.0);
    return 20 * kRad * std::max(0.0, input.pitch) * airflow * airflow;
  }

  Vector3 SurfaceDeflections(const Controls& input, const aero::FixedWingAirflow& air,
                             const Vector3& angles, const Vector3& rates, double thrust, double wheel_yaw_rate) {
    const double weight = p_.mass_kg * kGravity;
    const double bank_load = 1 / std::max(std::cos(angles.x), .5);
    const double q_area = air.dynamic_pressure_pa * p_.wing_area_m2;
    const double wing_flow = std::cos(air.beta_rad);
    const double max_load = std::max(
        1.0, q_area * wing_flow * wing_flow * .9 * wing_.MaximumLiftCoefficient() / weight);
    const double bank_limit = std::acos(1 / max_load);
    const double bank_ref = grounded_ ? 0 : std::clamp(input.roll * 42 * kRad, -bank_limit, bank_limit);

    // At low power the trimmed angle of attack seeks approach airspeed. With
    // power available, neutral commands the lift for the current airspeed.
    const double sufficient_power = std::clamp(input.throttle / .40, 0.0, 1.0);
    const double approach = p_.approach_speed_mps * std::sqrt(bank_load);
    const double trim_speed = std::lerp(approach, std::max(approach, air.speed_mps), sufficient_power);
    const double trim_load = std::min(.85 * wing_.MaximumLiftCoefficient(),
                                     weight * bank_load / PressureArea(p_, trim_speed));
    const double trim_alpha = trim_load / p_.lift_slope_per_rad;
    const double drag = PressureArea(p_, trim_speed) * wing_.DragCoefficient(trim_alpha);
    const double glide_angle = std::asin(std::clamp((thrust - drag) / weight, -.32, 0.0));
    const double pitch_ref = grounded_ ? RotatePitch(input, air)
        : trim_alpha - p_.incidence_deg * kRad + glide_angle + kPitchStickTravelRad * input.pitch;

    const double moment_area = std::max(q_area, PressureArea(p_, p_.rotation_speed_mps));
    const double chord = p_.wing_area_m2 / p_.wingspan_m;
    const double roll_moment = inertia_(0, 0) * (16 * (bank_ref - angles.x) - 4.2 * rates.x);
    const double pitch_moment = inertia_(1, 1) * (22 * (pitch_ref - angles.y) - 5.4 * rates.y);
    const double pitch_trim = -p_.pitch_stability *
        ((grounded_ ? p_.incidence_deg * kRad : trim_alpha) - CruiseAlpha(p_));

    const double speed = std::max(4.0, air.speed_mps);
    const double yaw_rate = grounded_ ? wheel_yaw_rate
        : kGravity * std::sin(angles.x) * std::cos(angles.y) / speed + .48 * input.yaw;
    const double yaw_trim = -p_.yaw_damping * yaw_rate * p_.wingspan_m / (2 * speed);
    const double yaw_moment = inertia_(2, 2) * 8 * (yaw_rate - rates.z);
    const double sideslip = std::sin(air.beta_rad);
    // Keep the upwind wing from rising as its main wheel becomes light.
    const double roll_trim = grounded_ ? -p_.roll_stability * sideslip : 0.0;
    const double roll_coefficient = roll_moment / (moment_area * p_.wingspan_m) + roll_trim;
    // Hold the rolling direction as the tires unload. In free flight the
    // coordinated-turn controller instead brings the nose into the airflow.
    const double slip_correction = grounded_ ? -wing_.WeathercockCoefficient(sideslip) : .20 * sideslip;
    const double yaw_coefficient = yaw_moment / (moment_area * p_.wingspan_m) + yaw_trim + slip_correction;

    const auto move = [](sim::actuation::ControlSurfaceActuator& actuator, double wanted,
                         double travel) {
      return actuator.Update(std::clamp(wanted / (travel * kRad), -1.0, 1.0), kStep).angle_rad;
    };
    return {move(aileron_, roll_coefficient / p_.aileron_moment, 22),
            move(elevator_, (pitch_trim + pitch_moment / (moment_area * chord)) / p_.elevator_moment, 25),
            move(rudder_, yaw_coefficient / p_.rudder_moment, 24)};
  }

  Wrench Forces(Controls input) {
    const auto& s = physics_.State();
    const auto air = wing_.Measure(s, environment_);
    const double motor = battery_pct_ > 0 ? input.throttle : 0;
    const auto prop = prop_.Update(motor, kStep);
    rpm_ = prop.rotating_speed_radps * 30 / std::numbers::pi;
    throttle_ = input.throttle;
    const double pitch_speed = p_.prop_pitch_speed_mps * rpm_ / p_.max_rpm;
    const double thrust = p_.runway_powered_prop_count * prop.thrust_n *
        std::clamp(1.0 - std::max(0.0, air.velocity_body_mps.x) / std::max(.01, pitch_speed), 0.0, 1.0);
    const auto angles = sim::control::simple_flight::GroundTruthStateEstimator(s).RollPitchYawRad();
    const auto& rates = s.angular_velocity_body_radps;
    const Vector3 fwd{std::cos(angles.z), std::sin(angles.z), 0};
    const double forward_speed = fwd.Dot(s.linear_velocity_ned_mps);
    const double wheel_yaw_rate = WheelYawRate(input.yaw, forward_speed);
    input.throttle = motor;
    const auto surfaces = SurfaceDeflections(input, air, angles, rates, thrust, wheel_yaw_rate);
    loads_ = {surfaces.x / kRad, surfaces.y / kRad, surfaces.z / kRad, thrust};
    auto wrench = wing_.CalculateWrench(air, s, surfaces);
    wrench.force_ned_n = wrench.force_ned_n + s.orientation_body_to_ned.Rotate({thrust, 0, 0});
    battery_pct_ = std::max(
        0.0, battery_pct_ - 100 * kDt * (2 + p_.max_power_w * std::pow(prop.filtered_control, 1.5)) /
                                (3600 * p_.battery_wh));

    if (grounded_) {
      const Vector3 right{-fwd.y, fwd.x, 0};
      const double normal = std::max(0.0, p_.mass_kg * kGravity + wrench.force_ned_n.z);
      wrench.force_ned_n.z -= normal;
      const double side_speed = right.Dot(s.linear_velocity_ned_mps);
      const double wheel_speed = std::hypot(forward_speed, side_speed);
      const double static_grip = std::max(0.0, 1 - wheel_speed / .8);
      // Static friction at rest and Coulomb rolling resistance while moving.
      // Limit each force so it cannot reverse the corresponding speed in one tick.
      const double effective_power = thrust / (p_.runway_powered_prop_count * prop_.MaxThrustN());
      const double brake = std::max(0.0, 1 - 8 * effective_power);
      const double rolling = normal * (.025 + (.14 + .24 * static_grip) * brake);
      const double longitudinal =
          std::clamp(forward_speed * p_.mass_kg / 0.05 + fwd.Dot(wrench.force_ned_n), -rolling, rolling);
      wrench.force_ned_n = wrench.force_ned_n - fwd * longitudinal;
      if (motor > .25 && forward_speed < 1.0) landing_roll_ = false;
      // The wheels restrain bank and nose-down pitch. The nosewheel unloads
      // as the aircraft rotates, leaving yaw control to the rudder in flight.
      const double load = normal / (p_.mass_kg * kGravity);
      const double pitch_stop = std::min(0.0, angles.y) +
                                std::max(0.0, angles.y - RotatePitch(input, air) - 3 * kRad);
      wrench.torque_body_nm.x += inertia_(0, 0) * (-36 * angles.x - 9 * rates.x) * load;
      wrench.torque_body_nm.y += inertia_(1, 1) * (-48 * pitch_stop - 3 * rates.y) * load;
      // Front and main tires must supply both the lateral force and its yaw
      // moment. Each axle can only deliver the grip its normal load allows.
      const double main_arm = p_.nose_load_fraction * p_.wheelbase_m;
      const double nose_arm = p_.wheelbase_m - main_arm;
      const double lateral = p_.mass_kg * (forward_speed * rates.z - side_speed / .035)
                             - right.Dot(wrench.force_ned_n);
      const double yaw = inertia_(2, 2) * 13 * (wheel_yaw_rate - rates.z)
                         - wrench.torque_body_nm.z;
      // Rolling resistance and braking already use part of the contact
      // friction circle. Distribute the remaining side force by axle load.
      const double friction = normal * (.72 + .16 * static_grip);
      const double grip = std::sqrt(std::max(0.0, friction * friction - longitudinal * longitudinal));
      const double nose_grip = grip * p_.nose_load_fraction * std::clamp(1 - angles.y / (12 * kRad), 0.0, 1.0);
      const double main_grip = grip - nose_grip;
      const double total = std::clamp(lateral, -grip, grip);
      const double nose_demand = std::clamp((yaw + main_arm * total) / p_.wheelbase_m, -nose_grip, nose_grip);
      const double main = std::clamp(total - nose_demand, -main_grip, main_grip);
      const double nose = total - main;
      wrench.force_ned_n = wrench.force_ned_n + right * total;
      wrench.torque_body_nm.z += nose_arm * nose - main_arm * main;
      loads_.normal_n = normal;
      loads_.longitudinal_n = -longitudinal;  // positive along heading
      loads_.lateral_n = total;               // positive to the right
      loads_.grip_n = friction;
    }
    return wrench;
  }

  void Sample() {
    const auto& s = physics_.State();
    civil_.Sample(s, instruments_.Parameters().home_altitude_m);
    const auto frame = instruments_.Update(p_.id, s);
    if (!frame.imu.empty()) {
      const auto& sample = frame.imu.front();
      const auto& q = sample.orientation_sensor_to_ned;
      imu_ = {sample.header.sequence,
              Seconds(sample.header.time.elapsed),
              {q.w, q.x, q.y, q.z},
              Components(sample.angular_velocity_sensor_radps),
              Components(sample.specific_force_sensor_mps2)};
    }
    if (!frame.gps.empty()) {
      const auto& sample = frame.gps.front();
      gps_ = {sample.header.sequence, Seconds(sample.header.time.elapsed),
              sample.latitude_deg,    sample.longitude_deg,
              sample.altitude_m,      Components(sample.velocity_ned_mps),
              sample.has_3d_fix};
    }
  }

  const Profile& p_;
  Matrix3 inertia_;
  aero::FixedWingAerodynamics wing_;
  aero::AerodynamicEnvironment environment_;
  sim::fast_physics::FastPhysicsEngine physics_;
  sensors::NativeSensorSuite instruments_;
  sim::actuation::RotorActuator prop_;
  sim::actuation::ControlSurfaceActuator aileron_, elevator_, rudder_;
  Vector3 runway_;
  double length_, width_, rpm_{}, throttle_{}, battery_pct_{100};
  bool grounded_{true}, landing_roll_{false};
  RunwayLoads loads_{};
  Wrench previous_{};
  std::chrono::nanoseconds remainder_{};
  Imu imu_{};
  Gps gps_{};
  drone_native::CivilInstruments civil_{};
};
}  // namespace aerodt::user_application::drone_conventional

namespace dc = aerodt::user_application::drone_conventional;
namespace {
thread_local std::string last_error;
}
#ifdef _WIN32
#define DC_API extern "C" __declspec(dllexport)
#else
#define DC_API extern "C" __attribute__((visibility("default")))
#endif
DC_API const char* aerodt_conventional_error_v1() { return last_error.c_str(); }
DC_API int aerodt_conventional_set_wind_v1(dc::ConventionalRuntime* plane, double north, double east, double down) {
  try {
    if (!plane) throw std::invalid_argument("Missing runway aircraft.");
    plane->SetWind({north, east, down});
    return 1;
  } catch (const std::exception& e) { last_error = e.what(); return 0; }
}
DC_API dc::ConventionalRuntime* aerodt_conventional_create_v1(const char* model, double heading,
                                                              double lat, double lon, double altitude,
                                                              double wn, double we, double wd,
                                                              double length, double width) {
  try {
    if (!model) throw std::invalid_argument("Missing conventional aircraft model.");
    const auto it = std::find_if(std::begin(dc::kProfiles), std::end(dc::kProfiles),
                                 [model](const auto& p) { return std::string_view(model) == p.id; });
    if (it == std::end(dc::kProfiles))
      throw std::invalid_argument("Unknown conventional aircraft model.");
    return new dc::ConventionalRuntime(*it, heading, {lat, lon, altitude}, {wn, we, wd}, length, width);
  } catch (const std::exception& e) {
    last_error = e.what();
    return nullptr;
  }
}
DC_API void aerodt_conventional_destroy_v1(dc::ConventionalRuntime* plane) { delete plane; }
DC_API int aerodt_conventional_model_v1(const dc::ConventionalRuntime* plane,
                                        dc::ModelIdentification* out, std::size_t size) {
  if (!plane || !out || size != sizeof(*out)) {
    last_error = "Invalid conventional model buffer.";
    return 0;
  }
  *out = plane->Identify();
  return 1;
}
DC_API int aerodt_conventional_step_v1(dc::ConventionalRuntime* plane, double throttle, double pitch,
                                       double roll, double yaw, double elapsed) {
  try {
    if (!plane) throw std::invalid_argument("Missing conventional aircraft.");
    plane->Step({throttle, pitch, roll, yaw}, elapsed);
    return 1;
  } catch (const std::exception& e) {
    last_error = e.what();
    return 0;
  }
}
DC_API int aerodt_conventional_observe_v1(dc::ConventionalRuntime* plane, dc::Observation* out,
                                          std::size_t size) {
  if (!plane || !out || size != sizeof(*out)) {
    last_error = "Invalid conventional observation buffer.";
    return 0;
  }
  *out = plane->Observe();
  return 1;
}
DC_API int aerodt_conventional_loads_v2(const dc::ConventionalRuntime* plane,
                                       dc::RunwayLoads* out, std::size_t size) {
  if (!plane || !out || size != sizeof(*out)) {
    last_error = "Invalid conventional load buffer.";
    return 0;
  }
  *out = plane->Loads();
  return 1;
}
