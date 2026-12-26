#include <vector>

#include "aerodt/models/timetable_capacity.hpp"
#include "day_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using models::HourlyPassengers;
using python::Field;
using python::Key;

namespace {

// Only a whole number: True and 5.0 are refused like 0 and 101.
std::int64_t Percentage(const py::object& value) {
  const std::int64_t percent = PyLong_CheckExact(value.ptr()) ? Whole(value) : 0;
  models::CheckCapacityPercent(percent);
  return percent;
}

HourlyPassengers Hourly(const py::iterable& rows) {
  HourlyPassengers hours;
  for (const auto row : rows) {
    const auto [hour, passengers] = py::cast<std::pair<std::int64_t, std::int64_t>>(row);
    hours[hour] += passengers;
  }
  return hours;
}

py::tuple ProbeSizes(const py::iterable& fleet, const py::object& legs, std::int64_t start, std::int64_t end) {
  static const Key kSeats("seats");
  std::vector<std::int64_t> cabins;
  for (const auto row : fleet) cabins.push_back(Whole(Field(row, kSeats)));
  const models::ProbeSizes sizes = models::ProbeSizesFor(cabins, static_cast<std::int64_t>(py::len(legs)), start, end);
  return py::make_tuple(sizes.small, sizes.large);
}

py::dict Describe(const HourlyPassengers& reference, const py::object& percent, const py::object& trials,
                  const std::optional<HourlyPassengers>& assigned) {
  static const Key kPassengers("passengers"), kFlights("flights");
  const std::int64_t share = Percentage(percent);
  std::vector<models::CapacityTrial> carried;
  for (const auto trial : trials) carried.push_back({Whole(Field(trial, kPassengers)), Whole(Field(trial, kFlights))});
  const models::CapacityReport report = models::DescribeCapacity(reference, share, carried, assigned ? &*assigned : nullptr);

  py::dict result;
  result["reference_passengers"] = report.reference_passengers;
  result["target_passengers"] = report.target_passengers;
  result["percent"] = report.percent;
  result["reference_flights"] = report.reference_flights;
  result["trials"] = trials;  // the caller's own, with whatever else it says about them
  py::list hours;
  for (const auto& hour : report.hours) {
    py::dict row;
    row["service_hour"] = hour.service_hour;
    row["reference"] = hour.reference;
    row["target"] = hour.target;
    if (hour.assigned) row["assigned"] = *hour.assigned;
    hours.append(row);
  }
  result["hours"] = hours;
  if (report.result) {
    result["assigned_passengers"] = report.result->assigned_passengers;
    result["shortfall_passengers"] = report.result->shortfall_passengers;
    result["achieved_pct"] = report.result->achieved_pct;
  }
  return result;
}

}  // namespace

AERODT_PYTHON_BINDING(timetable_capacity) {
  module.def("percentage", &Percentage, py::arg("value"));
  module.def("probe_sizes", &ProbeSizes, py::arg("fleet"), py::arg("legs"), py::arg("start"), py::arg("end"));
  module.def("hourly", &Hourly, py::arg("rows"),
             "The passengers of (hour, passengers) rows by hour, in the order of the hours.");
  module.def("target_count", [](std::int64_t reference, const py::object& percent) {
    return models::TargetCount(reference, Percentage(percent));
  }, py::arg("reference"), py::arg("percent"));
  module.def("limits", [](const HourlyPassengers& reference, const py::object& percent) {
    return models::HourlyLimits(reference, Percentage(percent));
  }, py::arg("reference"), py::arg("percent"));
  module.def("describe", &Describe, py::arg("reference"), py::arg("percent"), py::arg("trials"),
             py::arg("assigned") = py::none());
}
