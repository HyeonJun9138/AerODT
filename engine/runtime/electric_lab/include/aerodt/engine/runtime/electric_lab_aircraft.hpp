#pragma once

// A drawn electric aircraft as the aircraft of a flight that somebody flies by hand: the flight of electric_lab_motion.hpp
// behind the seat every flight knows (engine/contracts/velocity_runtime.hpp).
//
//   const auto aircraft = std::make_shared<ElectricLabAircraft>(ElectricFlight(design, {.heading_deg = 35.}));
//   DroneFlight flight(aircraft, site, profile, scenario);
//   aircraft->Flight().Aborted()

#include <optional>
#include <utility>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/runtime/electric_lab_motion.hpp"

namespace aerodt::engine::runtime {

class ElectricLabAircraft final : public contracts::VelocityRuntime {
 public:
  explicit ElectricLabAircraft(ElectricFlight flight) : flight_(std::move(flight)) {}

  // What the seat does not say: the drives, the reason a flight ended.
  [[nodiscard]] const ElectricFlight& Flight() const { return flight_; }

  [[nodiscard]] contracts::VelocityState Observe() override;
  contracts::VelocityState Step(const contracts::VelocityCommand& command, double elapsed_s) override;
  void SetCruise(bool enabled) override { flight_.SetCruise(enabled); }

  // A steady one, which a pilot does not change.
  [[nodiscard]] std::optional<contracts::AircraftWind> Wind() const override;
  void SetWind(const contracts::WindVelocity& ned_mps) override;
  void Close() override { flight_.Close(); }

 private:
  ElectricFlight flight_;
};

}  // namespace aerodt::engine::runtime
