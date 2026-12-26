#include "aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "unpacked.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;
using analysis::Building;
using analysis::DeckDisc;
using analysis::GroundPoint;
using analysis::ObstacleField;
using analysis::RouteHeights;

namespace {

using BuildingPointer = ObstacleField::BuildingPointer;

// Python is handed the objects themselves; what it sees of them is read-only.
[[nodiscard]] std::shared_ptr<Building> Handed(const BuildingPointer& building) {
  return std::const_pointer_cast<Building>(building);
}

[[nodiscard]] std::vector<std::shared_ptr<Building>> Handed(const std::vector<BuildingPointer>& buildings) {
  std::vector<std::shared_ptr<Building>> handed;
  for (const auto& building : buildings) handed.push_back(Handed(building));
  return handed;
}

// (north, east) in any sequence; what comes behind them, a height, is not read.
[[nodiscard]] GroundPoint PlaceOf(py::handle point) {
  const auto entry = [&](Py_ssize_t index) {
    PyObject* const value = PySequence_GetItem(point.ptr(), index);
    if (!value) throw py::error_already_set();
    return analysis::RealOf(py::reinterpret_steal<py::object>(value));
  };
  const double north_m = entry(0);
  return {north_m, entry(1)};
}

[[nodiscard]] std::vector<GroundPoint> PlacesOf(const py::object& points) {
  std::vector<GroundPoint> places;
  for (const py::handle point : points) places.push_back(PlaceOf(point));
  return places;
}

[[nodiscard]] py::tuple TupleOf(const GroundPoint& place) { return py::make_tuple(place.north_m, place.east_m); }
[[nodiscard]] py::tuple TupleOf(const DeckDisc& deck) { return py::make_tuple(deck.north_m, deck.east_m, deck.radius_m); }

[[nodiscard]] std::vector<DeckDisc> DecksOf(const py::object& decks) {
  std::vector<DeckDisc> discs;
  for (const py::handle deck : decks) {
    const auto [north, east, radius] = analysis::Unpacked<3>(deck);
    discs.push_back({analysis::RealOf(north), analysis::RealOf(east), analysis::RealOf(radius)});
  }
  return discs;
}

constexpr auto Tuple = [](const auto& item) { return TupleOf(item); };

template <typename Items, typename Value>
[[nodiscard]] py::list ListOf(const Items& items, Value&& value) {
  py::list result(items.size());
  for (std::size_t i = 0; i < items.size(); ++i) result[i] = value(items[i]);
  return result;
}

// {} for a field made by hand, {missing} without a file, else what the file says of itself.
[[nodiscard]] Json RecordOf(const std::optional<analysis::BuildingSource>& source) {
  if (!source) return Json::Object();
  if (source->missing) return Json::Object({{"missing", true}});
  return Json::Object({{"source", source->source}, {"fetched", source->fetched}, {"corridor_m", source->corridor_m},
                       {"covered", source->covered}});
}

[[nodiscard]] std::optional<analysis::BuildingSource> SourceFrom(const Json& record) {
  if (!record.Truthy()) return std::nullopt;
  return analysis::BuildingSource{record.Flag("missing"), record.TextOr("source", ""), record.TextOr("fetched", ""),
                                  record.RealOr("corridor_m", 0.0), record.Flag("covered")};
}

[[nodiscard]] ObstacleField FieldFrom(const py::object& buildings, const py::object& decks, const Json& source) {
  std::vector<BuildingPointer> kept;
  for (const py::handle building : buildings) {
    if (building.is_none()) throw py::type_error("a building is missing");
    kept.push_back(building.cast<std::shared_ptr<Building>>());
  }
  return ObstacleField(kept, DecksOf(decks), SourceFrom(source));
}

void BindField(py::module_& module) {
  py::class_<Building, std::shared_ptr<Building>>(module, "Building")
      .def(py::init([](double top_m, std::string name, const py::object& ring) {
        return Building(top_m, std::move(name), PlacesOf(ring));
      }), py::arg("top"), py::arg("name"), py::arg("ring"))
      .def_readonly("top", &Building::top_m)
      .def_readonly("name", &Building::name)
      .def_property_readonly("ring", [](const Building& building) { return ListOf(building.ring, Tuple); })
      .def_property_readonly("box", [](const Building& building) {
        return py::make_tuple(building.low.north_m, building.low.east_m, building.high.north_m, building.high.east_m);
      })
      .def("distance", [](const Building& building, double n, double e) { return building.Distance({n, e}); },
           py::arg("n"), py::arg("e"));

  py::class_<ObstacleField, std::shared_ptr<ObstacleField>>(module, "ObstacleField")
      .def(py::init(&FieldFrom), py::arg("buildings"), py::arg("decks") = py::tuple(), py::arg("source") = py::none())
      .def_property_readonly("source", [](const ObstacleField& field) { return RecordOf(field.Source()); })
      .def_property_readonly("decks", [](const ObstacleField& field) { return ListOf(field.Decks(), Tuple); })
      .def_property_readonly("buildings", [](const ObstacleField& field) { return Handed(field.Buildings()); })
      .def_property_readonly("cleared", &ObstacleField::Cleared)
      .def("__len__", [](const ObstacleField& field) { return field.Buildings().size(); })
      .def("near", [](const ObstacleField& field, double n, double e, double radius) {
        return py::iter(py::cast(Handed(field.Near({n, e}, radius))));
      }, py::arg("n"), py::arg("e"), py::arg("radius"))
      .def("highest", [](const ObstacleField& field, double n, double e, double radius) {
        return Handed(field.Highest({n, e}, radius));
      }, py::arg("n"), py::arg("e"), py::arg("radius"))
      .def("top_near", [](const ObstacleField& field, double n, double e, double radius) {
        return field.TopNear({n, e}, radius);
      }, py::arg("n"), py::arg("e"), py::arg("radius"))
      .def("hit", [](const ObstacleField& field, double n, double e, double height) {
        return Handed(field.Hit({n, e}, height));
      }, py::arg("n"), py::arg("e"), py::arg("height"))
      .def("on_deck", [](const ObstacleField& field, double n, double e) { return field.OnDeck({n, e}); },
           py::arg("n"), py::arg("e"));

  py::class_<analysis::RouteBuildings>(module, "RouteBuildings")
      .def(py::init([](const Json& document) { return analysis::RouteBuildings::FromRecord(document); }), py::arg("document"));
  module.def("route_field", [](const analysis::RouteBuildings& kept, double latitude_deg, double longitude_deg,
                               std::pair<double, double> metres_per_degree, const py::object& route, const py::object& decks) {
    const analysis::SiteFrame frame{latitude_deg, longitude_deg, metres_per_degree.first, metres_per_degree.second};
    const auto places = PlacesOf(route);
    auto discs = DecksOf(decks);
    const py::gil_scoped_release unlocked;
    return analysis::RouteField(kept, frame, places, std::move(discs));
  }, py::arg("kept"), py::arg("latitude"), py::arg("longitude"), py::arg("metres_per_degree"), py::arg("route"), py::arg("decks"));
}

void BindHeights(py::module_& module) {
  using Station = RouteHeights::Station;
  const auto each = [](auto value) {
    return [value](const RouteHeights& heights) { return ListOf(heights.Stations(), value); };
  };
  py::class_<RouteHeights, std::shared_ptr<RouteHeights>>(module, "RouteHeights")
      .def(py::init([](std::shared_ptr<ObstacleField> field, const py::object& track, double descent_slope, double climb_slope,
                       double side, double clearance, double approach_length_m, double approach_side_m) {
        const auto places = PlacesOf(track);
        const py::gil_scoped_release unlocked;
        return RouteHeights(std::move(field), places,
                            {descent_slope, climb_slope, side, clearance, approach_length_m, approach_side_m});
      }), py::arg("field").none(false), py::arg("track"), py::arg("descent_slope"),
           py::arg("climb_slope") = analysis::kClimbSlope, py::arg("side") = analysis::kWingSideM,
           py::arg("clearance") = analysis::kClearanceM, py::kw_only(), py::arg("approach_length_m") = 0.0,
           py::arg("approach_side_m") = analysis::kWingSideM)
      .def_property_readonly("field", [](const RouteHeights& heights) {
        return std::const_pointer_cast<ObstacleField>(heights.Field());
      })
      .def_property_readonly("length", &RouteHeights::LengthM)
      .def_property_readonly("points", [](const RouteHeights& heights) { return ListOf(heights.Points(), Tuple); })
      .def_property_readonly("cumulative", &RouteHeights::CumulativeM)
      .def_property_readonly("stations", each([](const Station& station) { return station.along_m; }))
      .def_property_readonly("floor", each([](const Station& station) { return station.floor_m; }))
      .def_property_readonly("tops", each([](const Station& station) { return py::cast(Handed(station.tallest)); }))
      .def_property_readonly("safe", each([](const Station& station) { return station.safe_m; }))
      .def_property_readonly("remaining", each([](const Station& station) { return station.remaining_m; }))
      .def("at", [](const RouteHeights& heights, double s) { return TupleOf(heights.At(s)); }, py::arg("s"))
      .def("safe_at", &RouteHeights::SafeAt, py::arg("s"))
      .def("highest_between", &RouteHeights::HighestBetween, py::arg("s0"), py::arg("s1"))
      .def("remaining_at", &RouteHeights::RemainingAt, py::arg("s"))
      .def("project", [](const RouteHeights& heights, double n, double e, std::optional<double> hint, double window) {
        return heights.Project({n, e}, hint, window);
      }, py::arg("n"), py::arg("e"), py::arg("hint") = py::none(), py::arg("window") = 600.0)
      .def("summary", [](const RouteHeights& heights) {
        return ListOf(heights.Summary(), [](const analysis::TallBuilding& building) { return building.ToRecord(); });
      });

  module.def("hover_floor", [](const ObstacleField& field, double n, double e, double goal_n, double goal_e, double side,
                               double clearance, double step) {
    return analysis::HoverFloor(field, {n, e}, {goal_n, goal_e}, side, clearance, step);
  }, py::arg("field"), py::arg("n"), py::arg("e"), py::arg("goal_n"), py::arg("goal_e"), py::arg("side") = analysis::kHoverSideM,
     py::arg("clearance") = analysis::kClearanceM, py::arg("step") = 10.0);
}

}  // namespace

AERODT_PYTHON_BINDING(route_obstacles) {
  module.attr("CORRIDOR_M") = analysis::kCorridorM;
  module.attr("CLEARANCE_M") = analysis::kClearanceM;
  module.attr("WING_SIDE_M") = analysis::kWingSideM;
  module.attr("HOVER_SIDE_M") = analysis::kHoverSideM;
  module.attr("CLIMB_SLOPE") = analysis::kClimbSlope;
  module.attr("CONVERSION_CLIMB_MPS") = analysis::kConversionClimbMps;
  module.attr("STEP_M") = analysis::kHeightStepM;
  module.attr("DECK_MARGIN_M") = analysis::kDeckMarginM;
  module.attr("GRID_M") = analysis::kGridM;
  module.def("climb_slope", &analysis::ClimbSlope, py::arg("cruise_mps"));
  module.def("segment_distance", [](const py::object& point, const py::object& a, const py::object& b) {
    return analysis::NearestOnSegment(PlaceOf(point), PlaceOf(a), PlaceOf(b)).distance_m;
  }, py::arg("point"), py::arg("a"), py::arg("b"));
  // Of the site only the corners' places are read.
  module.def("route_polyline", [](const py::object& site) {
    std::vector<analysis::RouteCorner> corners;
    for (const py::handle corner : py::object(site["route"]["corners"])) {
      const double north_m = analysis::RealOf(corner["north_m"]);
      corners.emplace_back().place = {north_m, analysis::RealOf(corner["east_m"])};
    }
    return ListOf(analysis::RoutePolyline(corners), Tuple);
  }, py::arg("site"));
  module.def("deck_disc", [](double north_m, double east_m, const Json& platform) {
    return TupleOf(DeckDisc::FromPlatform({north_m, east_m}, platform));
  }, py::arg("north_m"), py::arg("east_m"), py::arg("platform"));
  BindField(module);
  BindHeights(module);
}
