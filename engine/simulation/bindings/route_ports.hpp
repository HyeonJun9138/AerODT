#pragma once

// Vertiports of a drawn network as Python hands them to the ground and the fleet of a study: only what is drawn on their
// decks and how many stands they have is read, so those of tests need nothing else.

#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/engine/simulation/route_fleet.hpp"
#include "aerodt/engine/simulation/route_surface.hpp"
#include "aerodt/models/route_design.hpp"

namespace aerodt::engine::simulation::bindings {

[[nodiscard]] inline models::StudyVertiport PortWithDeck(const py::dict& port) {
  const auto text = [](const py::handle& record, const char* key) { return record[key].cast<std::string>(); };
  models::StudyVertiport drawn;
  drawn.id = port.contains("id") ? text(port, "id") : std::string();
  drawn.stands = port.contains("stands") ? port["stands"].cast<int>() : 0;
  if (port.contains("fatos"))
    for (const py::handle fato : port["fatos"]) drawn.fatos.push_back({text(fato, "id"), models::PadRole::kBoth});
  if (!port.contains("deck")) return drawn;
  const py::object deck = port["deck"];
  drawn.deck_saved = port.contains("deck_kind") && text(port, "deck_kind") == "saved";
  models::DeckOutline& outline = drawn.deck.emplace();
  const auto pads = [&](const char* key) {
    std::vector<models::OutlinedPad> list;
    for (const py::handle pad : deck[key])
      list.push_back({text(pad, "id"), {}, pad.contains("radius_m") ? pad["radius_m"].cast<double>() : 0.0});
    return list;
  };
  outline.fatos = pads("fatos");
  outline.gates = pads("gates");
  for (const py::handle node : deck["nodes"]) outline.nodes.push_back({text(node, "id"), models::DeckNodeKind::kJunction, {}});
  for (const py::handle edge : deck["edges"]) {
    models::OutlinedEdge& drawn_edge = outline.edges.emplace_back();
    drawn_edge.id = text(edge, "id");
    drawn_edge.from = text(edge, "from");
    drawn_edge.to = text(edge, "to");
    drawn_edge.one_way = text(edge, "direction") != "both";
    for (const py::handle point : edge["points_m"])
      drawn_edge.points.push_back({point[py::int_(0)].cast<double>(), point[py::int_(1)].cast<double>()});
  }
  return drawn;
}

// `gate_ids(port)`
[[nodiscard]] inline std::vector<std::string> StandNamesOf(const py::handle& port) {
  const auto count = port["stands"].cast<py::ssize_t>();
  std::vector<std::string> names;
  if (port.contains("deck")) {
    for (const py::handle gate : port["deck"]["gates"]) {
      if (static_cast<py::ssize_t>(names.size()) >= count) break;
      names.push_back(gate["id"].cast<std::string>());
    }
  } else {
    for (py::ssize_t i = 0; i < count; ++i) names.push_back("G" + std::to_string(i + 1));
  }
  return names;
}

[[nodiscard]] inline std::vector<FleetPort> FleetPortsFrom(const py::handle& network) {
  std::vector<FleetPort> ports;
  for (const py::handle port : network["vertiports"]) ports.push_back({port["id"].cast<std::string>(), StandNamesOf(port)});
  return ports;
}

}  // namespace aerodt::engine::simulation::bindings
