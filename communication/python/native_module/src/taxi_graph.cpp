#include "aerodt/communication/python/taxi_graph.hpp"

#include <string>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;
using engine::contracts::TaxiEdge;
using engine::contracts::TaxiGraph;
using engine::contracts::TaxiNode;

[[nodiscard]] std::string NameOf(py::handle value) { return py::str(value).cast<std::string>(); }

// Stands and pads are known by a text; a number is not the node with the same digits.
void ReadEndpoints(py::handle listed, std::vector<std::string>& identifiers) {
  static const Key kId("id");
  if (!Truthy(listed)) return;
  for (const py::handle item : py::iter(listed)) {
    const py::object identifier = FieldIf(item, kId);
    if (identifier && py::isinstance<py::str>(identifier)) identifiers.push_back(NameOf(identifier));
  }
}

[[nodiscard]] py::list Named(const std::vector<std::string>& identifiers) {
  py::list items;
  for (const std::string& identifier : identifiers) {
    py::dict item;
    item["id"] = identifier;
    items.append(item);
  }
  return items;
}

}  // namespace

TaxiGraph ToTaxiGraph(py::handle layout) {
  static const Key kId("id"), kPosition("position_m"), kFrom("from"), kTo("to"), kLength("length_m"), kDirection("direction");
  TaxiGraph graph;
  if (!Truthy(layout)) return graph;
  for (const py::handle item : py::iter(layout.attr("get")("nodes", py::tuple()))) {
    const py::object identifier = FieldIf(item, kId);
    if (!Truthy(identifier)) continue;
    const py::object position = FieldIf(item, kPosition);
    if (!Truthy(position) || py::len(position) != 2) continue;
    // Authored layout coordinates are east/north; ground authority uses north/east to match its observation frame.
    const Items east_north(position);
    graph.nodes.push_back({NameOf(identifier), {Real(east_north[1]), Real(east_north[0])}});
  }
  for (const py::handle item : py::iter(layout.attr("get")("edges", py::tuple()))) {
    const py::object from = FieldIf(item, kFrom);
    const py::object to = FieldIf(item, kTo);
    if (!Truthy(from) || !Truthy(to)) continue;
    TaxiEdge edge{NameOf(from), NameOf(to), {}, false};
    if (const py::object length = FieldIf(item, kLength); Truthy(length)) edge.length_m = py::float_(length).cast<double>();
    if (const py::object direction = FieldIf(item, kDirection)) edge.forward_only = direction.equal(py::str("forward"));
    graph.edges.push_back(std::move(edge));
  }
  ReadEndpoints(layout.attr("get")("gates"), graph.gate_ids);
  ReadEndpoints(layout.attr("get")("fatos"), graph.fato_ids);
  return graph;
}

py::dict FromTaxiGraph(const TaxiGraph& graph) {
  py::list nodes, edges;
  for (const TaxiNode& node : graph.nodes) {
    py::dict item;
    item["id"] = node.id;
    item["position_m"] = py::make_tuple(node.point_m.east_m, node.point_m.north_m);
    nodes.append(item);
  }
  for (const TaxiEdge& edge : graph.edges) {
    py::dict item;
    item["from"] = edge.from;
    item["to"] = edge.to;
    if (edge.length_m) item["length_m"] = *edge.length_m;
    item["direction"] = edge.forward_only ? "forward" : "both";
    edges.append(item);
  }
  py::dict layout;
  layout["nodes"] = nodes;
  layout["edges"] = edges;
  layout["gates"] = Named(graph.gate_ids);
  layout["fatos"] = Named(graph.fato_ids);
  return layout;
}

}  // namespace aerodt::communication::python
