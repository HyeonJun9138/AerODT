#pragma once

// A multirotor in flight for one pilot: the plant, the control law, the wind on the simulation clock and the instruments, behind the
// seat every hovering aircraft has (contracts/velocity_runtime.hpp). The pilot asks for a velocity and a turn rate.
//
// - The pilot layer shapes the command as DroneSim's runtime does (ShapeVelocity in drone_runtime.cpp): bounded acceleration,
//   a held point once the stick is let go and the aircraft has all but stopped, a held height without a climb command.
// - On the skids with no climb asked for, the rotors stop, and they stay stopped until a climb is asked for.
// - The motor controllers report a failed rotor a moment after it fails.
// - The law flies on an estimate of the wind (an air data estimate lags the gusts), not on the wind itself.
//
// The control law works at a whole number of physics steps, the physics at a fixed step: the time asked for is counted in
// nanoseconds and what is left of it waits for the next call.
//
// Any thread may ask; one is answered at a time. After Close every question is a std::runtime_error.

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/control/multirotor_controller.hpp"
#include "aerodt/engine/dynamics/multirotor/multirotor_plant.hpp"
#include "aerodt/engine/runtime/kp2_wind.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::multirotor {

struct FlightStart {
  double heading_deg{};
  foundation::geodesy::Geodetic home;  // of the place the flight begins at
  contracts::WindVelocity wind_ned_mps{};
  std::string wind_profile{"steady"};  // or "gust" or "veer"
  double altitude_m{};                 // above zero the flight starts hovering there instead of on the skids
};

// "ccw" or "cw" from above for each rotor.
[[nodiscard]] foundation::records::Json TurningDirections(const Airframe& airframe);

// Everything the flight reports of one moment.
struct MultirotorObservation final : contracts::AircraftReport {
  struct Sensors {
    std::int64_t sequence{};
    foundation::math::Quaternion attitude;
    std::array<double, 3> specific_force_mps2{};
    std::array<double, 3> field_body_ut{};
    double latitude_deg{};
    double longitude_deg{};
    double msl_m{};
    double pressure_pa{};
    double magnetic_heading_deg{};
    std::optional<double> range_m;  // to the ground, nothing out of the range finder's reach
  };
  struct Rotors {
    MultirotorTelemetry telemetry;
    std::vector<double> thrust_n;
    std::vector<double> motor_torque_nm;
    std::vector<double> axial_inflow_mps;
    std::vector<bool> failed;
  };
  struct Pack {
    BatteryState state;
    double open_circuit_v{};
    double cell_v{};
    bool enabled{};
  };
  struct Wind {
    contracts::WindVelocity ned_mps{};
    contracts::WindVelocity base_ned_mps{};
    std::string profile;
  };

  std::shared_ptr<const Airframe> airframe;
  double time_s{};
  double north_m{};
  double east_m{};
  double altitude_m{};
  foundation::math::Vector3 velocity_ned_mps;
  foundation::math::Vector3 attitude_deg;  // the heading from 0 to 360
  foundation::math::Vector3 rates_radps;
  bool grounded{};
  double airspeed_mps{};
  Sensors sensors;
  Rotors rotors;
  Pack battery;
  Wind wind;
  std::optional<control::MultirotorDiagnostics> diagnostics;  // nothing before the law's first sample
  control::MultirotorGains gains;

  void WriteTo(foundation::records::RecordWriter& record) const override;
};

class MultirotorRuntime final : public contracts::CameraDroneRuntime {
 public:
  using ObservationPointer = std::shared_ptr<const MultirotorObservation>;

  // Puts the aircraft where the flight starts, its battery full. Throws std::invalid_argument for a start nobody can fly from.
  MultirotorRuntime(std::shared_ptr<MultirotorPlant> plant, std::shared_ptr<control::MultirotorController> controller,
                    const FlightStart& start);

  [[nodiscard]] contracts::VelocityState Observe() override { return StateOf(Look()); }
  contracts::VelocityState Step(const contracts::VelocityCommand& command, double elapsed_s) override {
    return StateOf(Fly(command, elapsed_s));
  }
  contracts::VelocityState StepCameraImu(const contracts::VelocityCommand& command, double elapsed_s,
                                         std::vector<contracts::CameraImuSample>& samples) override {
    return StateOf(Fly(command, elapsed_s, &samples));
  }
  // A multirotor has no wing to cruise on.
  void SetCruise(bool enabled) override;
  [[nodiscard]] std::optional<contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return true; }
  // As it blows at this moment, the gusts in it.
  [[nodiscard]] contracts::WindVelocity WindNow() const;
  // A new base wind, the profile kept: its gusts start again from it.
  void SetWind(const contracts::WindVelocity& ned_mps) override;
  void ChangeWind(const contracts::WindVelocity& ned_mps, const std::string& profile) override;
  void TransitionWind(const contracts::WindVelocity& ned_mps, const std::string& profile) override;
  void Close() override;
  // The charger of a deck brought the pack to this share of its capacity. Never less than it has.
  void ChargeOnDeck(double share);

  // The same answers with everything in them.
  [[nodiscard]] ObservationPointer Look();
  // `samples` gets the inertial sensor's reading of every physics step.
  ObservationPointer Fly(const contracts::VelocityCommand& command, double elapsed_s,
                         std::vector<contracts::CameraImuSample>* samples = nullptr);
  // Stops these rotors' motors; none repairs them all (MultirotorPlant::SetFailedRotors).
  ObservationPointer SetFailedRotors(std::span<const int> rotors, bool seized);
  [[nodiscard]] foundation::records::Json ModelInfo() const;

  [[nodiscard]] std::size_t RotorCount() const { return airframe_->RotorCount(); }
  // Of the physics, since the start.
  [[nodiscard]] std::int64_t Tick() const;
  // Height of the centre of gravity on the skids: altitude zero.
  [[nodiscard]] double Datum() const { return datum_m_; }

 private:
  using Vector3 = foundation::math::Vector3;

  // The pilot layer's memory.
  struct Pilot {
    Vector3 velocity_ned_mps;  // the shaped command
    double yaw_rate_deg_s{};
    std::optional<std::array<double, 2>> hover_point_m;  // north, east
    std::optional<double> held_down_m;
  };

  [[nodiscard]] static contracts::VelocityState StateOf(ObservationPointer observation);
  void RequireOpen() const;
  void Change(const contracts::WindVelocity& ned_mps, const std::string& profile, bool gradual = false);
  void UpdateWind();
  void Control(const contracts::VelocityCommand& command);
  void ReportFaults();
  void EstimateWind();
  void ResetPilot();
  [[nodiscard]] contracts::VelocityCommand Shape(double north, double east, double climb);
  [[nodiscard]] bool Grounded();
  [[nodiscard]] std::array<double, 3> SpecificForce(const foundation::math::Matrix3& body_to_ned);
  [[nodiscard]] ObservationPointer Report();

  mutable std::mutex one_at_a_time_;
  std::shared_ptr<MultirotorPlant> plant_;  // nothing after Close
  std::shared_ptr<control::MultirotorController> controller_;
  std::shared_ptr<const Airframe> airframe_;

  // The profile's.
  struct Response {
    double acceleration_mps2{};
    double brake_mps2{};
    double vertical_mps2{};
    double yaw_acceleration_deg_s2{};
    double response_time_s{};
  } response_;
  double wind_filter_s_{};
  double report_delay_s_{};
  std::int64_t control_ticks_{};
  double control_step_s_{};
  std::int64_t step_ns_{};

  foundation::geodesy::Geodetic home_;
  foundation::geodesy::DegreeLengths degree_;
  double datum_m_{};

  std::int64_t tick_{};
  std::int64_t remainder_ns_{};
  contracts::WindVelocity base_wind_mps_{};
  std::string wind_profile_;
  runtime::GustProfile gusts_{};
  std::int64_t wind_start_tick_{};
  std::optional<contracts::WindVelocity> previous_wind_;
  Vector3 wind_estimate_mps_;
  bool landed_{};
  Pilot pilot_;
  std::vector<bool> failures_seen_;
  std::vector<std::optional<double>> failed_since_s_;  // of the changes the motor controllers have not reported yet
  MultirotorFlow flow_;
};

}  // namespace aerodt::engine::dynamics::multirotor
