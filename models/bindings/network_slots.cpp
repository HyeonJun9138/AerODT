#include "aerodt/models/network_slots.hpp"

#include <algorithm>
#include <map>
#include <mutex>
#include <tuple>
#include <unordered_map>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/models/layout_records.hpp"
#include "rotation_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using models::ResourceId;
using models::ResourceName;
using models::Slot;

namespace {

// ------------------------------------------------------------------------------------------------- names of resources

constexpr std::string_view kPool = "carrier_pool";

// ('taxi', 'A', 'G1', 'J1') as Python knows it; of a pool the members are a tuple of their own.
py::tuple KeyOf(const ResourceName& name) {
  const bool pool = name.front() == kPool;
  const std::size_t plain = pool ? 2 : name.size();
  py::tuple key(pool ? 3 : name.size());
  for (std::size_t i = 0; i < plain; ++i) key[i] = name[i];
  if (pool) key[2] = py::tuple(py::cast(std::vector<std::string>(name.begin() + 2, name.end())));
  return key;
}

py::tuple TupleOf(const Slot& slot, const models::ResourceTable& resources) {
  return py::make_tuple(KeyOf(resources.NameOf(slot.resource)), slot.begin_s, slot.end_s);
}

std::int64_t WholeSeconds(py::handle value) {
  const std::int64_t seconds = PyLong_AsLongLong(value.ptr());
  if (seconds == -1 && PyErr_Occurred()) throw py::error_already_set();
  return seconds;
}

// ------------------------------------------------------------------------------------------------- the calendar

// A calendar for plans that are still made in Python: its resources are tuples, its slots (resource, begin, end).
class TupleBook {
 public:
  py::object Find(std::int64_t start_s, const py::object& slots, double latest_s) {
    const std::vector<Slot> asked = SlotsFrom(slots);
    const auto opening = book_.Find(start_s, asked, latest_s);
    if (!opening) return py::none();
    if (std::ranges::none_of(asked, [](const Slot& slot) { return slot.any_of != nullptr; }))
      return py::make_tuple(opening->start_s, slots);
    const python::Items given(slots);
    py::tuple chosen(asked.size());
    for (std::size_t i = 0; i < asked.size(); ++i) {
      chosen[i] = asked[i].any_of ? py::object(TupleOf(opening->slots[i], *resources_))
                                  : py::reinterpret_borrow<py::object>(given[i]);
    }
    return py::make_tuple(opening->start_s, chosen);
  }

  std::optional<std::int64_t> Earliest(std::int64_t start_s, const py::object& slots, double latest_s) {
    const auto opening = book_.Find(start_s, SlotsFrom(slots), latest_s);
    return opening ? std::optional(opening->start_s) : std::nullopt;
  }

  void Reserve(std::int64_t start_s, const py::object& slots) { book_.Reserve(start_s, SlotsFrom(slots)); }
  void Undo(std::int64_t start_s, const py::object& slots) { book_.Undo(start_s, SlotsFrom(slots)); }

  py::object Charge(const std::string& vertiport, const std::string& stand, const py::object& connected,
                    const py::object& departure, const py::object& recovery) {
    const double charging_s =
        book_.Charge(vertiport, stand, python::Real(connected), python::Real(departure), python::Real(recovery));
    const bool whole = PyLong_Check(connected.ptr()) && PyLong_Check(departure.ptr()) && PyLong_Check(recovery.ptr());
    return Seconds(charging_s, whole || charging_s == 0.0);
  }

  [[nodiscard]] auto Audit() const { return book_.Audit(); }

 private:
  std::vector<Slot> SlotsFrom(const py::object& given) {
    const python::Items items(given);
    std::vector<Slot> slots(items.Size());
    for (std::size_t i = 0; i < slots.size(); ++i) {
      const python::Items slot(items[i]);
      slots[i].resource = IdOf(slot[0], slots[i].any_of);
      slots[i].begin_s = WholeSeconds(slot[1]);
      slots[i].end_s = WholeSeconds(slot[2]);
    }
    return slots;
  }

  ResourceId IdOf(py::handle key, const std::vector<ResourceId>*& members) {
    if (PyObject* const known = PyDict_GetItemWithError(ids_.ptr(), key.ptr())) {
      const auto id = static_cast<ResourceId>(PyLong_AsUnsignedLong(known));
      if (const auto pool = pools_.find(id); pool != pools_.end()) members = pool->second;
      return id;
    }
    if (PyErr_Occurred()) throw py::error_already_set();
    const python::Items parts(key);
    ResourceName name;
    ResourceId id{};
    if (python::Text(parts[0]) == kPool) {
      name = {std::string(kPool), AnyText(parts[1])};
      std::vector<ResourceName> carriers;
      const python::Items units(parts[2]);
      for (std::size_t i = 0; i < units.Size(); ++i) {
        name.push_back(AnyText(units[i]));
        carriers.push_back({"carrier", name[1], name.back()});
      }
      const auto pool = resources_->PoolOf(name, carriers);
      id = pool.id;
      members = pools_[id] = pool.members;
    } else {
      for (std::size_t i = 0; i < parts.Size(); ++i) name.push_back(AnyText(parts[i]));
      id = resources_->Of(name);
    }
    ids_[key] = py::int_(id);
    return id;
  }

  std::shared_ptr<models::ResourceTable> resources_ = std::make_shared<models::ResourceTable>();
  models::ResourceBook book_{resources_};
  py::dict ids_;  // by tuple: there are only texts and numbers in it, nothing for the garbage collector
  std::unordered_map<ResourceId, const std::vector<ResourceId>*> pools_;
};

// ------------------------------------------------------------------------------------------------- the network

aerodt::foundation::geodesy::Geodetic PlaceFrom(py::handle pair) {
  const python::Items place(pair);
  return {python::Real(place[0]), python::Real(place[1])};
}

models::WaypointPlaces PlacesFrom(const py::dict& points) {
  models::WaypointPlaces places;
  for (const auto& [name, pair] : points) places.emplace(AnyText(name), PlaceFrom(pair));
  return places;
}

models::NetworkLink LinkFrom(py::handle pair) {
  const python::Items ends(pair);
  if (ends.Size() != 2) throw py::value_error("a link is a pair of nodes");
  return {AnyText(ends[0]), AnyText(ends[1])};
}

py::dict Crossings(const py::object& edges, const py::dict& points) {
  std::vector<models::NetworkLink> links;
  const python::Items pairs(edges);
  for (std::size_t i = 0; i < pairs.Size(); ++i) links.push_back(LinkFrom(pairs[i]));
  py::dict result;
  for (const auto& [link, crossings] : models::CrossingsOf(links, PlacesFrom(points))) {
    py::list row;
    for (const auto& [resource, fraction] : crossings) row.append(py::make_tuple(KeyOf(resource), fraction));
    result[py::make_tuple(link.from, link.to)] = std::move(row);
  }
  return result;
}

// Who walks and who carries, as an object of Python says it: a stand-in of a test.
class PythonVisits final : public models::GroundVisitSource {
 public:
  explicit PythonVisits(const py::object& visits)
      : fits_(visits.attr("fits")),
        skid_(visits.attr("skid")),
        speed_(visits.attr("speed")),
        service_(visits.attr("service")) {}

  // Asked again for every candidate of a search.
  bool Fits(const std::string& vertiport, const std::string& asset_id, const std::string& stand,
            const std::string& pad) override {
    const std::tuple question(vertiport, asset_id, stand, pad);
    {
      const std::lock_guard lock(mutex_);
      if (const auto known = fitting_.find(question); known != fitting_.end()) return known->second;
    }
    const bool fits = python::CallPython<bool>("fits", fits_, vertiport, asset_id, IfNamed(stand), IfNamed(pad));
    const std::lock_guard lock(mutex_);
    return fitting_.emplace(question, fits).first->second;
  }

  bool OnCarrier(std::int64_t seats, const std::string& aircraft_id, const std::string& asset_id) override {
    return python::CallPython<bool>("skid", skid_, seats, aircraft_id, IfNamed(asset_id));
  }

  double TaxiSpeed(double speed_mps, bool on_carrier) override {
    return python::CallPython<double>("speed", speed_, speed_mps, on_carrier);
  }

  std::optional<models::GroundService> Service(const std::string& vertiport, const std::vector<std::string>& nodes,
                                               std::int64_t seats, bool on_carrier, bool inbound) override {
    using Answer = std::optional<std::tuple<std::int64_t, std::int64_t, std::int64_t, std::vector<std::string>>>;
    auto answer = python::CallPython<Answer>("service", service_, vertiport, nodes, seats, on_carrier, inbound);
    if (!answer) return std::nullopt;
    auto& [walk_s, approach_s, returning_s, carriers] = *answer;
    return models::GroundService{walk_s, approach_s, returning_s, std::move(carriers)};
  }

  int VisitPython(visitproc visit, void* arg) const {
    for (const py::object* const method : {&fits_, &skid_, &speed_, &service_}) Py_VISIT(method->ptr());
    return 0;
  }
  void ReleasePython() {
    for (py::object* const method : {&fits_, &skid_, &speed_, &service_}) *method = py::object();
  }

 private:
  [[nodiscard]] static std::optional<std::string> IfNamed(const std::string& name) {
    return name.empty() ? std::nullopt : std::optional(name);
  }

  py::object fits_, skid_, speed_, service_;
  std::mutex mutex_;
  std::map<std::tuple<std::string, std::string, std::string, std::string>, bool> fitting_;
};

// A network whose ground visits Python plans.
class PlannedNetwork final : public models::LegNetwork, public python::HoldsPython {
 public:
  PlannedNetwork(Decks decks, models::WaypointPlaces places, std::vector<models::RotationLeg> legs,
                 const models::PlanningValues& planning, std::shared_ptr<const models::EnergyTable> packs,
                 const std::shared_ptr<models::GroundVisitSource>& visits)
      : LegNetwork(std::move(decks), std::move(places), std::move(legs), planning, std::move(packs), visits),
        visits_(std::dynamic_pointer_cast<PythonVisits>(visits)) {}

  int VisitPython(visitproc visit, void* arg) const override { return visits_ ? visits_->VisitPython(visit, arg) : 0; }
  void ReleasePython() override {
    if (visits_) visits_->ReleasePython();
  }

 private:
  std::shared_ptr<PythonVisits> visits_;  // null when they are planned in C++
};

std::shared_ptr<models::GroundVisitSource> VisitsFrom(const py::object& visits) {
  if (!python::Truthy(visits)) return nullptr;
  if (py::isinstance<models::GroundVisitSource>(visits)) return visits.cast<std::shared_ptr<models::GroundVisitSource>>();
  return std::make_shared<PythonVisits>(visits);
}

std::unique_ptr<PlannedNetwork> NetworkFrom(const py::dict& layouts, const py::dict& points, const py::dict& timings,
                                            const aerodt::foundation::records::Json& planning,
                                            std::shared_ptr<models::EnergyTable> packs, const py::object& visits) {
  models::LegNetwork::Decks decks;
  for (const auto& [port, layout] : layouts) {
    auto deck = models::layout_records::LayoutOf(python::PythonRecord(layout));
    decks.emplace(AnyText(port), std::make_shared<const models::VertiportLayout>(std::move(deck)));
  }
  std::vector<models::RotationLeg> legs;
  for (const auto& [pair, options] : timings) {
    auto [origin, destination] = LinkFrom(pair);
    models::RotationLeg leg{std::move(origin), std::move(destination), {}};
    const python::Items ways(options);
    for (std::size_t i = 0; i < ways.Size(); ++i) leg.options.push_back(OptionFrom(ways[i]));
    legs.push_back(std::move(leg));
  }
  return std::make_unique<PlannedNetwork>(std::move(decks), PlacesFrom(points), std::move(legs),
                                          models::PlanningValues::FromRecord(planning), std::move(packs),
                                          VisitsFrom(visits));
}

const models::RotationLeg& LegOf(const models::LegNetwork& network, const std::string& origin, const std::string& destination) {
  const models::RotationLeg* const leg = network.Find(origin, destination);
  if (!leg) throw py::key_error(origin + " " + destination);
  return *leg;
}

using StandTuple = std::tuple<std::string, std::string, std::int64_t, bool, std::optional<std::string>>;

models::StandingAircraft StandingFrom(const models::LegNetwork& network, const StandTuple& given) {
  const auto& [vertiport, stand, seats, skid, flight_model] = given;
  return {vertiport, stand, network.CabinOf(seats, flight_model.value_or("")), skid};
}

}  // namespace

AERODT_PYTHON_BINDING(network_slots, "models_uam_energy") {
  module.attr("TAXI_GAP_S") = models::kTaxiGapS;
  module.attr("JUNCTION_GAP_S") = models::kJunctionGapS;
  module.attr("WAYPOINT_GAP_S") = models::kWaypointGapS;

  py::class_<TupleBook>(module, "ResourceBook", "Non-overlapping half-open intervals. A trial can be undone in full.")
      .def(py::init<>())
      .def("find", &TupleBook::Find, py::arg("start"), py::arg("specs"), py::arg("latest"),
           "The first start with every resource free, and exactly the slots to reserve or undo. Writes nothing.")
      .def("earliest", &TupleBook::Earliest, py::arg("start"), py::arg("specs"), py::arg("latest"))
      .def("reserve", &TupleBook::Reserve, py::arg("start"), py::arg("specs"))
      .def("undo", &TupleBook::Undo, py::arg("start"), py::arg("specs"))
      .def("charge", &TupleBook::Charge, py::arg("port"), py::arg("stand"), py::arg("connected"), py::arg("departure"),
           py::arg("recovery"), "Seconds of charging until the disconnect, the recovery time not credited.")
      .def("audit", &TupleBook::Audit);

  module.def("crossings", &Crossings, py::arg("edges"), py::arg("points"),
             "Fractions along each directed edge at interior, non-node intersections.");

  py::class_<models::GroundVisitSource, std::shared_ptr<models::GroundVisitSource>>(module, "GroundVisitSource");
  py::class_<models::LegNetwork>(module, "LegNetwork");
  // The LegNetwork is not at the beginning of it, because it has no virtual functions and HoldsPython has.
  py::class_<PlannedNetwork, models::LegNetwork>(module, "PlannedNetwork", py::multiple_inheritance(),
                                                 python::CollectsCycles<PlannedNetwork>())
      .def(py::init(&NetworkFrom), py::arg("layouts"), py::arg("points"), py::arg("timings"), py::arg("planning"),
           py::arg("packs"), py::arg("visits"))
      .def("priced", [](const PlannedNetwork& network, const py::dict& option, const std::string& origin,
                        const std::string& destination, std::size_t index, std::int64_t seats,
                        const std::optional<std::string>& flight_model) {
        const models::FlownCabin cabin = network.CabinOf(seats, flight_model.value_or(""));
        return PricedRecord(option, network.Price(LegOf(network, origin, destination), index, cabin));
      }, py::arg("option"), py::arg("origin"), py::arg("destination"), py::arg("index"), py::arg("seats"),
         py::arg("flight_model"))
      .def("stand_to_stand", [](const PlannedNetwork& network, const py::dict& option, const std::string& origin,
                                const std::string& destination, const std::string& stand, const std::string& gate,
                                std::size_t index, std::int64_t seats, bool skid,
                                const std::optional<std::string>& flight_model) -> py::object {
        const models::FlownCabin cabin = network.CabinOf(seats, flight_model.value_or(""));
        const auto flight = network.Plan(LegOf(network, origin, destination), index, stand, gate, cabin, skid);
        if (!flight) return py::none();
        py::dict record = PricedRecord(option, *flight->option);
        record["gate_out_s"] = flight->gate_out_s;
        record["gate_in_s"] = flight->gate_in_s;
        record["alighting_s"] = flight->alighting_s;
        py::tuple slots(flight->slots.size());
        for (std::size_t i = 0; i < flight->slots.size(); ++i) slots[i] = TupleOf(flight->slots[i], *network.Resources());
        return py::make_tuple(record, slots);
      }, py::arg("option"), py::arg("origin"), py::arg("destination"), py::arg("stand"), py::arg("target"),
         py::arg("index"), py::arg("seats"), py::arg("skid"), py::arg("flight_model"))
      .def("can_exchange", [](const PlannedNetwork& network, const StandTuple& left, const StandTuple& right) {
        return network.CanExchange(StandingFrom(network, left), StandingFrom(network, right));
      }, py::arg("left"), py::arg("right"),
         "Whether two aircraft (port, stand, seats, skid, flight_model) can swap their stands in one simultaneous release.");
}
