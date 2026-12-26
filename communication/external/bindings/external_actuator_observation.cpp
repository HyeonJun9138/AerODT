// The message is a dict that Python keeps: it is looked at where it is and handed back, never copied.

#include <algorithm>
#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "aerodt/communication/external/actuator_observation_rules.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_record.hpp"

namespace aerodt::communication::python {

[[nodiscard]] static bool IsNumber(const PythonRecord& value) { return value.IsInteger() || value.IsReal(); }

[[nodiscard]] static bool IsOne(const PythonRecord& value) {
  const int answer = PyObject_RichCompareBool(value.Value().ptr(), py::int_(1).ptr(), Py_EQ);
  if (answer < 0) throw py::error_already_set();
  return answer == 1;
}

[[nodiscard]] static std::size_t MemberCount(const PythonRecord& record) {
  return static_cast<std::size_t>(PyDict_Size(record.Value().ptr()));
}

template <typename Visit>
static void ForEachMember(const PythonRecord& record, Visit&& visit) {
  PyObject* name = nullptr;
  PyObject* value = nullptr;
  for (Py_ssize_t at = 0; PyDict_Next(record.Value().ptr(), &at, &name, &value);) {
    const PythonRecord text(name);
    visit(text.IsText() ? std::optional(text.AsText()) : std::nullopt, PythonRecord(value));
  }
}

// `set(value) == set(names)`, of anything that Python can walk.
[[nodiscard]] static bool HasExactly(const PythonRecord& value, std::span<const std::string_view> names) {
  if (value.IsRecord()) {
    return MemberCount(value) == names.size() &&
           std::ranges::all_of(names, [&](std::string_view name) { return value.Find(name).has_value(); });
  }
  const py::set members(value.Share());
  return members.size() == names.size() &&
         std::ranges::all_of(names, [&](std::string_view name) { return members.contains(py::handle(FieldName(name))); });
}

[[nodiscard]] static bool Holds(const PythonRecord& record, const PythonRecord& name) {
  const int answer = PyDict_Contains(record.Value().ptr(), name.Value().ptr());
  if (answer < 0) throw py::error_already_set();
  return answer == 1;
}

}  // namespace aerodt::communication::python

AERODT_PYTHON_BINDING(external_actuator_observation) {
  module.def("validate_actuator_observation", [](const py::object& value) {
    aerodt::communication::external::observation_rules::Check(aerodt::communication::python::PythonRecord(value));
    return value;
  }, py::arg("value"), "The message itself when it is one, ValueError with the reason when it is not.");
}
