#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/text_values.hpp"
#include "aerodt/models/route_network_definition.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::OrderedMap;

namespace {

using aerodt::communication::python::ToJson;

void Copy(const py::dict& from, Json::Record& into, std::initializer_list<const char*> names) {
  for (const char* const name : names)
    if (from.contains(name)) into.Append(name, ToJson(from[name]));
}

// Of a vertiport only what its pads need: the whole layout is some thousand values, and there are dozens of them.
[[nodiscard]] std::vector<Json> PadSources(const py::object& vertiports) {
  std::vector<Json> sources;
  if (vertiports.is_none()) return sources;
  for (const py::handle item : vertiports) {
    const auto record = item.cast<py::dict>();
    Json::Record source;
    Copy(record, source, {"id", "name", "latitude", "longitude", "takeoff_height_m", "landing_height_m"});
    if (record.contains("layout") && py::isinstance<py::dict>(record["layout"])) {
      const auto layout = record["layout"].cast<py::dict>();
      Json::Record deck;
      Copy(layout, deck, {"frame", "fatos", "takeoff_height_m", "landing_height_m"});
      if (layout.contains("platform") && py::isinstance<py::dict>(layout["platform"])) {
        Json::Record platform;
        Copy(layout["platform"].cast<py::dict>(), platform, {"height_m"});
        deck.Append("platform", std::move(platform));
      }
      source.Append("layout", std::move(deck));
    }
    sources.emplace_back(std::move(source));
  }
  return sources;
}

[[nodiscard]] std::optional<std::string> TextUnder(const py::dict& record, const char* name) {
  if (!record.contains(name) || record[name].is_none()) return std::nullopt;
  return py::str(record[name]).cast<std::string>();
}

[[nodiscard]] models::LinkableEnds LinkableEndsOf(const py::dict& records) {
  models::LinkableEnds ends;
  for (const auto& [id, value] : records) {
    const auto record = value.cast<py::dict>();
    ends.Set(id.cast<std::string>(), {TextUnder(record, "name"), TextUnder(record, "role").value_or(std::string())});
  }
  return ends;
}

[[nodiscard]] std::optional<std::string_view> Letter(std::optional<models::RouteSegment> segment) {
  return segment ? std::optional(models::NameOf(*segment)) : std::nullopt;
}

}  // namespace

AERODT_PYTHON_BINDING(route_network) {
  aerodt::communication::python::TranslateRefusals();
  py::dict merged;
  for (const models::MergedSegment& letter : models::kMergedSegments)
    merged[py::cast(letter.letter)] = py::cast(models::NameOf(letter.segment));
  module.attr("MERGED_SEGMENTS") = merged;
  module.attr("FATO_HOVER_M") = models::kFatoHoverM;
  module.attr("DEFAULT_WIDTH_M") = models::kDefaultCorridorWidthM;
  module.attr("CORRIDOR_SEGMENT") = "F";  // the only one with a width
  module.def("describe_options", &models::RouteNetworkOptions);
  module.def(
      "validate_node",
      [](const Json& raw, const py::iterable& existing_names) {
        std::vector<std::string> names;
        for (const py::handle name : existing_names) names.push_back(aerodt::communication::python::AnyText(py::str(name)));
        return models::DrawnWaypoint::Validated(raw, names).ToRecord();
      },
      py::arg("raw"), py::arg("existing_names") = py::tuple());
  module.def(
      "validate_link",
      [](const Json& raw, const py::dict& nodes, const py::dict& fatos, const py::iterable& existing_links) {
        std::vector<models::LinkRecord> existing;
        for (const py::handle item : existing_links) {
          const auto link = item.cast<py::dict>();
          existing.push_back({TextUnder(link, "id"), TextUnder(link, "from"), TextUnder(link, "to")});
        }
        return models::DrawnLink::Validated(raw, LinkableEndsOf(nodes), LinkableEndsOf(fatos), existing).ToRecord();
      },
      py::arg("raw"), py::arg("nodes"), py::arg("fatos"), py::arg("existing_links") = py::tuple());
  module.def("fato_id", &models::FatoId, py::arg("vertiport_id"), py::arg("fato"));
  module.def(
      "fato_endpoints",
      [](const py::object& vertiports) {
        Json::List ends;
        for (const models::FatoEnd& end : models::FatoEnds(PadSources(vertiports))) ends.push_back(end.ToRecord());
        return Json(std::move(ends));
      },
      py::arg("vertiports"));
  module.def(
      "fato_segment", [](const Json& from, const Json& to) {
        const auto id = [](const Json& end) { return end.IsText() ? std::string_view(end.AsText()) : std::string_view(); };
        return Letter(models::FatoSegment(id(from), id(to)));
      },
      py::arg("from_id"), py::arg("to_id"));
  module.def("pair_key", &models::PairKey, py::arg("from_id"), py::arg("to_id"));
  module.def(
      "link_problem",
      [](const Json& link, const py::dict& fatos) {
        OrderedMap<std::string, std::string> roles;
        for (const auto& [id, value] : fatos)
          if (auto role = TextUnder(value.cast<py::dict>(), "role")) roles.Set(id.cast<std::string>(), std::move(*role));
        return models::LinkProblem(link, roles);
      },
      py::arg("link"), py::arg("fatos"));
  module.def(
      "network",
      [](const Json& nodes, const Json& links, const py::object& vertiports) {
        return models::NetworkRecord(nodes.AsList(), links.AsList(), PadSources(vertiports));
      },
      py::arg("nodes"), py::arg("links"), py::arg("vertiports"));
}
