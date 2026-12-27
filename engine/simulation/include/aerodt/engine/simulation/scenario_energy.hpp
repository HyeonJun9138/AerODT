#pragma once

// What the batteries of a day do: they give while an aircraft flies and take while it stands at a charger. Nothing here grants a
// permit or changes a flight, and an empty battery does not end one: it is written down.

#include <memory>
#include <optional>
#include <span>
#include <string>
#include <utility>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"

namespace aerodt::engine::simulation::scenario_energy {

// A line of the log with the account of the battery; nothing for an aircraft that has not flown yet.
void Record(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, const std::string& kind);

// The flight has left its stand (it is not the aircraft's `flight` yet) or has arrived on one.
void Depart(ScenarioEngine& engine, const AircraftPtr& aircraft, const models::FlightRow& flight, double now_s);
void Arrive(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s);

// Somebody flew it by hand to its stand and gives it back there: from now on it is charged like the others.
void TakeBack(Aircraft& aircraft, double now_s);

// One step of the battery of one aircraft.
void Advance(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s, double seconds);

// The charger at this stand, if the port reports that this aircraft may use it. Null: none.
[[nodiscard]] std::shared_ptr<const models::LayoutCharger> UsableCharger(const ScenarioEngine& engine,
                                                                         const std::string& vertiport, const std::string& stand,
                                                                         const Aircraft& aircraft,
                                                                         std::optional<double> now_s = std::nullopt);

// Where the cable begins and where it ends. Null without a charger or a stand; without `charger` it is looked for.
[[nodiscard]] std::shared_ptr<const ChargingConnection> Connect(ScenarioEngine& engine, const Aircraft& aircraft,
                                                                std::shared_ptr<const models::LayoutCharger> charger = {});

// When an arrival would touch down if it was cleared now, what is left in its battery then, and what every further second in a
// bay costs. `remaining_s` is the flying time as it was observed, with the way to and from a bay and without the wait there: only
// the PSU knows the slot it is about to propose. A battery that would be more than empty has less than 0 %, so that two such
// arrivals can still be told apart. `eta_s` and `remaining_s` of the answer are left to the caller. With `route` it is asked
// about that way instead of the one the aircraft flies.
[[nodiscard]] contracts::ArrivalObservation Observe(ScenarioEngine& engine, const AircraftPtr& aircraft, double remaining_s,
                                                    RoutePtr route = nullptr);

// Seconds from the touchdown until the aircraft is this far from the pad, on its way to the stand; with `early_release` off,
// until it is there.
[[nodiscard]] double PadVacateSeconds(std::span<const Geodetic> points, double speed_mps, double radius_m, bool early_release);

// The seconds of the last descent, and those to the touchdown, as the pilot flies them: it stops over the pad, turns to the
// taxiway and comes down. `route` is the way it takes there, `ground` the taxi after it, null for none.
[[nodiscard]] std::pair<double, double> TerminalSeconds(const Aircraft& aircraft, const Route& route, const PilotPolicy& pilot,
                                                        const Phase& landing, const Phase* ground, double height_m,
                                                        double rate_mps, double route_s);

// What the times of a route leave out at its end: the pilot slows down before the pad, turns to the taxiway over it and stands
// still for a moment before it comes down. `route` is the way it takes there.
[[nodiscard]] double OverPadSeconds(const Aircraft& aircraft, const Route& route, const PilotPolicy& pilot);

}  // namespace aerodt::engine::simulation::scenario_energy
