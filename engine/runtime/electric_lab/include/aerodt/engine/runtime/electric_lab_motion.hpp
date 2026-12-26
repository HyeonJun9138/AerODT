#pragma once

// A drawn electric aircraft in flight: six degrees of freedom, quaternion body to NED, with its own controller and mixer,
// motors, battery and a steady wind.
//
// Independent of the compiled aircraft. It is given velocity demands and knows no place on earth and no stored plan. Mass and
// the diagonal inertia stay constant within a test. Equal designs, starts and demands fly equally.
//
//   ElectricFlight flight(design, {.wind_ned_mps = {0., 4., 0.}});
//   flight.Step({.climb_mps = 2.}, 0.1).altitude_m
//
// A flight copies as a value, with everything it has done so far. Units SI; NED, and forward, right, down for the body.

#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/engine/control/electric_design.hpp"
#include "aerodt/engine/simulation/electric_loads.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/quaternion.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"

namespace aerodt::engine::runtime {

enum class ElectricFlightRegime { kHover, kTransition, kCruise };
[[nodiscard]] std::string_view NameOf(ElectricFlightRegime regime);  // "hover"

// Why a flight ended before it was closed.
enum class ElectricFlightFailure { kAttitude, kBattery };
[[nodiscard]] std::string_view NameOf(ElectricFlightFailure failure);  // "attitude"

struct ElectricFlightStart {
  double heading_deg{};
  foundation::math::Vector3 wind_ned_mps{};
  double rho_kgpm3{models::electric_lab::kSeaLevelDensity};
  double battery_pct{100.};
  double altitude_m{};  // on the ground when it is not above it
};

struct ElectricFlightState {
  double time_s{};
  double north_m{};
  double east_m{};
  double altitude_m{};
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double speed_mps{};  // over the ground
  double roll_deg{};
  double pitch_deg{};
  double heading_deg{};
  bool grounded{};
  double front_tilt_deg{};  // the tilting drives above the horizon,
  double tilt_deg{};        // and away from upright
  std::vector<double> rotors_rpm{};
  ElectricFlightRegime regime{};
  double wing_lift_n{};
  double drag_n{};
  double alpha_deg{};
  double battery_pct{};
  double power_kw{};
  double energy_wh{};
  double downwash_mps{};  // mean induced speed of the lift rotors
  double saturation{};    // of the busiest motor, of its power
  std::optional<int> failed_motor{};
  std::optional<ElectricFlightFailure> aborted{};
  double impact_mps{};  // sink rate of the last touchdown

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

class ElectricFlight {
 public:
  static constexpr double kStepS = .02;

  explicit ElectricFlight(const models::electric_lab::ElectricDesign& design, const ElectricFlightStart& start = {});

  // Flies on by `elapsed_s` in steps of kStepS; what is too short for a step waits for the next call. Throws
  // std::invalid_argument after Close() and for a time outside 0 to 2 s. A flight that has failed stands still.
  ElectricFlightState Step(const control::VelocityDemand& demand, double elapsed_s);
  // One step of the integrator, whatever has happened before.
  void Advance(double dt_s, const control::VelocityDemand& demand);
  [[nodiscard]] ElectricFlightState Observe() const;
  void Close() { closed_ = true; }

  // From now on Step holds the cruise speed along the heading, whatever speed over the ground is demanded.
  void SetCruise(bool enabled) { cruise_ = enabled; }
  void SetWind(const foundation::math::Vector3& ned_mps) { wind_ned_mps_ = ned_mps; }
  // Takes the power from one drive, counted as in Report().geometry.motors. Throws std::out_of_range for one it does not have.
  void SetLostDrive(std::optional<int> drive);

  [[nodiscard]] const models::electric_lab::ElectricDesign& Design() const { return design_; }
  [[nodiscard]] const models::electric_lab::DesignReport& Report() const { return report_; }
  [[nodiscard]] double Time() const { return time_s_; }
  [[nodiscard]] const foundation::math::Vector3& Velocity() const { return velocity_ned_mps_; }
  [[nodiscard]] foundation::math::Vector3& Velocity() { return velocity_ned_mps_; }  // may be set from outside
  [[nodiscard]] const foundation::math::Vector3& Wind() const { return wind_ned_mps_; }
  [[nodiscard]] const std::vector<double>& Thrust() const { return thrust_n_; }      // of each drive
  [[nodiscard]] const std::vector<double>& Induced() const { return induced_mps_; }  // speed through each disk
  [[nodiscard]] double Brake() const { return brake_; }                              // 0 to 1
  [[nodiscard]] std::optional<int> LostDrive() const { return lost_drive_; }
  [[nodiscard]] std::optional<ElectricFlightFailure> Aborted() const { return aborted_; }

 private:
  // Moves the body on by the forces of the step before.
  void Integrate(double dt_s);
  void Rest(double dt_s);

  // The aircraft.
  models::electric_lab::ElectricDesign design_;
  models::electric_lab::DesignReport report_;
  models::electric_lab::PowerLimits drive_;

  // The body.
  foundation::math::Quaternion attitude_;
  foundation::math::Matrix3 rotation_;
  double heading_rad_{};
  foundation::math::Vector3 rates_radps_;
  foundation::math::Vector3 position_ned_m_;
  foundation::math::Vector3 velocity_ned_mps_;
  foundation::math::Vector3 force_n_;  // body axes, as the next one
  foundation::math::Vector3 moment_nm_;
  bool grounded_{};
  double impact_mps_{};

  // Drives, battery and air.
  control::DesignController controller_;
  std::vector<double> thrust_n_;
  std::vector<double> induced_mps_;
  double tilt_rad_{};
  double brake_{};
  double lift_n_{};
  double drag_n_{};
  double alpha_rad_{};
  double power_kw_{};
  double energy_wh_{};
  double battery_pct_{};
  double downwash_mps_{};
  double saturation_{};
  foundation::math::Vector3 wind_ned_mps_;

  // The test.
  double time_s_{};
  double waiting_s_{};
  bool cruise_{};
  bool closed_{};
  std::optional<int> lost_drive_;
  std::optional<ElectricFlightFailure> aborted_;

  // Memory of a step.
  std::vector<double> axial_mps_;
  std::vector<double> upper_n_;
  std::vector<double> watts_;
};

}  // namespace aerodt::engine::runtime
