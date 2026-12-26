#pragma once

// Velocity references, attitude and an all-rotor thrust allocation for a fixed-pitch multirotor.
//
// The structure of AeroDT's controllers (SimpleFlight, the KP-2's controller), for an aircraft whose rotors all point one way
// and change thrust only by speed:
//
// 1. Velocity: proportional loops on the horizontal and vertical velocity errors ask for an acceleration, within the profile's
//    limits.
// 2. Force: with the mass, that acceleration less gravity and less the airframe's own aerodynamic force (the package's drag
//    areas at the known air velocity, and the rotor wake's download on the airframe) is the force the rotors must give. Its
//    direction is the attitude to fly; its share along the present thrust axis, the collective.
// 3. Attitude: a natural frequency and damping give the angular acceleration, and the torque is I alpha + omega x I omega.
// 4. Allocation: the collective and the three moments are shared among the rotors within each rotor's thrust now (idle to top
//    speed in its present inflow), by bounded weighted least squares nearest an equal share (wls_allocation.hpp). Yaw comes
//    from the rotors' reaction torques and gives way first when the rotors run out. A rotor its motor controller reports
//    failed has no thrust to give: its bounds are zero and the rest share the load.
// 5. Drive: each rotor's thrust becomes the speed that gives it in its present inflow (the rotor model's inverse), the motor
//    controller's speed command.
//
// Units SI, NED, body forward-right-down.

#include <array>
#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/control/wls_allocation.hpp"
#include "aerodt/engine/dynamics/multirotor/multirotor_airframe.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"

namespace aerodt::engine::control {

struct AttitudeGains {
  double attitude_radps{};  // natural frequency of roll and pitch
  double yaw_radps{};
  double damping{};
};

// The torque that turns the aircraft to an attitude.
class AttitudeLaw {
 public:
  virtual ~AttitudeLaw() = default;
  // `errors_rad`: the attitude to fly less the present one, as roll, pitch and yaw.
  [[nodiscard]] virtual foundation::math::Vector3 Torque(const foundation::math::Vector3& errors_rad,
                                                         const foundation::math::Vector3& rate_goal_radps,
                                                         const foundation::math::Vector3& rates_radps,
                                                         const AttitudeGains& gains) const = 0;
};

// SimpleFlight's law (TrackAttitude in attitude_tracking.hpp, which the KP-2 flies) with the terms of the gyroscopic moment
// added one after the other. Grouped the other way they round differently, and a recorded multirotor flight would not come back.
class RigidBodyAttitudeLaw final : public AttitudeLaw {
 public:
  explicit RigidBodyAttitudeLaw(const foundation::math::Matrix3& inertia_kgm2) : inertia_kgm2_(inertia_kgm2) {}
  [[nodiscard]] foundation::math::Vector3 Torque(const foundation::math::Vector3& errors_rad,
                                                 const foundation::math::Vector3& rate_goal_radps,
                                                 const foundation::math::Vector3& rates_radps,
                                                 const AttitudeGains& gains) const override;
  [[nodiscard]] const foundation::math::Matrix3& Inertia() const { return inertia_kgm2_; }

 private:
  foundation::math::Matrix3 inertia_kgm2_;
};

// From the package's profile, and free to be changed in flight.
struct MultirotorGains {
  double velocity_gain{};
  double vertical_gain{};
  double attitude_radps{};
  double yaw_radps{};
  double damping{};
  [[nodiscard]] static MultirotorGains FromRecord(const foundation::records::Json& record);
  void WriteTo(foundation::records::RecordWriter& record) const;
};

struct MultirotorLimits {
  double max_airspeed_mps{};
  double max_climb_mps{};
  double max_sink_mps{};
  double max_tilt_deg{};
  double horizontal_accel_mps2{};
  double climb_accel_mps2{};
  double sink_accel_mps2{};
  double yaw_rate_deg_s{};
  double heading_lead_rad{};  // how far the heading reference may run ahead of the nose
  [[nodiscard]] static MultirotorLimits FromRecord(const foundation::records::Json& record);
};

// What the law reads. The arrays stay the caller's, one value for each rotor.
struct MultirotorFeedback {
  foundation::math::Vector3 attitude_rad;  // roll, pitch, yaw
  foundation::math::Vector3 rates_radps;
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Vector3 wind_ned_mps;
  double density_kgm3{};
  std::span<const double> rotor_axial_mps;   // of each hub through the air along its thrust axis
  std::span<const double> rotor_edge_mps;    // of the air across each disc
  std::span<const double> rotor_speed_radps;  // empty when nobody measured them
  double bus_v{};
};

// What the law asked for in its last sample.
struct MultirotorDiagnostics {
  std::array<double, 3> attitude_ref_deg{};  // roll, pitch, heading
  std::array<double, 3> acceleration_ned_mps2{};
  double collective_n{};
  double download_share{};
  std::array<double, 3> torque_nm{};
  std::array<double, 3> achieved_torque_nm{};
  int saturated{};  // healthy rotors at their most thrust
  bool solved{};
  std::vector<int> known_failed;
  void WriteTo(foundation::records::RecordWriter& record) const;
};

class MultirotorController {
 public:
  using Vector3 = foundation::math::Vector3;

  // Without a law of the caller's: SimpleFlight's with the airframe's inertia.
  explicit MultirotorController(std::shared_ptr<const dynamics::multirotor::Airframe> airframe,
                                std::unique_ptr<const AttitudeLaw> law = nullptr, double heading_rad = 0.0);

  // One control sample: the rotor speeds to command (rad/s).
  const std::vector<double>& Update(const MultirotorFeedback& feedback, const contracts::VelocityCommand& command, double dt_s);

  // The rotors the motor controllers report failed. They are given no thrust.
  void SetFailedRotors(const std::vector<bool>& failed);
  void ResetHeading(double heading_rad);

  [[nodiscard]] const std::shared_ptr<const dynamics::multirotor::Airframe>& Aircraft() const { return airframe_; }
  [[nodiscard]] const std::vector<bool>& FailedRotors() const { return failed_; }
  [[nodiscard]] double Heading() const { return heading_rad_; }
  [[nodiscard]] const std::vector<double>& Thrusts() const { return thrusts_n_; }  // as they were allocated
  [[nodiscard]] const std::vector<double>& Speeds() const { return speeds_radps_; }
  // Nothing before the first sample.
  [[nodiscard]] const std::optional<MultirotorDiagnostics>& Diagnostics() const { return diagnostics_; }

  MultirotorGains gains;
  MultirotorLimits limits;

 private:
  // What the airframe itself gets from the air.
  struct AirLoad {
    Vector3 drag_ned_n;
    Vector3 moment_body_nm;  // about the centre of gravity
    double download_share{};  // of the rotor thrust, that the wake pushes back down
  };
  // The force the rotors must give, and the attitude that gives it.
  struct ForceReference {
    double roll_rad{};
    double pitch_rad{};
    double collective_n{};
  };
  // Least squares over four rows: thrust, roll, pitch, yaw.
  struct Allocation {
    static constexpr std::size_t kRows = 4;
    std::vector<double> effect;
    std::vector<double> lower_n, upper_n, preferred_n;
    double yaw_arm_m{1.0};
  };

  [[nodiscard]] AirLoad AirframeLoad(const foundation::math::Matrix3& body_to_ned, const Vector3& air_ned_mps,
                                     double density_kgm3) const;
  [[nodiscard]] Vector3 AccelerationFor(const MultirotorFeedback& feedback, const contracts::VelocityCommand& command) const;
  [[nodiscard]] ForceReference ReferenceFor(const Vector3& acceleration_ned_mps2, const AirLoad& air,
                                            const foundation::math::Matrix3& body_to_ned, double yaw_rad) const;
  [[nodiscard]] Vector3 TorqueFor(const MultirotorFeedback& feedback, const ForceReference& reference, const AirLoad& air,
                                  double yaw_rate_radps, double dt_s);
  void RateRotors(const MultirotorFeedback& feedback);
  // Takes what the failed rotors still give off `wrench`. The answer is their thrust.
  [[nodiscard]] double TakeOffFailed(const MultirotorFeedback& feedback, std::array<double, Allocation::kRows>& wrench) const;

  std::shared_ptr<const dynamics::multirotor::Airframe> airframe_;
  std::unique_ptr<const AttitudeLaw> law_;
  std::size_t rotor_count_{};
  double moment_arm_m_{};
  std::array<double, Allocation::kRows> wrench_weights_{};
  double gamma_{};
  double idle_speed_radps_{};
  double aero_coefficient_{};
  std::vector<Vector3> unit_moments_;  // of a newton of thrust, body frame

  double heading_rad_{};
  double last_yaw_rate_radps_{};
  std::vector<bool> failed_;
  std::vector<double> thrusts_n_;
  std::vector<double> speeds_radps_;
  std::vector<ActuatorHold> holds_;  // of the last allocation; empty after a change of the failed rotors
  std::optional<MultirotorDiagnostics> diagnostics_;
  Allocation allocation_;
};

}  // namespace aerodt::engine::control
