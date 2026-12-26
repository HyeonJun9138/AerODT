#pragma once

// A practice aircraft on the deck of a vertiport: what it reports and is asked for is in the axes of the site, on the deck and
// after it. There is no second state of the flight.

#include <memory>
#include <optional>
#include <string>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/engine/runtime/vdt_deck.hpp"

namespace aerodt::solutions::aam::flight_simulation {

class PracticeDeck final : public engine::contracts::VelocityRuntime {
 public:
  using State = engine::contracts::VelocityState;
  using WindVelocity = engine::contracts::WindVelocity;

  // `charged` is the plant of an aircraft whose battery a deck can charge.
  explicit PracticeDeck(std::shared_ptr<engine::contracts::VelocityRuntime> aircraft,
                        std::shared_ptr<engine::runtime::FlownKp2> charged = nullptr);

  // The deck is steered by the ground procedure, which keeps the same object. Without one everything passes unchanged.
  void SetDeck(std::shared_ptr<engine::runtime::DeckFrame> deck) { deck_ = std::move(deck); }
  void DepartDeck();  // liftoff
  // Nothing for an aircraft that no deck charges.
  [[nodiscard]] const std::shared_ptr<engine::runtime::FlownKp2>& Charged() const { return charged_; }

  [[nodiscard]] State Observe() override { return Located(aircraft_->Observe()); }
  // The command is in the axes of the aircraft already.
  State Step(const engine::contracts::VelocityCommand& command, double elapsed_s) override {
    return Located(aircraft_->Step(command, elapsed_s));
  }
  void SetCruise(bool enabled) override { aircraft_->SetCruise(enabled); }
  void HoldPlace() override { aircraft_->HoldPlace(); }
  [[nodiscard]] std::optional<engine::contracts::AircraftWind> Wind() const override;
  [[nodiscard]] bool HasLiveWind() const override { return aircraft_->HasLiveWind(); }
  void SetWind(const WindVelocity& ned_mps) override { ChangeWind(ned_mps, "steady"); }
  void ChangeWind(const WindVelocity& ned_mps, const std::string& profile) override;
  void Close() override { aircraft_->Close(); }

 private:
  [[nodiscard]] State Located(State state) const;

  std::shared_ptr<engine::contracts::VelocityRuntime> aircraft_;
  std::shared_ptr<engine::runtime::FlownKp2> charged_;
  std::shared_ptr<engine::runtime::DeckFrame> deck_;
  std::optional<WindVelocity> site_wind_mps_;  // of an aircraft whose wind can change: turned again at the liftoff
};

}  // namespace aerodt::solutions::aam::flight_simulation
