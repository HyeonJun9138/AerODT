#include "aerodt/models/passenger_boarding.hpp"

#include <array>
#include <cstddef>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/models/boarding_records.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace records = aerodt::models::boarding_records;

using aerodt::communication::python::PythonRecord;
using models::BoardingDeck;
using models::DeckBox;
using models::DeckObstacles;
using models::DeckPoint;
using models::DeckRing;

namespace {

// ------------------------------------------------------------------------------------------ the caller's records

// Of a list, a tuple or anything else that can be walked through.
template <typename Item, typename Read>
[[nodiscard]] std::vector<Item> ItemsFrom(py::handle source, Read read) {
  const python::Items items(source);
  std::vector<Item> found;
  found.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) found.push_back(read(PythonRecord(items[i])));
  return found;
}

[[nodiscard]] DeckPoint PointFrom(py::handle point) { return records::PairOf<DeckPoint>(PythonRecord(point)); }

[[nodiscard]] std::vector<DeckPoint> PointsOf(const PythonRecord& points) {
  return records::ListOf<DeckPoint>(points, records::PairOf<DeckPoint, PythonRecord>);
}

[[nodiscard]] DeckBox BoxFrom(const PythonRecord& box) {
  return {box.At(std::size_t{0}).AsReal(), box.At(std::size_t{1}).AsReal(), box.At(std::size_t{2}).AsReal(), box.At(std::size_t{3}).AsReal()};
}

[[nodiscard]] std::vector<DeckBox> BoxesFrom(py::handle boxes) { return ItemsFrom<DeckBox>(boxes, BoxFrom); }

// None is no aircraft.
[[nodiscard]] std::vector<DeckRing> RingsFrom(py::handle rings) {
  return rings.is_none() ? std::vector<DeckRing>{} : ItemsFrom<DeckRing>(rings, PointsOf);
}

[[nodiscard]] DeckObstacles ObstaclesFrom(py::handle boxes, py::handle bounds) {
  return {BoxesFrom(boxes), BoxFrom(PythonRecord(bounds))};
}

[[nodiscard]] models::DeckAxes AxesOf(py::handle layout) {
  return models::DeckAxes(records::FrameOf(PythonRecord(layout).At("frame")));
}

// ------------------------------------------------------------------------------------------------ and the answers

using Pair = std::pair<double, double>;
using Quadruple = std::tuple<double, double, double, double>;

[[nodiscard]] Pair PairOf(DeckPoint point) { return {point.x_m, point.y_m}; }

[[nodiscard]] std::vector<Pair> PairsOf(const std::vector<DeckPoint>& points) {
  std::vector<Pair> pairs;
  pairs.reserve(points.size());
  for (const DeckPoint& point : points) pairs.push_back(PairOf(point));
  return pairs;
}

[[nodiscard]] Quadruple QuadrupleOf(const DeckBox& box) { return {box.min_x_m, box.min_y_m, box.max_x_m, box.max_y_m}; }

[[nodiscard]] py::tuple TuplesOf(const std::vector<DeckRing>& rings) {
  py::tuple outlines(rings.size());
  for (std::size_t i = 0; i < rings.size(); ++i) outlines[i] = py::tuple(py::cast(PairsOf(rings[i])));
  return outlines;
}

// ------------------------------------------------------------------------------------------------- the schedule

// The end of a taxi leg at the stand. Its points are [longitude, latitude, altitude, datum].
[[nodiscard]] models::StandTaxi TaxiAtStand(const PythonRecord& leg, bool alighting) {
  const PythonRecord path = leg.At("path");
  const std::size_t first = alighting ? path.Size() - 2 : 0;  // of too short a path there is no such point
  const PythonRecord from = path.At(first);
  const PythonRecord to = path.At(first + 1);
  const auto place = [](const PythonRecord& point) {
    return models::LonLat{point.At(std::size_t{0}).AsReal(), point.At(std::size_t{1}).AsReal()};
  };
  const py::handle datum = to.At(std::size_t{3}).Value();
  return {place(from), place(to), py::cast<std::optional<std::string>>(datum)};
}

// The aircraft waits for its passengers: all times of its ground motion, and the leg, move by as much.
void WaitForPassengers(py::handle leg, const models::BoardingSchedule& boarding) {
  const auto motion = PythonRecord(leg).Find("ground_motion");
  if (!motion || !motion->Truthy()) throw std::invalid_argument("boarding: 탑승 완료를 기다리는 지상 이동 시간표가 없습니다.");
  const py::object times = motion->Value()["times_s"];
  const double delay_s = models::TaxiDelay(boarding, times[py::int_(0)].cast<double>());
  const py::object delay = delay_s > 0 ? py::object(py::float_(delay_s)) : py::object(py::int_(0));  // whole numbers stay whole
  py::list later;
  for (const py::handle time : times) later.append(py::reinterpret_borrow<py::object>(time) + delay);
  motion->Value()["times_s"] = later;
  const py::object duration = leg["duration_s"];
  leg["duration_s"] = (duration + delay).attr("__round__")(1);
}

[[nodiscard]] py::object Prepare(py::handle layout, const std::optional<std::string>& gate, int count, py::handle taxi_leg, bool alighting,
                                 py::handle door, py::handle stand_position, std::optional<double> parked_heading) {
  if (count == 0 || !gate) return py::none();
  const auto deck = records::DeckAround(PythonRecord(layout), *gate);
  if (!deck || !deck->PointOf(*gate)) return py::none();
  models::BoardingRequest request;
  request.gate = *gate;
  request.count = count;
  request.alighting = alighting;
  request.taxi = TaxiAtStand(PythonRecord(taxi_leg), alighting);
  if (!stand_position.is_none()) {  // [longitude, latitude], and perhaps an altitude
    const PythonRecord place(stand_position);
    request.stand_position = models::LonLat{place.At(std::size_t{0}).AsReal(), place.At(std::size_t{1}).AsReal()};
  }
  request.parked_heading_deg = parked_heading;
  std::optional<models::BoardingSchedule> schedule;
  try {
    schedule = models::PrepareBoarding(*deck, door.is_none() ? models::AircraftDoor{} : records::DoorOf(PythonRecord(door)), request);
  } catch (const models::UnknownStand&) {
    throw py::stop_iteration();  // what the search for the stand ended with, and callers let pass
  }
  if (!alighting) WaitForPassengers(taxi_leg, *schedule);
  return python::FromJson(schedule->ToRecord());
}

// ------------------------------------------------------------------------------------------------------ the crew

[[nodiscard]] std::optional<models::CrewRole> RoleOf(std::string_view name) {
  constexpr std::array<std::string_view, 3> kNames{"stair", "marshaller", "charger"};
  for (std::size_t i = 0; i < kNames.size(); ++i) {
    if (kNames[i] == name) return static_cast<models::CrewRole>(i);
  }
  return std::nullopt;
}

[[nodiscard]] py::object CrewStation(py::handle layout, const std::optional<std::string>& gate, const std::string& role) {
  const auto member = RoleOf(role);
  if (!gate || !member) return py::none();
  const auto deck = records::DeckAround(PythonRecord(layout), *gate);
  const auto station = deck ? models::StationOf(*deck, *gate, *member) : std::nullopt;
  if (!station) return py::none();
  py::dict record;
  record["spot"] = PairOf(station->spot);
  record["way"] = PairsOf(station->way);
  record["bearing_deg"] = station->bearing_deg;
  return record;
}

[[nodiscard]] std::vector<Pair> CrewWay(py::handle stored, py::handle target, py::handle boxes, py::handle bounds, py::handle rings) {
  const PythonRecord record(stored);
  models::CrewStation station;
  station.spot = records::PairOf<DeckPoint>(record.At("spot"));
  station.way = PointsOf(record.At("way"));
  return PairsOf(models::CrewWay(station, PointFrom(target), ObstaclesFrom(boxes, bounds), RingsFrom(rings)));
}

}  // namespace

AERODT_PYTHON_BINDING(passenger_boarding) {
  module.attr("WALK_MPS") = models::kWalkMps;
  module.attr("SPACING_S") = models::kSpacingS;
  module.attr("ENTER_S") = models::kEnterS;
  module.attr("AIRCRAFT_MARGIN_M") = models::kAircraftMarginM;
  module.attr("GATHER_S") = models::kGatherS;
  module.attr("GATHER_GAP_S") = models::kGatherGapS;
  module.attr("LIFT_LOAD") = models::kLiftLoad;
  module.attr("LIFT_CLOSE_S") = models::kLiftCloseS;
  module.attr("CREW_MPS") = models::kCrewMps;
  module.attr("CREW_ROLES") = py::make_tuple("stair", "marshaller", "charger");
  module.attr("STAIR_WAIT_BACK_M") = models::kStairWaitBackM;
  module.attr("STAND_CLEAR_M") = models::kStandClearM;
  module.attr("CREW_CLEAR_M") = models::kCrewClearM;
  module.attr("STAIR_OPEN_S") = models::kStairOpenS;
  module.attr("STAIR_UNFOLD_S") = models::kStairUnfoldS;

  // The schedule of one boarding or getting off. A departure's taxi leg is changed in place: it waits for its passengers.
  module.def("prepare", &Prepare, py::arg("layout"), py::arg("gate_id"), py::arg("count"), py::arg("taxi_leg"), py::kw_only(),
             py::arg("alighting") = false, py::arg("door") = py::none(), py::arg("stand_position") = py::none(),
             py::arg("parked_heading") = py::none());
  module.def("onboard", [](py::handle schedule, double elapsed_s, bool alighting) {  // no schedule: nobody
    const PythonRecord record(schedule);
    return record.Truthy() ? records::AboardBy(record, elapsed_s, alighting) : 0;
  }, py::arg("schedule"), py::arg("elapsed"), py::arg("alighting") = false);
  module.def("gathering", [](py::handle layout, const std::optional<std::string>& gate, int count) -> py::object {
    if (!gate) return py::none();
    const auto deck = records::DeckAround(PythonRecord(layout), *gate);
    const auto party = deck ? models::GatherParty(*deck, *gate, count) : std::nullopt;
    return party ? python::FromJson(party->ToRecord()) : py::none();
  }, py::arg("layout"), py::arg("gate_id"), py::arg("count"));

  // Places on a deck.
  py::class_<models::DeckAxes>(module, "DeckAxes")
      .def("local", [](const models::DeckAxes& self, py::handle place) {
        return PairOf(self.ToDeck(records::PairOf<models::EastNorth>(PythonRecord(place))));
      })
      .def("position", [](const models::DeckAxes& self, py::handle point) {
        const models::LonLat place = self.ToLonLat(PointFrom(point));
        return std::array{place.longitude_deg, place.latitude_deg};
      })
      .def("from_position", [](const models::DeckAxes& self, py::handle place) {
        const PythonRecord stored(place);
        return PairOf(self.FromLonLat({stored.At(std::size_t{0}).AsReal(), stored.At(std::size_t{1}).AsReal()}));
      });
  // (local, position, from_position): layout metres to the deck's own axes, deck axes to [lon, lat], and back.
  module.def("deck_axes", [](py::handle layout) {
    const py::object axes = py::cast(AxesOf(layout));
    const auto method = [&](std::string_view name) { return py::getattr(axes, python::FieldName(name)); };
    return py::make_tuple(method("local"), method("position"), method("from_position"));
  }, py::arg("layout"));
  // `local` is what `deck_axes` gives for this layout, and is worked out from it here.
  module.def("deck_obstacles", [](py::handle layout, py::handle) {
    BoardingDeck deck;
    records::ReadPoints(deck, PythonRecord(layout), std::string_view());  // of a lounge, the room it takes is enough
    records::ReadGround(deck, PythonRecord(layout));
    const DeckObstacles found = models::ObstaclesOf(deck);
    std::vector<Quadruple> boxes;
    for (const DeckBox& box : found.boxes) boxes.push_back(QuadrupleOf(box));
    return std::pair(std::move(boxes), QuadrupleOf(found.bounds));
  }, py::arg("layout"), py::arg("local"));
  module.def("rotate", [](py::handle point, double degrees) { return PairOf(models::Turned(PointFrom(point), degrees)); },
             py::arg("point"), py::arg("degrees"));

  // What is in the way.
  module.def("crosses", [](py::handle a, py::handle b, py::handle box) {
    return models::Crosses(PointFrom(a), PointFrom(b), BoxFrom(PythonRecord(box)));
  }, py::arg("a"), py::arg("b"), py::arg("box"));
  module.def("crosses_ring", [](py::handle a, py::handle b, py::handle ring) {
    return models::Crosses(PointFrom(a), PointFrom(b), PointsOf(PythonRecord(ring)));
  }, py::arg("a"), py::arg("b"), py::arg("ring"));
  module.def("_inside_ring", [](py::handle p, py::handle ring) { return models::InsideRing(PointFrom(p), PointsOf(PythonRecord(ring))); },
             py::arg("p"), py::arg("ring"));
  module.def("blocked", [](py::handle p, py::handle obstacles, py::handle rings) {
    return models::Blocked(PointFrom(p), BoxesFrom(obstacles), RingsFrom(rings));
  }, py::arg("p"), py::arg("obstacles"), py::arg("rings") = py::tuple());
  module.def("aircraft_rings", [](py::handle door, py::handle gate, py::handle forward, py::handle right, double margin, bool crew_clearance) {
    const models::AircraftDoor spec = door.is_none() ? models::AircraftDoor{} : records::DoorOf(PythonRecord(door));
    return TuplesOf(models::AircraftRings(spec, PointFrom(gate), PointFrom(forward), PointFrom(right), margin,
                                          crew_clearance ? models::RingGrowth::kByEdge : models::RingGrowth::kByCorner));
  }, py::arg("door"), py::arg("gate"), py::arg("forward"), py::arg("right"), py::arg("margin") = models::kAircraftMarginM, py::kw_only(),
             py::arg("crew_clearance") = false);
  module.def("parked_rings", [](py::handle layout, py::handle door, double longitude, double latitude, double heading_deg, double margin) {
    return TuplesOf(models::ParkedRings(AxesOf(layout), records::DoorOf(PythonRecord(door)), {longitude, latitude}, heading_deg, margin));
  }, py::arg("layout"), py::arg("door"), py::arg("longitude"), py::arg("latitude"), py::arg("heading_deg"), py::arg("margin"));

  // Walks.
  module.def("route", [](py::handle start, py::handle end, py::handle obstacles, py::handle bounds, py::handle rings) {
    return PairsOf(models::ShortestWalk(PointFrom(start), PointFrom(end), ObstaclesFrom(obstacles, bounds), RingsFrom(rings)));
  }, py::arg("start"), py::arg("end"), py::arg("obstacles"), py::arg("bounds"), py::arg("rings") = py::tuple());
  // A walk clear of both facilities and parked aircraft. An inaccessible post has no walk.
  module.def("crew_walk", [](py::handle start, py::handle end, py::handle obstacles, py::handle bounds, py::handle rings) {
    return PairsOf(models::FindWalk(PointFrom(start), PointFrom(end), ObstaclesFrom(obstacles, bounds), RingsFrom(rings)));
  }, py::arg("start"), py::arg("end"), py::arg("obstacles"), py::arg("bounds"), py::arg("rings") = py::tuple());
  // The two searches behind them, for the tests: each answers None when it finds nothing.
  const auto define_search = [&module](const char* name, auto search) {
    module.def(name, [search](py::handle start, py::handle end, py::handle obstacles, py::handle bounds, py::handle rings) {
      const auto walk = search(PointFrom(start), PointFrom(end), ObstaclesFrom(obstacles, bounds), RingsFrom(rings));
      return walk.empty() ? std::nullopt : std::optional(PairsOf(walk));
    }, py::arg("start"), py::arg("end"), py::arg("obstacles"), py::arg("bounds"), py::arg("rings"));
  };
  define_search("_short_deck_walk", &models::FindWalkNearby);
  define_search("_whole_deck_walk", &models::FindWalkOverDeck);
  module.def("_point_along", [](py::handle points, const std::vector<double>& distances, double at) {
    return PairOf(models::PointAlong(PointsOf(PythonRecord(points)), distances, at));
  }, py::arg("points"), py::arg("distances"), py::arg("at"));

  // The ground crew.
  module.def("crew_station", &CrewStation, py::arg("layout"), py::arg("gate_id"), py::arg("role"));
  module.def("crew_way", &CrewWay, py::arg("station"), py::arg("target"), py::arg("obstacles"), py::arg("bounds"),
             py::arg("rings") = py::tuple());
  module.def("clear_of", [](py::handle point, py::handle away, py::handle obstacles, py::handle rings, double limit, double clearance) {
    return PairOf(models::ClearOf(PointFrom(point), PointFrom(away), BoxesFrom(obstacles), RingsFrom(rings), limit, clearance));
  }, py::arg("point"), py::arg("away"), py::arg("obstacles"), py::arg("rings"), py::arg("limit") = 4.0,
             py::arg("clearance") = models::kCrewClearM);
}
