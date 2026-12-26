#pragma once

// What the bindings of the two campus flights share: the course as Python keeps it (the CampusCourse of campus_observation.py),
// and the two long tables of their snapshots, which are written straight into Python's tuples and dicts.

#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "flight_binding.hpp"
#include "flight_response.hpp"

#include "aerodt/communication/python/street_actor_rows.hpp"
#include "aerodt/solutions/aam/flight_simulation/campus_course.hpp"
#include "aerodt/solutions/aam/flight_simulation/campus_observation_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

[[nodiscard]] inline PlanPoint PlanPointFrom(py::handle source) {
  const communication::python::Items pair(source);
  if (pair.Size() != 2) throw py::value_error("a point is a pair of north and east");
  return {communication::python::Real(pair[0]), communication::python::Real(pair[1])};
}

[[nodiscard]] inline std::vector<PlanPoint> PlanPointsFrom(py::handle source) {
  const communication::python::Items items(source);
  std::vector<PlanPoint> points;
  for (std::size_t i = 0; i < items.Size(); ++i) points.push_back(PlanPointFrom(items[i]));
  return points;
}

[[nodiscard]] inline CampusLandingSite LandingSiteFrom(py::handle landing) {
  using namespace communication::python;
  static const Key kArea("area"), kNorth("north_m"), kEast("east_m"), kRadius("radius_m"), kHeight("approach_height_m");
  static const Key kEntry("approach_entry");
  const py::object area = Field(landing, kArea);
  CampusLandingSite site{.center = {Real(Field(area, kNorth)), Real(Field(area, kEast))}, .radius_m = Real(Field(area, kRadius))};
  if (const py::object height = FieldIf(landing, kHeight)) site.approach_height_m = Real(height);
  site.high_approach = static_cast<bool>(FieldIf(landing, kEntry));
  return site;
}

[[nodiscard]] inline CampusCourse CourseFrom(const py::object& source) {
  using communication::python::Truthy;
  CampusCourse course{.key = source.attr("key").cast<std::string>(),
                      .cruise_height_m = source.attr("cruise_height_m").cast<double>(),
                      .points = PlanPointsFrom(source.attr("points")),
                      .chainage_m = communication::python::Reals(source.attr("chainage")),
                      .road_reference_m = source.attr("road_reference_m").cast<double>()};
  const py::object profile = source.attr("traffic_profile");
  course.lakeside = py::isinstance<py::str>(profile) && profile.cast<std::string>() == "lakeside";
  if (const py::object landing = source.attr("landing"); Truthy(landing)) course.landing = LandingSiteFrom(landing);
  if (course.points.size() < 2 || course.points.size() != course.chainage_m.size()) {
    throw std::invalid_argument("a campus course has two points and more, each with its chainage");
  }
  return course;
}

[[nodiscard]] inline engine::contracts::WindVelocity WindOf(const py::object& ned_mps) {
  const communication::python::Items parts(ned_mps);
  if (parts.Size() != 3) throw py::value_error("a wind has three components");
  return {communication::python::Real(parts[0]), communication::python::Real(parts[1]), communication::python::Real(parts[2])};
}

template <typename Flight>
class ShownInPython final : public Flight {
 public:
  using Flight::Flight;

 protected:
  void WriteCameraImu(foundation::records::RecordWriter& record) const override {
    const std::vector<engine::contracts::CameraImuSample>* const samples = this->CameraImu();
    if (samples == nullptr) {
      Put(record, "camera_imu", py::tuple());
      return;
    }
    py::list rows(samples->size());
    for (std::size_t i = 0; i < samples->size(); ++i) {
      const auto& [sequence, time_s, rate, force] = (*samples)[i];
      rows[i] = py::make_tuple(sequence, time_s, rate[0], rate[1], rate[2], force[0], force[1], force[2]);
    }
    Put(record, "camera_imu", std::move(rows));
  }
  void WriteActors(foundation::records::RecordWriter& record) const override {
    Put(record, "urban_actors", communication::python::StreetActorRows(this->Actors()));
  }

 private:
  static void Put(foundation::records::RecordWriter& record, const char* name, const py::object& value) {
    dynamic_cast<communication::python::DictWriter&>(record).Record()[name] = value;
  }
};

[[nodiscard]] inline CampusFlightOptions CampusOptionsFrom(const std::string& mode, const py::object& logger,
                                                           const py::object& course, const py::object& wind_ned_mps,
                                                           const py::object& response) {
  const std::optional<PilotMode> known = PilotModeOf(mode);
  if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
  const std::optional<FlightResponse> fitted =
      response.is_none() ? std::nullopt : std::optional<FlightResponse>(ResponseFrom(response));
  return {.flight = {.mode = *known, .log = communication::python::FlightLogFrom(logger)},
          .course = CourseFrom(course),
          .wind_ned_mps = WindOf(wind_ned_mps),
          .response = fitted};
}

}  // namespace aerodt::solutions::aam::flight_simulation
