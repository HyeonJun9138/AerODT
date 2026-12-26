#pragma once

// The motion of an aircraft of the VDT delivery (vendor/dynamic/physic/fdm_6dof.py): a rigid body with six degrees of freedom
// under the loads of air, propulsion, weight and wheels, integrated with fourth-order Runge-Kutta.
//
// A step has two halves. `BeginStep` says what the propulsion needs to know of the rest of the aircraft. The caller works out
// its force and moment, in as many electrical steps as it takes and with a flow of its own for each rotor if it wants to, and
// `FinishStep` moves the aircraft with them. They hold for the whole step, while air, weight and wheels follow the motion
// through its four stages.
//
// Left out, because nothing in AerODT uses it: the motion over a flat earth without latitude and longitude, ground at another
// height than NED zero, other days than that of the standard atmosphere, and the history of every value with its export.

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_aerodynamics.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_body_motion.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_earth_frames.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_environment.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_landing_gear.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_rigid_body_readings.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::vdt {

// An aircraft without its propulsion. The aerodynamics are shared by all flights and never changed.
struct Airframe {
  MassProperties mass;
  std::vector<LandingGear> wheels;
  std::shared_ptr<const Aerodynamics> aerodynamics;
};

struct FlightStart {
  BodyMotion motion;
  foundation::geodesy::Geodetic origin;  // where on the Earth NED zero is

  // 0_initial.csv, which has angles and rates in degrees. A fault in the file does not stop the delivery: it says what is
  // wrong, which goes into `fault` here, and starts with what it has read up to there.
  [[nodiscard]] static FlightStart FromCsv(std::string_view text, std::string* fault = nullptr);
};

// What the propulsion gets from the rest of the aircraft for one step.
struct PropulsionConditions {
  foundation::math::Vector3 air_velocity_body_mps;  // of the aircraft through the air
  double inflow_mps{};                              // the length of that, which the delivery gives to every rotor
  double servo_current_a{};
  Environment environment;
};

class RigidBody {
 public:
  RigidBody(Airframe airframe, double step_s, const FlightStart& start = {});

  // Puts the aircraft where a flight starts, at time zero, without wind and with all commands at zero. Throws like
  // `AttitudeTurn`.
  void Initialize(const FlightStart& start);

  void SetStepSeconds(double seconds) { step_s_ = seconds; }
  void SetWind(const foundation::math::Vector3& ned_mps) { wind_ned_mps_ = ned_mps; }
  void SetCommands(const ActuatorCommands& commands) { commands_ = commands; }
  // Without one the rate derivatives see the rates about the body axes, as in the delivery.
  void SetRateAxisBlend(const std::optional<RateAxisBlend>& blend) { rate_blend_ = blend; }

  // Each once for a step, in this order. `FinishStep` throws like `AttitudeTurn` when the motion runs out of bounds.
  [[nodiscard]] PropulsionConditions BeginStep();
  void FinishStep(const BodyLoads& propulsion);

  // What acts on the aircraft in any motion, with the commands and the wind of now.
  [[nodiscard]] MotionStage StageAt(const BodyMotion& motion, const BodyLoads& propulsion) const;

  [[nodiscard]] const Airframe& Aircraft() const { return airframe_; }
  [[nodiscard]] double StepSeconds() const { return step_s_; }
  [[nodiscard]] const ActuatorCommands& Commands() const { return commands_; }
  [[nodiscard]] const foundation::math::Vector3& Wind() const { return wind_ned_mps_; }
  // As they were at the end of the last step: a wind or a command set since then does not show yet.
  [[nodiscard]] const RigidBodyReadings& Readings() const { return readings_; }
  [[nodiscard]] const AttitudeTurn& Turn() const { return turn_; }
  [[nodiscard]] EarthPlace Place() const { return frame_.At(readings_.motion.position_ned_m); }

 private:
  // The equations of rotation, solved for the accelerations.
  class Inertia {
   public:
    explicit Inertia(const MassProperties& mass);
    [[nodiscard]] foundation::math::Vector3 Acceleration(const foundation::math::Vector3& moment_body_nm,
                                                         const foundation::math::Vector3& rates_radps) const;

   private:
    double xx_;
    double yy_;
    double zz_;
    double xz_;
    double determinant_;  // of the part for roll and yaw
    double roll_by_qr_;
    double yaw_by_pq_;
    double roll_yaw_coupling_;
  };

  [[nodiscard]] double AltitudeAt(const BodyMotion& motion) const {
    return frame_.Origin().altitude_m - motion.position_ned_m.z;
  }
  [[nodiscard]] MotionStage StageAt(const BodyMotion& motion, const AttitudeTurn& turn, const BodyLoads& propulsion,
                                    const AeroCoefficients& increments) const;
  [[nodiscard]] ServoReadings LoadServos();
  // The readings that follow from the motion.
  void Publish();

  Airframe airframe_;
  Inertia inertia_;
  LocalEarthFrame frame_;
  double step_s_;
  std::optional<RateAxisBlend> rate_blend_;
  foundation::math::Vector3 wind_ned_mps_;
  ActuatorCommands commands_;
  models::NacelleValues servo_tilt_deg_;  // where the servos stood when their current was last worked out
  RigidBodyReadings readings_;
  AttitudeTurn turn_;  // of the motion in the readings
};

}  // namespace aerodt::engine::dynamics::vdt
