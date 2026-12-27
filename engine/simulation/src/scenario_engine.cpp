#include "aerodt/engine/simulation/scenario_engine.hpp"

#include <cmath>
#include <limits>
#include <stdexcept>

#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/psu_sequencing.hpp"
#include "aerodt/engine/simulation/rotation_parking.hpp"
#include "aerodt/engine/simulation/simulation_uam_energy.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/scheduled_route.hpp"

namespace aerodt::engine::simulation {

namespace {

// A new one where there is none yet.
template <typename Value>
[[nodiscard]] std::shared_ptr<Value> OrEmpty(std::shared_ptr<Value> given) {
  return given ? std::move(given) : std::make_shared<Value>();
}
template <typename Value>
void Renew(std::shared_ptr<Value>& table) {
  table = std::make_shared<Value>();
}

[[nodiscard]] const ScenarioEngine& EngineOf(const EngineLink& link) {
  if (!link.engine) throw std::logic_error("the engine this part belongs to is gone");
  return *link.engine;
}

[[nodiscard]] RouteKey KeyOf(const std::vector<std::string>& names) {
  return RouteKey::Of({names.begin(), names.end()});
}

}  // namespace

ScenarioEngine::ScenarioEngine() : ScenarioEngine(DaySetup()) {
  psu = ScenarioEngine::MakePsu();
  terminal = std::make_shared<TerminalReservations>(TerminalRules());
}

ScenarioEngine::ScenarioEngine(DaySetup setup)
    : schedule(OrEmpty(std::move(setup.schedule))),
      vertiports(OrEmpty(std::move(setup.vertiports))),
      network(OrEmpty(std::move(setup.network))),
      elevation(std::move(setup.elevation)),
      obstacles(std::move(setup.obstacles)),
      psu(std::move(setup.psu)),
      pilots(std::move(setup.pilots)),
      ground_control(std::move(setup.ground_control)),
      vertiport_operators(std::move(setup.vertiport_operators)),
      policy(OrEmpty(std::move(setup.policy))),
      policy_id(std::move(setup.policy_id)),
      profile(std::move(setup.profile)),
      provisional_names(std::move(setup.provisional_names)),
      initial_soc(std::move(setup.initial_soc)),
      energy(std::move(setup.energy)),
      aircraft_types(std::move(setup.aircraft_types)),
      charging_ports(std::move(setup.charging_ports)),
      link_(std::make_shared<EngineLink>(EngineLink{this})) {
  Renew(flights);
  Renew(fleet);
  Renew(corridors);
  Renew(deck_heights);
  Renew(supplied_routes);
  Renew(carrier_bays);
  robot_ways_.clear();
  Renew(events);
  Renew(diagnostics);
  Renew(problems);
  Renew(holds);
  Renew(entry_forecasts);
  Renew(arrival_reviews);
  Renew(legacy_active_pads);
  Renew(assigned_plans);
}

ScenarioEngine::~ScenarioEngine() { link_->engine = nullptr; }

// ---- setting the day out -----------------------------------------------------------------------

void ScenarioEngine::ReadPlan() {
  if (vertiport_operators && !network->Links().empty()) {
    StandCounts stands;
    for (const auto& [port, record] : *vertiports) {
      if (record->layout.lists_gates) stands.Set(port, static_cast<std::int64_t>(record->layout.gates.size()));
    }
    RequireParking(*schedule, stands);
  }
  if (!psu) psu = MakePsu();
  time_s = opens_s = schedule->window.start_s;
  closes_s = schedule->window.end_s;
  if (obstacles) {
    const auto ground = [link = link_](double latitude_deg, double longitude_deg) -> std::optional<double> {
      constexpr double kUnknown = std::numeric_limits<double>::quiet_NaN();
      const double height = EngineOf(*link).GroundHeightAt(latitude_deg, longitude_deg, kUnknown);
      return std::isnan(height) ? std::nullopt : std::optional(height);
    };
    route_clearance.emplace(obstacles, ground, policy->pilot.turn_capture_m, WindowOf(elevation));
  }
  corridors = std::make_shared<Corridors>(CorridorBearings());

  Renew(supplied_routes);
  for (const auto& flight : schedule->flights) {
    if (!flight->route_path || (flight->route_error && !flight->route_error->empty())) continue;
    const RouteKey key = KeyOf(*flight->route_path);
    if (!supplied_routes->Contains(key)) {
      try {
        const std::string start = "fato:" + flight->origin + ":" + flight->departure_fato;
        const std::string goal = "fato:" + flight->destination + ":" + flight->arrival_fato;
        supplied_routes->Set(key, std::make_shared<const models::ResolvedAirPath>(
                                      models::ResolveRoute(*network, *flight->route_path, start, goal, provisional_names)));
      } catch (const std::invalid_argument& problem) {
        flight->route_error = flight->flight_id + ": " + problem.what();
        continue;
      }
    }
    const auto& way = supplied_routes->At(key);
    flight->provisional_waypoints = models::FlightRow::Names(way, &way->provisional_waypoints);
  }
  Renew(flights);
  for (const auto& flight : schedule->flights) flights->Set(flight->flight_id, flight);
  Renew(fleet);
  for (const auto& row : schedule->aircraft) {
    fleet->Set(row->aircraft_id, std::make_shared<Aircraft>(*row, std::make_shared<BatteryState>(energy->ForSeats(
                                     static_cast<double>(row->seats)))));
  }
}

// Every aircraft back on the stand it starts the day on.
void ScenarioEngine::Reset() {
  LookAtSeats();
  Close();
  models::StandInventory stands;
  for (const auto& port : *vertiports) stands.Set(port.first, StandsOf(port.first));
  initial_state = models::InitialStateOf(*schedule, &stands);
  std::unordered_map<std::string, const models::Placement*> placements;
  for (const models::Placement& place : initial_state.placements) placements[place.aircraft_id] = &place;
  // The clock goes back. The PSU forgets the old day before the operators publish the opening of the new one: their report is
  // dated before the old clock, and would be refused as stale.
  psu->Reset();
  if (vertiport_operators) vertiport_operators->ResetObservations(opens_s);
  if (ground_control) {
    ground_control->Reset();
    ConfigureGroundRoutes();
  }
  time_s = opens_s;
  leaves_together.clear();
  gate_line.clear();
  circular_waits.clear();
  circular_waits_looked_s = 0.0;
  taxi_ways_meet.clear();
  Renew(events);
  Renew(diagnostics);
  Renew(problems);
  direct_flights = 0;
  Renew(holds);
  Renew(carrier_bays);
  robot_ways_.clear();
  Renew(entry_forecasts);
  Renew(arrival_reviews);
  pilot_energy_reports.clear();
  Renew(legacy_active_pads);
  terminal = MakeTerminal(TerminalRulesOf(policy->psu));
  assignment_options.clear();
  assignment_stamps.clear();
  Renew(assigned_plans);
  terminal_visits = TerminalVisitsOf(*fleet, *flights, [this](const std::string& port) { return StandsOf(port).size(); });
  decision_states.clear();
  ground_proposal_states.clear();
  event_sequence = diagnostic_sequence = 0;
  started = false;
  for (const auto& row : schedule->aircraft) {
    const AircraftPtr& aircraft = fleet->At(row->aircraft_id);
    const auto told = initial_soc.find(aircraft->aircraft_id);
    auto battery = std::make_shared<BatteryState>(energy->ForSeats(static_cast<double>(aircraft->seats)),
                                                  told != initial_soc.end() ? told->second : 100.0);
    if (told != initial_soc.end() && battery->soc_pct < battery->profile->charge_target_pct) {
      battery->parked_at_s = opens_s;
      battery->charge_state = ChargeState::kConnecting;
    }
    aircraft->Reset(std::move(battery), opens_s);
    const models::Placement& place = *placements.at(aircraft->aircraft_id);
    aircraft->vertiport = place.vertiport_id;
    aircraft->stand = place.stand_id;
    const StandPlace spot = StandPlaceOf(aircraft->vertiport, aircraft->stand);
    aircraft->Place(spot.position, spot.heading_deg);
    psu->TakeStand(aircraft->vertiport, aircraft->stand, aircraft->aircraft_id);
  }
}

void ScenarioEngine::Close() {
  if (pilots) WithoutPythonLock([this] { pilots->Close(); });
}

// ---- the ports ---------------------------------------------------------------------------------

LayoutPtr ScenarioEngine::Layout(const std::string& vertiport) const {
  static const LayoutPtr kNobodyPlacedIt = std::make_shared<const models::VertiportLayout>();
  const auto* const record = vertiports->Find(vertiport);
  return record ? LayoutPtr(*record, &(*record)->layout) : kNobodyPlacedIt;
}

std::vector<std::string> ScenarioEngine::StandsOf(const std::string& vertiport) const {
  return Layout(vertiport)->gates;
}

// A movement closes only the pad it uses, however near the next one is. Ways that cross are found by the checks of the ground
// and of the terminal routes, not by a radius around a pad.
bool ScenarioEngine::SameFato(const std::string& /*vertiport*/, const std::string& first, const std::string& second) const {
  return first == second;
}

// ---- parts that C++ makes itself ---------------------------------------------------------------

std::shared_ptr<PsuSeat> ScenarioEngine::MakePsu() {
  return std::make_shared<PsuSequencer>(StandsQuestion(), std::make_shared<Tuning>(TuningOf(policy->psu)));
}

std::function<std::vector<std::string>(const std::string&)> ScenarioEngine::StandsQuestion() const {
  return [link = link_](const std::string& port) { return EngineOf(*link).StandsOf(port); };
}

std::shared_ptr<TerminalReservations> ScenarioEngine::MakeTerminal(const TerminalRules& rules) {
  return std::make_shared<TerminalReservations>(rules);
}

// ---- functions of their own --------------------------------------------------------------------

TerminalRules TerminalRulesOf(const PsuPolicy& rules) {
  return {rules.terminal_horizontal_m,
          rules.terminal_vertical_m,
          rules.terminal_separation,
          rules.assume_mixed_separated,
          rules.assume_distinct_fatos_separated,
          false};
}

Geodetic Offset(const Geodetic& from, double bearing_deg, double distance_m) {
  using foundation::numeric::Degrees;
  using foundation::numeric::Radians;
  const double angular = distance_m / foundation::geodesy::kSphereRadiusM;
  const double bearing = Radians(bearing_deg);
  const double lat1 = Radians(from.latitude_deg), lon1 = Radians(from.longitude_deg);
  const double lat2 = std::asin(std::sin(lat1) * std::cos(angular) + std::cos(lat1) * std::sin(angular) * std::cos(bearing));
  const double lon2 = lon1 + std::atan2(std::sin(bearing) * std::sin(angular) * std::cos(lat1),
                                        std::cos(angular) - std::sin(lat1) * std::sin(lat2));
  return {Degrees(lat2), foundation::numeric::FloorModulo(Degrees(lon2) + 540.0, 360.0) - 180.0, from.altitude_m};
}

double AngleBetween(double first_deg, double second_deg) {
  return std::abs(foundation::numeric::FloorModulo(first_deg - second_deg + 180.0, 360.0) - 180.0);
}

}  // namespace aerodt::engine::simulation
