#pragma once

// Flights by hand that begin and end at a gate of a drawn deck (ground_procedure.hpp).
//
//   GateFlight          of a KP-2 with every instrument of its plant
//   PracticeGateFlight  of an aircraft of the practice field
//
//   GateFlight flight(kp2, site, profile, mission, options, GateSite::FromRecord(site_record), service);
//   flight.Action("ground", "board");

#include <functional>
#include <memory>
#include <optional>
#include <string_view>
#include <utility>

#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"
#include "aerodt/solutions/aam/flight_simulation/ground_procedure.hpp"
#include "aerodt/solutions/aam/flight_simulation/practice_deck.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// The ground procedure around the steps, the buttons and the record of a flight of any kind.
template <typename Flight>
class FromGate : public Flight, protected GroundHandled {
 public:
  using State = typename Flight::State;

  void Action(std::string_view action, const foundation::records::Json& value) final {
    if (action == "takeoff") {
      ground_->TakeOff([&] { Flight::Action(action, value); });
    } else if (action == "ground") {
      ground_->Act(value.IsText() ? std::string_view(value.AsText()) : std::string_view());
    } else {
      Flight::Action(action, value);
    }
  }

  State Step(double elapsed_s) final {
    const State state = Flight::Step(elapsed_s);
    went_on_ = ground_->After(state, elapsed_s);
    return went_on_ ? this->Observe() : state;
  }

  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const final {
    Flight::WriteSnapshot(state, record);
    record.Set("ground_service", ground_->Shown(state));
  }
  void WriteStep(const State& state, foundation::records::RecordWriter& record) const final {
    if (went_on_) {
      WriteSnapshot(state, record);
    } else {
      Flight::WriteStep(state, record);
    }
    if (ground_->WalkToSend()) record.Open("ground_service")->Set("walk", *ground_->WalkToSend());
  }

  [[nodiscard]] const GroundProcedure& Ground() const { return *ground_; }

 protected:
  using Command = typename Flight::Command;
  using Flight::Flight;

  // The last thing a constructor does.
  void BeginAtGate(const GateSite& site, GateService service) {
    ground_ = std::make_unique<GroundProcedure>(static_cast<GroundHandled&>(*this), site, std::move(service));
    if (const State state = this->Observe(); state.battery_pct) this->battery_pct_ = *state.battery_pct;
  }

  [[nodiscard]] State Advance(const Command& command, double elapsed_s) final {
    return Flight::Advance(ground_->Before(command, elapsed_s), elapsed_s);
  }

  [[nodiscard]] State Look() final { return this->Observe(); }
  [[nodiscard]] const PilotInput& Sticks() const final { return this->controls_; }
  void ReleaseSticks() final { this->ClearInput(); }
  [[nodiscard]] bool WaitsOnGround() const final { return !this->paused_ && this->phase_ == FlightPhase::kReady; }
  [[nodiscard]] double ChargePct() const override { return this->battery_pct_; }
  void Note(std::string_view event, const std::function<void(foundation::records::RecordWriter&)>& fill) final {
    this->Event(event, fill);
  }

 private:
  std::unique_ptr<GroundProcedure> ground_;
  bool went_on_{};  // in the last step
};

class GateFlight final : public FromGate<VdtFlight> {
 public:
  GateFlight(std::shared_ptr<engine::runtime::FlownKp2> aircraft, FlightSite site, FlightProfile profile, VdtMission mission,
             VdtFlightOptions options, const GateSite& gates, GateService service);

 private:
  [[nodiscard]] double GroundTimeS() override { return kp2_->TimeS(); }
  [[nodiscard]] DeckCharging Charging() const override;
  void ChargeTo(double share) override { kp2_->ChargeOnDeck(share); }
  void StandOn(std::shared_ptr<engine::runtime::DeckFrame> deck) override { kp2_->SetDeck(std::move(deck)); }
  void LeaveDeck() override { kp2_->DepartDeck(); }
};

class PracticeGateFlight final : public FromGate<DroneFlight> {
 public:
  PracticeGateFlight(std::shared_ptr<PracticeDeck> aircraft, FlightSite site, FlightProfile profile, FlightScenario scenario,
                     FlightOptions options, const GateSite& gates, GateService service);

 private:
  [[nodiscard]] double GroundTimeS() override { return deck_->Observe().time_s; }
  [[nodiscard]] DeckCharging Charging() const override;
  // On the cable the station carries what the aircraft uses: the estimate of a step takes nothing off the charge.
  [[nodiscard]] double ChargePct() const override { return foundation::numeric::MaxOf(battery_pct_, plugged_pct_); }
  void ChargeTo(double share) override;
  void StandOn(std::shared_ptr<engine::runtime::DeckFrame> deck) override { deck_->SetDeck(std::move(deck)); }
  void LeaveDeck() override {
    plugged_pct_ = 0.0;
    deck_->DepartDeck();
  }

  std::shared_ptr<PracticeDeck> deck_;
  bool estimates_battery_{};  // the aircraft says nothing about its own, the flight counts it (DroneFlight::EstimateBattery)
  double plugged_pct_{};      // what the station has filled it to since the aircraft came to the deck
};

}  // namespace aerodt::solutions::aam::flight_simulation
