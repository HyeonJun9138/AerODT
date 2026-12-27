#pragma once

// The compiled flight models (aerodt_pilot_*) and one flight in one of them.
//
// Each model is a library with a C interface, made by platform/server/uam_flight_runner/pilot_bridge.cpp and never by this
// program's own build. A flight has one owner and one caller at a time; flights of the same library know nothing of each other,
// so they are made, flown and ended on different threads at once.

#include <array>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>

#include "aerodt/communication/python/aircraft_library.hpp"
#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"

namespace aerodt::communication::python {

// ---- what goes in and comes out ----

using NedPosition = std::array<double, 3>;  // metres north, east and down of the start of the flight

// Where to fly to and how. The C interface takes the six numbers as they lie here.
struct PilotWaypoint {
  double north_m{};
  double east_m{};
  double down_m{};
  double speed_mps{};
  double on_wing{};    // 1: flown on the wing, 0: on the rotors
  double capture_m{};  // how near counts as there

  friend bool operator==(const PilotWaypoint&, const PilotWaypoint&) = default;
};
static_assert(sizeof(PilotWaypoint) == 6 * sizeof(double));

// The state after a step. The C interface writes the seventeen numbers as they lie here.
struct PilotOutput {
  double physics_time_s{};
  double north_m{};
  double east_m{};
  double down_m{};
  double north_mps{};
  double east_mps{};
  double down_mps{};
  double heading_deg{};
  double pitch_deg{};
  double roll_deg{};
  double tilt_deg{};
  double wing_share{};  // 0: carried by the rotors, 1: by the wing
  double speed_mps{};
  double grounded{};
  double waypoint{};  // the one it flies to; as many as there are when it is done
  double rotor_radps{};
  double done{};
};
static_assert(sizeof(PilotOutput) == 17 * sizeof(double));

// The guidance numbers an operator can change, in the order the C interface reads them. A caller hands over the first few
// of them: what comes after keeps the value the pilot was compiled with, so a number added here later breaks nobody.
inline constexpr std::array<std::string_view, 17> kTuningOrder{
    "approach_brake_mps2", "approach_gain", "reverse_speed_mps", "reverse_transition_s", "reverse_margin_m", "reverse_brake_span",
    "climb_rate_mps", "descent_rate_mps", "landing_rate_mps", "hover_capture_m", "hover_settle_s", "descent_settle_s",
    "hold_speed_mps", "wing_stall_mps", "wing_recover_mps", "approach_horizontal_speed_mps", "wing_altitude_gain"};

// ---- a flight ----

// The physics of one flight, as its pilot uses it. A failure of the physics is a std::runtime_error, a request that makes no
// sense a std::invalid_argument, a library that broke down a records::Problem of the kind kSystem.
class FlightPhysics {
 public:
  FlightPhysics() = default;
  FlightPhysics(const FlightPhysics&) = delete;
  FlightPhysics& operator=(const FlightPhysics&) = delete;
  virtual ~FlightPhysics() = default;

  // Flies on for 0 to 2 seconds along the route, or to `hold` and waits there.
  virtual PilotOutput Advance(double seconds, const std::optional<NedPosition>& hold) = 0;

  // What the last step measured. Read it before the next one.
  [[nodiscard]] virtual std::optional<std::array<double, 4>> ControlSurfaces() const = 0;             // degrees
  [[nodiscard]] virtual std::shared_ptr<const std::string> ActuatorObservation() const = 0;           // a JSON text
  [[nodiscard]] virtual engine::contracts::GuidanceStatus Guidance() const = 0;
  // When the guidance turned to this waypoint, in physics time. Nothing when the library does not tell.
  [[nodiscard]] virtual std::optional<double> WaypointStart(int waypoint) const = 0;

  // The intent of the next steps. False: too late, nothing changed.
  virtual void SetTraffic(double right_m, double speed_factor) = 0;
  virtual bool SetLandingHeading(double heading_deg) = 0;
  [[nodiscard]] virtual bool GuidesLanding() const = 0;  // whether the library can do that
  // Everything from waypoint `first` on, when the flight still is on its way to `expected_waypoint`.
  virtual bool ReplaceArrival(int expected_waypoint, int first, std::span<const PilotWaypoint> waypoints, double landing_heading_deg) = 0;
  [[nodiscard]] virtual bool ReplacesArrival() const = 0;  // whether the library can do that
  // While it waits beside its route: goes on with this waypoint, not with `expected_waypoint`. False as well when the library
  // cannot.
  virtual bool ContinueFrom(int expected_waypoint, int waypoint) = 0;

  virtual void Close() = 0;  // a second time does nothing
};

// ---- the libraries ----

// The C functions of a flight model. An older library does not have all of them.
struct PilotFunctions {
  LibraryFunction<int()> abi;
  LibraryFunction<const char*()> error;  // why the last call on this thread failed
  LibraryFunction<void*(const double* waypoints, int count, double heading_deg, double landing_heading_deg)> create;
  LibraryFunction<void*(const double* waypoints, int count, double heading_deg, double landing_heading_deg, const double* tuning,
                        int tuning_count)>
      create_tuned;
  LibraryFunction<void*(const double* waypoints, int count, double heading_deg, double landing_heading_deg, const double* tuning,
                        int tuning_count, const double* weather, int weather_count)>
      create_weather_v1;
  LibraryFunction<int(void* flight, double seconds, const double* hold_ned_m, double* output)> step;
  LibraryFunction<void(void* flight)> destroy;
  LibraryFunction<int(void* flight, double* degrees, int count)> control_surfaces;
  LibraryFunction<const char*(void* flight)> actuator_observation_v1;
  LibraryFunction<double(void* flight, int waypoint)> waypoint_start_v1;
  LibraryFunction<int(void* flight, double right_m, double speed_factor)> traffic;
  LibraryFunction<int(void* flight, double heading_deg)> set_landing_yaw;
  LibraryFunction<const char*(void* flight, int* waypoint, int* landing_yaw_mutable)> guidance_status;
  LibraryFunction<int(void* flight, int expected_waypoint, int first, const double* waypoints, int count, double heading_deg)>
      replace_arrival;
  LibraryFunction<int(void* flight, int expected_waypoint, int waypoint)> continue_from_v1;
};

// A flight model that flights can be made of: a compiled one, or what a test puts in its place.
class FlightLibrary {
 public:
  FlightLibrary() = default;
  FlightLibrary(const FlightLibrary&) = delete;
  FlightLibrary& operator=(const FlightLibrary&) = delete;
  virtual ~FlightLibrary() = default;

  [[nodiscard]] virtual bool KnowsWeather() const = 0;
  // An aircraft on the ground at the start of these waypoints. `tuning` is a beginning of kTuningOrder; without any the flight
  // has the values the pilot was compiled with.
  [[nodiscard]] virtual std::shared_ptr<FlightPhysics> Create(std::span<const PilotWaypoint> waypoints, double heading_deg,
                                                              double landing_heading_deg, std::span<const double> tuning,
                                                              const std::optional<engine::contracts::FlightWeather>& weather) const = 0;
};

class PilotLibrary final : public FlightLibrary, public std::enable_shared_from_this<PilotLibrary> {
 public:
  // Loads the file, see LibraryFunctions. Throws LibraryProblem, and std::runtime_error for a version nobody here can fly.
  explicit PilotLibrary(const std::filesystem::path& file);
  // From functions that are there already: what a test puts in the place of a compiled model.
  PilotLibrary(const PilotFunctions& functions, int abi);

  [[nodiscard]] const PilotFunctions& Functions() const { return functions_; }
  [[nodiscard]] const std::filesystem::path& File() const { return file_; }
  [[nodiscard]] int Abi() const { return abi_; }

  // An older library still flies, with the values it was compiled with. Whoever set others is told, instead of being ignored.
  [[nodiscard]] bool Tunable() const { return abi_ >= 2; }
  [[nodiscard]] bool TakesTraffic() const { return abi_ >= 4; }
  [[nodiscard]] bool GuidesLanding() const { return abi_ >= 5; }
  [[nodiscard]] bool ReplacesArrival() const { return abi_ >= 6; }
  [[nodiscard]] bool KnowsWeather() const override { return static_cast<bool>(functions_.create_weather_v1); }

  [[nodiscard]] std::shared_ptr<FlightPhysics> Create(std::span<const PilotWaypoint> waypoints, double heading_deg,
                                                      double landing_heading_deg, std::span<const double> tuning,
                                                      const std::optional<engine::contracts::FlightWeather>& weather) const override;

  // Why the last call on this thread failed.
  [[nodiscard]] std::runtime_error Problem() const;

 private:
  PilotFunctions functions_{};
  int abi_{};
  std::filesystem::path file_;
};

// The library of a tool or a test that names none: AERODT_UAM_PILOT_LIBRARY, or the four-tilt aircraft of 1,600 kg.
// Throws as ArtifactPath when it was not built.
[[nodiscard]] std::filesystem::path StandardPilotLibrary(const std::filesystem::path& root);

class NativePilot final : public FlightPhysics {
 public:
  // On the ground, at the start of the flight. `tuning` is a beginning of kTuningOrder.
  NativePilot(std::shared_ptr<const PilotLibrary> library, std::span<const PilotWaypoint> waypoints, double heading_deg,
              double landing_heading_deg, std::span<const double> tuning = {},
              const std::optional<engine::contracts::FlightWeather>& weather = {});
  ~NativePilot() override;

  PilotOutput Advance(double seconds, const std::optional<NedPosition>& hold) override;
  [[nodiscard]] std::optional<std::array<double, 4>> ControlSurfaces() const override;
  [[nodiscard]] std::shared_ptr<const std::string> ActuatorObservation() const override;
  [[nodiscard]] engine::contracts::GuidanceStatus Guidance() const override;
  [[nodiscard]] std::optional<double> WaypointStart(int waypoint) const override;
  void SetTraffic(double right_m, double speed_factor) override;
  bool SetLandingHeading(double heading_deg) override;
  [[nodiscard]] bool GuidesLanding() const override { return library_->GuidesLanding(); }
  bool ReplaceArrival(int expected_waypoint, int first, std::span<const PilotWaypoint> waypoints, double landing_heading_deg) override;
  [[nodiscard]] bool ReplacesArrival() const override { return library_->ReplacesArrival(); }
  bool ContinueFrom(int expected_waypoint, int waypoint) override;
  void Close() override;

  [[nodiscard]] const std::shared_ptr<const PilotLibrary>& Library() const { return library_; }
  [[nodiscard]] void* Handle() const { return flight_; }  // null once it is closed

 private:
  void RequireOpen() const;

  std::shared_ptr<const PilotLibrary> library_;
  void* flight_{};
};

}  // namespace aerodt::communication::python
