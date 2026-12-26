// The recorder of the day (recorder_face.hpp) and the rows of its timing, bound for Python.
#include "recorder_face.hpp"

#include <memory>
#include <string>

#include "aerodt/communication/python/binding.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using mission::HeartbeatRows;
using mission::RecorderFace;

AERODT_PYTHON_BINDING(day_recorder, "live_entities", "proximity_records") {
  py::class_<HeartbeatRows, std::shared_ptr<HeartbeatRows>>(module, "HeartbeatRows",
                                                            "Where the time of the heartbeats went; any thread adds.")
      .def(py::init<>())
      .def("add", &HeartbeatRows::Add, py::arg("name"), py::arg("seconds") = 0.0, py::arg("count") = 1)
      .def("note", &HeartbeatRows::Note, py::arg("name"), py::arg("value"))
      .def("take", [](HeartbeatRows& self) {  // {name: (count, total ms, longest ms)} by name
        py::dict rows;
        for (const auto& [name, row] : self.Take()) rows[py::str(name)] = py::make_tuple(row.count, row.total_ms, row.longest_ms);
        return rows;
      })
      .def("notes", [](const HeartbeatRows& self) {
        py::dict notes;
        for (const auto& [name, value] : self.Notes()) notes[py::str(name)] = py::cast(value);
        return notes;
      });

  py::class_<RecorderFace, std::shared_ptr<RecorderFace>> recorder(module, "DayRecorder", python::CollectsCycles<RecorderFace>());
  recorder
      .def(py::init<const std::u8string&, std::string>(), py::arg("directory"), py::arg("log"))
      .def("_measure", &RecorderFace::Measure, py::arg("rows"))
      .def("wait_until_open", &RecorderFace::WaitUntilOpen)
      .def("_wait", &RecorderFace::Wait, "Everything asked for so far is on the disk and in the records of the distances.")
      .def("flush", &RecorderFace::Flush, "That, and the file of the distances.")
      .def("_stop_writing", &RecorderFace::Close, "Waits, ends the thread, closes the files.")
      .def_property_readonly("rows", &RecorderFace::Rows)
      .def_property_readonly("events", &RecorderFace::Events)
      .def_property_readonly("write_errors", &RecorderFace::WriteErrors)
      .def_property_readonly("pending", &RecorderFace::Pending);
  // Rows of `states()`; those with a flight are written. A day hands over its frames in C++; where a function is in the place of
  // this one, the session reads the rows for it.
  python::DefineReplaceable(recorder, &RecorderFace::methods, "track", &RecorderFace::TrackRows, py::arg("moment"), py::arg("states"));
  python::DefineReplaceable(recorder, &RecorderFace::methods, "event", &RecorderFace::EventDict, py::arg("event"));
  python::DefineReplaceable(recorder, &RecorderFace::methods, "diagnostic", &RecorderFace::DiagnosticDict, py::arg("diagnostic"));
  python::AddReplaceableMethods(recorder, &RecorderFace::methods);
}
