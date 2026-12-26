#pragma once

// The ways through a drawn network as Python reads them.

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <vector>

#include "aerodt/models/route_design.hpp"

namespace aerodt::communication::python {

// {'nodes': [end id], 'legs': [(link id, from, to, length_m, segment)], 'distance_m', 'time_s'}
[[nodiscard]] inline pybind11::dict PathRecord(const models::RouteGraph& graph, const models::RoutePath& path) {
  pybind11::list ends, legs;
  for (const std::size_t end : path.ends) ends.append(graph.Ends()[end].id);
  for (const models::RouteLeg& leg : path.legs)
    legs.append(pybind11::make_tuple(graph.LinkIds()[leg.link], graph.Ends()[leg.from].id, graph.Ends()[leg.to].id,
                                     leg.length_m, models::NameOf(leg.segment)));
  pybind11::dict record;
  record["nodes"] = std::move(ends);
  record["legs"] = std::move(legs);
  record["distance_m"] = path.distance_m;
  record["time_s"] = path.time_s;
  return record;
}

[[nodiscard]] inline pybind11::list PathRecords(const models::RouteGraph& graph, const std::vector<models::RoutePath>& paths) {
  pybind11::list records;
  for (const models::RoutePath& path : paths) records.append(PathRecord(graph, path));
  return records;
}

}  // namespace aerodt::communication::python
