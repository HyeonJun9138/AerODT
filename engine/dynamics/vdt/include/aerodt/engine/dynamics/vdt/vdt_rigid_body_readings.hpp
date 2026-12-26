#pragma once

// What the rigid body of the VDT delivery is told and what it shows, under the names of the delivery's blackboard.

#include <array>
#include <cmath>
#include <cstddef>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/engine/dynamics/vdt/vdt_aerodynamics.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_body_motion.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_earth_frames.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_environment.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {

// The delivery has actuators for so many rotors.
inline constexpr std::size_t kRotorActuators = 4;

// The commands of the actuators. Each acts at once and holds until the next one.
struct ActuatorCommands {
  std::array<double, kRotorActuators> throttle{};  // 0 to 1, throttle1 first
  SurfaceAngles surfaces_deg{};
  models::NacelleValues tilt_deg;  // tilt_L and tilt_R: 90 with the rotor upright, 0 with it forward
  // prop_pitch1 to prop_pitch4, each for the rotor of its number, and prop_pitch for every rotor without one of its own. A
  // propeller without either stands at the blade pitch of its own file. What is not finite counts as no command.
  std::array<std::optional<double>, kRotorActuators> blade_pitch_deg{};
  std::optional<double> shared_blade_pitch_deg{};

  [[nodiscard]] double Surface(models::ControlSurface surface) const { return surfaces_deg[static_cast<std::size_t>(surface)]; }
};

// What the servos draw from the supply of the electronics, estimated from the airspeed and the way they have to go.
struct ServoReadings {
  double surface_load_pct{};
  double surface_current_a{};
  double tilt_left_current_a{};
  double tilt_right_current_a{};
  double current_a{};  // of all of them
};

// What acts on the aircraft in one motion, and what comes of it.
struct MotionStage {
  BodyMotion rate;  // of change
  BodyLoads total;
  BodyLoads aerodynamic;
  foundation::math::Vector3 wheel_force_body_n;  // of the ground on all wheels
  bool on_wheels{};
};

struct RigidBodyReadings {
  double time_s{};
  double step_s{};  // of the last step
  BodyMotion motion;

  // Of the last step, in its fourth stage. That one lies next to the motion above, not on it. All zero before the first step.
  MotionStage last_stage;
  BodyLoads propulsion;
  double thrust_n{};
  ActuatorCommands commands;
  std::optional<ServoReadings> servos;  // nothing before the first step

  // Of the motion above, in the wind of that moment.
  foundation::math::Vector3 wind_ned_mps;
  foundation::math::Vector3 wind_body_mps;
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Vector3 air_velocity_body_mps;  // of the aircraft through the air
  foundation::math::Vector3 air_velocity_ned_mps;
  double speed_mps{};
  double airspeed_mps{};
  double ground_speed_mps{};
  double course_deg{};
  double alpha_deg{};
  double beta_deg{};
  Environment environment;

  // Every reading in the order of the delivery: take(group, name, value). A group within a group is written `systems/fcc`.
  // `place` is where the motion is on the Earth, `harness_loss_w` the loss in the cables of the propulsion. What the rotors
  // are told about their blades belongs to the whole aircraft (vdt_flight_dynamics.hpp).
  template <typename Take>
  void ForEach(const EarthPlace& place, double harness_loss_w, Take&& take) const;
};

template <typename Take>
void RigidBodyReadings::ForEach(const EarthPlace& place, double harness_loss_w, Take&& take) const {
  using foundation::math::Vector3;
  using foundation::numeric::Degrees;
  using models::ControlSurface;
  std::string_view group;
  const auto show = [&](std::string_view name, const auto& value) { take(group, name, value); };
  const auto show_axes = [&](const Vector3& value, std::string_view x, std::string_view y, std::string_view z) {
    show(x, value.x);
    show(y, value.y);
    show(z, value.z);
  };

  group = "state";
  motion.ForEach(show);

  group = "kine";
  show_axes(last_stage.rate.velocity_body_mps, "du", "dv", "dw");
  show_axes(last_stage.rate.rates_radps, "dp", "dq", "dr");
  show("p_deg", Degrees(motion.rates_radps.x));
  show("q_deg", Degrees(motion.rates_radps.y));
  show("r_deg", Degrees(motion.rates_radps.z));
  show_axes(velocity_ned_mps, "vn", "ve", "vd");

  group = "force";
  show_axes(last_stage.total.force_body_n, "Fx", "Fy", "Fz");
  show_axes(last_stage.aerodynamic.force_body_n, "Fx_aero", "Fy_aero", "Fz_aero");
  show_axes(propulsion.force_body_n, "Fx_prop", "Fy_prop", "Fz_prop");

  group = "moment";
  show_axes(last_stage.total.moment_body_nm, "L", "M", "N");
  show_axes(last_stage.aerodynamic.moment_body_nm, "L_aero", "M_aero", "N_aero");
  show_axes(propulsion.moment_body_nm, "L_prop", "M_prop", "N_prop");

  group = "aero";
  show("V", speed_mps);
  show("Va", airspeed_mps);
  show("Vg", ground_speed_mps);
  show("course_deg", course_deg);
  show("alpha_deg", alpha_deg);
  show("beta_deg", beta_deg);
  show_axes(air_velocity_body_mps, "u_air_ms", "v_air_ms", "w_air_ms");
  show_axes(air_velocity_ned_mps, "vn_air_ms", "ve_air_ms", "vd_air_ms");
  show_axes(wind_body_mps, "wind_body_x_ms", "wind_body_y_ms", "wind_body_z_ms");

  group = "prop";
  show("thrust", thrust_n);

  group = "act";
  show("lrv", commands.Surface(ControlSurface::kLeftRuddervator));
  show("rrv", commands.Surface(ControlSurface::kRightRuddervator));
  show("ail", commands.Surface(ControlSurface::kAileron));
  for (std::size_t i = 0; i < kRotorActuators; ++i) show("throttle" + std::to_string(i + 1), commands.throttle[i]);
  show("tilt_L", commands.tilt_deg.left);
  show("tilt_R", commands.tilt_deg.right);
  if (servos) {
    show("control_surface_load", servos->surface_load_pct);
    show("control_surface_current", servos->surface_current_a);
    show("tilt_left_current", servos->tilt_left_current_a);
    show("tilt_right_current", servos->tilt_right_current_a);
    show("tilt_servo_current", servos->tilt_left_current_a + servos->tilt_right_current_a);
    show("aux_current", servos->current_a);
  }

  group = "env";
  const double altitude = -motion.position_ned_m.z;
  const double wind_speed = std::sqrt(wind_ned_mps.x * wind_ned_mps.x + wind_ned_mps.y * wind_ned_mps.y);
  const double wind_from =
      wind_speed > 1e-9 ? foundation::numeric::FloorModulo(Degrees(std::atan2(-wind_ned_mps.y, -wind_ned_mps.x)), 360.0) : 0.0;
  show("altitude", altitude);
  show("climb_rate", -velocity_ned_mps.z);
  show_axes(wind_ned_mps, "wind_n", "wind_e", "wind_d");
  show("density_kg_m3", environment.density_kg_m3);
  show("pressure_pa", environment.pressure_pa);
  show("temperature_k", environment.temperature_k);
  show("gravity_mps2", environment.gravity_mps2);
  show("speed_of_sound_ms", environment.speed_of_sound_mps);
  show("dynamic_viscosity_pas", environment.dynamic_viscosity_pa_s);
  show("kinematic_viscosity_m2s", environment.kinematic_viscosity_m2_s);
  show("density_altitude_m", environment.density_altitude_m);
  show("isa_offset_k", 0.0);
  show_axes(wind_ned_mps, "wind_n_ms", "wind_e_ms", "wind_d_ms");
  show("wind_speed_ms", wind_speed);
  show("wind_speed_kts", wind_speed / 0.514444);
  show("wind_from_azimuth_deg", wind_from);
  show("lat_deg", place.geodetic.latitude_deg);
  show("lon_deg", place.geodetic.longitude_deg);
  show("alt_m", place.geodetic.altitude_m);
  show("ecef_x", place.ecef_m[0]);
  show("ecef_y", place.ecef_m[1]);
  show("ecef_z", place.ecef_m[2]);
  show("earth_model", std::string_view("wgs84_kinematics"));

  // Numbers the delivery makes up for devices it does not model.
  const double steps_per_s = step_s > 0.0 ? 1.0 / step_s : 0.0;
  group = "systems/avionics";
  show("cpu_load", foundation::numeric::MinOf(100.0, 18.0 + 0.02 * steps_per_s));
  show("mem_load", 42.0);
  show("temp", 28.0 + 0.005 * harness_loss_w);
  show("link_margin", -62.0);
  group = "systems/sensors";
  show("gps_satellites", 18.0);
  show("gps_hdop", 0.9);
  show("imu_temp", 27.0 + 0.01 * airspeed_mps);
  show("baro_altitude", altitude);
  group = "systems/fcc";
  show("health_status", std::string_view("OK"));
  show("cpu_temp", 32.0 + 0.01 * steps_per_s);
  show("loop_rate", steps_per_s);

  group = "gear";
  show("wow", last_stage.on_wheels);
  show("Fz_grnd", last_stage.wheel_force_body_n.z);
}

}  // namespace aerodt::engine::dynamics::vdt
