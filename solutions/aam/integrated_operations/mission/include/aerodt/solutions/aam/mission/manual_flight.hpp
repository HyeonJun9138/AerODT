#pragma once

// One flight by hand, from the stand it starts on to the stand it ends on: the aircraft, the two helpers that write its stick,
// the procedures round it while it stands, and what the page sees of all that.
//
// The library of the aircraft alone owns the physical state. A flight gives it the command of the pilot and passes on what it
// answers; nothing here moves the aircraft. A flight has one owner and one caller at a time.

#include <array>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/manual_runtime.hpp"
#include "aerodt/engine/contracts/pilot_vehicle.hpp"
#include "aerodt/engine/runtime/gust_profile.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/solutions/aam/mission/cockpit_motion.hpp"
#include "aerodt/solutions/aam/mission/manual_autopilot.hpp"
#include "aerodt/solutions/aam/mission/manual_ground.hpp"
#include "aerodt/solutions/aam/mission/manual_hold.hpp"
#include "aerodt/solutions/aam/mission/manual_surfaces.hpp"

namespace aerodt::solutions::aam::mission {

using communication::python::CockpitPhysics;
using engine::contracts::PilotVehicleCommand;
using foundation::records::Number;
using models::FlightStage;

// What a flight reads of its plan.
struct CockpitPlan {
  std::shared_ptr<const foundation::records::Json> record;  // all of it: the route for the autopilot, and for the log
  models::StoredField<double> battery_start_pct{"battery_start_pct"};
  std::string pilot_id;
  std::string vehicle_id;
  std::optional<std::string> flight_id;
  // These two as they are written, for the page: whole, with a fraction or null.
  models::StoredField<std::optional<Number>> passengers{"passengers"};
  models::StoredField<std::optional<Number>> capacity{"capacity"};
  double battery_capacity_kwh{100.0};
  double charge_power_kw{60.0};
  StandPlan stand;

  [[nodiscard]] static CockpitPlan FromRecord(std::shared_ptr<const foundation::records::Json> plan);
};

// What the page sees of a flight after a step. A step, and a request that changes something, make a new one.
struct CockpitSample {
  double time_s{};  // flown and spent on the stand
  std::optional<std::array<double, 3>> wind_ned_mps;
  AircraftMotion motion;
  double pitch_deg{};
  double roll_deg{};
  double rotor_radps{};  // the mean of all rotors
  Number battery_pct;    // an estimate with the same rates for every aircraft
  FlightStage stage{FlightStage::kGateOut};
  std::string stage_label;
  std::optional<Number> passengers;
  std::optional<Number> capacity;
  AutopilotState autopilot;
  ManualHoldState hold;
  std::shared_ptr<const std::string> actuator_observation;   // JSON; null when the library does not tell
  std::optional<double> throttle;                            // where the library has the lever
  std::optional<std::array<double, 4>> control_surface_deg;  // nothing without surfaces
  std::shared_ptr<const GroundState> ground;

  // `sample` of a message to the page, a JSON object.
  [[nodiscard]] std::string Text() const;
};
// Its members `autopilot` and `hold`.
[[nodiscard]] std::string TextOf(const AutopilotState& state);
[[nodiscard]] std::string TextOf(const ManualHoldState& state);

// The answer to a request of the pilot.
struct FlightReply {
  bool accepted{};
  std::string message;                    // for the pilot
  std::shared_ptr<CockpitSample> sample;  // the flight after it; null before the first step
};

// A line for the log of a run.
struct FlightLogEntry {
  std::string_view event;    // "manual_sample"
  std::string_view message;  // the same in words
  std::string data;          // a JSON object; empty when there is nothing more to say
  bool warning{};
};
using FlightLog = std::function<void(const FlightLogEntry&)>;

class ManualFlight {
 public:
  // The height of the terrain above the sea, or nothing where it is not known.
  using TerrainHeight = std::function<std::optional<double>(const LonLat& place)>;

  // `origin` is the start point, on its deck: the zero of the aircraft library. Without decks the library keeps its own ground.
  ManualFlight(CockpitPlan plan, const Geodetic& origin, std::shared_ptr<CockpitPhysics> aircraft,
               std::shared_ptr<ManualGround> ground, const std::vector<ContactDeck>& decks, TerrainHeight terrain = {});

  // From here on everything is written to the log of this run. Before that nothing is.
  void KeepLog(std::string run_id, FlightLog log);

  // Resolves the contact with the deck before the first pose of the flight is published. The library may not report contact
  // on its first tick although the aircraft rests on the deck. That flag is never interpreted and the place never changed:
  // a bounded number of neutral ticks is flown until contact is confirmed. Throws std::runtime_error when it is not.
  std::shared_ptr<CockpitSample> InitializeGrounded();
  // Flies on for so many ticks of 4 ms with this stick, or with what the hold or the autopilot make of it. While people or a
  // cable are outside the stick is dead.
  std::shared_ptr<CockpitSample> Step(const PilotInput& pilot, int ticks);
  void ChangeWind(double north, double east, const std::string& profile);
  // Lets a procedure on the stand go on by the time of the server, without moving the aircraft. Commands and frames of a page
  // may stop while it is hidden; ground crew and an attached charger must not stop with them. The pose and the state of the
  // controls do stop, also while the input of the pilot is paused. Null when no procedure goes on.
  std::shared_ptr<CockpitSample> AdvanceGround(double seconds);

  // The requests of a pilot, with their values as the page sent them: what makes no sense is refused in words, and the log has
  // it as it came. RequestGround throws std::invalid_argument for a `request_id` that is no text of 1 to 80 characters.
  FlightReply RequestAutopilot(const foundation::records::Json& enabled);
  // Keep this height ("altitude"), keep this spot ("position"), or let go of both ("off"). Not the autopilot: that one flies
  // the plan, a hold stops the aircraft doing something. A pilot puts these on a button of the stick and expects them to answer
  // at once.
  FlightReply RequestHold(const foundation::records::Json& mode);
  FlightReply RequestGround(const foundation::records::Json& action, const foundation::records::Json& request_id);
  // Keeps the pose and the energy, but makes the autopilot and the ground procedures ready for another leg. `advice` may be
  // null. Throws std::invalid_argument unless everybody is out and the door is shut.
  std::shared_ptr<CockpitSample> ContinuePlan(CockpitPlan next, const StandAdvice* advice);

  // The last sample; null before the first step.
  [[nodiscard]] const std::shared_ptr<CockpitSample>& Observation() const { return sample_; }
  // The stick of the last step as the pilot had it; nothing before the first one.
  [[nodiscard]] const std::optional<PilotInput>& Command() const { return pilot_; }
  [[nodiscard]] const Number& Battery() const { return battery_pct_; }
  [[nodiscard]] bool LowBattery() const { return low_battery_; }
  [[nodiscard]] ManualAutopilot& Autopilot() { return autopilot_; }
  [[nodiscard]] ManualHold& Hold() { return hold_; }
  [[nodiscard]] ManualGround& Ground() { return *ground_; }

 private:
  std::shared_ptr<CockpitSample> Fly(const PilotInput& asked, int ticks, bool initializing);
  [[nodiscard]] PilotVehicleCommand CommandOf(const PilotInput& flown, const std::optional<PilotGuidanceGoal>& goal, bool held,
                                              int ticks);
  void FollowTerrain() const;
  // The sample the aircraft gives, without the procedures on the stand.
  [[nodiscard]] std::shared_ptr<CockpitSample> SampleOf(const communication::python::CockpitOutput& output) const;
  // Puts the procedures into a sample, and what they say of its stage and its passengers. `pilot` is the stick that was flown.
  void LookAtStand(CockpitSample& sample, const PilotInput& pilot);
  // A copy of the last sample to change, null before the first step.
  [[nodiscard]] std::shared_ptr<CockpitSample> CopyOfLast() const;
  [[nodiscard]] const AircraftMotion* LastMotion() const { return sample_ ? &sample_->motion : nullptr; }
  // The stick as the requests see it. A lever nobody has moved yet does not count as shut.
  [[nodiscard]] PilotInput LastStick() const;
  void WarnOfLowBattery();
  void Log(std::string_view event, std::string_view message, std::string data) const;

  CockpitPlan plan_;
  Geodetic origin_;
  std::shared_ptr<CockpitPhysics> aircraft_;
  std::shared_ptr<ManualGround> ground_;
  TerrainHeight terrain_;
  ManualAutopilot autopilot_;
  std::optional<engine::runtime::WindProgram> wind_;
  std::optional<std::array<double, 3>> applied_wind_;
  ManualHold hold_;

  std::string run_id_;
  FlightLog log_;

  std::shared_ptr<CockpitSample> sample_;
  std::optional<PilotInput> pilot_;
  std::int64_t commands_{};  // given to the aircraft so far
  Number battery_pct_;
  bool low_battery_{};         // it has been written down once
  double time_s_{};            // of the flight: that of the library and that on the stand
  double time_on_stand_s_{};   // which the library knows nothing of
  double last_step_s_{0.05};
};

}  // namespace aerodt::solutions::aam::mission
