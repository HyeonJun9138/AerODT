#pragma once

// A drawn aircraft in the hands of a pilot, between its rotors and its wing as the air taxis of the flight room are: on the wing
// it flies the speed it is told, and it hovers from the moment it has come to rest on its rotors until it is asked for the wing
// again, however far a slow velocity or a wind turns its nacelles meanwhile.
//
//   const auto aircraft = std::make_shared<HandFlownDesign>(ElectricFlight(design, {.heading_deg = 35.}));
//   profile.hand_cruise = HandCruiseOf(design);
//   DroneFlight flight(aircraft, site, profile, scenario);

#include <array>
#include <optional>
#include <utility>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/runtime/electric_lab_aircraft.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/flight_simulation/practice_aircraft.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// The figures by which a hand flies it on its wing. Nothing for an aircraft without one.
[[nodiscard]] std::optional<models::HandCruise> HandCruiseOf(const models::electric_lab::ElectricDesign& design);

class HandFlownDesign final : public engine::contracts::VelocityRuntime {
 public:
  using State = engine::contracts::VelocityState;
  using Command = engine::contracts::VelocityCommand;

  explicit HandFlownDesign(engine::runtime::ElectricFlight flight) : aircraft_(std::move(flight)) {}

  [[nodiscard]] State Observe() override;
  State Step(const Command& command, double elapsed_s) override;
  // For the wing: from then on a command is a speed through the air along the nose, and none holds it where it is, on its
  // rotors. Back from it: it takes no velocity until it has come to rest.
  void SetCruise(bool enabled) override { change_.asked = enabled; }
  void HoldPlace() override { holds_place_ = true; }

  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override { return aircraft_.Wind(); }
  void SetWind(const engine::contracts::WindVelocity& ned_mps) override { aircraft_.SetWind(ned_mps); }
  void Close() override { aircraft_.Close(); }

 private:
  [[nodiscard]] State Seen(State measured);
  // Changes `flown` so that a strong wind does not carry it along while it is to stand still or to move gently.
  void LeanAgainstTheWind(Command& flown, double elapsed_s);
  // Changes `flown` to what its wing can do while the air carries that. Across a strong wind it `stands` in it does not turn.
  void KeepToItsWing(Command& flown, bool stands);
  // Changes `flown` so that a climb and a push to the side leave its rotors what they need to hold it upright.
  void AskForWhatIsLeft(Command& flown, double elapsed_s);
  [[nodiscard]] double AirMps(const State& now) const;

  engine::runtime::ElectricLabAircraft aircraft_;
  flight_simulation::WingChange change_;
  bool holds_place_{};
  std::array<double, 2> lean_mps_{};  // north and east
  double share_{1.};
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
