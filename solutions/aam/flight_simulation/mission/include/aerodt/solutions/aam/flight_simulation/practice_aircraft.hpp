#pragma once

// The air taxis of the practice field. A flight asks each of them for a velocity, a climb and a turn rate, whatever flies it:
//
//   VdtPractice         a KP-2 on its VDT plant, which takes just that
//   MultirotorPractice  a multirotor of the program's own plant (VoloCity), which takes just that too
//   StickPractice       a compiled flight model that follows a stick: the velocity is turned into its stick
//
// Each has the only state of its flight in the runtime it is given. Its clock starts at zero with the settled aircraft.

#include <array>
#include <memory>
#include <optional>
#include <string>

#include "aerodt/communication/python/manual_runtime.hpp"
#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/dynamics/civil.hpp"
#include "aerodt/engine/dynamics/multirotor/multirotor_runtime.hpp"
#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/engine/runtime/kp2_wind.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"

namespace aerodt::solutions::aam::flight_simulation {

class PracticeAircraft : public engine::contracts::VelocityRuntime {
 public:
  using State = engine::contracts::VelocityState;
  using Command = engine::contracts::VelocityCommand;
  using WindVelocity = engine::contracts::WindVelocity;

  // Throws std::invalid_argument for a command that is not finite and for a time that is not 1 to 25 steps of its physics.
  State Step(const Command& command, double elapsed_s) final;
  void SetWind(const WindVelocity& ned_mps) final { ChangeWind(ned_mps, "steady"); }
  // `profile` is "steady", "gust" or "veer".
  void ChangeWind(const WindVelocity& ned_mps, const std::string& profile) final;
  void TransitionWind(const WindVelocity& ned_mps, const std::string& profile) final;
  // Refused by whatever practises on its rotors alone.
  void SetCruise(bool enabled) override;

 protected:
  explicit PracticeAircraft(double step_s) : step_s_(step_s) {}

  virtual State Fly(const Command& command, double elapsed_s, int ticks) = 0;
  virtual void Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) = 0;

 private:
  void RequireWind(const WindVelocity& ned_mps, const std::string& profile) const;
  double step_s_;
};

// Where an air taxi is between its rotors and its wing.
struct WingChange {
  bool asked{};    // for the wing
  bool begun{};    // from its first step towards the wing to the end of the way back
  bool carries{};  // the wing: its rotors have tilted

  [[nodiscard]] bool Hovering() const { return !asked && !begun; }
  // The flight_regime of the screen.
  [[nodiscard]] const char* Regime() const;
  // Its rotors are this far from upright. One that has the speed it is asked for has it from its wing, although a slow one never
  // tilts them all the way.
  void Tilted(double tilt_deg, bool at_speed = false);
};

// SetCruise(true) hands it over to the law that flies it between its rotors and its wing in every VDT flight. A command is then
// a speed through the air along the nose, a climb and a turn; no speed holds it where it is, on its rotors. SetCruise(false)
// brings it back to them: it follows a velocity again once it has come to rest.
class VdtPractice final : public PracticeAircraft {
 public:
  VdtPractice(std::shared_ptr<engine::runtime::FlownKp2> aircraft, double step_s);

  [[nodiscard]] State Observe() override { return Report(aircraft_->Look()); }
  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return true; }
  void SetCruise(bool enabled) override;
  void Close() override { aircraft_->Close(); }

  // For the deck it stands on, which also charges it.
  [[nodiscard]] const std::shared_ptr<engine::runtime::FlownKp2>& Aircraft() const { return aircraft_; }

 private:
  State Fly(const Command& command, double elapsed_s, int ticks) override;
  void Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) override;
  // Asks the law for the wing or the rotors, and gives the command it takes for that.
  [[nodiscard]] Command ForTheLaw(const Command& command, double elapsed_s);
  // Until its wing carries it, and as long as nobody turns it: the heading it has. On the way back the one the wind leaves it.
  void KeepNose(Command& flown, double elapsed_s);
  // Where its nose has to point on a long way up. Nothing while it climbs with the heading it has.
  [[nodiscard]] std::optional<double> IntoTheWind(double climb_mps);
  [[nodiscard]] State Report(std::shared_ptr<const engine::runtime::Kp2Observation> seen) const;

  std::shared_ptr<engine::runtime::FlownKp2> aircraft_;
  double origin_s_{};
  WingChange change_;
  double heading_deg_{};
  std::optional<double> nose_deg_;
  double yields_deg_{};
  bool into_the_wind_{};
  bool knows_the_wind_{};  // it had to turn into it on this way up
};

class MultirotorPractice final : public PracticeAircraft {
 public:
  using Runtime = engine::dynamics::multirotor::MultirotorRuntime;
  MultirotorPractice(std::shared_ptr<Runtime> aircraft, double step_s);

  [[nodiscard]] State Observe() override { return Report(aircraft_->Observe()); }
  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return true; }
  void Close() override { aircraft_->Close(); }

  // For the deck it stands on, which charges its pack.
  [[nodiscard]] const std::shared_ptr<Runtime>& Aircraft() const { return aircraft_; }

 private:
  State Fly(const Command& command, double elapsed_s, int ticks) override;
  void Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) override {
    if (gradual) aircraft_->TransitionWind(ned_mps, profile);
    else aircraft_->ChangeWind(ned_mps, profile);
  }
  [[nodiscard]] State Report(State state) const;

  std::shared_ptr<Runtime> aircraft_;
  double origin_s_{};
};

// No replay, no clock beside that of the flight model, no guidance. A read of zero steps is a fresh one of the same flight.
//
// SetCruise(true) hands it over to the wing law of its library, for a model with figures for a hand on the wing. A command is
// then a speed through the air along the nose, a climb and a turn; no speed holds it where it is, and it climbs and sinks
// five times as fast as on the stick. Below the height that law begins at it climbs there first. SetCruise(false) brings it
// back to the stick, once it has come to rest on its rotors.
class StickPractice final : public PracticeAircraft {
 public:
  using Cockpit = communication::python::CockpitPhysics;

  // The climb the fine band of its lever gives. A faster one is held with the thrust.
  static constexpr double kBandClimbMps = .8;

  // Makes the first step: ground contact and measured actuators begin with it. On its rotors it climbs no faster than
  // `climb_mps`. Throws std::invalid_argument when the library flies another aircraft than `model`; it is closed then.
  StickPractice(std::shared_ptr<Cockpit> cockpit, std::shared_ptr<const models::FlightModel> model, double step_s,
                const WindVelocity& wind_ned_mps, const std::string& wind_profile, double climb_mps = kBandClimbMps);

  [[nodiscard]] State Observe() override;
  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  // An older library still flies, without a wind that changes.
  [[nodiscard]] bool HasLiveWind() const override { return cockpit_->CanChangeWind(); }
  void SetCruise(bool enabled) override;
  void HoldPlace() override { holds_place_ = true; }
  void Close() override { cockpit_->Close(); }

 private:
  using StickInput = communication::python::StickInput;
  using CockpitOutput = communication::python::CockpitOutput;

  State Fly(const Command& command, double elapsed_s, int ticks) override;
  void Blow(const WindVelocity& ned_mps, const std::string& profile, bool gradual) override;
  // The stick of a hand that wants this velocity.
  [[nodiscard]] StickInput StickFor(const Command& command, const CockpitOutput& now);
  // The same, leaning against a wind that would carry a waiting aircraft away (HoldPlace).
  [[nodiscard]] StickInput HeldStick(const Command& command, const CockpitOutput& now, double elapsed_s);
  // The stick of the wing law, on the wing and on the way back from it.
  [[nodiscard]] StickInput WingStick(const Command& command, const CockpitOutput& now, double elapsed_s);
  [[nodiscard]] CockpitOutput ComeBack(const Command& command, const CockpitOutput& now, double elapsed_s, int ticks);
  [[nodiscard]] State Report(const CockpitOutput& now) const;

  std::shared_ptr<Cockpit> cockpit_;
  std::shared_ptr<const models::FlightModel> model_;
  engine::dynamics::AamDynamics dynamics_;
  double climb_mps_{};
  double origin_s_{};
  WindVelocity base_wind_mps_{};
  WindVelocity applied_wind_mps_{};
  WindVelocity old_wind_mps_{};
  double wind_blend_s_{};
  std::string wind_profile_{"steady"};
  engine::runtime::GustProfile gusts_{};
  double wind_start_s_{};

  bool climbs_fast_{};  // on its rotors, faster than the band of the lever gives
  WingChange change_;
  bool waits_for_library_{};  // on the way back: that law has no throttle of its own, the library ends it
  double lever_mps_{};        // the speed over the ground the law is asked for
  bool at_speed_{};           // on the wing: as fast as the hand asks for
  double climb_stick_{};
  bool holds_place_{};
  bool has_flown_on_wing_{};
  double waiting_s_{};        // since it was told to stand still in the air
  double braking_s_{};        // of it, as long as it is fast
  std::array<double, 2> lean_mps_{};  // north and east
};

}  // namespace aerodt::solutions::aam::flight_simulation
