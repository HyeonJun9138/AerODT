#include "aerodt/engine/simulation/street_actor_motion.hpp"

#include "aerodt/communication/python/binding.hpp"

using namespace aerodt::engine::simulation;

namespace {

const MotionLimits& LimitsNamed(const std::string& kind) {
  for (std::size_t i = 0; i < kMotionLimits.size(); ++i)
    if (NameOf(static_cast<StreetActorKind>(i)) == kind) return kMotionLimits[i];
  throw py::key_error(kind);
}

}  // namespace

AERODT_PYTHON_BINDING(street_actor_motion) {
  py::dict limits;
  for (std::size_t i = 0; i < kMotionLimits.size(); ++i) {
    const MotionLimits& of = kMotionLimits[i];
    limits[py::cast(NameOf(static_cast<StreetActorKind>(i)))] =
        py::make_tuple(of.acceleration_mps2, of.braking_mps2, of.lateral_acceleration_mps2, of.half_length_m, of.dwell_s);
  }
  module.attr("LIMITS") = limits;

  py::class_<ClosedLane, std::shared_ptr<ClosedLane>>(module, "ClosedLane");  // what a StreetCircuit is

  py::class_<StreetMotion, std::shared_ptr<StreetMotion>>(module, "StreetMotion")
      .def(py::init(
               [](const std::shared_ptr<ClosedLane>& path, const std::string& kind, double cruise, std::optional<double> stop) {
                 return std::make_shared<StreetMotion>(path, LimitsNamed(kind), cruise, stop);
               }),
           py::arg("path").none(false), py::arg("kind"), py::arg("cruise"), py::arg("stop") = py::none())
      .def(
          "pose",
          [](const StreetMotion& motion, double distance) {
            const StreetPose pose = motion.PoseAt(distance);
            return std::make_tuple(pose.place.north_m, pose.place.east_m, pose.heading_deg);
          },
          py::arg("distance"))
      .def("time_at", &StreetMotion::TimeAt, py::arg("distance"))
      .def("distance_at", &StreetMotion::DistanceAt, py::arg("time"))
      .def_property_readonly("path",
                             [](const StreetMotion& motion) { return std::const_pointer_cast<ClosedLane>(motion.Lane()); })
      .def_property_readonly("radius", &StreetMotion::HalfLength)
      .def_property_readonly("length", &StreetMotion::Length)
      .def_property_readonly("ds", &StreetMotion::Step)
      .def_property_readonly("speed", [](const StreetMotion& motion) { return motion.Speeds(); })
      .def_property_readonly("times", [](const StreetMotion& motion) { return motion.Times(); })
      .def_property_readonly("stop", &StreetMotion::Stop)
      .def_property_readonly("dwell", &StreetMotion::Dwell);
}
