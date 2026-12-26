#include "day_values.hpp"

#include "aerodt/communication/python/record_casters.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::MissingField;

namespace {

models::AamModel ModelFrom(py::handle record) {
  static const python::Key kAsset("asset_id"), kSeats("seats"), kExtent("extent_m"), kFlightModel("flight_model"),
      kName("name");
  return {.asset_id = AnyText(python::Field(record, kAsset)),
          .seats = Whole(python::Field(record, kSeats)),
          .extent_m = python::Real(python::Field(record, kExtent)),
          .flight_model = TextOrEmpty(python::Field(record, kFlightModel)),
          .name = AnyText(python::Field(record, kName))};
}

models::ModelOfTail Assign(const models::FleetCatalog& catalog, const py::iterable& rows, const py::dict& layouts,
                           const py::iterable& links) {
  static const python::Key kAircraft("aircraft_id"), kVertiport("vertiport"), kStand("stand"), kSeats("seats");
  std::vector<models::FleetPlace> places;
  for (const auto row : rows) {
    places.push_back({.aircraft_id = AnyText(python::Field(row, kAircraft)),
                      .vertiport = AnyText(python::Field(row, kVertiport)),
                      .stand = TextOrEmpty(python::Field(row, kStand)),
                      .seats = Whole(python::Field(row, kSeats))});
  }
  models::DeckTable decks;
  for (const auto& [port, layout] : layouts) decks.Set(AnyText(port), MarkingsFrom(layout));
  std::vector<std::pair<std::string, std::string>> pairs;
  for (const auto link : links) {
    const python::Items ends(link);
    if (ends.Size() != 2) throw py::value_error("a link is a pair of vertiports");
    pairs.emplace_back(AnyText(ends[0]), AnyText(ends[1]));
  }
  return models::AssignModels(catalog, places, decks, pairs);
}

Json::List Breakdown(const models::FleetCatalog& catalog, const models::ModelOfTail& inventory, const py::iterable& flights,
                     bool reservations) {
  static const python::Key kAircraft("aircraft_id"), kPlanned("passenger_count"), kPassengers("passengers"),
      kGroundMode("ground_mode");
  static const python::Key kCarrier("carrier");
  // Of several faults the first is told: a model nobody knows, then flight by flight a tail nobody has and what is missing.
  for (const auto& entry : inventory) (void)catalog.At(entry.second);
  std::vector<py::object> texts;  // keeps the ids alive
  std::vector<models::ServedFlight> served;
  for (const auto flight : flights) {
    texts.push_back(python::Field(flight, kAircraft));
    if (std::string tail = AnyText(texts.back()); !inventory.Contains(tail)) throw MissingField(std::move(tail));
    const bool planned = flight.contains(py::handle(kPlanned.ptr()));
    served.push_back({.aircraft_id = python::Text(texts.back()),
                      .passengers = Whole(python::Field(flight, planned ? kPlanned : kPassengers)),
                      .on_carrier = reservations && python::Field(flight, kGroundMode).equal(py::handle(kCarrier.ptr()))});
  }
  Json::List rows;
  for (const models::ModelShare& share : models::FleetBreakdown(catalog, inventory, served))
    rows.push_back(models::ToRecord(share, reservations));
  return rows;
}

}  // namespace

AERODT_PYTHON_BINDING(aam_fleet) {
  // The airframes as the calculations read them, made from the records of aam_fleet.catalog().
  py::class_<models::FleetCatalog, std::shared_ptr<models::FleetCatalog>>(module, "FleetCatalog")
      .def(py::init([](const py::iterable& records) {
        std::vector<models::AamModel> airframes;
        for (const auto record : records) airframes.push_back(ModelFrom(record));
        return std::make_shared<models::FleetCatalog>(std::move(airframes));
      }), py::arg("records"));

  // A legacy schedule declares no model; then nothing is asked and the catalogue is not read.
  module.def(
      "fits",
      [](const py::object& catalog, const py::handle& layout, const py::object& asset_id, const py::object& stand,
         const py::object& fato) {
        if (!python::Truthy(asset_id)) return true;
        const double extent_m = CatalogFrom(catalog)()->At(AnyText(asset_id)).extent_m;
        return models::Fits(MarkingsFrom(layout), extent_m, TextOrEmpty(stand), TextOrEmpty(fato));
      },
      py::arg("catalog"), py::arg("layout"), py::arg("asset_id"), py::arg("stand"), py::arg("fato"));
  module.def("assign", &Assign, py::arg("catalog"), py::arg("rows"), py::arg("layouts"), py::arg("links"));
  module.def(
      "breakdown",
      [](const models::FleetCatalog& catalog, const models::ModelOfTail& inventory, const py::iterable& flights,
         bool reservations) { return Json(Breakdown(catalog, inventory, flights, reservations)); },
      py::arg("catalog"), py::arg("inventory"), py::arg("flights"), py::arg("reservations"));
}
