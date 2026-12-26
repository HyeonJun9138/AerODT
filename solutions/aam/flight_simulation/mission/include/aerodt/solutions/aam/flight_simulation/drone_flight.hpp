#pragma once

// A flight of an aircraft that hovers. The pilot asks for a velocity; the flight lifts it off, lands it and brings it home,
// keeps it inside its field and under its ceiling, and ends when it meets a building or a hillside.
//
//   DroneFlight flight(std::make_shared<CivilDrone>("camera", start), site, profile, scenario, {.log = log});
//   flight.Action("takeoff", {});
//   for (;;) flight.Step(0.04);

#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"
#include "aerodt/solutions/aam/flight_simulation/wing_guidance.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// A return flies this far above whatever stands on its straight way home.
inline constexpr double kReturnMarginM = 10.0;

class DroneFlight : public PilotedFlight {
 public:
  using State = engine::contracts::VelocityState;

  DroneFlight(std::shared_ptr<engine::contracts::VelocityRuntime> runtime, FlightSite site, FlightProfile profile,
              FlightScenario scenario, FlightOptions options = {});

  void Action(std::string_view action, const foundation::records::Json& value) override;

  // Flies on for this long and answers the aircraft at the end. A paused flight and one that struck something stand still.
  virtual State Step(double elapsed_s);
  [[nodiscard]] State Observe() { return runtime_->Observe(); }
  // What the screen shows of the flight with the aircraft in this state.
  virtual void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const;
  // The same at the end of `Step`, with what belongs to that step alone.
  virtual void WriteStep(const State& state, foundation::records::RecordWriter& record) const { WriteSnapshot(state, record); }

  // How high the return flies that was asked for last.
  [[nodiscard]] double ReturnAltitudeM() const { return return_altitude_m_; }
  // The height a straight return from here has to fly to pass over the ground and the buildings, 0 when nothing is in the
  // way. A free flight that would have to fly above its ceiling for it is told so.
  [[nodiscard]] double ClearWayHome(double north_m, double east_m) const;
  // How near a wall may come.
  [[nodiscard]] double Reach() const { return profile_.collision_radius_m.Or(profile_.rotor_span_m.Value() / 2); }

 protected:
  using Command = engine::contracts::VelocityCommand;

  [[nodiscard]] engine::contracts::AircraftState ObserveAircraft() override { return runtime_->Observe(); }
  [[nodiscard]] virtual bool CanResumeManual(const State& state) const;
  virtual void RequestHover();

  // The command for the phase the flight is in. It moves on to the next phase when one is done.
  [[nodiscard]] virtual Command Guidance(const State& state);
  // The command the sticks ask for. On its wing the aircraft is steered instead of moved sideways.
  [[nodiscard]] virtual Command PilotVelocity(const State& state) { return SteeredVelocity(state, std::nullopt); }
  // The same with a steering of its own instead of the one from the sticks, for flight on the wing.
  [[nodiscard]] Command SteeredVelocity(const State& state, std::optional<double> cruise_steering) const;
  // How fast a full stick turns, in degrees a second.
  [[nodiscard]] double TurnRate(const State& state) const;
  // An assisted take-off ends at this height. The climb to it, and the last way down of a landing that has come to a stop.
  [[nodiscard]] double TakeoffHeightM() const;
  [[nodiscard]] Command TakeoffClimb(double altitude_m) const;
  [[nodiscard]] static Command LandingDescent(double altitude_m);
  [[nodiscard]] virtual State Advance(const Command& command, double elapsed_s) { return runtime_->Step(command, elapsed_s); }
  // A building that the way from the last state to this one meets ends the flight.
  virtual void CheckBuildings(const State& state, const State& before);
  virtual void CheckMission(const State& state);

  // A flight on a low battery lands by itself unless its procedure decides that.
  bool allow_battery_autoland_{true};
  std::shared_ptr<engine::contracts::VelocityRuntime> runtime_;
  double return_altitude_m_{};
  bool came_on_wing_{};  // home from far away
  // Of an air taxi flown by hand, from its first change to the wing on. Until then it is flown as if it had no wing: the
  // higher ceiling, the way home on the wing, the quicker climb and the lean against the wind all begin with that change.
  std::optional<WingGuidance> wing_;

 private:
  // Why an aircraft that came from its wing waits in the hover: no landing here, no way home from here, no way on. Or why it
  // lands of its own accord.
  enum class Stay { kNothing, kHighGround, kRoofBelow, kWayHome, kClosedAhead, kGustyWind, kLowBattery };

  void Cruise(const State& state, bool enabled);
  void LeaveForTheWing(const State& state);
  void Return(const State& state);
  // To a stop on the rotors first, then what the phase is for.
  void ComeToRest(FlightPhase phase);
  Command StayThere(Stay why);
  [[nodiscard]] static const char* ReasonOf(Stay why);
  [[nodiscard]] bool RoofBelow(const State& state) const;
  // The last way down of one that has been on its wing. It closes in on the pad all the way.
  [[nodiscard]] Command DescentToThePad(const State& state);
  // Its landing anywhere else. The place where it has stopped, or could not for long, is its pad. Nothing until it has one.
  [[nodiscard]] std::optional<Command> DescentToThePlace(const State& state);
  // Why it may not go down here.
  [[nodiscard]] Stay NoLandingHere(const State& state) const;
  // What an air taxi with a wing does in a phase of its own accord; nothing where the usual command holds.
  [[nodiscard]] std::optional<Command> WingCommand(const State& state);
  void EstimateBattery(const State& state, const Command& command, double elapsed_s);
  // With so little it lands where it is. An aircraft whose rotors feel their battery needs it for the way down.
  [[nodiscard]] double LowBatteryPct(const State& state) const;
  [[nodiscard]] bool LandsForItsBattery(const State& state) const;
  // Ground that stands well above the level of the pad is flown into like a wall.
  void CheckGround(const State& state);

  std::optional<double> braking_since_s_;  // of an assist that waits for the aircraft to stop
  std::optional<double> near_the_pad_since_s_;
  std::optional<double> beside_the_pad_since_s_;  // on its last metres down
  std::optional<double> hovers_since_s_;          // to land where it is
  std::optional<PlanPoint> landing_place_;
  bool stopped_elsewhere_{};                      // the way home has been looked at from there
  Stay stays_for_{Stay::kNothing};
};

}  // namespace aerodt::solutions::aam::flight_simulation
