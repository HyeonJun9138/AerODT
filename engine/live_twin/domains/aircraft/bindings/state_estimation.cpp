#include "aerodt/engine/live_twin/aircraft/state_estimation.hpp"

#include <cstddef>
#include <memory>
#include <optional>
#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

using aerodt::communication::python::Items;
using aerodt::communication::python::Key;
using aerodt::communication::python::ToPython;
using aerodt::communication::python::Truthy;
using aerodt::engine::live_twin::aircraft::AircraftObservation;
using aerodt::engine::live_twin::aircraft::AircraftObservations;

namespace {

struct NumberName {
  Key name;
  double AircraftObservation::*member;
  std::size_t column;  // in a state vector of OpenSky
};

// In the order in which they are read, so an error in one of them is the first one there is.
[[nodiscard]] const auto& Numbers() {
  using Row = AircraftObservation;
  // Column 13 is the geometric height. A row without it is left out: pressure altitude (column 7) is not WGS84 height.
  static const NumberName names[]{{Key("latitude"), &Row::latitude_deg, 6},
                                  {Key("longitude"), &Row::longitude_deg, 5},
                                  {Key("altitude_m"), &Row::altitude_m, 13},
                                  {Key("speed_mps"), &Row::speed_mps, 9},
                                  {Key("track_deg"), &Row::track_deg, 10},
                                  {Key("vertical_rate_mps"), &Row::vertical_rate_mps, 11},
                                  {Key("observed_at"), &Row::observed_at_s, 3}};
  return names;
}

[[nodiscard]] bool IsMapping(py::handle value) {
  if (PyDict_Check(value.ptr()) || Py_TYPE(value.ptr()) == &PyDictProxy_Type) return true;
  return py::isinstance(value, py::module_::import("collections.abc").attr("Mapping"));
}
[[nodiscard]] bool IsRow(py::handle value) { return PyList_Check(value.ptr()) || PyTuple_Check(value.ptr()); }

[[nodiscard]] py::object Made(PyObject* result) {
  if (!result) throw py::error_already_set();
  return py::reinterpret_steal<py::object>(result);
}
[[nodiscard]] py::object Item(py::handle mapping, const Key& key) { return Made(PyObject_GetItem(mapping.ptr(), key.ptr())); }

[[nodiscard]] double AsFloat(py::handle value) { return PyFloat_AS_DOUBLE(Made(PyNumber_Float(value.ptr())).ptr()); }

[[nodiscard]] std::string AsText(py::handle value) {  // str(value)
  std::string text;
  aerodt::communication::python::Read(Made(PyObject_Str(value.ptr())), text);
  return text;
}

// `number(field)`, `id()` and `name()` say where the values are. A value that is missing or of another kind leaves the row out.
template <typename Number, typename Id, typename Name>
void AddRow(AircraftObservations& observations, Number&& number, Id&& id, Name&& name) {
  try {
    AircraftObservation reading;
    for (const NumberName& field : Numbers()) reading.*field.member = AsFloat(number(field));
    if (!IsPlausible(reading)) return;
    reading.id = AsText(id());
    reading.name = name();
    if (auto checked = Checked(std::move(reading))) observations.rows.push_back(std::move(*checked));
  } catch (const py::error_already_set& problem) {
    if (!problem.matches(PyExc_KeyError) && !problem.matches(PyExc_TypeError) && !problem.matches(PyExc_ValueError)) throw;
  }
}

void ReadAircraft(py::handle payload, AircraftObservations& observations) {
  static const Key kId("id");
  static const Key kName("name");
  if (!IsRow(payload)) return;
  const Items items(payload);
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const py::handle item = items[i];
    if (!IsMapping(item)) continue;
    AddRow(observations, [item](const NumberName& field) { return Item(item, field.name); }, [item] { return Item(item, kId); },
           [item] {
             const py::object name = item.attr("get")(py::handle(kName.ptr()));
             return Truthy(name) ? AsText(name) : std::string();
           });
  }
}

void ReadOpenSky(py::handle payload, AircraftObservations& observations) {
  if (!IsMapping(payload)) return;
  const py::object states = payload.attr("get")("states");
  if (!Truthy(states) || !IsRow(states)) return;
  const Items rows(states);
  for (std::size_t i = 0; i < rows.Size(); ++i) {
    if (!IsRow(rows[i]) || Items(rows[i]).Size() < 14) continue;
    const Items row(rows[i]);
    AddRow(observations, [&row](const NumberName& field) { return row[field.column]; }, [&row] { return row[0]; }, [&row] {
      return std::string(aerodt::foundation::text::Stripped(AsText(Truthy(row[1]) ? row[1] : row[0])));
    });
  }
}

}  // namespace

AERODT_PYTHON_BINDING(state_estimation) {
  // The rows of a record, which the live tick takes as they are. As dicts for everybody else: `rows()`.
  py::class_<AircraftObservations, std::shared_ptr<AircraftObservations>>(module, "AircraftObservations")
      .def("__len__", [](const AircraftObservations& self) { return self.rows.size(); })
      .def("rows", [](const AircraftObservations& self) {
        py::list rows;
        for (const AircraftObservation& observation : self.rows) {
          py::dict row;
          for (const NumberName& field : Numbers()) row[py::handle(field.name.ptr())] = observation.*field.member;
          row["id"] = ToPython(observation.id);
          row["name"] = ToPython(observation.name);
          rows.append(std::move(row));
        }
        return rows;
      });
  module.def("read_observations", [](const std::string& format, const py::object& payload) {
    auto observations = std::make_shared<AircraftObservations>();
    if (format == "aircraft_v1") ReadAircraft(payload, *observations);
    if (format == "opensky_states") ReadOpenSky(payload, *observations);
    return observations;
  }, py::arg("format"), py::arg("payload"));
}
