#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/models/uam_operating_profile.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::records::Json;
using models::OperatingProfile;

namespace {

// The first `count` speeds, in the order in which a missing one is noticed: two for the transition speed, the cruise that has
// to be above it, and the rest.
[[nodiscard]] OperatingProfile Read(const py::handle& values, std::size_t count = 7) {
  static const python::NumberField<OperatingProfile> kSpeeds[] = {
      {python::Key("stall_kt"), &OperatingProfile::stall_kt},
      {python::Key("transition_factor"), &OperatingProfile::transition_factor},
      {python::Key("cruise_kt"), &OperatingProfile::cruise_kt},
      {python::Key("taxi_out_kt"), &OperatingProfile::taxi_out_kt},
      {python::Key("taxi_in_kt"), &OperatingProfile::taxi_in_kt},
      {python::Key("vertical_speed_fpm"), &OperatingProfile::vertical_speed_fpm},
      {python::Key("landing_vertical_fpm"), &OperatingProfile::landing_vertical_fpm}};
  OperatingProfile profile;
  python::ReadNumbers(values, std::span(kSpeeds).first(count), profile);
  return profile;
}

// None and {} are the operating figures' own values.
[[nodiscard]] OperatingProfile ProfileOf(const py::object& values) {
  return python::Truthy(values) ? Read(values) : OperatingProfile{};
}

[[nodiscard]] py::dict Copied(const py::object& values) {
  return python::Truthy(values) ? py::dict(values.attr("copy")()) : py::dict(py::cast(OperatingProfile{}.ToRecord()));
}

// What was set before (`base`) stays as it is; only the speeds in `raw` are read and checked.
[[nodiscard]] py::dict Validated(const py::object& raw, const py::object& base) {
  py::dict values = Copied(base);
  if (raw.is_none()) return values;
  if (!PyDict_Check(raw.ptr())) throw std::invalid_argument("profile: JSON 객체가 필요합니다");
  for (const auto& [key, given] : py::reinterpret_borrow<py::dict>(raw)) {
    const std::string name = py::str(key);
    const models::OperatingField* const field = PyUnicode_Check(key.ptr()) ? models::FindOperatingField(name) : nullptr;
    if (!field) throw std::invalid_argument(name + ": 모르는 항목입니다");
    const std::optional<double> number = python::RealFrom(given);
    if (!number) throw std::invalid_argument(name + ": 숫자가 필요합니다");
    models::CheckRange(*field, *number);
    values[key] = *number;
  }
  models::CheckFlyable(Read(values, 3));
  return values;
}

}  // namespace

AERODT_PYTHON_BINDING(uam_operating_profile) {
  module.attr("SCHEMA_VERSION") = models::kOperatingProfileVersion;
  module.attr("KNOT_MPS") = models::kKnotMps;
  module.attr("FOOT_M") = models::kFootM;
  module.attr("FPM_MPS") = models::kFpmMps;
  module.attr("DEFAULTS") = OperatingProfile{}.ToRecord();
  module.attr("SOURCE") = models::kOperatingSource;
  module.attr("NOT_TAKEN") = models::kOperatingNotTaken;
  py::list fields, ours;
  for (const models::OperatingField& field : models::OperatingFields()) {
    fields.append(field.ToRecord());
    if (field.ours) ours.append(field.name);
  }
  module.attr("FIELDS") = py::tuple(fields);
  module.attr("OURS") = py::tuple(ours);

  module.def("defaults", [] { return OperatingProfile{}.ToRecord(); });
  module.def("validate", &Validated, py::arg("raw"), py::arg("base") = py::none());
  module.def("transition_speed_kt", [](const py::object& values) {
    return (python::Truthy(values) ? Read(values, 2) : OperatingProfile{}).TransitionSpeedKt();
  }, py::arg("values") = py::none());
  module.def("speeds", [](const py::object& values) {
    return models::SpeedsOf(ProfileOf(values)).ToRecord();
  }, py::arg("values") = py::none());
  module.def("by_phase", [](const py::object& values) {
    Json::List rows;
    for (const models::PhaseSpeed& phase : models::SpeedsByPhase(ProfileOf(values))) rows.push_back(phase.ToRecord());
    return Json(std::move(rows));
  }, py::arg("values") = py::none());
  module.def("describe", [](const py::object& values) {
    py::dict answer = py::cast(models::DescribeOperatingProfile(ProfileOf(values)));
    answer["values"] = Copied(values);
    return answer;
  }, py::arg("values") = py::none());
}
