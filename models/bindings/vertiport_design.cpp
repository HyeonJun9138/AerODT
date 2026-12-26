#include <optional>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/vertiport_design.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;
using models::DeckPoint;
using models::TaxiNetwork;
using models::VertiportDesign;

namespace {

using Pair = std::pair<double, double>;

[[nodiscard]] DeckPoint PointOf(const Json& point) { return {point.At("x").AsReal(), point.At("y").AsReal()}; }
[[nodiscard]] DeckPoint PointOf(const Pair& point) { return {point.first, point.second}; }

// {point id: [(neighbour id, link id, length_m)]}
[[nodiscard]] py::dict GraphOf(const Json& design) {
  const TaxiNetwork network(VertiportDesign::FromRecord(design));
  py::dict graph;
  for (std::size_t point = 0; point < network.Size(); ++point) {
    py::list ways;
    for (const TaxiNetwork::Way& way : network.WaysFrom(point))
      ways.append(py::make_tuple(network.IdOf(way.to), way.link, way.length_m));
    graph[py::str(network.IdOf(point))] = ways;
  }
  return graph;
}

[[nodiscard]] TaxiNetwork NetworkFrom(const VertiportDesign& design, const py::dict& graph) {
  TaxiNetwork network;
  for (const models::DesignPoint& point : design.Points())
    if (graph.contains(point.id)) network.AddPoint(point.id, point.kind != models::DesignPoint::Kind::kNode);
  for (const auto& [id, ways] : graph) network.AddPoint(id.cast<std::string>(), false);
  for (const auto& [id, ways] : graph) {
    const std::size_t from = *network.Find(id.cast<std::string>());
    for (const py::handle way : ways) {
      auto [neighbour, link, length_m] = way.cast<std::tuple<std::string, std::string, double>>();
      const auto to = network.Find(neighbour);
      if (!to) throw aerodt::foundation::records::MissingField(neighbour);
      network.AddWay(from, {*to, std::move(link), length_m});
    }
  }
  return network;
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_design) {
  py::dict styles, heights;
  for (const models::DeckStyleOption& style : models::DeckStyleOptions()) {
    styles[py::str(std::string(style.id))] = style.label;
    heights[py::str(std::string(style.id))] = style.deck_height_m;
  }
  module.attr("STYLES") = styles;
  module.attr("DECK_HEIGHT") = heights;
  module.attr("MAX_STANDS") = models::kMaxDesignStands;

  module.def("validate", [](const Json& raw) { return VertiportDesign::Validated(raw).ToRecord(); }, py::arg("raw"));
  module.def(
      "dimensions", [](const Json& design) { return models::DimensionsFor(design.At("vehicle_d_m").AsReal()).ToRecord(); },
      py::arg("design"));
  module.def(
      "points",
      [](const Json& design) {
        py::dict points;
        for (const models::DesignPoint& point : VertiportDesign::FromRecord(design).Points())
          points[py::str(point.id)] = py::dict(py::arg("id") = point.id, py::arg("kind") = models::NameOf(point.kind),
                                               py::arg("x") = point.at.x_m, py::arg("y") = point.at.y_m);
        return points;
      },
      py::arg("design"));
  module.def(
      "link_length",
      [](const Json& design, const Json& link, const std::optional<py::dict>& located) {
        const auto end = [&](const char* key) {
          const std::string& id = link.At(key).AsText();
          if (located && !located->empty()) {
            if (!located->contains(id)) throw aerodt::foundation::records::MissingField(id);
            return PointOf((*located)[py::str(id)].cast<Json>());
          }
          for (const models::DesignPoint& point : VertiportDesign::FromRecord(design).Points())
            if (point.id == id) return point.at;
          throw aerodt::foundation::records::MissingField(id);
        };
        const DeckPoint from = end("from");
        const DeckPoint to = end("to");
        return aerodt::foundation::numeric::Hypot(to.x_m - from.x_m, to.y_m - from.y_m);
      },
      py::arg("design"), py::arg("link"), py::arg("located") = py::none());
  module.def("graph", &GraphOf, py::arg("design"));
  // The shortest taxi path as [(link id, from id, to id, length_m)], or None. A prepared `network` is what `graph` answers.
  module.def(
      "taxi_path",
      [](const Json& design, const std::string& start, const std::string& goal, const std::optional<py::dict>& network) {
        const VertiportDesign drawn = VertiportDesign::FromRecord(design);
        const auto path = (network && !network->empty() ? NetworkFrom(drawn, *network) : TaxiNetwork(drawn)).Path(start, goal);
        std::optional<std::vector<std::tuple<std::string, std::string, std::string, double>>> legs;
        if (path) {
          legs.emplace();
          for (const models::TaxiLeg& leg : *path) legs->emplace_back(leg.link, leg.from, leg.to, leg.length_m);
        }
        return legs;
      },
      py::arg("design"), py::arg("start"), py::arg("goal"), py::arg("network") = py::none());
  module.def(
      "bounds",
      [](const Json& design, std::optional<double> margin_m) {
        const models::DeckRectangle box = models::BoundsOf(VertiportDesign::FromRecord(design), margin_m);
        return std::vector<double>{box.min_x, box.min_y, box.max_x, box.max_y};
      },
      py::arg("design"), py::arg("margin_m") = py::none());
  module.def(
      "check",
      [](const Json& design) {
        Json::List findings;
        for (const models::DesignFinding& finding : models::CheckDesign(VertiportDesign::FromRecord(design)))
          findings.push_back(finding.ToRecord());
        return Json(std::move(findings));
      },
      py::arg("design"));
  module.def(
      "from_layout",
      [](const Json& layout, const Json& name) { return models::DesignFromLayoutRecord(layout, name).ToRecord(); },
      py::arg("layout"), py::arg("name") = Json(models::kDefaultDesignName));
  module.def(
      "clear_bearings",
      [](const Json& design) { return models::WithClearBearings(VertiportDesign::Validated(design)).ToRecord(); },
      py::arg("design"));
  module.def(
      "template",
      [](const Json& pattern, const Json& stands, const Json& fatos, const Json& vehicle_d_m, const Json& name) {
        return models::DesignFromTemplate(Json::Object({{"pattern", pattern},
                                                        {"stands", stands},
                                                        {"fatos", fatos},
                                                        {"vehicle_d_m", vehicle_d_m},
                                                        {"name", name}}))
            .ToRecord();
      },
      py::arg("pattern") = Json("row"), py::arg("stands") = Json(4), py::arg("fatos") = Json(1),
      py::arg("vehicle_d_m") = Json(12.0), py::arg("name") = Json(models::kDefaultDesignName));
  module.def("describe", &models::DesignOptions);
  module.def(
      "layout",
      [](const Json& design) {
        Json layout;
        {
          const py::gil_scoped_release release;
          layout = models::LayoutOf(VertiportDesign::Validated(design)).ToRecord();
        }
        return layout;
      },
      py::arg("design"));
  module.def(
      "terminal_storey",
      [](const Json& design, const std::optional<Json>& drawn) {
        if (drawn && drawn->Truthy())
          if (const Json* const own = drawn->Find("terminal"); own && own->Truthy()) return *own;
        const auto storey =
            models::PassengerStoreyOf(drawn && drawn->Truthy() ? models::GeneratedLayout::FromRecord(*drawn)
                                                               : models::LayoutOf(VertiportDesign::Validated(design)));
        return storey ? storey->ToRecord() : Json();
      },
      py::arg("design"), py::arg("drawn") = py::none());
  module.def(
      "ring_reaches",
      [](const std::vector<Pair>& ring, const Pair& a, const Pair& b, double clearance) {
        std::vector<DeckPoint> corners;
        for (const Pair& point : ring) corners.push_back(PointOf(point));
        return models::RingReaches(corners, PointOf(a), PointOf(b), clearance);
      },
      py::arg("ring"), py::arg("a"), py::arg("b"), py::arg("clearance"));
  module.def(
      "links_meet",
      [](const Json& a, const Json& b, const Json& c, const Json& d) {
        return models::LinksMeet(PointOf(a), PointOf(b), PointOf(c), PointOf(d));
      },
      py::arg("a"), py::arg("b"), py::arg("c"), py::arg("d"));
}
