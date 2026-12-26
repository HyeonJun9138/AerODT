#include "aerodt/engine/live_twin/uam/sensor_covariance.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"

namespace uam = aerodt::engine::live_twin::uam;
using aerodt::communication::python::ToPython;
using uam::Axes;
using uam::Covariance;
using uam::Vector;

// Takes lists and tuples, answers tuples.
AERODT_PYTHON_BINDING(sensor_covariance) {
  const auto parts = [](const uam::MotionEstimate& motion) {
    return py::make_tuple(ToPython(motion.position), ToPython(motion.velocity), ToPython(motion.covariance));
  };
  module.def("axes_at", [](double lat, double lon) { return ToPython(uam::AxesAt(lat, lon)); }, py::arg("lat"), py::arg("lon"));
  module.def("project", [](const Vector& vector, const Axes& axes) { return ToPython(uam::Project(vector, axes)); },
             py::arg("vector"), py::arg("axes"));
  module.def("expand", [](const Vector& vector, const Axes& axes) { return ToPython(uam::Expand(vector, axes)); },
             py::arg("vector"), py::arg("axes"));
  module.def("predict", [parts](const Vector& position, const Vector& velocity, const Covariance& covariance, double dt,
                                double q) {
    return parts(uam::Predict({position, velocity, covariance}, dt, q));
  }, py::arg("position"), py::arg("velocity"), py::arg("covariance"), py::arg("dt"), py::arg("q"));
  module.def("correct", [parts](const Vector& position, const Vector& velocity, const Covariance& covariance,
                                const Vector& measured, const Vector& measured_velocity, const Vector& position_variance,
                                const Vector& velocity_variance) {
    const uam::MotionEstimate predicted{position, velocity, covariance};
    return parts(uam::Correct(predicted, measured, measured_velocity, position_variance, velocity_variance));
  }, py::arg("position"), py::arg("velocity"), py::arg("covariance"), py::arg("measured"), py::arg("measured_velocity"),
     py::arg("position_variance"), py::arg("velocity_variance"));
}
