#pragma once

// A flight of a runway aircraft, on throttle and stick. An assistant rolls it along the runway, lifts it off and flies it
// through the gates of the departure; the sticks take it over at any moment. A touchdown that is more than a landing, a
// building, a pole and the river end the flight.

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// What else a touchdown may be before it is a crash: the bank at which a wing tip reaches the ground and the nose.
inline constexpr double kWingStrikeRollDeg = 22.0;
inline constexpr double kNoseStrikePitchDeg = -12.0;
// Light on its wheels at speed an aircraft leaves the ground for an instant and settles again. It has taken off once it is this
// far above the ground, and has landed once it stands still.
inline constexpr double kLiftedHeightM = .25;

// One straight piece of the departure's centreline.
struct DepartureLeg {
  double north_m{};
  double east_m{};
  double altitude_m{};
  // Of one metre along it.
  double north_unit{};
  double east_unit{};
  double climb_per_m{};
  // Metres along the whole line.
  double start_m{};
  double end_m{};

  // The place along the line that is nearest, held between two others.
  [[nodiscard]] double Project(double north, double east, double low_m, double high_m) const;
  // The point at this place. Beyond the end it goes straight on at the last height.
  [[nodiscard]] FieldPoint PointAt(double distance_m) const;
};
[[nodiscard]] std::vector<DepartureLeg> DepartureLegs(const std::vector<FieldPoint>& path);

class ConventionalFlight final : public PilotedFlight {
 public:
  using State = engine::contracts::StickState;

  // Something thin on the field: the pole of the windsock.
  struct Pole {
    std::string label;
    double north_m{};
    double east_m{};
    double height_m{};
  };

  ConventionalFlight(std::shared_ptr<engine::contracts::StickRuntime> runtime, FlightSite site, FlightProfile profile,
                     FlightScenario scenario, std::shared_ptr<engine::contracts::FlightLog> log = nullptr);

  void Action(std::string_view action, const foundation::records::Json& value) override;

  // Flies on for this long and answers the aircraft at the end. A paused flight and a crashed one stand still.
  State Step(double elapsed_s);
  [[nodiscard]] State Observe() { return runtime_->Observe(); }
  // What the screen shows of the flight with the aircraft in this state.
  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const;

  [[nodiscard]] bool DepartureAssist() const { return departure_assist_; }
  [[nodiscard]] const std::vector<Pole>& Poles() const { return poles_; }
  // Why the assistant cannot start here: "airborne", "off_runway", "battery", "short_runway" or "heading".
  [[nodiscard]] std::optional<std::string_view> DepartureBlock(const State& state) const;
  // A building or a pole within reach of a wing now or before, on the ground or in flight below its top.
  [[nodiscard]] std::optional<std::string> StandingInTheWay(const State& now, const State& before) const;

 private:
  struct Goal {
    double bank_deg{};
    double altitude_m{};
  };

  [[nodiscard]] engine::contracts::AircraftState ObserveAircraft() override { return runtime_->Observe(); }

  // What the sticks ask for, or the assistant instead of them.
  [[nodiscard]] engine::contracts::StickCommand Command(const State& state, double elapsed_s);
  [[nodiscard]] engine::contracts::StickCommand RunwayCommand(const State& state);
  [[nodiscard]] engine::contracts::StickCommand DepartureCommand(const State& state, double elapsed_s);
  // The bank and the height that lead back to the centreline.
  [[nodiscard]] Goal TrackGoal(const State& state, double elapsed_s);
  void EndAssist(const State& state, bool stop_on_ground = false, std::optional<std::string_view> reason = std::nullopt);
  [[nodiscard]] bool PastDepartureEnd(const State& state) const;

  [[nodiscard]] FlightPhase PhaseOf(const State& state);
  [[nodiscard]] static std::optional<std::string> GroundStrike(const State& before, const State& now);
  void Crash(const State& state, std::string obstacle);
  void CheckMission(const State& state);

  std::shared_ptr<engine::contracts::StickRuntime> runtime_;
  std::vector<DepartureLeg> departure_track_;
  double reach_m_{};
  std::vector<Pole> poles_;
  double throttle_{};
  bool lifted_{};

  bool departure_assist_{};
  std::optional<std::string> assist_end_reason_;
  double assist_bank_deg_{};
  double assist_trim_throttle_{};
  std::optional<double> departure_progress_m_;
};

}  // namespace aerodt::solutions::aam::flight_simulation
