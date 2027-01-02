#pragma once

// The aircraft of a cockpit: a compiled flight model (aerodt_manual_*) that follows a stick, or a goal instead of the
// stick.
//
// Each model is a library with a C interface, made by platform/server/uam_flight_runner/manual_bridge.cpp and never by this
// program's own build. The library owns the whole state of a flight. A flight has one owner and one caller at a time.

#include <array>
#include <filesystem>
#include <memory>
#include <optional>
#include <span>
#include <string>

#include "aerodt/communication/python/aircraft_library.hpp"
#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"

namespace aerodt::communication::python {

// ---- what goes in and comes out ----

// The stick of a pilot. The C interface takes the five numbers as they lie here.
struct StickInput {
  double throttle{};  // 0 to 1
  double roll{};      // the axes -1 to 1
  double pitch{};
  double on_wing{};  // 1: to be flown on the wing, 0: on the rotors
  double yaw{};
};
static_assert(sizeof(StickInput) == 5 * sizeof(double));

// The state after a step. The C interface writes the thirteen numbers as they lie here.
struct CockpitOutput {
  double physics_time_s{};
  double north_m{};  // from the start of the flight
  double east_m{};
  double down_m{};
  double north_mps{};
  double east_mps{};
  double down_mps{};
  double heading_deg{};
  double pitch_deg{};
  double roll_deg{};
  double tilt_deg{};     // of the rotors, 0 upwards and 90 forwards
  double rotor_radps{};  // the mean of all rotors
  double grounded{};     // 1 on the ground, 0 in the air
};
static_assert(sizeof(CockpitOutput) == 13 * sizeof(double));

// ---- a flight ----

// The physics of one flight, as its cockpit uses it. A request it refuses is a std::invalid_argument, a step it cannot make a
// std::runtime_error, both in the words of the library.
class CockpitPhysics {
 public:
  static constexpr int kMostTicks = 25;  // of 4 ms in one step

  CockpitPhysics() = default;
  CockpitPhysics(const CockpitPhysics&) = delete;
  CockpitPhysics& operator=(const CockpitPhysics&) = delete;
  virtual ~CockpitPhysics() = default;

  // Flies on for 0 to kMostTicks ticks. With 0 it only tells where the aircraft is.
  virtual CockpitOutput Step(const StickInput& stick, int ticks) = 0;
  // One command of a pilot, with the goal in it or back to the stick.
  CockpitOutput Fly(const engine::contracts::PilotVehicleCommand& command, int ticks);

  // Holds this heading, height and speed by itself from the next step on, or (not `enabled`) follows the stick again.
  virtual void Guide(bool enabled, double heading_deg, double down_m, double speed_mps) = 0;
  [[nodiscard]] virtual bool CanGuide() const = 0;  // an older library cannot
  // Whether the throttle is the share of the thrust the rotors give (0: motors off), or asks for a height and a climb.
  virtual void SetDirectPower(bool enabled) = 0;
  // The speed on the wing that full throttle means.
  virtual void SetOperatingSpeed(double speed_mps) = 0;

  // What it can stand on: the ground at this height, and decks above it.
  virtual void SetGround(double down_m) = 0;
  virtual void AddDeck(std::span<const std::array<double, 2>> outline_ne_m, double down_m) = 0;

  // Another wind for the rest of the flight, when the model can change it in flight.
  virtual void SetWind(const std::array<double, 3>& velocity_ned_mps) = 0;
  [[nodiscard]] virtual bool CanChangeWind() const = 0;
  // A planned cockpit may have a station. Keep the legacy practice API unchanged.
  [[nodiscard]] virtual bool CanOverrideWind() const { return CanChangeWind(); }
  virtual void OverrideWind(const std::array<double, 3>& wind) { SetWind(wind); }

  // What the last step measured. Nothing when the library does not tell.
  [[nodiscard]] virtual std::optional<double> Collective() const = 0;                        // 0 to 1
  [[nodiscard]] virtual std::optional<std::array<double, 4>> ControlSurfaces() const = 0;    // degrees
  [[nodiscard]] virtual std::shared_ptr<const std::string> ActuatorObservation() const = 0;  // a JSON text

  virtual void Close() = 0;
};

// ---- the libraries ----

// The C functions of a cockpit library. An older library does not have those of the second half.
struct ManualFunctions {
  LibraryFunction<const char*()> error;  // why the last call on this thread failed
  LibraryFunction<void*(double heading_deg)> create;
  LibraryFunction<int(void* flight, const double* stick, int ticks, double* output)> step_v2;
  LibraryFunction<void(void* flight)> destroy;
  LibraryFunction<int(void* flight, double down_m)> surface;
  LibraryFunction<int(void* flight, const double* outline_ne_m, int count, double down_m)> deck;

  LibraryFunction<void*(double heading_deg, const double* weather, int count)> create_weather_v1;
  LibraryFunction<int(void* flight, double north_mps, double east_mps, double down_mps)> set_wind_v1;
  LibraryFunction<int(void* flight, double north_mps, double east_mps, double down_mps)> override_wind_v1;
  LibraryFunction<int(void* flight, int enabled, double heading_deg, double down_m, double speed_mps)> guidance;
  LibraryFunction<int(void* flight, int enabled)> direct_power;
  LibraryFunction<int(void* flight, double speed_mps)> operating_speed;
  LibraryFunction<double(void* flight)> collective;
  LibraryFunction<int(void* flight, double* degrees, int count)> control_surfaces;
  LibraryFunction<const char*(void* flight)> actuator_observation_v1;
};

class ManualLibrary {
 public:
  // Loads the file with the libraries beside it. It stays loaded until the program ends. Throws LibraryProblem
  // (aircraft_library.hpp).
  explicit ManualLibrary(const std::filesystem::path& file);

  [[nodiscard]] const ManualFunctions& Functions() const { return functions_; }
  [[nodiscard]] const std::filesystem::path& File() const { return file_; }
  [[nodiscard]] bool KnowsWeather() const { return static_cast<bool>(functions_.create_weather_v1); }
  // Why the last call on this thread failed.
  [[nodiscard]] std::string Problem() const;

 private:
  ManualFunctions functions_{};
  std::filesystem::path file_;
};

class ManualRuntime final : public CockpitPhysics {
 public:
  // The departure station remains intact. A cockpit wind override requires a supporting library.
  ManualRuntime(std::shared_ptr<const ManualLibrary> library, double heading_deg,
                const std::optional<engine::contracts::FlightWeather>& weather = {});
  ~ManualRuntime() override;

  CockpitOutput Step(const StickInput& stick, int ticks) override;
  void Guide(bool enabled, double heading_deg, double down_m, double speed_mps) override;
  [[nodiscard]] bool CanGuide() const override { return static_cast<bool>(library_->Functions().guidance); }
  void SetDirectPower(bool enabled) override;
  void SetOperatingSpeed(double speed_mps) override;
  void SetGround(double down_m) override;
  void AddDeck(std::span<const std::array<double, 2>> outline_ne_m, double down_m) override;
  void SetWind(const std::array<double, 3>& velocity_ned_mps) override;
  [[nodiscard]] bool CanChangeWind() const override { return library_->Functions().set_wind_v1 && !weather_given_; }
  [[nodiscard]] bool CanOverrideWind() const override { return library_->Functions().override_wind_v1 || CanChangeWind(); }
  void OverrideWind(const std::array<double, 3>& wind) override;
  [[nodiscard]] std::optional<double> Collective() const override;
  [[nodiscard]] std::optional<std::array<double, 4>> ControlSurfaces() const override;
  [[nodiscard]] std::shared_ptr<const std::string> ActuatorObservation() const override;
  void Close() override;

  [[nodiscard]] const std::shared_ptr<const ManualLibrary>& Library() const { return library_; }

 private:
  // For the answer of a function that says 0 when it refuses.
  void Accepted(int answer) const;

  std::shared_ptr<const ManualLibrary> library_;
  bool weather_given_{};
  void* flight_{};  // null once it is closed; the library refuses that itself
};

}  // namespace aerodt::communication::python
