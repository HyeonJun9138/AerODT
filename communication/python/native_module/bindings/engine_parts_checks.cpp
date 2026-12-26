// A small engine with the parts the day engine has: an aircraft with a route and a permit, tables of plain values and tables
// inside tables, a part of its own whose method is replaced, an answer that is a record. The tests do to it what the program's
// tests do to the day engine.
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/loose_object.hpp"
#include "aerodt/communication/python/map_view.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/communication/python/route_casters.hpp"

namespace {

using namespace aerodt::communication::python;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::OrderedMap;

struct SmallCapacity {
  bool granted{true};
  std::string reason;
};
struct SmallRoute {
  std::string key;
};
struct SmallClearance {
  std::string flight_id;
  std::optional<double> approach_started_s;
  int sequence{};
};
struct SmallReservation {
  std::optional<std::string> state;
  std::optional<std::string> owner;
};
struct SmallAircraft {
  std::string aircraft_id;
  double altitude{};
  std::shared_ptr<SmallRoute> route;
  std::shared_ptr<SmallClearance> clearance;
};

// A part of the engine whose method the engine calls.
class SmallTerminal {
 public:
  virtual ~SmallTerminal() = default;
  virtual std::vector<std::string> Blockers(const std::string& flight) const { return {"NATIVE " + flight}; }
};
class ReplaceableSmallTerminal final : public SmallTerminal, public HoldsPython {
 public:
  std::vector<std::string> Blockers(const std::string& flight) const override {
    return methods.Call<std::vector<std::string>>(0, *this, [&] { return SmallTerminal::Blockers(flight); }, flight);
  }
  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  Replacements methods{"blockers"};
};

using StandKey = std::pair<std::string, std::string>;
struct StandHash {
  std::size_t operator()(const StandKey& key) const {
    const std::hash<std::string> hash;
    return hash(key.first) * 31 + hash(key.second);
  }
};
using StandOwners = OrderedMap<StandKey, std::string, StandHash>;
using Holds = Table<SmallReservation>;
using HoldsByPort = Table<Holds>;
using Plans = std::unordered_map<std::string, std::pair<std::shared_ptr<SmallReservation>, std::shared_ptr<SmallRoute>>>;
using Bearings = std::unordered_map<std::string, std::set<double>>;
using SuppliedRoutes = OrderedMap<aerodt::engine::simulation::RouteKey, Json>;

class SmallEngine {
 public:
  explicit SmallEngine(std::shared_ptr<SmallTerminal> given) : terminal(std::move(given)) {}
  virtual ~SmallEngine() = default;
  virtual SmallCapacity Capacity(const std::shared_ptr<SmallAircraft>&) const { return {}; }
  virtual bool AtFinalGate(const std::shared_ptr<SmallAircraft>& a) const { return a->altitude > 0.; }

  [[nodiscard]] bool AskCapacity() const { return Capacity(aircraft).granted; }
  [[nodiscard]] bool AskGate() const { return AtFinalGate(aircraft); }
  [[nodiscard]] std::vector<std::string> AskBlockers() const { return terminal->Blockers("F1"); }
  [[nodiscard]] std::string Tables() const {
    std::string text;
    for (const auto& [stand, owner] : *reserved) text += stand.first + "/" + stand.second + "=" + owner + ";";
    for (const auto& [port, there] : *holds)
      for (const auto& [id, hold] : *there) text += port + ":" + id + ":" + hold->state.value_or("none") + ";";
    for (const auto& [id, plan] : *assigned_plans) text += id + "->" + plan.second->key + ";";
    for (const auto& [port, all] : *corridors) text += port + " " + std::to_string(all.size()) + ";";
    return text;
  }

  std::shared_ptr<SmallTerminal> terminal;
  std::shared_ptr<SmallAircraft> aircraft = std::make_shared<SmallAircraft>(SmallAircraft{"A1", 100., nullptr, nullptr});
  std::shared_ptr<StandOwners> reserved = std::make_shared<StandOwners>();
  std::shared_ptr<HoldsByPort> holds = std::make_shared<HoldsByPort>();
  std::shared_ptr<Plans> assigned_plans = std::make_shared<Plans>();
  std::shared_ptr<Bearings> corridors = std::make_shared<Bearings>();
  std::shared_ptr<SuppliedRoutes> supplied_routes = std::make_shared<SuppliedRoutes>();
};

class ReplaceableSmallEngine final : public SmallEngine, public HoldsPython {
 public:
  using SmallEngine::SmallEngine;
  enum Method { kCapacity, kAtFinalGate };
  SmallCapacity Capacity(const std::shared_ptr<SmallAircraft>& a) const override {
    return methods.Call<SmallCapacity>(kCapacity, *this, [&] { return SmallEngine::Capacity(a); }, a);
  }
  bool AtFinalGate(const std::shared_ptr<SmallAircraft>& a) const override {
    return methods.Call<bool>(kAtFinalGate, *this, [&] { return SmallEngine::AtFinalGate(a); }, a);
  }
  // Whether a test put its own function there, not whether the method is still Python.
  [[nodiscard]] bool GateOfItsOwn() const { return methods.OnObject(kAtFinalGate); }
  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  Replacements methods{"_capacity", "_at_final_gate"};
};

}  // namespace

AERODT_PYTHON_BINDING(engine_parts_checks) {
  py::class_<SmallCapacity, std::shared_ptr<SmallCapacity>> capacity(module, "Capacity");
  DefineAttribute(capacity, "granted", &SmallCapacity::granted);
  DefineAttribute(capacity, "reason", &SmallCapacity::reason);
  AcceptLoose(capacity);
  py::class_<SmallRoute, std::shared_ptr<SmallRoute>> route(module, "Route");
  route.def(py::init([](std::string key) { return SmallRoute{std::move(key)}; }));
  DefineAttribute(route, "key", &SmallRoute::key);
  py::class_<SmallClearance, std::shared_ptr<SmallClearance>> clearance(module, "Clearance");
  DefineAttribute(clearance, "flight_id", &SmallClearance::flight_id);
  DefineAttribute(clearance, "approach_started_s", &SmallClearance::approach_started_s);
  DefineAttribute(clearance, "sequence", &SmallClearance::sequence);
  AcceptLoose(clearance);
  RecordClass<SmallReservation>(module, "Reservation")
      .Optional("state", &SmallReservation::state)
      .Optional("owner", &SmallReservation::owner);
  py::class_<SmallAircraft, std::shared_ptr<SmallAircraft>> aircraft(module, "Aircraft");
  DefineAttribute(aircraft, "aircraft_id", &SmallAircraft::aircraft_id);
  DefineAttribute(aircraft, "altitude", &SmallAircraft::altitude);
  DefineAttribute(aircraft, "route", &SmallAircraft::route);
  DefineAttribute(aircraft, "clearance", &SmallAircraft::clearance);
  AcceptLoose(aircraft);
  module.def("altitude_of", [](const std::shared_ptr<SmallAircraft>& a) { return a->altitude; });
  BindMap<StandOwners>(module, "StandOwners");
  BindTable<SmallReservation>(module, "Holds");
  BindTable<Holds>(module, "HoldsByPort");
  BindMap<Plans>(module, "Plans");
  BindMap<Bearings>(module, "Bearings");
  BindMap<SuppliedRoutes>(module, "SuppliedRoutes");

  py::class_<ReplaceableSmallTerminal, std::shared_ptr<ReplaceableSmallTerminal>> terminal(
      module, "Terminal", CollectsCycles<ReplaceableSmallTerminal>());
  terminal.def(py::init<>());
  DefineReplaceable(terminal, &ReplaceableSmallTerminal::methods, "blockers", &SmallTerminal::Blockers);
  AddReplaceableMethods(terminal, &ReplaceableSmallTerminal::methods);

  py::class_<ReplaceableSmallEngine, std::shared_ptr<ReplaceableSmallEngine>> engine(module, "Engine",
                                                                                     CollectsCycles<ReplaceableSmallEngine>());
  // The part is made in C++, or given by the Python class.
  engine.def(py::init([](const std::shared_ptr<ReplaceableSmallTerminal>& given) {
          return std::make_shared<ReplaceableSmallEngine>(given ? given : std::make_shared<ReplaceableSmallTerminal>());
        }), py::arg("terminal") = nullptr)
      .def_property_readonly("_terminal", [](const ReplaceableSmallEngine& self) {
        return std::static_pointer_cast<ReplaceableSmallTerminal>(self.terminal);
      })
      .def("tables", &ReplaceableSmallEngine::Tables)
      .def("ask_capacity", &ReplaceableSmallEngine::AskCapacity)
      .def("ask_gate", &ReplaceableSmallEngine::AskGate)
      .def("has_gate_of_its_own", &ReplaceableSmallEngine::GateOfItsOwn)
      .def("ask_blockers", &ReplaceableSmallEngine::AskBlockers);
  DefineAttribute(engine, "aircraft", &ReplaceableSmallEngine::aircraft);
  DefineAttribute(engine, "_holds", &ReplaceableSmallEngine::holds);
  DefineMap(engine, "reserved", &ReplaceableSmallEngine::reserved);
  DefineMap(engine, "_assigned_plans", &ReplaceableSmallEngine::assigned_plans);
  DefineMap(engine, "_corridors", &ReplaceableSmallEngine::corridors);
  DefineMap(engine, "_supplied_routes", &ReplaceableSmallEngine::supplied_routes);
  DefineReplaceable(engine, &ReplaceableSmallEngine::methods, "_capacity", &SmallEngine::Capacity);
  DefineReplaceable(engine, &ReplaceableSmallEngine::methods, "_at_final_gate", &SmallEngine::AtFinalGate);
  AddReplaceableMethods(engine, &ReplaceableSmallEngine::methods);
}
