#pragma once

// A multirotor's six degrees of freedom, with every rotor, motor and the battery.
//
// The state is the body's position and velocity (NED), its attitude (quaternion, body to NED), its body rates and the
// speed of each rotor; a fixed step advances it by fourth-order Runge-Kutta.
//
// - Rotors (rotor.hpp): thrust and torque from the speed and the air at each hub (the body's air velocity plus
//   omega x r), split into the part along the thrust axis and the part across the disc.
// - Motors (rotor.hpp): the motor controllers hold the commanded speeds through a first-order speed loop, within
//   each motor's peak torque and what the bus voltage leaves; their reaction torques turn the body, their rotors'
//   angular momentum adds the gyroscopic moment. A failed motor gives no torque and its rotor runs down on its drag.
// - Airframe: drag areas along the body axes acting at a drag centre; the rotor wake pushing down on the airframe
//   (download), fading as forward speed carries the wake away.
// - Skids: spring and damper contact points with Coulomb friction (regularised at low slip speed) on flat ground at
//   NED z = 0.
// - Battery (multirotor_battery.hpp): open-circuit voltage against state of charge, internal resistance; the bus voltage
//   limits the motors.
//
// Commands are rotor speeds (rad/s). Units SI, NED, body forward-right-down.

#include <cstddef>
#include <memory>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/engine/dynamics/multirotor/multirotor_airframe.hpp"
#include "aerodt/engine/dynamics/multirotor/multirotor_battery.hpp"
#include "aerodt/engine/dynamics/plant.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/quaternion.hpp"
#include "aerodt/foundation/math/vector3.hpp"

namespace aerodt::engine::dynamics::multirotor {

inline constexpr std::string_view kMultirotorEngineId = "multirotor_python";  // in catalog.json; saved flights name it
inline constexpr const char* kThreeWindsNeeded = "북, 동, 하 방향 풍속이 필요합니다.";

// What a step advances; the integrator also keeps its rates of change in this shape.
struct MultirotorState {
  foundation::math::Vector3 position_ned_m;
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Quaternion attitude;  // body to NED
  foundation::math::Vector3 rates_radps;  // body
  std::vector<double> rotor_speeds_radps;
};

// How a flight starts: on the skids at rest (altitude 0) or airborne with the rotors at the speeds that hold the weight.
struct MultirotorStart {
  double altitude_m{};  // of the skid bottoms above the ground
  double north_m{};
  double east_m{};
  double heading_deg{};
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Vector3 wind_ned_mps;
  double soc{1.0};
  double density_kgm3{kSeaLevelDensityKgm3};
  std::optional<std::vector<double>> rotor_speeds_radps;  // other speeds: one for each rotor, or one for all
};

// The air at the aircraft in one state.
struct MultirotorFlow {
  foundation::math::Matrix3 body_to_ned;
  foundation::math::Vector3 air_body_mps;  // the body's velocity through the air
  std::vector<double> axial_mps;           // of each hub through the air along its thrust axis
  std::vector<double> edge_mps;            // of the air across each disc
};

// What acts on the aircraft in one state.
struct MultirotorLoads {
  MultirotorFlow flow;
  std::vector<double> thrust_n;
  std::vector<double> torque_nm;  // of the air on each rotor
  std::vector<double> induced_mps;
  std::vector<double> motor_torque_nm;
  double contact_n{};                     // total normal force on the skids
  double download_n{};                    // of the rotor wake on the airframe
  foundation::math::Vector3 drag_body_n;  // of the airframe, without the download
  double bus_power_w{};                   // of all motors
  foundation::math::Vector3 acceleration_ned_mps2;
};

// What an instrument shows besides the loads: the rotors as they turn now, the thrust at the start of the last step.
struct MultirotorTelemetry {
  std::vector<double> rotor_rpm;
  std::vector<double> target_rpm;
  std::vector<double> motor_bus_power_w;
  double thrust_total_n{};
};

[[nodiscard]] foundation::math::Matrix3 BodyToNed(const foundation::math::Quaternion& attitude);
// Roll, pitch and yaw (rad).
[[nodiscard]] foundation::math::Vector3 EulerAngles(const foundation::math::Quaternion& attitude);

class MultirotorPlant final : public Plant {
 public:
  // On the skids at rest, with the battery of the package or another one.
  MultirotorPlant(const std::shared_ptr<const Airframe>& airframe, double step_s);
  MultirotorPlant(std::shared_ptr<const Airframe> airframe, double step_s, Battery battery);

  void Reset(const MultirotorStart& start = {});
  void SetWind(const foundation::math::Vector3& wind_ned_mps);
  // Stops the motors of these rotors (none: repairs them all). A failed motor leaves its rotor to run down on its own
  // drag; `seized` stops the rotor at once (a seized bearing, a lost blade): its thrust is gone in an instant and its
  // spin's angular momentum passes to the body.
  void SetFailedRotors(std::span<const int> rotors, bool seized = false);

  // The rotor speeds the motors hold from now on (rad/s): one for each rotor, or one for all.
  void SetTargets(std::span<const double> speeds_radps);
  // The same for a command from outside, where a speed below zero means a stopped rotor.
  void Command(std::span<const double> speeds_radps);
  void Step() override;

  [[nodiscard]] std::string_view EngineId() const override { return kMultirotorEngineId; }
  [[nodiscard]] double StepSeconds() const override { return step_s_; }
  [[nodiscard]] FlightState State() const override;
  // The loads at the start of the last step, or of the present state if no step has been taken since the start of the
  // flight or a change of the failed rotors.
  [[nodiscard]] const MultirotorLoads& Loads();
  [[nodiscard]] MultirotorTelemetry Telemetry();
  // Whether the skids carried weight at the start of the last step.
  [[nodiscard]] bool OnGround() const { return loads_known_ && loads_.contact_n > 0.0; }
  // The air at the present state or another one. `flow` keeps its memory from call to call.
  void ReadFlow(MultirotorFlow& flow) const { ReadFlow(state_, flow); }
  void ReadFlow(const MultirotorState& state, MultirotorFlow& flow) const;

  [[nodiscard]] const std::shared_ptr<const Airframe>& Aircraft() const { return airframe_; }
  [[nodiscard]] std::size_t RotorCount() const { return rotor_count_; }
  [[nodiscard]] bool VerticalAxes() const { return vertical_; }  // of all rotors
  [[nodiscard]] const MultirotorState& Motion() const { return state_; }
  [[nodiscard]] foundation::math::Vector3 Attitude() const { return EulerAngles(state_.attitude); }  // roll, pitch, yaw
  [[nodiscard]] const std::vector<double>& Targets() const { return targets_; }
  [[nodiscard]] const std::vector<bool>& FailedRotors() const { return failed_; }
  [[nodiscard]] const std::vector<bool>& SeizedRotors() const { return seized_; }
  [[nodiscard]] const foundation::math::Vector3& Wind() const { return wind_ned_mps_; }
  [[nodiscard]] const Battery& Pack() const { return battery_; }
  [[nodiscard]] Battery& Pack() { return battery_; }
  [[nodiscard]] double Time() const { return time_s_; }
  [[nodiscard]] double Density() const { return density_kgm3_; }

  // Put in from outside; everything else stays as it is.
  void SetMotion(MultirotorState state);
  void SetTime(double time_s) { time_s_ = time_s; }
  void SetDensity(double density_kgm3) { density_kgm3_ = density_kgm3; }
  void SetStepSeconds(double step_s) { step_s_ = step_s; }

 private:
  using Vector3 = foundation::math::Vector3;

  // One component of a vector at every rotor.
  struct Columns {
    explicit Columns(const std::vector<Vector3>& rows);
    std::vector<double> x, y, z;
  };
  struct GroundLoad {
    Vector3 force_ned_n;
    Vector3 moment_body_nm;
    double normal_n{};
  };

  // The rates of change in `state`, and what acts on the aircraft there.
  void Derive(const MultirotorState& state, MultirotorLoads& loads, MultirotorState& rate);
  [[nodiscard]] GroundLoad SkidLoad(const MultirotorState& state, const foundation::math::Matrix3& body_to_ned) const;
  [[nodiscard]] std::vector<double> ForEveryRotor(std::span<const double> values) const;

  // The aircraft.
  std::shared_ptr<const Airframe> airframe_;
  std::size_t rotor_count_{};
  Columns hubs_;
  Columns axes_;
  Columns arms_;  // hub x axis: the moment of a unit thrust
  bool vertical_{};
  foundation::math::Matrix3 inverse_inertia_;
  double reach_m_{};  // no skid point is further than this from the centre of gravity
  double skid_stiffness_n_m_{};
  double skid_damping_n_s_m_{};
  double skid_friction_{};
  double skid_slip_mps_{};

  // The flight.
  double step_s_{};
  double time_s_{};
  double density_kgm3_{kSeaLevelDensityKgm3};
  Vector3 wind_ned_mps_;
  MultirotorState state_;
  std::vector<double> targets_;
  std::vector<bool> failed_;
  std::vector<bool> seized_;
  Battery battery_;
  MultirotorLoads loads_;
  bool loads_known_{false};

  // Memory of a step, kept so that a step asks for none.
  MultirotorState stage_;
  MultirotorState rates_[4];
  MultirotorLoads stage_loads_;
  std::vector<double> by_rotor_;
};

}  // namespace aerodt::engine::dynamics::multirotor
