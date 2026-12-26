#pragma once

// The route network and the ways through it as Python knows them: plain dicts and lists.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <algorithm>
#include <cstddef>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/models/network_records.hpp"
#include "aerodt/models/route_network.hpp"

namespace aerodt::communication::python {

// No network at all is refused as Python refuses to look into None: AttributeError.
inline void RefuseMissingNetwork(pybind11::handle network) { static_cast<void>(pybind11::getattr(network, "get")); }

// The network of a dict, read once and kept for the last few of them. The store hands a network out whole and never edits
// it in place (an edit on the map is a new dict), so the same object is the same network. A day's load plans seven hundred
// routes against one, and a timetable a thousand. Only with the GIL.
[[nodiscard]] inline std::shared_ptr<const models::RouteNetwork> NetworkOf(pybind11::handle record) {
  // A list of the network and how long it is: a test may have added a link to it.
  struct Part {
    explicit Part(const std::optional<PythonRecord>& list)
        : value(list ? list->Share() : pybind11::object()),
          size(value && PyList_Check(value.ptr()) ? PyList_GET_SIZE(value.ptr()) : 0) {}
    [[nodiscard]] bool Same(const Part& other) const { return value.is(other.value) && size == other.size; }

    pybind11::object value;
    Py_ssize_t size;
  };
  struct Kept {
    explicit Kept(pybind11::handle dict)
        : record(pybind11::reinterpret_borrow<pybind11::object>(dict)),
          nodes(PythonRecord(dict).Find("nodes")),
          pads(PythonRecord(dict).Find("fatos")),
          links(PythonRecord(dict).Find("links")) {}
    [[nodiscard]] bool Same(const Kept& other) const {
      return record.is(other.record) && nodes.Same(other.nodes) && pads.Same(other.pads) && links.Same(other.links);
    }

    pybind11::object record;
    Part nodes, pads, links;
    std::shared_ptr<const models::RouteNetwork> network;
  };
  constexpr std::size_t kMostKept = 4;
  static auto& kept = *new std::vector<Kept>();  // never taken down: Python would be gone by then

  if (!PyDict_Check(record.ptr())) RefuseMissingNetwork(record);
  Kept asked(record);
  const auto known = std::find_if(kept.begin(), kept.end(), [&](const Kept& entry) { return entry.Same(asked); });
  if (known != kept.end()) return known->network;
  asked.network = std::make_shared<const models::RouteNetwork>(models::network_records::NetworkOf(PythonRecord(record)));
  if (kept.size() == kMostKept) kept.erase(kept.begin());
  kept.push_back(std::move(asked));
  return kept.back().network;
}

// The places of a way in the three lists that every record of one has.
struct WayFace {
  explicit WayFace(const std::vector<models::AirWaypoint>& waypoints)
      : nodes(waypoints.size()), points(waypoints.size()), ground(waypoints.size()) {
    for (std::size_t i = 0; i < waypoints.size(); ++i) {
      const models::AirWaypoint& place = waypoints[i];
      nodes[i] = place.id;
      points[i] = pybind11::make_tuple(place.latitude_deg, place.longitude_deg);
      pybind11::dict height;
      height["altitude_m"] = place.altitude_m;
      height["datum"] = place.datum.Text();
      height["kind"] = place.pad ? "fato" : "node";
      height["name"] = place.name;
      ground[i] = height;
    }
  }

  pybind11::list nodes;
  pybind11::list points;  // (latitude, longitude)
  pybind11::list ground;  // {altitude_m, datum, kind, name}
};

// `scheduled_route.resolve`'s answer: {nodes, points, ground, links, distance_m, supplied, direct, provisional_waypoints}. With
// the record of the network a drawn link tells its own width and name; without it, only what the way knows.
[[nodiscard]] inline pybind11::dict ResolvedPathRecord(const models::ResolvedAirPath& path, pybind11::handle network = {}) {
  const WayFace way(path.waypoints);
  pybind11::list links(path.links.size());
  for (std::size_t i = 0; i < path.links.size(); ++i) {
    const models::AirPathLink& flown = path.links[i];
    pybind11::dict link;
    link["from"] = way.nodes[i];
    link["to"] = way.nodes[i + 1];
    link["segment"] = flown.segment;
    link["width_m"] = flown.width_m;
    link["source"] = "supplied-flight-plan";
    link["network_link"] = pybind11::none();
    if (flown.drawn && network) {
      const PythonRecord drawn = PythonRecord(network).At("links").At(*flown.drawn);
      if (const auto width = drawn.Find("width_m"); width && width->Truthy()) link["width_m"] = width->Value();
      if (const auto id = drawn.Find("id")) link["network_link"] = id->Value();
    }
    links[i] = link;
  }
  pybind11::dict record;
  record["nodes"] = way.nodes;
  record["points"] = way.points;
  record["ground"] = way.ground;
  record["links"] = links;
  record["distance_m"] = path.distance_m;
  record["supplied"] = true;
  record["direct"] = false;
  record["provisional_waypoints"] = path.provisional_waypoints;
  return record;
}

// `flight_plan.air_path`'s and `scheduled_route.resolve`'s answer read back. Of its links only the segment is looked at, and
// the lists may have been changed by whoever got it.
[[nodiscard]] inline models::ResolvedAirPath AirPathFrom(const PythonRecord& record) {
  const PythonRecord nodes = record.At("nodes");
  const PythonRecord points = record.At("points");
  const PythonRecord ground = record.At("ground");
  models::ResolvedAirPath path;
  path.waypoints.reserve(nodes.Size());
  for (std::size_t i = 0; i < nodes.Size(); ++i) {
    const PythonRecord point = points.At(i);
    const PythonRecord height = ground.At(i);
    models::AirWaypoint place;
    place.id = std::string(nodes.At(i).AsText());
    place.name = std::string(height.At("name").AsText());
    place.latitude_deg = point.At(std::size_t{0}).AsReal();
    place.longitude_deg = point.At(std::size_t{1}).AsReal();
    place.altitude_m = height.At("altitude_m").AsReal();
    place.datum = models::HeightDatum::FromText(height.At("datum").AsText());
    path.waypoints.push_back(std::move(place));
  }
  const PythonRecord links = record.At("links");
  path.links.reserve(links.Size());
  for (std::size_t i = 0; i < links.Size(); ++i) {
    const auto segment = links.At(i).Find("segment");
    path.links.emplace_back().segment = segment && segment->IsText() ? std::string(segment->AsText()) : std::string();
  }
  return path;
}

}  // namespace aerodt::communication::python
