#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/route_paths.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "aerodt/models/route_design.hpp"

namespace models = aerodt::models;
using aerodt::communication::python::ToJson;
using aerodt::foundation::records::Json;

namespace {

[[nodiscard]] models::StudyNetwork NetworkFrom(const py::handle& network) {
  return models::StudyNetwork::FromRecord(ToJson(network));
}

[[nodiscard]] models::StudyPlace PlaceFrom(const py::dict& point) {
  return {point["latitude"].cast<double>(), point["longitude"].cast<double>()};
}

[[nodiscard]] models::SegmentSpeeds SpeedsFrom(const py::object& speeds) {
  if (speeds.is_none() || py::len(speeds) == 0) return {};
  return {speeds["C"].cast<double>(), speeds["F"].cast<double>(), speeds["G"].cast<double>()};
}

[[nodiscard]] py::tuple WaysRecord(const models::RouteGraph& graph, std::size_t end) {
  const auto& ways = graph.WaysFrom(end);
  py::tuple record(ways.size());
  for (std::size_t i = 0; i < ways.size(); ++i)
    record[i] = py::make_tuple(graph.Ends()[ways[i].to].id, graph.LinkIds()[ways[i].link], ways[i].length_m,
                               models::NameOf(ways[i].segment));
  return record;
}

// The items of a list that a part of the network keeps: the same objects, as `[item for item in items if ...]` has them.
[[nodiscard]] py::list Kept(const py::handle& items, const std::vector<std::size_t>& which) {
  py::list kept;
  for (const std::size_t at : which) kept.append(items[py::int_(at)]);
  return kept;
}

}  // namespace

AERODT_PYTHON_BINDING(route_design) {
  aerodt::communication::python::TranslateRefusals();
  module.attr("SCHEMA_VERSION") = models::kStudySchemaVersion;
  module.attr("MAX_VERTIPORTS") = models::kMaxStudyVertiports;
  module.attr("MAX_NODES") = models::kMaxStudyWaypoints;
  module.attr("MAX_LINKS") = models::kMaxStudyLinks;
  module.attr("MAX_STANDS") = models::kMaxStudyStands;
  module.attr("MAX_FATOS") = models::kMaxFatos;
  module.attr("SEGMENTS") = py::make_tuple("C", "F", "G");
  module.attr("FIX_ROLES") = py::make_tuple("exit", "entry");
  module.attr("DEFAULT_ALTITUDE_M") = models::kDefaultRouteAltitudeM;
  module.attr("DEFAULT_WIDTH_M") = models::kDefaultCorridorWidthM;
  module.attr("EARTH_RADIUS_M") = models::kStudyEarthRadiusM;

  // {end id: [(next id, link id, length_m, segment)]}, kept in C++ for the searches.
  py::class_<models::RouteGraph, std::shared_ptr<models::RouteGraph>>(module, "RouteGraph")
      .def("__getitem__",
           [](const models::RouteGraph& self, const std::string& id) {
             const auto end = self.Find(id);
             if (!end) throw py::key_error(id);
             return WaysRecord(self, *end);
           })
      .def("__contains__", [](const models::RouteGraph& self, const std::string& id) { return self.Find(id).has_value(); })
      .def("__len__", [](const models::RouteGraph& self) { return self.Ends().size(); })
      .def("__iter__", [](const models::RouteGraph& self) {
        py::list ids;
        for (const models::RouteEnd& end : self.Ends()) ids.append(end.id);
        return py::iter(ids);
      });

  module.def(
      "distance_m", [](const py::dict& a, const py::dict& b) { return models::StudyDistanceM(PlaceFrom(a), PlaceFrom(b)); },
      py::arg("a"), py::arg("b"));
  module.def(
      "deck_outline", [](const Json& layout) { return models::DeckOutline::Validated(layout).ToRecord(); }, py::arg("layout"));
  module.def(
      "facility_deck",
      [](const py::dict& port) -> py::object {
        if (port.contains("deck") && py::bool_(port["deck"])) return port["deck"];
        py::dict network;
        network["vertiports"] = py::list(py::make_tuple(port));
        network["nodes"] = py::list();
        network["links"] = py::list();
        return py::cast(models::FacilityDeck(NetworkFrom(network).vertiports.front()).ToRecord());
      },
      py::arg("port"));
  module.def(
      "validate", [](const Json& raw) { return models::StudyNetwork::Validated(raw).ToRecord(); }, py::arg("raw"));
  module.def(
      "endpoints",
      [](const py::dict& network) {
        py::dict ends;
        const models::RouteGraph graph(NetworkFrom(network));
        for (const models::RouteEnd& end : graph.Ends()) ends[py::str(end.id)] = end.ToRecord();
        return ends;
      },
      py::arg("network"));
  // What `located` holds follows from the network.
  module.def(
      "graph",
      [](const py::dict& network, const py::object&) { return std::make_shared<models::RouteGraph>(NetworkFrom(network)); },
      py::arg("network"), py::arg("located") = py::none());
  module.def(
      "paths_from",
      [](const py::dict& network, const std::string& origin, const py::object& speeds, const py::object&,
         std::shared_ptr<models::RouteGraph> graph, bool all_arrival_fatos) {
        if (!graph) graph = std::make_shared<models::RouteGraph>(NetworkFrom(network));
        py::dict found;
        for (const auto& [destination, paths] : graph->PathsFrom(origin, SpeedsFrom(speeds), all_arrival_fatos))
          found[py::str(destination)] = aerodt::communication::python::PathRecords(*graph, paths);
        return found;
      },
      py::arg("network"), py::arg("origin"), py::arg("speeds") = py::none(), py::arg("located") = py::none(),
      py::arg("network_graph") = py::none(), py::kw_only(), py::arg("all_arrival_fatos") = false);
  module.def(
      "check",
      [](const py::dict& network) {
        Json::List findings;
        for (const models::DesignFinding& finding : models::CheckNetwork(NetworkFrom(network)))
          findings.push_back(finding.ToRecord());
        return Json(std::move(findings));
      },
      py::arg("network"));
  module.def(
      "from_existing",
      [](const std::vector<Json>& vertiports, const Json& routes, const std::string& name) {
        return models::StudyNetwork::FromExisting(vertiports, routes, name).ToRecord();
      },
      py::arg("vertiports"), py::arg("routes"), py::arg("name") = "기존 항로망");
  // The network itself when everything is selected; else a copy of it with fewer of the same parts.
  module.def(
      "catalog_subset",
      [](const py::dict& network, const std::set<std::string>& selected) {
        const auto part = models::CatalogSubset(NetworkFrom(network), selected);
        if (!part) return network;
        const auto subset = network.attr("copy")().cast<py::dict>();
        subset["vertiports"] = Kept(network["vertiports"], part->vertiports);
        subset["nodes"] = Kept(network["nodes"], part->waypoints);
        subset["links"] = Kept(network["links"], part->links);
        return subset;
      },
      py::arg("network"), py::arg("selected"));
  module.def(
      "import_catalog",
      [](const Json& current, const std::string& source, const std::vector<Json>& records, const Json& routes,
         const Json& selected, const std::string& name, bool saved_layout) {
        return models::ImportCatalog({current, source, records, routes, selected, name, saved_layout}).ToRecord();
      },
      py::arg("current"), py::arg("source"), py::arg("records"), py::arg("routes"), py::arg("selected"), py::arg("name"),
      py::arg("saved_layout") = false);
  module.def("to_existing", [](const py::dict& network) { return NetworkFrom(network).ToExisting(); }, py::arg("network"));
  module.def("describe", &models::StudyOptions);
}
