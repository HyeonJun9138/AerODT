#pragma once

// What the searches for a controller take from Python and give back: grades out of the dicts of flights, and candidates.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_grade.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// How a flight is compared with another; its duration is not a part of that.
[[nodiscard]] inline FlightGrade GradeFrom(pybind11::handle flight) {
  using communication::python::Field;
  using communication::python::Key;
  using communication::python::Real;
  static const Key passed("passed"), score("score"), peak_deg("peak_deg"), height_rms_m("height_rms_m");
  static const Key impact_mps("impact_mps"), energy_wh("energy_wh");
  return {.passed = communication::python::Truthy(Field(flight, passed)),
          .score = Real(Field(flight, score)),
          .peak_deg = Real(Field(flight, peak_deg)),
          .height_rms_m = Real(Field(flight, height_rms_m)),
          .impact_mps = Real(Field(flight, impact_mps)),
          .energy_wh = Real(Field(flight, energy_wh))};
}

[[nodiscard]] inline std::vector<FlightGrade> GradesFrom(pybind11::handle flights) {
  const communication::python::Items items(flights);
  std::vector<FlightGrade> grades;
  grades.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) grades.push_back(GradeFrom(items[i]));
  return grades;
}

// A design as an answer gives it: what the server had added for its flights is left out.
[[nodiscard]] inline pybind11::object AnsweredDesign(pybind11::object design) {
  if (!design.contains("aerodynamics")) return design;
  pybind11::object answered = design.attr("copy")();
  answered.attr("pop")("aerodynamics");
  return answered;
}

// The dict each candidate goes by. The first one is the design that was handed in, the very same object.
class CandidateRecords {
 public:
  explicit CandidateRecords(pybind11::dict unchanged) { records_.emplace(0, std::move(unchanged)); }

  [[nodiscard]] pybind11::object Of(std::size_t candidate, const models::electric_lab::ElectricDesign& aircraft) {
    auto found = records_.find(candidate);
    if (found == records_.end()) found = records_.emplace(candidate, pybind11::cast(aircraft)).first;
    return found->second;
  }

 private:
  std::map<std::size_t, pybind11::object> records_;
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
