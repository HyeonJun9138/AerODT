// Heights and roof clearance as the Python around the engine asks for them: layouts and plans are dicts, the ground is any
// function (latitude, longitude, fallback) that answers the fallback where it knows nothing, the terrain and the buildings
// are C++ sources or objects of Python.
#include "aerodt/engine/simulation/route_clearance.hpp"

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_obstacles.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/python_ground.hpp"
#include "aerodt/communication/python/python_terrain.hpp"
#include "aerodt/communication/python/taxi_profile_face.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/boarding_records.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/layout_records.hpp"

namespace boarding = aerodt::models::boarding_records;
namespace contracts = aerodt::engine::contracts;
namespace models = aerodt::models;
namespace python = aerodt::communication::python;
namespace records = aerodt::models::layout_records;
namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::geodesy::Geodetic;
using aerodt::foundation::numeric::ZeroDivision;
using python::PythonRecord;
using simulation::FlightStage;
using simulation::Phase;
using simulation::RouteClearance;

namespace {

// ------------------------------------------------------------------------------------------------ functions of the caller

// `ground_height(latitude, longitude, fallback)`, asked with None so that unknown ground stays unknown.
[[nodiscard]] std::optional<double> AskGround(const py::object& ground_height, double latitude_deg, double longitude_deg) {
  return python::CallPython<std::optional<double>>("ground_height", ground_height, latitude_deg, longitude_deg, py::none());
}

// ----------------------------------------------------------------------------------------------------------- records

// What the height of a deck depends on. The rest of the layout is not looked at: those of tests have nothing else.
[[nodiscard]] models::VertiportLayout FootprintOf(const PythonRecord& layout) {
  const auto center = boarding::PairOf<models::EastNorth, PythonRecord>;
  models::VertiportLayout deck;
  deck.ground_reference = records::GroundReferenceOf(layout);
  deck.boarding.frame = models::LayoutFrame();
  if (const auto frame = records::Filled(layout, "frame")) {
    deck.frame_altitude_m = records::RealOrZero(*frame, "altitude_m");
    deck.boarding.frame = boarding::FrameOf(*frame);
  }
  if (const auto platform = records::Filled(layout, "platform")) {
    deck.platform_height_m = records::RealOrZero(*platform, "height_m");
    models::BoardingDeck::Platform footprint;
    if (const auto corners = records::Filled(*platform, "corners_m")) footprint.corners = boarding::PlacesOf(*corners);
    deck.boarding.platform = std::move(footprint);
  }
  if (const auto pads = layout.Find("fatos")) {
    deck.fatos = boarding::ListOf<models::LayoutFato>(*pads, [&](const PythonRecord& stored) {
      models::LayoutFato pad;
      boarding::Fill(pad.center, stored, center);
      return pad;
    });
  }
  if (const auto stands = layout.Find("gates")) {
    deck.boarding.stands = boarding::ListOf<models::BoardingDeck::Stand>(*stands, [&](const PythonRecord& stored) {
      models::BoardingDeck::Stand stand;
      boarding::Fill(stand.center, stored, center);
      return stand;
    });
  }
  return deck;
}

// A height whose datum is none of the known ones counts from the ground.
[[nodiscard]] models::HeightDatum DatumOf(const PythonRecord& datum) {
  if (!datum.IsText()) return models::HeightDatum::Ground();
  const std::string_view text = datum.AsText();
  return text == "msl" || text.starts_with("deck:") ? models::HeightDatum::FromText(text) : models::HeightDatum::Ground();
}

// What a flight's phases are made of. What the leg costs, and when it runs, is not looked at.
[[nodiscard]] models::FlightLeg LegOf(const PythonRecord& stored) {
  models::FlightLeg leg;
  leg.stage = models::StageOf(stored.At("stage").AsText());
  if (leg.stage == FlightStage::kCharge) return leg;
  leg.path = boarding::ListOf<models::PlanPoint>(stored.At("path"), [](const PythonRecord& point) {
    return models::PlanPoint{point.At(std::size_t{0}).AsReal(), point.At(std::size_t{1}).AsReal(),
                             point.At(std::size_t{2}).AsReal(), DatumOf(point.At(std::size_t{3}))};
  });
  leg.speed_mps = stored.At("speed_mps").AsReal();
  leg.duration_s = stored.At("duration_s").AsReal();
  leg.name = boarding::TextOf(stored.At("name"));
  if (const auto places = stored.Find("waypoints"))
    leg.waypoints = boarding::ListOf<std::string>(*places, &boarding::TextOf<PythonRecord>);
  const auto nodes = stored.Find("taxi_nodes");
  const auto motion = stored.Find("ground_motion");
  if (nodes || motion) {
    models::FlightLeg::Taxi& taxi = leg.taxi.emplace();
    if (nodes) taxi.route.nodes = boarding::ListOf<std::string>(*nodes, &boarding::TextOf<PythonRecord>);
    if (motion) taxi.motion = python::ProfileFrom(motion->Share());
  }
  return leg;
}

// The corridors of a supplied way; nothing else of it is asked for.
[[nodiscard]] std::optional<models::ResolvedAirPath> CorridorsOf(const PythonRecord& supplied) {
  if (!supplied.Truthy()) return std::nullopt;
  models::ResolvedAirPath way;
  if (const auto links = supplied.Find("links")) {
    way.links = boarding::ListOf<models::AirPathLink>(*links, [](const PythonRecord& stored) {
      models::AirPathLink link;
      if (const auto segment = stored.Find("segment"); segment && segment->IsText()) link.segment = segment->AsText();
      if (const auto width = records::Filled(stored, "width_m")) link.width_m = width->AsReal();
      return link;
    });
  }
  return way;
}

[[nodiscard]] py::dict RecordOf(const simulation::BuildingClearance& found) {
  py::dict record;
  record["samples"] = found.samples;
  record["covered_samples"] = found.covered_samples;
  record["terrain_fallback_samples"] = found.terrain_fallback_samples;
  record["clearance_m"] = found.clearance_m;
  record["maximum_raise_m"] = found.maximum_raise_m;
  return record;
}

// ---------------------------------------------------------------------------------------------------------- clearance

// A survey made by Python code. What it was given may lead back to its owner, so the garbage collector gets to see that.
class ClearanceForPython final : public RouteClearance, public python::HoldsPython {
 public:
  // `kept`: every Python object that a part of the survey holds a reference to.
  ClearanceForPython(RouteClearance survey, std::vector<py::handle> kept)
      : RouteClearance(std::move(survey)), kept_(std::move(kept)) {}

  int VisitPython(visitproc visit, void* arg) const override {
    for (const py::handle& object : kept_) Py_VISIT(object.ptr());
    return 0;
  }
  // A circle never consists of surveys alone: the Python objects in it let go.
  void ReleasePython() override {}

 private:
  std::vector<py::handle> kept_;
};

[[nodiscard]] std::unique_ptr<ClearanceForPython> MakeClearance(const py::object& obstacles, const py::object& ground_height,
                                                                double capture_m, const py::object& terrain_window) {
  const std::shared_ptr<const contracts::ObstacleSource> buildings = python::ObstaclesFrom(obstacles);
  const auto ground = [asked = python::Keep(ground_height)](double latitude_deg, double longitude_deg) {
    const py::gil_scoped_acquire lock;
    return AskGround(asked->Get(), latitude_deg, longitude_deg);
  };
  std::vector<py::handle> kept{ground_height};
  if (buildings && buildings->IsPython()) kept.push_back(obstacles);
  if (!terrain_window.is_none() && !python::WindowSourceOf(terrain_window)) kept.push_back(terrain_window);
  return std::make_unique<ClearanceForPython>(RouteClearance(buildings, ground, capture_m, python::WindowFrom(terrain_window)),
                                              std::move(kept));
}

// Latitude and longitude of a place that may have a height behind them.
[[nodiscard]] Geodetic PlaceOf(const py::handle& given) {
  const PythonRecord place(given);
  return {place.At(std::size_t{0}).AsReal(), place.At(std::size_t{1}).AsReal()};
}

// The ground of the decks by stage. One is needed only for a flight that has that stage.
[[nodiscard]] simulation::PadGround PadsOf(const py::dict& pad_ground, const std::vector<std::shared_ptr<Phase>>& phases) {
  const PythonRecord record(pad_ground);
  simulation::PadGround pads;
  for (const std::shared_ptr<Phase>& phase : phases) {
    if (phase->stage == FlightStage::kTakeoff) pads.takeoff_m = record.At("takeoff").AsReal();
    if (phase->stage == FlightStage::kLanding) pads.landing_m = record.At("landing").AsReal();
  }
  return pads;
}

// The caller's own list, with the lifted phases in it.
[[nodiscard]] py::list Protect(const ClearanceForPython& clearance, py::list phases, double ground_fallback,
                               const py::dict& pad_ground) {
  std::vector<std::shared_ptr<Phase>> flight;
  flight.reserve(phases.size());
  for (const py::handle phase : phases) flight.push_back(phase.cast<std::shared_ptr<Phase>>());
  const std::vector<std::shared_ptr<Phase>> before = flight;
  clearance.Protect(flight, ground_fallback, PadsOf(pad_ground, flight));
  for (std::size_t at = 0; at < flight.size(); ++at) {
    if (flight[at] != before[at]) phases[at] = flight[at];
  }
  return phases;
}

// `resolve(altitude, datum, latitude, longitude, decks)` says how high a point of the plan is.
[[nodiscard]] py::list ProjectedPhases(const py::dict& plan, const py::object& supplied, const py::object& decks,
                                       const py::object& resolve, const ClearanceForPython* clearance,
                                       const py::object& deck_at, std::string origin, std::string destination) {
  const PythonRecord record(plan);
  models::FlightPlan flown;
  flown.legs = boarding::ListOf<models::FlightLeg>(record.At("legs"), &LegOf);
  flown.departure.vertiport = std::move(origin);
  flown.arrival.vertiport = std::move(destination);
  if (clearance) {
    flown.departure.deck_height_m = record.At("departure").At("deck_height_m").AsReal();
    flown.arrival.deck_height_m = record.At("arrival").At("deck_height_m").AsReal();
  }
  const auto altitude_of = [&](const models::PlanPoint& point) {
    return python::CallPython<double>("resolve", resolve, point.altitude_m, point.datum.Text(), point.latitude_deg,
                                      point.longitude_deg, decks);
  };
  const std::optional<models::ResolvedAirPath> way = CorridorsOf(PythonRecord(supplied));
  const auto deck_altitude = [&](const std::string& vertiport) {
    return python::CallPython<double>("deck_at", deck_at, vertiport);
  };
  py::list phases;
  for (const auto& phase : simulation::ProjectedPhases(flown, way ? &*way : nullptr, altitude_of, deck_altitude, clearance)) {
    phases.append(std::const_pointer_cast<Phase>(phase));  // Python has one class of phases
  }
  return phases;
}

}  // namespace

AERODT_PYTHON_BINDING(route_clearance, "mission_phases", "terrain_source", "obstacle_source") {
  module.attr("ROOF_MARGIN_M") = simulation::kRoofMarginM;
  module.attr("TRACKING_MARGIN_M") = simulation::kTrackingMarginM;

  module.def(
      "deck_height",
      [](const py::dict& layout, const py::object& ground_height) {
        return simulation::DeckHeight(FootprintOf(PythonRecord(layout)), [&](double latitude_deg, double longitude_deg) {
          return AskGround(ground_height, latitude_deg, longitude_deg);
        });
      },
      py::arg("layout"), py::arg("ground_height"));
  module.def(
      "sample_height",
      [](const py::object& elevation, double latitude, double longitude, const py::object& fallback) {
        const auto height = simulation::SampleHeight(python::ElevationFrom(elevation).get(), latitude, longitude);
        return height ? py::object(py::float_(*height)) : fallback;
      },
      py::arg("elevation"), py::arg("latitude"), py::arg("longitude"), py::arg("fallback"));
  module.def(
      "resolve_height",
      [](double altitude, const py::object& datum, double latitude, double longitude, double decks, const py::object& deck_at,
         const py::object& ground_height) {
        return simulation::ResolveHeight(
            altitude, DatumOf(PythonRecord(datum)), latitude, longitude, decks,
            [&](const std::string& vertiport) { return python::CallPython<double>("deck_at", deck_at, vertiport); },
            [&](double latitude_deg, double longitude_deg) { return AskGround(ground_height, latitude_deg, longitude_deg); });
      },
      py::arg("altitude"), py::arg("datum"), py::arg("latitude"), py::arg("longitude"), py::arg("decks"), py::arg("deck_at"),
      py::arg("ground_height"));
  module.def(
      "vertical_landing_s",
      [](double height, double rate) {
        if (rate == 0) throw ZeroDivision("float division by zero");
        return simulation::VerticalLandingSeconds(height, rate);
      },
      py::arg("height"), py::arg("rate"));
  module.def(
      "hover_over_roofs",
      [](const py::object& obstacles, const py::object& ground_height, const std::tuple<double, double, double>& deck,
         const std::tuple<double, double, double>& far, double hover) {
        const auto place = [](const std::tuple<double, double, double>& given) {
          return Geodetic{std::get<0>(given), std::get<1>(given), std::get<2>(given)};
        };
        const std::shared_ptr<const contracts::ObstacleSource> buildings = python::ObstaclesFrom(obstacles);
        if (!buildings) return hover;
        return simulation::HoverOverRoofs(
            *buildings, [&](double latitude_deg, double longitude_deg) { return AskGround(ground_height, latitude_deg, longitude_deg); },
            place(deck), place(far), hover);
      },
      py::arg("obstacles"), py::arg("ground_height"), py::arg("deck"), py::arg("far"), py::arg("hover"));

  py::class_<ClearanceForPython>(module, "RouteClearance", python::CollectsCycles<ClearanceForPython>())
      .def(py::init(&MakeClearance), py::arg("obstacles"), py::arg("ground_height"), py::arg("capture_m"), py::kw_only(),
           py::arg("terrain_window") = py::none())
      .def_property_readonly("side_m", &RouteClearance::SideM)
      .def_property_readonly("require_coverage", &RouteClearance::RequireCoverage)
      .def(
          "ground_peak",
          [](const ClearanceForPython& clearance, double lat, double lon, double radius_m, double fallback) {
            const contracts::TerrainPeak peak = clearance.GroundPeak(lat, lon, radius_m, fallback);
            return std::tuple(peak.height_m, peak.missing);
          },
          py::arg("lat"), py::arg("lon"), py::arg("radius_m"), py::arg("fallback"))
      .def(
          "segment_floor",
          [](const ClearanceForPython& clearance, const py::object& a, const py::object& b, double fallback) {
            const simulation::StretchFloor floor = clearance.FloorAlong(PlaceOf(a), PlaceOf(b), fallback);
            return std::tuple(floor.height_m, floor.covered_samples, floor.samples, floor.terrain_fallback_samples);
          },
          py::arg("a"), py::arg("b"), py::arg("fallback"))
      .def(
          "check_pad",
          [](const ClearanceForPython& clearance, double lat, double lon, double deck, double ground_fallback,
             const std::string& label) { return RecordOf(clearance.CheckPad(lat, lon, deck, ground_fallback, label)); },
          py::arg("lat"), py::arg("lon"), py::arg("deck"), py::arg("ground_fallback"), py::arg("label"))
      .def("protect", &Protect, py::arg("phases"), py::arg("ground_fallback"), py::arg("pad_ground"));

  module.def("projected_phases", &ProjectedPhases, py::arg("plan"), py::arg("supplied"), py::arg("decks"), py::arg("resolve"),
             py::arg("clearance"), py::arg("deck_at"), py::arg("origin"), py::arg("destination"));
}
