#include "aerodt/engine/dynamics/kp2_observation.hpp"

#include <numbers>
#include <string>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::dynamics {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;

[[nodiscard]] contracts::RotorObservation RotorOf(std::string_view id, const Kp2DriveSample& drive, double tilt_deg) {
  return {.id = std::string(id),
          .thrust_n = MaxOf(0.0, drive.thrust_n),
          .speed_radps = MaxOf(0.0, drive.rpm) * std::numbers::pi / 30.0,
          .tilt_actual_rad = Radians(tilt_deg)};
}

[[nodiscard]] contracts::TiltObservation TiltOf(std::string_view id, std::string_view rotor_id, double actual_deg,
                                                double target_deg, double rate_deg_s) {
  return {.id = std::string(id),
          .rotor_id = std::string(rotor_id),
          .command = MinOf(1.0, MaxOf(0.0, target_deg / 90.0)),
          .actual_rad = Radians(actual_deg),
          .target_rad = Radians(target_deg),
          .rate_radps = Radians(rate_deg_s)};
}

}  // namespace

contracts::ActuatorObservation ActuatorsOf(const Kp2ActuatorSample& sample, double mass_kg) {
  const models::NacelleValues &actual = sample.tilt_deg, &target = sample.tilt_target_deg, &rate = sample.tilt_rate_deg_s;
  contracts::ActuatorObservation observation;
  observation.schema_version = 1;
  observation.package_id = kKp2PackageId;
  observation.package_version = kKp2PackageVersion;
  observation.airframe = "vtol-front-tiltrotor";
  observation.controller_id = kKp2ControllerId;
  observation.mass_kg = mass_kg;
  observation.physics_time_s = sample.time_s;
  observation.rotors = {RotorOf("Prop_FL_actuator", sample.At(Kp2Drive::kFrontLeft), actual.left),
                        RotorOf("Prop_FR_actuator", sample.At(Kp2Drive::kFrontRight), actual.right),
                        RotorOf("Prop_RL_actuator", sample.At(Kp2Drive::kRearLeft), 0.0),
                        RotorOf("Prop_RR_actuator", sample.At(Kp2Drive::kRearRight), 0.0)};
  observation.tilts = {TiltOf("Prop_FL_tilt_actuator", "Prop_FL_actuator", actual.left, target.left, rate.left),
                       TiltOf("Prop_FR_tilt_actuator", "Prop_FR_actuator", actual.right, target.right, rate.right)};
  return observation;
}

}  // namespace aerodt::engine::dynamics
