#include "aerodt/solutions/aam/flight_simulation/gate_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

namespace {

[[nodiscard]] DeckCharging ChargingOf(const engine::runtime::FlownKp2& aircraft) {
  return aircraft.Setup().powertrain == engine::runtime::Kp2Powertrain::kKfds ? DeckCharging::kByPlant : DeckCharging::kByDeck;
}

}  // namespace

GateFlight::GateFlight(std::shared_ptr<engine::runtime::FlownKp2> aircraft, FlightSite site, FlightProfile profile,
                       VdtMission mission, VdtFlightOptions options, const GateSite& gates, GateService service)
    : FromGate(std::move(aircraft), std::move(site), std::move(profile), std::move(mission), std::move(options)) {
  BeginAtGate(gates, std::move(service));
}

DeckCharging GateFlight::Charging() const { return ChargingOf(*kp2_); }

PracticeGateFlight::PracticeGateFlight(std::shared_ptr<PracticeDeck> aircraft, FlightSite site, FlightProfile profile,
                                       FlightScenario scenario, FlightOptions options, const GateSite& gates, GateService service)
    : FromGate(aircraft, std::move(site), std::move(profile), std::move(scenario), std::move(options)), deck_(std::move(aircraft)) {
  estimates_battery_ = !deck_->Observe().battery_pct;
  BeginAtGate(gates, std::move(service));
}

DeckCharging PracticeGateFlight::Charging() const {
  if (deck_->Charged()) return ChargingOf(*deck_->Charged());
  return deck_->ChargeWay() || estimates_battery_ ? DeckCharging::kByDeck : DeckCharging::kNone;
}

void PracticeGateFlight::ChargeTo(double share) {
  if (deck_->Charged()) {
    deck_->Charged()->ChargeOnDeck(share);
  } else if (deck_->ChargeWay()) {
    deck_->ChargeWay()(share);
  } else {
    battery_pct_ = plugged_pct_ = foundation::numeric::MaxOf(battery_pct_, 100.0 * share);
  }
}

}  // namespace aerodt::solutions::aam::flight_simulation
