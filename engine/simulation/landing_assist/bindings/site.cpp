#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/landing_assist/site.hpp"
#include "converted_tuple.hpp"

using namespace aerodt::engine::simulation::landing_assist;
using aerodt::engine::contracts::PadGeometry;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(site, "contracts_landing_assist") {
  py::class_<Structure>(module, "Structure",
                        "A fixed part of the deck. `kind` is box (sizes l, w, h) or cylinder (radius, height).")
      .def(py::init([](std::string id, std::string label, std::string_view kind, double x, double y,
                       const std::vector<double>& size, double yaw_deg, double base_z) {
             return Structure{std::move(id), std::move(label), Solid::FromSizes(SolidKindOf(kind), size), x, y, yaw_deg,
                              base_z};
           }),
           py::arg("id"), py::arg("label"), py::arg("kind"), py::arg("x"), py::arg("y"), py::arg("size"),
           py::arg("yaw_deg") = 0.0, py::arg("base_z") = 0.0)
      .def_readonly("id", &Structure::id)
      .def_readonly("label", &Structure::label)
      .def_property_readonly("kind", [](const Structure& self) { return NameOf(self.solid.kind); })
      .def_readonly("x", &Structure::x)
      .def_readonly("y", &Structure::y)
      .def_property_readonly("size", [](const Structure& self) { return py::tuple(py::cast(self.solid.Sizes())); })
      .def_readonly("yaw_deg", &Structure::yaw_deg)
      .def_readonly("base_z", &Structure::base_z);

  py::class_<DeckSite, std::shared_ptr<DeckSite>>(module, "DeckSite")
      .def(py::init([](std::string id, std::string name, double latitude, double longitude, double heading_deg,
                       const PadGeometry& pad, std::vector<Structure> structures,
                       const std::vector<std::tuple<double, double>>& neighbour_pads,
                       const std::vector<std::tuple<double, double, double>>& stands) {
             DeckSite site{std::move(id), std::move(name),       latitude, longitude, heading_deg,
                           pad,           std::move(structures), {},       {}};
             for (const auto& [x, y] : neighbour_pads) site.neighbour_pads.push_back({x, y});
             for (const auto& [x, y, yaw_deg] : stands) site.stands.push_back({x, y, yaw_deg});
             return site;
           }),
           py::arg("id"), py::arg("name"), py::arg("latitude"), py::arg("longitude"), py::arg("heading_deg"), py::arg("pad"),
           py::arg("structures"), py::arg("neighbour_pads"), py::arg("stands"))
      .def_readonly("id", &DeckSite::id)
      .def_readonly("name", &DeckSite::name)
      .def_readonly("latitude", &DeckSite::latitude_deg)
      .def_readonly("longitude", &DeckSite::longitude_deg)
      .def_readonly("heading_deg", &DeckSite::heading_deg)
      .def_readonly("pad", &DeckSite::pad)
      .def_property_readonly(
          "structures",
          [](const DeckSite& self) { return TupleOf(self.structures, [](const Structure& item) { return py::cast(item); }); })
      .def_property_readonly("neighbour_pads",
                             [](const DeckSite& self) {
                               return TupleOf(self.neighbour_pads,
                                              [](const DeckSpot& spot) { return py::make_tuple(spot.x, spot.y); });
                             })
      .def_property_readonly(
          "stands",
          [](const DeckSite& self) {
            return TupleOf(self.stands,
                           [](const ParkingStand& stand) { return py::make_tuple(stand.x, stand.y, stand.yaw_deg); });
          },
          "x, y, yaw of the parking stands")
      .def("describe", &DeckSite::ToRecord);

  module.def(
      "site_from_vertiport",
      [](const Json& record, double tlof, double fato, double safety) {
        return LayOutDeck(DeckOrder::FromRecord(record), {tlof, fato, safety});
      },
      py::arg("record"), py::kw_only(), py::arg("tlof") = 0.83, py::arg("fato") = 1.5, py::arg("safety") = 2.0,
      "A deck for the landing FATO of `record` (an example vertiport entry).");
}
