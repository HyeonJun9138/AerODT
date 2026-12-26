#pragma once

// A flight somebody flies by hand: what the pilot asked for last, what the flight is doing, what its screen shows and what is
// left in its log. The aircraft belongs to it from the first moment to Close.
//
//   DroneFlight          an aircraft that hovers: assisted take-off, landing and return, exercises (drone_flight.hpp)
//   ConventionalFlight   an aircraft of the runway (conventional_flight.hpp)
//
// One thread flies at a time. What a pilot may not do now is a std::invalid_argument with the text to show.

#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/engine/contracts/flight_log.hpp"
#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_records.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_surroundings.hpp"
#include "aerodt/solutions/aam/flight_simulation/flying_field.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_catalog.hpp"

namespace aerodt::solutions::aam::flight_simulation {

enum class FlightPhase {
  kReady,  // on the ground, waiting for a take-off
  kTakeoff,
  kFlying,
  kLanding,
  kReturnClimb,
  kReturnTravel,
  kReturnDescend,
  kTakeoffRoll,
  kLandingRoll,
  kCollision,  // over; only a new flight goes on
};
[[nodiscard]] std::string_view NameOf(FlightPhase phase);  // "ready", "return_climb"
[[nodiscard]] std::optional<FlightPhase> FlightPhaseOf(std::string_view name);

// A number from the pilot's screen, also one written as text. Anything else is refused with a text for the pilot.
[[nodiscard]] double PilotNumber(const foundation::records::Json& value);

// The fastest sink a gear takes. Whatever comes down harder is a crash.
inline constexpr double kHardLandingSinkMps = 3.0;

// The sticks, each from -1 to 1.
struct PilotInput {
  double forward{};
  double right{};
  double climb{};
  double yaw{};

  // From the record {forward, right, climb, yaw}. A missing axis is at rest, one beyond its end is held there.
  [[nodiscard]] static PilotInput FromRecord(const foundation::records::Json& axes);
  [[nodiscard]] bool Any() const { return forward != 0.0 || right != 0.0 || climb != 0.0 || yaw != 0.0; }
};

// A moment as the camera saw it. The picture is judged by what was on the screen, which may be older than the flight.
struct PhotoFrame {
  double time_s{};
  double north_m{};
  double east_m{};
  double altitude_m{};
  double heading_deg{};
  double gimbal_deg{};
  bool grounded{};
  bool struck{};  // an obstacle
};

struct FlightOptions {
  PilotMode mode{PilotMode::kNormal};
  std::shared_ptr<engine::contracts::FlightLog> log{};  // none leaves no log
  // The limits of the field hold in a free flight too.
  bool fixed_area{};
  // Beyond the field, for a free flight without those limits.
  std::shared_ptr<const FlightSurroundings> surroundings{};
};
[[nodiscard]] inline FlightOptions WithinTheField(FlightOptions options) {
  options.fixed_area = true;
  return options;
}

class PilotedFlight {
 public:
  virtual ~PilotedFlight() = default;
  PilotedFlight(const PilotedFlight&) = delete;
  PilotedFlight& operator=(const PilotedFlight&) = delete;

  virtual void SetInput(const foundation::records::Json& axes);
  void ClearInput() { controls_ = PilotInput(); }
  // A button of the pilot: "takeoff", "pause", "gimbal" with its value.
  virtual void Action(std::string_view action, const foundation::records::Json& value);
  [[nodiscard]] virtual bool CanChangeWind() const;
  virtual void ChangeWind(const foundation::records::Json& setting);
  void Capture(const PhotoFrame& frame);

  // Lets go of the aircraft and closes the log: `status` is its last word unless there is an error.
  virtual void Close(const std::optional<std::string>& error = std::nullopt, std::string_view status = "completed");

  [[nodiscard]] const FlyingField& Field() const { return field_; }
  // For the comparison of the two ways to search it.
  [[nodiscard]] FlyingField& Field() { return field_; }
  [[nodiscard]] const FlightProfile& Profile() const { return profile_; }
  [[nodiscard]] const FlightScenario& Scenario() const { return scenario_; }
  [[nodiscard]] PilotMode Mode() const { return mode_; }
  [[nodiscard]] FlightPhase Phase() const { return phase_; }
  [[nodiscard]] double BatteryPct() const { return battery_pct_; }
  [[nodiscard]] const PilotInput& Controls() const { return controls_; }
  [[nodiscard]] int PlaybackSpeed() const { return playback_speed_; }
  // How high a return flies when nothing on its way is higher, and how high a flight may go.
  [[nodiscard]] double RoofClearanceM() const { return roof_clearance_m_; }
  [[nodiscard]] double CeilingM() const { return ceiling_m_; }

  // For a flight that is taken over in the air or with a used battery.
  void SetPhase(FlightPhase phase) { phase_ = phase; }
  void SetBatteryPct(double battery_pct) { battery_pct_ = battery_pct; }

 protected:
  PilotedFlight(std::shared_ptr<engine::contracts::FlownAircraft> aircraft, FlightSite site, FlightProfile profile,
                FlightScenario scenario, FlightOptions options);

  using Fill = std::function<void(foundation::records::RecordWriter&)>;
  void Event(std::string_view name, const Fill& fill = {}) const;
  void LogAction(std::string_view action, const foundation::records::Json& value, double time_s) const;

  // The aircraft now, asked anew.
  [[nodiscard]] virtual engine::contracts::AircraftState ObserveAircraft() = 0;
  [[nodiscard]] virtual bool PhotoReady(const PhotoFrame& frame) const;
  [[nodiscard]] PhotoFrame FrameOf(const engine::contracts::AircraftState& state) const;
  virtual void Complete();

  // The members of the screen's record that every flight has. The ground and the wind come first, what the flight is doing
  // last; a kind of flight writes its own in between or after them.
  void WriteAir(const engine::contracts::AircraftState& state, foundation::records::RecordWriter& record) const;
  void WriteProgress(const engine::contracts::AircraftState& state, foundation::records::RecordWriter& record) const;
  // A sample for the log every 0.2 s: what the flight adds, then the report of the aircraft.
  void LogSample(const engine::contracts::AircraftState& state, const Fill& fill);
  // The time of the last of them.
  [[nodiscard]] double LastSampleS() const { return last_sample_s_; }
  // The flight ends here.
  void Strike(const engine::contracts::AircraftState& state, std::string obstacle);
  // On to the next waypoint, or the end of the exercise.
  void PassWaypoint(const engine::contracts::AircraftState& state);

  FlyingField field_;
  FlightProfile profile_;
  FlightScenario scenario_;
  // An ordinary free flight goes on beyond the field; the radius of the field belongs to its exercises.
  bool free_flight_{};
  // A flight with a prescribed wind says no.
  bool allow_live_wind_{true};

  PilotMode mode_;
  PilotInput controls_;
  FlightPhase phase_{FlightPhase::kReady};
  bool paused_{};
  int playback_speed_{1};
  bool cruise_requested_{};
  double battery_pct_{100.0};
  double gimbal_deg_{-12.0};
  std::optional<std::string> obstacle_;
  int photos_{};
  bool recording_{};
  std::size_t mission_index_{};
  bool mission_complete_{};
  bool precision_outbound_{};
  double roof_clearance_m_{};
  double ceiling_m_{};

 private:
  std::shared_ptr<engine::contracts::FlownAircraft> aircraft_;
  std::shared_ptr<engine::contracts::FlightLog> log_;
  double last_sample_s_{};
};

}  // namespace aerodt::solutions::aam::flight_simulation
