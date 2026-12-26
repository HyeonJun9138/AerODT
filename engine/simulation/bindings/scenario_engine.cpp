// The day engine for Python. The class of engine/simulation/scenario_engine.py derives from the one bound here. What the methods take and answer is in the headers of their groups, what crosses the border
// in engine_border.hpp.

#include "engine_border.hpp"

#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/map_view.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/layout_records.hpp"
#include "scenario_energy.hpp"
#include "scenario_engine_bays.hpp"
#include "scenario_engine_carriers.hpp"
#include "scenario_engine_day.hpp"
#include "scenario_engine_dispatch.hpp"
#include "scenario_engine_entry.hpp"
#include "scenario_engine_flight.hpp"
#include "scenario_engine_forecast.hpp"
#include "scenario_engine_gates.hpp"
#include "scenario_engine_ground.hpp"
#include "scenario_engine_hold.hpp"
#include "scenario_engine_log.hpp"
#include "scenario_engine_pads.hpp"
#include "scenario_engine_queue.hpp"
#include "scenario_engine_report.hpp"
#include "scenario_engine_routes.hpp"
#include "scenario_engine_tick.hpp"
#include "scenario_engine_time.hpp"

namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::records::OrderedMap;
using python::Access;
using python::DefineAttribute;
using python::DefineList;
using python::DefineMap;
using python::PythonRecord;
using python::SeatSlot;
using python::detail::MemberFrom;
using simulation::ReplaceableEngine;
using simulation::ScenarioEngine;

using EngineClass = py::class_<ReplaceableEngine, ScenarioEngine>;

namespace {

// ---- what the day is given, as the calculations need it ----------------------------------------

[[nodiscard]] std::shared_ptr<const models::DaySchedule> ReadSchedule(const py::object& given) {
  if (given.is_none()) return std::make_shared<const models::DaySchedule>();
  return std::make_shared<const models::DaySchedule>(models::DaySchedule::FromRecord(python::ToJson(given)));
}

// The dict of the caller by flight. Of two flights with one id the last counts, in the place of the first.
[[nodiscard]] std::shared_ptr<simulation::Table<models::FlightRow>> ReadFlights(const py::object& given) {
  auto rows = std::make_shared<simulation::Table<models::FlightRow>>();
  if (!given.is_none()) python::detail::FillFrom(*rows, given);
  return rows;
}

// A port tells what it has: those of some tests are nothing but a layout.
[[nodiscard]] std::shared_ptr<simulation::Vertiports> ReadVertiports(const py::object& given) {
  namespace records = models::layout_records;
  auto ports = std::make_shared<simulation::Vertiports>();
  if (given.is_none()) return ports;
  for (const auto& [id, told] : py::dict(given)) {
    const PythonRecord record(told);
    const std::string name(python::Text(id));
    auto port = std::make_shared<models::VertiportRecord>();
    port->id = name;
    port->name = records::NameOf(record);
    port->takeoff_height_m = records::RealIf(record, "takeoff_height_m");
    port->landing_height_m = records::RealIf(record, "landing_height_m");
    records::ReadPlace(*port, record);
    if (const auto layout = records::Filled(record, "layout")) port->layout = records::WholeLayoutOf(*layout);
    ports->Set(name, std::move(port));
  }
  return ports;
}

[[nodiscard]] std::shared_ptr<const models::RouteNetwork> ReadNetwork(const py::object& given) {
  return given.is_none() ? std::make_shared<const models::RouteNetwork>() : python::NetworkOf(given);
}

[[nodiscard]] std::shared_ptr<simulation::PsuSeat> ReadPsu(const py::object& given) {
  if (given.is_none()) throw py::type_error("'psu' cannot be None");
  return MemberFrom<std::shared_ptr<simulation::PsuSeat>>("psu", given);
}

[[nodiscard]] std::shared_ptr<simulation::TerminalReservations> ReadTerminal(const py::object& given) {
  if (given.is_none()) throw py::type_error("'_terminal' cannot be None");
  return MemberFrom<std::shared_ptr<simulation::TerminalReservations>>("_terminal", given);
}

// Puts `given` into its slot and what was read from it into the member beside it.
template <typename Part>
void Put(ReplaceableEngine& engine, SeatSlot<Part> ReplaceableEngine::* slot, std::shared_ptr<Part> ScenarioEngine::* member,
         const py::object& given, std::shared_ptr<Part> read) {
  engine.*member = read;
  (engine.*slot).Set(given, std::move(read));
}

// The ports, and beside them their taxiways as the ground controller takes them.
void PutVertiports(ReplaceableEngine& engine, const py::object& given) {
  Put(engine, &ReplaceableEngine::vertiports_slot, &ScenarioEngine::vertiports, given, ReadVertiports(given));
  engine.taxi_graphs.clear();
  if (given.is_none()) return;
  for (const auto& [id, told] : py::dict(given)) {
    const py::object layout = python::FieldIf(told, python::Key("layout"));
    if (!layout || !python::Truthy(layout)) continue;
    engine.taxi_graphs[std::string(python::Text(id))] = std::make_shared<const contracts::TaxiGraph>(python::ToTaxiGraph(layout));
  }
}

template <typename Part, typename Read>
void DefineSlot(EngineClass& type, const char* name, SeatSlot<Part> ReplaceableEngine::* slot,
                std::shared_ptr<Part> ScenarioEngine::* member, Read read) {
  type.def_property(
      name,
      [slot](const ReplaceableEngine& self) {
        self.CheckThread();
        return (self.*slot).Given();
      },
      [slot, member, read](ReplaceableEngine& self, const py::object& given) {
        self.CheckThread();
        Put(self, slot, member, given, read(given));
      });
}

// `set` is a member of the engine or a function that takes it.
template <typename Seat, typename Set>
void DefineSeat(EngineClass& type, const char* name, SeatSlot<Seat> ReplaceableEngine::* slot, Set set) {
  type.def_property(
      name,
      [slot](const ReplaceableEngine& self) {
        self.CheckThread();
        return (self.*slot).Given();
      },
      [set](ReplaceableEngine& self, const py::object& given) {
        self.CheckThread();
        std::invoke(set, self, given);
      });
}

// The airframes and their flight packages are still told by Python; an engine asks once for each kind of aircraft.
[[nodiscard]] std::shared_ptr<const simulation::AircraftType> ReadType(const std::string& asset_id) {
  const py::object plans = py::module_::import("models.flight_plan");
  const py::object visual = plans.attr("visual_model")(asset_id);
  const py::object model = plans.attr("vehicle_flight_models").attr("for_aircraft")(visual["id"]);
  const py::object flown = py::module_::import("engine.dynamics").attr("resolve_flight")("aam", asset_id);
  const py::object door = plans.attr("passenger_boarding").attr("door_spec")(visual["id"]);
  auto type = std::make_shared<simulation::AircraftType>();
  type->package = python::ToRouteKey(flown.attr("package").attr("cache_key"));
  type->choice.asset_id = visual["id"].cast<std::string>();
  type->choice.name = visual["name"].cast<std::string>();
  type->choice.flight_model_label = model.attr("label").cast<std::string>();
  type->choice.flight_model = python::ToJson(model.attr("reference")());
  type->door = models::boarding_records::DoorOf(PythonRecord(door));
  return type;
}
[[nodiscard]] std::shared_ptr<const simulation::AircraftType> LookUpType(const std::string& asset_id) {
  const py::gil_scoped_acquire lock;
  try {
    return ReadType(asset_id);
  } catch (py::error_already_set& error) {
    python::ThrowPythonError(std::move(error));  // an airframe without a flight model fails its flight and not the day
  }
}

[[nodiscard]] simulation::ChargingPort LookUpChargingPort(const std::string& asset_id) {
  const py::gil_scoped_acquire lock;
  const PythonRecord cabin(py::module_::import("models.passenger_boarding").attr("cabin_profile")(asset_id));
  simulation::ChargingPort port;
  if (const auto stored = cabin.Find("charging_port")) {
    port.forward_m = models::layout_records::RealIf(*stored, "forward_m").value_or(0.0);
    port.right_m = models::layout_records::RealIf(*stored, "right_m");
    port.height_m = models::layout_records::RealIf(*stored, "height_m");
    port.worker_forward_m = models::layout_records::RealIf(*stored, "worker_forward_m").value_or(0.0);
  }
  return port;
}

// Looked up once for each kind of aircraft, as the types: the panels of a day ask without the lock of Python.
[[nodiscard]] simulation::ChargingPorts RememberedChargingPorts() {
  return [known = std::make_shared<std::unordered_map<std::string, simulation::ChargingPort>>()](const std::string& asset_id) {
    if (const auto found = known->find(asset_id); found != known->end()) return found->second;
    return known->emplace(asset_id, LookUpChargingPort(asset_id)).first->second;
  };
}

// ---- setting a day out -------------------------------------------------------------------------

// Stores and calls no method: those of the Python class are not in place yet. `policy` and `profile` have been checked.
[[nodiscard]] std::unique_ptr<ReplaceableEngine> MakeEngine(
    const py::object& schedule, const py::dict& vertiports, const py::object& network, const py::object& elevation,
    const py::object& sequencer, const py::object& pilots, std::shared_ptr<simulation::DecisionPolicy> policy,
    std::string policy_id, const std::vector<std::string>& provisional_names, const py::dict& profile,
    const py::object& ground_control, const py::object& vertiport_operators,
    std::unordered_map<std::string, double> initial_soc, const py::object& obstacles) {
  simulation::DaySetup setup;
  setup.policy = std::move(policy);
  setup.policy_id = std::move(policy_id);
  setup.profile = models::OperatingProfile::FromRecord(python::ToJson(profile));
  setup.provisional_names = provisional_names;
  setup.initial_soc = std::move(initial_soc);
  const py::object packs = py::module_::import("models.uam_energy").attr("energy_table")();
  setup.energy = packs.cast<std::shared_ptr<models::EnergyTable>>();
  setup.aircraft_types = &LookUpType;
  setup.charging_ports = RememberedChargingPorts();

  auto engine = std::make_unique<ReplaceableEngine>(std::move(setup));
  Put(*engine, &ReplaceableEngine::schedule_slot, &ScenarioEngine::schedule, schedule, ReadSchedule(schedule));
  PutVertiports(*engine, vertiports);
  Put(*engine, &ReplaceableEngine::network_slot, &ScenarioEngine::network, network, ReadNetwork(network));
  Put(*engine, &ReplaceableEngine::elevation_slot, &ScenarioEngine::elevation, elevation, python::ElevationFrom(elevation));
  Put(*engine, &ReplaceableEngine::obstacles_slot, &ScenarioEngine::obstacles, obstacles, python::ObstaclesFrom(obstacles));
  if (!sequencer.is_none()) {
    Put(*engine, &ReplaceableEngine::psu_seat, &ScenarioEngine::psu, sequencer, ReadPsu(sequencer));
  }
  engine->SetPilots(pilots);
  engine->SetGroundControl(ground_control);
  engine->SetVertiportOperators(vertiport_operators);
  return engine;
}

[[nodiscard]] std::unique_ptr<ReplaceableEngine> MakeBareEngine() {
  auto engine = std::make_unique<ReplaceableEngine>();
  engine->energy = py::module_::import("models.uam_energy").attr("energy_table")().cast<std::shared_ptr<models::EnergyTable>>();
  engine->aircraft_types = &LookUpType;
  engine->charging_ports = RememberedChargingPorts();
  engine->flights_slot.Set(py::dict(), engine->flights);
  engine->vertiports_slot.Set(py::dict(), engine->vertiports);
  engine->psu = engine->MakePsu();
  engine->terminal = engine->MakeTerminal(simulation::TerminalRulesOf(engine->policy->psu));
  return engine;
}

// What is wrong with a route, and the names it uses only for now, are told in the caller's own day too.
void TellFindings(const ReplaceableEngine& engine) {
  static const python::Key kFlights("flights"), kPath("route_path"), kError("route_error"), kProblems("problems"),
      kCount("problem_count"), kProvisional("provisional_waypoints");
  const py::object day = engine.schedule_slot.Given();
  const auto& rows = engine.schedule->flights;
  std::size_t at = 0;
  for (const py::handle told : python::Field(day, kFlights)) {
    const models::FlightRow& row = *rows.at(at++);
    const py::dict flight = py::reinterpret_borrow<py::dict>(told);
    const py::object path = python::FieldIf(flight, kPath), known = python::FieldIf(flight, kError);
    if (!path || path.is_none() || (known && python::Truthy(known))) continue;
    if (row.route_error && !row.route_error->empty()) {
      flight["route_error"] = *row.route_error;
      python::Field(day, kProblems).attr("append")(*row.route_error);
      day["problem_count"] = python::Field(day, kCount) + py::int_(1);
    } else if (row.provisional_waypoints) {
      flight["provisional_waypoints"] = *row.provisional_waypoints;
    }
  }
}

void SetOut(ReplaceableEngine& engine, const py::object& on_prepare) {
  engine.CheckThread();
  engine.ReadPlan();
  if (engine.vertiport_operators) {
    engine.psu_seat.Given().attr("attach_vertiports")(engine.operators_seat.Given(), py::arg("now_s") = engine.opens_s);
  }
  TellFindings(engine);
  py::dict flights;
  for (const py::handle flight : engine.schedule_slot.Given()["flights"]) flights[flight["flight_id"]] = flight;
  engine.flights_slot.Set(flights, engine.flights);
  engine.Reset();
  engine.WarmEntryEstimates(on_prepare.is_none() ? simulation::Progress() : on_prepare.cast<simulation::Progress>());
}

// ---- the state ---------------------------------------------------------------------------------

void DefineTables(const py::module_& module, EngineClass& type) {
  python::BindTable<simulation::Aircraft>(module, "AircraftTable");
  python::BindTable<simulation::Hold>(module, "PortHolds");
  python::BindTable<simulation::PortHolds>(module, "HoldsOfPorts");
  python::BindTable<simulation::EntryBooking>(module, "EntryForecasts");
  python::BindTable<simulation::ArrivalReview>(module, "ArrivalReviews");
  DefineAttribute(type, "aircraft", &ScenarioEngine::fleet, Access::kNeverNone);
  DefineAttribute(type, "_holds", &ScenarioEngine::holds, Access::kNeverNone);
  DefineAttribute(type, "_entry_forecasts", &ScenarioEngine::entry_forecasts, Access::kNeverNone);
  DefineAttribute(type, "_arrival_reviews", &ScenarioEngine::arrival_reviews, Access::kNeverNone);

  python::BindMap<simulation::Corridors>(module, "Corridors");
  python::BindMap<OrderedMap<std::string, double>>(module, "DeckHeights");
  python::BindMap<OrderedMap<simulation::PadKey, std::string>>(module, "PadOwners");
  python::BindMap<OrderedMap<std::string, simulation::PlannedFlight>>(module, "AssignedPlans");
  python::BindMap<OrderedMap<simulation::RouteKey, std::shared_ptr<const models::ResolvedAirPath>>>(module, "SuppliedRoutes");
  DefineMap(type, "_corridors", &ScenarioEngine::corridors);
  DefineMap(type, "_deck_heights", &ScenarioEngine::deck_heights);
  DefineMap(type, "_legacy_active_pads", &ScenarioEngine::legacy_active_pads);
  DefineMap(type, "_assigned_plans", &ScenarioEngine::assigned_plans);
  DefineMap(type, "_supplied_routes", &ScenarioEngine::supplied_routes);

  python::BindList<std::string>(module, "TextList");
  DefineList(type, "events", &ScenarioEngine::events);
  DefineList(type, "diagnostics", &ScenarioEngine::diagnostics);
  DefineList(type, "problems", &ScenarioEngine::problems);
}

void DefineState(EngineClass& type) {
  DefineSlot(type, "schedule", &ReplaceableEngine::schedule_slot, &ScenarioEngine::schedule, &ReadSchedule);
  DefineSlot(type, "flights", &ReplaceableEngine::flights_slot, &ScenarioEngine::flights, &ReadFlights);
  DefineSeat(type, "_vertiports", &ReplaceableEngine::vertiports_slot, &PutVertiports);
  DefineSlot(type, "_network", &ReplaceableEngine::network_slot, &ScenarioEngine::network, &ReadNetwork);
  DefineSlot(type, "_elevation", &ReplaceableEngine::elevation_slot, &ScenarioEngine::elevation, &python::ElevationFrom);
  DefineSlot(type, "obstacles", &ReplaceableEngine::obstacles_slot, &ScenarioEngine::obstacles, &python::ObstaclesFrom);
  DefineSlot(type, "psu", &ReplaceableEngine::psu_seat, &ScenarioEngine::psu, &ReadPsu);
  DefineSlot(type, "_terminal", &ReplaceableEngine::terminal_slot, &ScenarioEngine::terminal, &ReadTerminal);
  DefineSeat(type, "pilots", &ReplaceableEngine::pilot_seat, &ReplaceableEngine::SetPilots);
  DefineSeat(type, "ground_control", &ReplaceableEngine::ground_seat, &ReplaceableEngine::SetGroundControl);
  DefineSeat(type, "vertiport_operators", &ReplaceableEngine::operators_seat, &ReplaceableEngine::SetVertiportOperators);

  DefineAttribute(type, "policy", &ScenarioEngine::policy, Access::kNeverNone);
  DefineAttribute(type, "_policy_id", &ScenarioEngine::policy_id);
  type.def_property_readonly("_provisional_names", [](const ReplaceableEngine& self) { return self.provisional_names; });
  DefineAttribute(type, "time_s", &ScenarioEngine::time_s);
  DefineAttribute(type, "opens_s", &ScenarioEngine::opens_s);
  DefineAttribute(type, "closes_s", &ScenarioEngine::closes_s);
  DefineAttribute(type, "started", &ScenarioEngine::started);
  DefineAttribute(type, "direct_flights", &ScenarioEngine::direct_flights);
  DefineAttribute(type, "_event_sequence", &ScenarioEngine::event_sequence);
  DefineAttribute(type, "_diagnostic_sequence", &ScenarioEngine::diagnostic_sequence);
  DefineAttribute(type, "_dispatch_ground", &ScenarioEngine::dispatch_ground);
  type.def_property_readonly("initial_state", [](const ReplaceableEngine& self) {
    self.CheckThread();
    return python::FromJson(self.initial_state.ToRecord());
  });
}

}  // namespace

AERODT_PYTHON_BINDING(scenario_engine, "scenario_state", "psu_sequencing", "terminal_reservations", "holding_queue",
                      "decision_policy", "mission_phases", "flight_schedule", "ground_operations", "ground_routes",
                      "skid_transport", "terrain_source", "obstacle_source", "models_uam_energy") {
  module.attr("STEP_SECONDS") = simulation::kStepSeconds;
  module.attr("HOLD_RADIUS_M") = simulation::kHoldRadiusM;
  module.attr("HOLD_MIN_RADIUS_M") = simulation::kHoldMinRadiusM;
  module.attr("HOLD_TIERS") = simulation::kHoldTiers;
  module.attr("HOLD_SLOTS") = simulation::kHoldSlots;
  // Without a name for Python code: a binding of another folder asks for an engine by this type.
  py::class_<ScenarioEngine>(module, "DayEngineCore");
  EngineClass engine(module, "ScenarioEngine", python::CollectsCycles<ReplaceableEngine>());
  engine.def(py::init(&MakeBareEngine))
      .def(py::init(&MakeEngine), py::arg("schedule"), py::kw_only(), py::arg("vertiports"), py::arg("network"),
           py::arg("elevation"), py::arg("sequencer"), py::arg("pilots"), py::arg("policy"), py::arg("policy_id"),
           py::arg("provisional_names"), py::arg("profile"), py::arg("ground_control"), py::arg("vertiport_operators"),
           py::arg("initial_soc"), py::arg("obstacles"))
      .def("_set_out", &SetOut, py::arg("on_prepare"));
  DefineTables(module, engine);
  DefineState(engine);
  simulation::DefineDayMethods(engine);
  simulation::DefineRoutesMethods(engine);
  simulation::DefineLogMethods(engine);
  simulation::DefinePadsMethods(engine);
  simulation::DefineDispatchMethods(engine);
  simulation::DefineForecastMethods(engine);
  simulation::DefineEntryMethods(engine);
  simulation::DefineGroundMethods(engine);
  simulation::DefineCarriersMethods(engine);
  simulation::DefineFlightMethods(engine);
  simulation::DefineHoldMethods(engine);
  simulation::DefineHoldFunctions(module);
  simulation::DefineBaysMethods(engine);
  simulation::DefineQueueMethods(engine);
  simulation::DefineTimeMethods(engine);
  simulation::DefineGatesMethods(engine);
  simulation::DefineReportMethods(engine);
  simulation::DefineTickMethods(engine);
  simulation::DefineBaysFunctions(module);
  python::AddReplaceableMethods(engine, &ReplaceableEngine::methods);
  simulation::DefineScenarioEnergy(module);
}
