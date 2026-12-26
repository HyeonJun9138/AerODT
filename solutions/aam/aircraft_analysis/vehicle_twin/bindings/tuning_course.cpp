#include "aerodt/solutions/aam/aircraft_analysis/tuning_course.hpp"

#include <memory>
#include <string>

#include "course_result.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::Truthy;
using aerodt::engine::runtime::FlownKp2;
using aerodt::foundation::records::Json;

namespace {

// `segments` in anything that knows what is in it; an unknown name is no part of the course.
[[nodiscard]] analysis::ChosenSegments SegmentsFrom(const py::object& segments) {
  analysis::ChosenSegments chosen{};
  for (std::size_t i = 0; i < chosen.size(); ++i) {
    chosen[i] = segments.contains(py::str(std::string(analysis::NameOf(static_cast<analysis::CourseSegment>(i)))));
  }
  return chosen;
}

}  // namespace

AERODT_PYTHON_BINDING(tuning_course, "flown_kp2", "vdt_controller") {
  module.attr("STEP_S") = analysis::kCourseStepS;
  module.def("fly_course", [](const std::shared_ptr<FlownKp2>& runtime, const py::object& segments, const py::object& preset) {
    const Json tuning = Truthy(preset) ? preset.cast<Json>() : Json();
    const analysis::CourseResult flown = analysis::FlyCourse(*runtime, SegmentsFrom(segments), tuning);
    py::dict record;
    record["metrics"] = analysis::DictOf(flown.figures);
    record["failed"] = flown.failed;
    record["sim_s"] = flown.sim_s;
    return record;
  }, py::arg("runtime"), py::arg("segments"), py::arg("preset") = py::none());
  module.def("floor_of", &analysis::FloorOf, py::arg("key"),
             "The least a figure counts as when a candidate's is divided by the untuned controller's.");
  module.def("course_cost", [](const py::dict& metrics, const py::dict& baseline) {
    return analysis::CourseCost(analysis::FiguresFrom(metrics), analysis::FiguresFrom(baseline));
  }, py::arg("metrics"), py::arg("baseline"), "How a candidate did against the untuned controller, 1 being the same.");
}
