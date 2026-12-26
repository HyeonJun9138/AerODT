#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/landing_records.hpp"
#include "aerodt/engine/simulation/landing_assist/approach.hpp"

using namespace aerodt::engine::simulation::landing_assist;
using aerodt::communication::python::ToDict;
using aerodt::foundation::math::Vector3;

namespace {

[[nodiscard]] std::tuple<double, double, double> Point(const Vector3& point) { return {point.x, point.y, point.z}; }

template <double ApproachSettings::* kField>
[[nodiscard]] double Setting(const ApproachProfile& approach) {
  return approach.Settings().*kField;
}

}  // namespace

AERODT_PYTHON_BINDING(approach) {
  constexpr ApproachSettings kUsual;
  py::class_<ApproachProfile, std::shared_ptr<ApproachProfile>>(module, "ApproachProfile")
      .def(py::init([](double course_deg, double start_distance_m, double start_height_m, double start_speed_mps,
                       double decision_height_m, double glide_end_m, double glide_end_speed_mps, double hover_s,
                       double descent_mps, double flare_height_m, double flare_mps, double after_s, double wind_mps,
                       double wind_phase) {
             return ApproachProfile({course_deg, start_distance_m, start_height_m, start_speed_mps, decision_height_m,
                                     glide_end_m, glide_end_speed_mps, hover_s, descent_mps, flare_height_m, flare_mps, after_s,
                                     wind_mps, wind_phase});
           }),
           py::arg("course_deg") = kUsual.course_deg, py::arg("start_distance_m") = kUsual.start_distance_m,
           py::arg("start_height_m") = kUsual.start_height_m, py::arg("start_speed_mps") = kUsual.start_speed_mps,
           py::arg("decision_height_m") = kUsual.decision_height_m, py::arg("glide_end_m") = kUsual.glide_end_m,
           py::arg("glide_end_speed_mps") = kUsual.glide_end_speed_mps, py::arg("hover_s") = kUsual.hover_s,
           py::arg("descent_mps") = kUsual.descent_mps, py::arg("flare_height_m") = kUsual.flare_height_m,
           py::arg("flare_mps") = kUsual.flare_mps, py::arg("after_s") = kUsual.after_s, py::arg("wind_mps") = kUsual.wind_mps,
           py::arg("wind_phase") = kUsual.wind_phase)
      .def_property_readonly("course_deg", &Setting<&ApproachSettings::course_deg>)
      .def_property_readonly("start_distance_m", &Setting<&ApproachSettings::start_distance_m>)
      .def_property_readonly("start_height_m", &Setting<&ApproachSettings::start_height_m>)
      .def_property_readonly("start_speed_mps", &Setting<&ApproachSettings::start_speed_mps>)
      .def_property_readonly("decision_height_m", &Setting<&ApproachSettings::decision_height_m>)
      .def_property_readonly("glide_end_m", &Setting<&ApproachSettings::glide_end_m>)
      .def_property_readonly("glide_end_speed_mps", &Setting<&ApproachSettings::glide_end_speed_mps>)
      .def_property_readonly("hover_s", &Setting<&ApproachSettings::hover_s>)
      .def_property_readonly("descent_mps", &Setting<&ApproachSettings::descent_mps>)
      .def_property_readonly("flare_height_m", &Setting<&ApproachSettings::flare_height_m>)
      .def_property_readonly("flare_mps", &Setting<&ApproachSettings::flare_mps>)
      .def_property_readonly("after_s", &Setting<&ApproachSettings::after_s>)
      .def_property_readonly("wind_mps", &Setting<&ApproachSettings::wind_mps>)
      .def_property_readonly("wind_phase", &Setting<&ApproachSettings::wind_phase>)
      .def_property_readonly("glide_length_m", &ApproachProfile::GlideLengthM)
      .def_property_readonly("glide_s", &ApproachProfile::GlideS)
      .def_property_readonly("reposition_s", &ApproachProfile::RepositionS)
      .def_property_readonly("decision_s", &ApproachProfile::DecisionS)
      .def_property_readonly("descent_start_s", &ApproachProfile::DescentStartS)
      .def_property_readonly("touchdown_s", &ApproachProfile::TouchdownS)
      .def_property_readonly("duration_s", &ApproachProfile::DurationS)
      .def(
          "position", [](const ApproachProfile& self, double t) { return Point(self.PositionAt(t)); }, py::arg("t"))
      .def(
          "pose", [](const ApproachProfile& self, double t, double dt) { return ToDict(self.PoseAt(t, dt)); }, py::arg("t"),
          py::arg("dt") = 0.05, "Position, velocity and attitude at one moment, as a dict.")
      .def(
          "phase", [](const ApproachProfile& self, double t) { return NameOf(self.PhaseAt(t)); }, py::arg("t"))
      .def(
          "path",
          [](const ApproachProfile& self, double step_s) {
            std::vector<std::tuple<double, double, double>> points;
            for (const Vector3& point : self.Path(step_s)) points.push_back(Point(point));
            return points;
          },
          py::arg("step_s") = 1.0, "The nominal track as points (for the guidance ribbon): x, y, z.");
}
