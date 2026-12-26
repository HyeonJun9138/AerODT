#pragma once

// What a tuning course measured, in the record a worker process sends and back: {metrics, failed, sim_s}.

#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/tuning_course.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

[[nodiscard]] inline std::vector<CourseFigure> FiguresFrom(const py::dict& metrics) {
  std::vector<CourseFigure> figures;
  for (const auto& [name, value] : metrics) {
    figures.push_back({std::string(communication::python::Text(name)), communication::python::Real(value)});
  }
  return figures;
}

[[nodiscard]] inline py::dict DictOf(const std::vector<CourseFigure>& figures) {
  py::dict metrics;
  for (const auto& [name, value] : figures) metrics[py::str(name)] = value;
  return metrics;
}

[[nodiscard]] inline CourseResult CourseResultFrom(const py::handle& record) {
  static const communication::python::Key kMetrics("metrics"), kFailed("failed");
  CourseResult result{.figures = FiguresFrom(communication::python::Field(record, kMetrics).cast<py::dict>())};
  if (const py::object failed = communication::python::Field(record, kFailed); communication::python::Truthy(failed)) {
    result.failed = std::string(communication::python::Text(failed));
  }
  return result;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
