// The campus traffic as the flights, the capture tools and the tests know it: rows are dicts, points are tuples.
#include "aerodt/engine/simulation/campus_street_traffic.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/shared_face.hpp"
#include "aerodt/communication/python/street_actor_rows.hpp"

using namespace aerodt::engine::simulation;

namespace {

using namespace aerodt::communication::python;

// ---- what Python hands over ----

GroundPoint PointFrom(py::handle source) {
  const Items values(source);
  if (values.Size() > 2) throw std::invalid_argument("too many values to unpack (expected 2)");
  if (values.Size() < 2)
    throw std::invalid_argument("not enough values to unpack (expected 2, got " + std::to_string(values.Size()) + ")");
  return {Real(values[0]), Real(values[1])};
}

std::vector<GroundPoint> PointsFrom(py::handle source) {
  const Items items(source);
  std::vector<GroundPoint> points(items.Size());
  for (std::size_t i = 0; i < points.size(); ++i) points[i] = PointFrom(items[i]);
  return points;
}

GroundPoint AreaFrom(py::handle area) {
  static const Key kNorth("north_m"), kEast("east_m");
  const double north = Real(Field(area, kNorth));
  return {north, Real(Field(area, kEast))};
}

// The part of the campus map a scene needs. A way is read no further than its road users need it: a flight of steps has no
// width that matters.
CampusStreets StreetsFrom(py::handle site, const StreetScene& scene) {
  static const Key kPaths("paths"), kKind("kind"), kPoints("points"), kOsm("osm"), kWidth("width_m"),
      kShuttle("parking_shuttle"), kOffset("lane_offset_m"), kSpeed("speed_mps"), kInitialTime("initial_time_s");
  CampusStreets streets;
  const py::object paths = Field(site, kPaths);
  const Items ways(paths);
  if (!scene.lakeside && !scene.landing_route) {
    for (std::size_t i = 0; i < ways.Size(); ++i) {
      CampusWay way{.kind = WayKindOf(Text(Field(ways[i], kKind)))};
      if (way.kind == WayKind::kOther) continue;
      way.points = PointsFrom(Field(ways[i], kPoints));
      if (!HasRoadUsers(way)) continue;
      way.osm = Text(Field(ways[i], kOsm));
      way.width_m = Real(Field(ways[i], kWidth));
      streets.ways.push_back(std::move(way));
    }
    return streets;
  }
  const std::string_view shore = scene.landing_route ? kLandingShoreWay : kLakesideShoreWay;
  std::size_t at = 0;
  while (at < ways.Size() && Text(Field(ways[at], kOsm)) != shore) ++at;
  if (at == ways.Size()) throw py::stop_iteration();  // what the search for the way ended with
  streets.ways.push_back({.osm = std::string(shore), .points = PointsFrom(Field(ways[at], kPoints))});
  streets.ways.back().width_m = Real(Field(ways[at], kWidth));
  if (scene.parking_pass) {
    const py::object shuttle = Field(site, kShuttle);
    ParkingShuttle& bus = streets.parking_shuttle.emplace();
    bus.lane_offset_m = Real(Field(shuttle, kOffset));
    bus.points = PointsFrom(Field(shuttle, kPoints));
    bus.speed_mps = Real(Field(shuttle, kSpeed));
    bus.initial_time_s = Real(Field(shuttle, kInitialTime));
  }
  return streets;
}

std::vector<AirProfile> ProfilesFrom(py::handle source) {
  const Items items(source);
  std::vector<AirProfile> profiles;
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const auto [start, speed, height, side] = py::cast<std::tuple<double, double, double, double>>(items[i]);
    profiles.push_back({start, speed, height, side});
  }
  return profiles;
}

// ---- what Python gets ----

std::tuple<double, double> PointFace(const GroundPoint& point) { return {point.north_m, point.east_m}; }
std::vector<std::tuple<double, double>> PointFaces(const std::vector<GroundPoint>& points) {
  std::vector<std::tuple<double, double>> faces;
  for (const GroundPoint& point : points) faces.push_back(PointFace(point));
  return faces;
}

// Who is on the streets does not change. The two lists of them, which tests look into, are therefore made once and stay with the
// traffic, so that a lane or a motion in them is the same object every time it is asked for.
template <typename Make>
py::object MadeOnce(const std::shared_ptr<CampusStreetTraffic>& traffic, const char* name, const Make& make) {
  const py::dict notes = NotesOf(traffic);
  if (!notes.contains(name)) notes[name] = make(*traffic);
  return notes[name];
}

py::list TravellersFace(const CampusStreetTraffic& traffic) {
  py::list all;
  for (const StreetTraveller& traveller : traffic.Travellers())
    all.append(py::make_tuple(traveller.id, NameOf(traveller.kind), std::const_pointer_cast<StreetCircuit>(traveller.lane),
                              traveller.speed_mps, traveller.offset_m));
  return all;
}

py::dict MotionFace(const CampusStreetTraffic& traffic) {
  py::dict all;
  for (const StreetTraveller& traveller : traffic.Travellers())
    if (traveller.motion)
      all[py::str(traveller.id)] =
          py::make_tuple(std::const_pointer_cast<StreetMotion>(traveller.motion), traveller.clock_s, traveller.gap_m);
  return all;
}

py::set HeldFace(const CampusStreetTraffic& traffic) {
  py::set all;
  for (const StreetTraveller& traveller : traffic.Travellers())
    if (traveller.held) all.add(traveller.id);
  return all;
}

}  // namespace

AERODT_PYTHON_BINDING(campus_street_traffic, "street_actor_motion") {
  module.def(
      "cut_corners",
      [](const py::object& points, double sharp, double reach) {
        return PointFaces(CutCorners(PointsFrom(points), sharp, reach));
      },
      py::arg("points"), py::arg("sharp") = kSharpBendRad, py::arg("reach") = kCornerReachM);
  module.def(
      "mark_ends", [](const py::object& points, double reach) { return PointFaces(MarkEnds(PointsFrom(points), reach)); },
      py::arg("points"), py::arg("reach"));

  auto circuit = py::class_<StreetCircuit, ClosedLane, std::shared_ptr<StreetCircuit>>(module, "StreetCircuit");
  circuit
      .def(py::init([](const py::object& way, const py::object& launch, double lane, std::optional<double> turn_lane) {
             static const Key kPoints("points");
             return std::make_shared<StreetCircuit>(PointsFrom(Field(way, kPoints)), PointFrom(launch), lane, turn_lane);
           }),
           py::arg("way"), py::arg("launch"), py::arg("lane"), py::kw_only(), py::arg("turn_lane") = py::none())
      .def(
          "pose",
          [](const StreetCircuit& lane, double distance) {
            const StreetPose pose = lane.PoseAt(distance);
            return std::make_tuple(pose.place.north_m, pose.place.east_m, pose.heading_deg);
          },
          py::arg("distance"))
      .def("at_vertex", &StreetCircuit::AtVertex, py::arg("index"), py::arg("returning"))
      .def_property_readonly("points", [](const StreetCircuit& lane) { return PointFaces(lane.Points()); })
      .def_property_readonly("chainage", [](const StreetCircuit& lane) { return lane.Chainage(); })
      .def_property_readonly("vertices", &StreetCircuit::Vertices);
  circuit.attr("OPENING_M") = StreetCircuit::kOpeningM;

  py::class_<CampusAirTraffic, std::shared_ptr<CampusAirTraffic>>(module, "CampusAirTraffic")
      .def(py::init([](const py::object& points, const py::object& chainage, bool lakeside, const py::object& profiles) {
             if (py::len(points) == 0)
               (void)py::object(points[py::int_(0)]);  // an empty course is refused in Python's own words
             std::vector<double> along = Reals(chainage);
             const double course = along.empty() ? 0.0 : along.back();
             const auto fleet = !profiles.is_none() ? ProfilesFrom(profiles)
                              : lakeside            ? CampusAirTraffic::LakesideProfiles(course)
                                                    : CampusAirTraffic::BlockProfiles();
             return std::make_shared<CampusAirTraffic>(PointsFrom(points), std::move(along), fleet);
           }),
           py::arg("points"), py::arg("chainage"), py::kw_only(), py::arg("lakeside") = false, py::arg("profiles") = py::none())
      .def(
          "sample",
          [](const CampusAirTraffic& traffic, double time_s) {
            std::vector<StreetActor> actors;
            traffic.Sample(time_s, actors);
            return StreetActorRows(actors);
          },
          py::arg("time_s"));

  py::dict half_length, half_width;
  for (const VehicleHalfSize& vehicle : kVehicleHalfSizes) {
    half_length[py::cast(NameOf(vehicle.kind))] = vehicle.length_m;
    half_width[py::cast(NameOf(vehicle.kind))] = vehicle.width_m;
  }
  auto street = py::class_<CampusStreetTraffic, std::shared_ptr<CampusStreetTraffic>>(module, "CampusStreetTraffic");
  street
      .def(py::init([](const py::object& site, const py::object& launch, std::shared_ptr<CampusAirTraffic> air_traffic,
                       bool crossings, bool lakeside, bool parking_pass, bool landing_route) {
             const StreetScene scene{crossings, lakeside, parking_pass, landing_route};
             const CampusStreets streets = StreetsFrom(site, scene);
             const GroundPoint place = PointFrom(launch);
             const py::gil_scoped_release release;
             return std::make_shared<CampusStreetTraffic>(streets, place, std::move(air_traffic), scene);
           }),
           py::arg("site"), py::arg("launch"), py::arg("air_traffic") = py::none(), py::kw_only(), py::arg("crossings") = false,
           py::arg("lakeside") = false, py::arg("parking_pass") = false, py::arg("landing_route") = false)
      .def(
          "sample", [](const CampusStreetTraffic& traffic, double t) { return StreetActorRows(traffic.Sample(t)); }, py::arg("t"))
      .def(
          "follow",
          [](CampusStreetTraffic& traffic, const py::object& state) {
            static const Key kTime("time_s"), kNorth("north_m"), kEast("east_m"), kAltitude("altitude_m");
            if (!traffic.HoldsColumn()) return;
            const double altitude = Real(Field(state, kAltitude)), north = Real(Field(state, kNorth)),
                         east = Real(Field(state, kEast));
            traffic.Follow(Real(Field(state, kTime)), {north, east}, altitude);
          },
          py::arg("state"))
      .def("column_time", &CampusStreetTraffic::ColumnTime, py::arg("t"))
      .def_property_readonly("release_s", &CampusStreetTraffic::ReleaseTime)
      .def_property_readonly("held", &HeldFace)
      .def_property_readonly("travellers",
                             [](const std::shared_ptr<CampusStreetTraffic>& traffic) {
                               return MadeOnce(traffic, "travellers", TravellersFace);
                             })
      .def_property_readonly("motion", [](const std::shared_ptr<CampusStreetTraffic>& traffic) {
        return MadeOnce(traffic, "motion", MotionFace);
      });
  street.attr("HOLD_S") = CampusStreetTraffic::kHoldS;
  street.attr("RAMP_S") = CampusStreetTraffic::kRampS;
  street.attr("CLEAR_M") = CampusStreetTraffic::kClearM;
  street.attr("SWING_M") = CampusStreetTraffic::kSwingM;
  street.attr("HALF_LENGTH_M") = half_length;
  street.attr("HALF_WIDTH_M") = half_width;

  py::class_<CampusLandingTraffic, std::shared_ptr<CampusLandingTraffic>>(module, "CampusLandingTraffic")
      .def(py::init([](const py::object& area) { return std::make_shared<CampusLandingTraffic>(AreaFrom(area)); }),
           py::arg("area"))
      .def(
          "sample",
          [](const CampusLandingTraffic& traffic, std::optional<double> landing_s, std::optional<double> departure_s,
             double time_s) { return StreetActorRows(traffic.Sample(landing_s, departure_s, time_s)); },
          py::arg("landing_s"), py::kw_only(), py::arg("departure_s") = py::none(), py::arg("time_s") = 0.0)
      .def_property_readonly("north", [](const CampusLandingTraffic& traffic) { return traffic.Area().north_m; })
      .def_property_readonly("east", [](const CampusLandingTraffic& traffic) { return traffic.Area().east_m; });
  py::class_<CampusLandingRouteTraffic, CampusLandingTraffic, std::shared_ptr<CampusLandingRouteTraffic>>(
      module, "CampusLandingRouteTraffic")
      .def(py::init([](const py::object& area, const py::object& site, const py::object& launch) {
             const GroundPoint place = AreaFrom(area), start = PointFrom(launch);
             const CampusStreets streets = StreetsFrom(site, {.landing_route = true});
             const py::gil_scoped_release release;
             return std::make_shared<CampusLandingRouteTraffic>(place, streets, start);
           }),
           py::arg("area"), py::arg("site"), py::arg("launch"));
}
