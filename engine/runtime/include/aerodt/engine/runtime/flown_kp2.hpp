#pragma once

// A KP-2 in flight, whichever plant stands behind it: what the flights of DroneSim, VehicleTwin, the practice field and the
// route pilot ask of it.
//
//   FlownKp2        the contract, and what every plant has in common: the clock, the control period, the wind with its gusts
//                   and the deck of a vertiport the aircraft may stand on
//   Kp2Observation  everything it reports of one moment, typed, and with the names the screens and the recorder know
//
// Kp2Runtime (runtime_vdt_kp2.hpp) flies on JSBSim, VdtRuntime (engine/dynamics/vdt/vdt_runtime.hpp) on the plant of the VDT
// delivery. A flight sets what it wants of the control law between two steps on
// `Controller()` (request, transition, tuning).

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/engine/runtime/kp2_wind.hpp"
#include "aerodt/engine/runtime/vdt_deck.hpp"
#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/engine/simulation/vdt_original_drive.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::runtime {

using foundation::math::Vector3;

// Which electric power train a KP-2 has, and with it whose model of the aircraft flies.
enum class Kp2Powertrain {
  kPython,  // "python": JSBSim with the battery, inverters and motors of vdt_electric.hpp
  kKfds,    // "kfds": the operator's JSBSim with its own electrical integrator
  kVdt,     // "vdt_dynamic": the plant of the VDT delivery
};
[[nodiscard]] std::string_view NameOf(Kp2Powertrain powertrain);

enum class FlightRegime { kHover, kTransitionToHover, kTransitionToCruise, kCruise };
[[nodiscard]] std::string_view NameOf(FlightRegime regime);  // "transition_to_cruise"
// `tilt_deg` of the front nacelles from horizontal: 90 in a hover.
[[nodiscard]] FlightRegime RegimeOf(bool cruise, double tilt_deg);

inline constexpr std::size_t kGearCount = 4;

struct Kp2Observation final : contracts::AircraftReport {
  struct Imu {
    std::array<double, 3> specific_force_mps2{};
    std::array<double, 3> angular_velocity_radps{};
  };
  struct Gps {
    double latitude_deg{};  // geodetic, as the globe uses it
    double geocentric_latitude_deg{};
    double longitude_deg{};
    double altitude_m{};
    std::array<double, 3> velocity_ned_mps{};
  };
  struct Barometer {
    double pressure_pa{};
    double altitude_m{};
    double temperature_c{};
  };
  struct Magnetometer {
    std::array<double, 3> field_body_ut{};
    double heading_deg{};
  };
  struct Aerodynamics {
    double alpha_deg{};
    double beta_deg{};
    double dynamic_pressure_pa{};
    double air_density_kgpm3{};
    double airspeed_mps{};
    double lift_n{};
    double drag_n{};
    Vector3 force_body_n;
    Vector3 moment_body_nm;
  };
  struct Air {  // as it blows at the aircraft
    std::string profile;
    WindVelocity ned_mps{};
    double speed_mps{};
    double from_deg{};
  };
  // One rotor with its motor.
  struct Drive {
    simulation::DriveTelemetry electric;
    double rpm{};
    double motor_rpm{};
    double thrust_n{};  // with the ground effect
    double advance_ratio{};
    double axial_inflow_mps{};
    double blade_deg{};
    double tip_mach{};
    double thrust_coefficient{};
    double induced_mps{};
    double propeller_torque_nm{};
    double propeller_load_w{};
    double hub_agl_m{};
    double radius_m{};
    double ground_gain{};
    double ground_force_n{};
    Vector3 hub_body_m;
  };
  struct Control {
    control::ControlReport report;
    std::optional<std::string> preset;
    control::ControlGains gains;  // in force, also while the plant waits on the pad or in a pause
    std::optional<double> manual_tilt_deg;
    control::TransitionSnapshot transition;
  };
  // A number of the plant the pilot has asked to see. Nothing when it is not finite.
  using RawValue = std::pair<std::string, std::optional<double>>;

  double time_s{};
  double altitude_m{};  // of the centre of gravity above where it stood
  double north_m{};
  double east_m{};
  double north_mps{};
  double east_mps{};
  double climb_mps{};
  double heading_deg{};
  double roll_deg{};
  double pitch_deg{};
  bool grounded{};
  double front_tilt_deg{};  // of the front nacelles from horizontal
  FlightRegime regime{};
  double battery_pct{};

  Imu imu;
  Gps gps;
  Barometer barometer;
  Magnetometer magnetometer;
  Aerodynamics aero;  // airspeed_mps and wing_lift_n of the record are from here

  std::string model;
  std::string database;  // of the VDT delivery, which the aircraft of `kVdt` flies
  Kp2Powertrain powertrain{};
  Air wind;
  std::array<Drive, control::kRotorCount> drives;  // front right, rear left, front left, rear right
  std::variant<simulation::PackTelemetry, simulation::OriginalPackTelemetry> battery;
  std::optional<double> discharge_limit_w;  // of a pack that keeps a voltage in reserve
  std::array<double, 3> rates_deg_s{};
  models::NacelleValues tilt_from_vertical_deg;
  models::NacelleValues tilt_target_from_vertical_deg;
  models::NacelleValues tilt_rate_deg_s;
  std::array<double, models::kControlSurfaceCount> surface_limit_deg{};
  std::array<double, models::kControlSurfaceCount> surface_deg{};
  std::array<double, models::kControlSurfaceCount> surface_command_deg{};
  std::array<bool, kGearCount> gear_on_ground{};
  // How far each contact's spring is pressed, and that over its compression parked: 1 is its share of the weight with the
  // rotors still, less while they lift, more at a touchdown (the display's struts).
  std::array<double, kGearCount> gear_compression_m{};
  std::array<double, kGearCount> gear_load{};
  Control control;
  double reference_shift_chords{};
  std::vector<RawValue> raw;

  void WriteTo(foundation::records::RecordWriter& record) const override;
};

// What a plant measured: for the control law, and what only the observation shows.
struct Kp2Measurement : control::Kp2Feedback {
  control::RotorValues rotor_drag_nm{};
};

// Which aircraft flies, and what stays as it is during a flight.
struct Kp2FlightSetup {
  std::string identifier;  // "kp2a_v04"
  Kp2Powertrain powertrain{};
  std::shared_ptr<const models::Kp2AircraftModel> aircraft;
  foundation::records::Json profile;  // of its control: the flights read their own numbers in it
  double dt_s{};                      // one step of the plant
  double datum_m{};                   // of the centre of gravity above the ground where it stood
  double reference_shift_chords{};
};

class FlownKp2 : public contracts::VelocityRuntime {
 public:
  // ---- VelocityRuntime
  // A flight shows the wind the aircraft measures, which is in its report, so there is no `Wind()`; `WindSetting` has the one
  // that was set.
  [[nodiscard]] contracts::VelocityState Observe() final { return StateOf(Look()); }
  contracts::VelocityState Step(const contracts::VelocityCommand& command, double elapsed_s) final {
    return StateOf(Fly(command, elapsed_s));
  }
  void SetCruise(bool enabled) final;
  void ChangeWind(const WindVelocity& ned_mps, const std::string& profile) final {
    SetWindSetting({ned_mps, profile, nullptr});
  }

  // ---- the same with the whole observation
  // A new one every time, in the axes of the site.
  [[nodiscard]] std::shared_ptr<Kp2Observation> Look();
  // Throws std::invalid_argument for a command that is not finite and for more than 60 s in one go.
  std::shared_ptr<Kp2Observation> Fly(const contracts::VelocityCommand& command, double elapsed_s);
  // In the axes of the solver, which an aircraft that left a deck does not share with the site.
  [[nodiscard]] virtual std::shared_ptr<Kp2Observation> LookNative() = 0;
  [[nodiscard]] static contracts::VelocityState StateOf(std::shared_ptr<const Kp2Observation> observation);

  // ---- the aircraft
  [[nodiscard]] const Kp2FlightSetup& Setup() const { return setup_; }
  [[nodiscard]] control::Kp2Controller& Controller() const { return *controller_; }
  [[nodiscard]] virtual double BatteryCharge() const = 0;  // 0 empty, 1 full
  // Charged on a deck, never discharged. Throws std::invalid_argument for a pack that cannot be charged here.
  virtual void ChargeOnDeck(double charge) = 0;
  // What a pilot can ask to see in `raw`, and what is shown now.
  [[nodiscard]] virtual const std::vector<std::string>& Properties() const = 0;
  std::vector<std::string> raw_keys;

  // ---- its clock
  [[nodiscard]] std::int64_t Tick() const { return tick_; }
  [[nodiscard]] double TimeS() const { return static_cast<double>(tick_) * setup_.dt_s; }
  [[nodiscard]] int ControlTicks() const { return control_ticks_; }

  // ---- the wind
  [[nodiscard]] const Kp2Wind& WindSetting() const { return wind_; }
  // A new wind between two steps, without resetting the aircraft. Its gusts begin now. Throws std::invalid_argument.
  void SetWindSetting(Kp2Wind wind);
  // Changes the mean alone; the aircraft feels it when the wind is worked out next.
  void SetBaseWind(const WindVelocity& base_mps) { wind_.base_mps = base_mps; }
  // The wind of this moment. The steps do this by themselves.
  void UpdateWind(double agl_m);
  // What the plant was given last, in its own axes.
  [[nodiscard]] const WindVelocity& PlantWind() const { return plant_wind_mps_; }

  // ---- the deck of a vertiport
  // Steered by a ground handler who keeps the same object.
  [[nodiscard]] const std::shared_ptr<DeckFrame>& Deck() const { return deck_; }
  void SetDeck(std::shared_ptr<DeckFrame> deck) { deck_ = std::move(deck); }
  // Liftoff. Throws std::logic_error without a deck.
  void DepartDeck();

 protected:
  FlownKp2(Kp2FlightSetup setup, Kp2Wind wind);

  // ---- what a plant does
  [[nodiscard]] virtual bool IsOpen() const = 0;
  virtual void SetPlantWind(const WindVelocity& ned_mps) = 0;
  [[nodiscard]] virtual double HeightAboveGroundM() const = 0;
  // The control law, at the beginning of a control period.
  virtual void Control(const control::Kp2Command& command) = 0;
  // One step of the plant. `substep` counts from 0 in the control period.
  virtual void StepPlant(int substep) = 0;
  [[nodiscard]] virtual std::shared_ptr<void> Hold() const { return nullptr; }  // during a whole call

  void SetController(std::shared_ptr<control::Kp2Controller> controller) { controller_ = std::move(controller); }
  void GivePlantWind(const WindVelocity& ned_mps);
  void RequireOpen() const;  // std::runtime_error after Close

 private:
  void ApplyWind(const WindVelocity& site_mps);
  void Locate(Kp2Observation& observation) const;

  Kp2FlightSetup setup_;
  int control_ticks_{};
  std::shared_ptr<control::Kp2Controller> controller_;

  std::int64_t tick_{0};
  double remainder_s_{0.0};

  Kp2Wind wind_;
  std::int64_t wind_start_tick_{0};
  WindVelocity plant_wind_mps_{};
  std::optional<WindVelocity> site_wind_mps_;  // the last one that was turned for a deck
  std::shared_ptr<DeckFrame> deck_;
};

}  // namespace aerodt::engine::runtime
