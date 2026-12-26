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
  BeginAtGate(gates, std::move(service));
}

DeckCharging PracticeGateFlight::Charging() const {
  return deck_->Charged() ? ChargingOf(*deck_->Charged()) : DeckCharging::kNone;
}

}  // namespace aerodt::solutions::aam::flight_simulation
