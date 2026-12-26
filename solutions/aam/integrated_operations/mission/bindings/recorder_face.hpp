#pragma once

// The recorder of the day as Python sees it. Its opening (the folder, `recording.json`, the run of the distances) and the files
// that are read rather than replayed are Python; every line and its thread are C++.

#include <algorithm>
#include <cstddef>
#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_thread.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/solutions/aam/mission/day_recorder.hpp"
#include "aircraft_rows.hpp"

namespace aerodt::solutions::aam::mission {

namespace python = communication::python;

class RecorderFace final : public DayRecorder, public communication::python::HoldsPython {
  using Json = foundation::records::Json;
  using Number = foundation::records::Number;

 public:
  RecorderFace(const std::u8string& directory, std::string log) : DayRecorder(directory), log_(std::move(log)) {}
  ~RecorderFace() override {
    if (!methods.Any()) return;
    const py::gil_scoped_acquire lock;
    methods.ReleasePython();
  }

  // From C++.
  void Event(SharedRecord row) override {
    methods.Call<void>(kEvent, *this, [&] { DayRecorder::Event(row); }, row);
  }
  void Diagnostic(SharedRecord row) override {
    methods.Call<void>(kDiagnostic, *this, [&] { DayRecorder::Diagnostic(row); }, row);
  }
  void Close() override {
    DayRecorder::Close();
    const py::gil_scoped_acquire lock;
    python::LetGo(Self());
  }

  // From Python, where an error of the opening is the caller's own.
  void TrackRows(Number moment, const py::iterable& states) {
    static const python::Key kFlight("flight_id");
    WaitUntilOpen();
    const py::list rows(states);
    std::vector<bool> with_flight;
    for (const py::handle row : rows) with_flight.push_back(python::Truthy(python::Field(row, kFlight)));
    auto fleet = std::make_shared<Fleet>();
    std::exception_ptr broken;
    for (std::size_t i = 0; i < rows.size(); ++i) {
      try {
        fleet->push_back(ReadRecordedAircraft(rows[i], with_flight[i]));
      } catch (const std::exception&) {
        // It stops the lines, but its flight has been counted like those after it.
        broken = std::current_exception();
        const auto left = std::count(with_flight.begin() + static_cast<std::ptrdiff_t>(i), with_flight.end(), true);
        return TrackFleet(moment, std::move(fleet), broken, left);
      }
    }
    TrackFleet(moment, std::move(fleet));
  }
  void EventDict(const py::object& event) {
    WaitUntilOpen();
    if (SharedRecord row = RecordOf(event, true)) DayRecorder::Event(std::move(row));
  }
  void DiagnosticDict(const py::object& diagnostic) {
    WaitUntilOpen();
    if (SharedRecord row = RecordOf(diagnostic, false)) DayRecorder::Diagnostic(std::move(row));
  }

  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  enum Method { kEvent, kDiagnostic, kTrack };
  python::Replacements methods{"event", "diagnostic", "track"};

 protected:
  void StartWriter() override {
    const py::gil_scoped_acquire lock;
    python::KeepWhileRunning(Self(), "_stop_writing");
    try {
      DayRecorder::StartWriter();
    } catch (...) {
      python::LetGo(Self());
      throw;
    }
  }
  void Write() override {
    const python::PythonThread known("scenario-recorder");
    DayRecorder::Write();
  }
  std::shared_ptr<data::simulation::ProximityRecords> Open() override {
    const py::gil_scoped_acquire lock;
    auto object = std::make_unique<py::object>(Self().attr("_open")());
    auto* const records = object->cast<data::simulation::ProximityRecords*>();
    if (!records) throw py::type_error("_open() gave no records of the distances");
    // The Python object lives as long as the thread writes to it: its replaced methods get it as their first argument.
    return {records, [kept = object.release()](data::simulation::ProximityRecords*) {
              const py::gil_scoped_acquire again;
              delete kept;
            }};
  }
  void Report(const std::exception&) override {
    const py::gil_scoped_acquire lock;
    py::detail::try_translate_exceptions();  // the error in hand becomes the Python exception it stands for
    const py::error_already_set problem;
    py::module_::import("logging").attr("getLogger")(log_).attr("exception")("scenario recorder write failed",
                                                                             py::arg("exc_info") = problem.value());
  }
  void WithoutPythonLock(const std::function<void()>& wait) override {
    std::optional<py::gil_scoped_release> unlocked;
    if (PyGILState_Check()) unlocked.emplace();
    wait();
  }

 private:
  [[nodiscard]] py::object Self() const { return py::cast(this, py::return_value_policy::reference); }
  // As it is now: the day goes on editing the dict. Nothing when it is no JSON; that has been noted then.
  [[nodiscard]] SharedRecord RecordOf(const py::object& row, bool is_event) {
    try {
      return std::make_shared<const Json>(python::ToJson(row));
    } catch (const std::exception&) {
      Broken(std::current_exception(), is_event);
      return nullptr;
    }
  }

  std::string log_;
};

}  // namespace aerodt::solutions::aam::mission
