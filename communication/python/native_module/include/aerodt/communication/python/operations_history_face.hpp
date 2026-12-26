#pragma once

// The events of a day (data/simulation/operations_history.hpp) as Python reads them, and how it takes in the list of an engine
// that is Python. Every call needs the interpreter lock.

#include <cstddef>
#include <memory>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"  // of its numbers; without it another caster would be linked
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/data/simulation/operations_history.hpp"

namespace aerodt::communication::python {

// The history as Python reads it: a list of dicts of its own that only ever grows.
class HistoryFace final : public data::simulation::OperationsHistory, public HoldsPython {
 public:
  using EngineList = ListView<data::simulation::SharedRecord>;  // `engine.events` of the C++ engine

  // Takes in what is new at the end of the engine's list.
  void LookAt(const py::object& events) {
    if (py::isinstance<EngineList>(events)) {
      Observe(events.cast<const EngineList&>().Items());
    } else {
      LookAtDicts(events);
    }
  }
  py::object Look(const py::object& events) {
    LookAt(events);
    return Rows();
  }

  [[nodiscard]] py::object Rows() {
    Show(Events());
    return rows_;
  }
  // The rows of `events`, a copy of the first ones of Events(). Without whatever guards the history: it only grows.
  [[nodiscard]] py::object RowsOf(const std::vector<data::simulation::SharedRecord>& events) {
    Show(events);
    return rows_[py::slice(0, static_cast<py::ssize_t>(events.size()), 1)];
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(rows_.ptr());
    Py_VISIT(last_.ptr());
    return 0;
  }
  void ReleasePython() override {
    rows_ = py::object();
    last_ = py::object();
  }

 private:
  // Makes the rows that are missing. Python code may run while one is made (the garbage collector calls some), and with it another
  // thread that makes the same row: whoever finds that throws his own away.
  void Show(const std::vector<data::simulation::SharedRecord>& events) {
    while (shown_ < events.size()) {
      const std::size_t next = shown_;
      const py::object row = FromJson(*events[next]);
      if (shown_ != next) continue;
      rows_.attr("append")(row);
      ++shown_;
    }
  }

  // The engine in Python appends to a list of dicts and may change one afterwards: each is taken as it is now, once, and
  // recognised by being the same object.
  void LookAtDicts(const py::object& events) {
    const Items latest(events);
    std::size_t first_new = known_;
    if (last_ && (known_ > latest.Size() || !latest[known_ - 1].is(last_))) {
      first_new = latest.Size();
      while (first_new > 0 && !latest[first_new - 1].is(last_)) --first_new;
    }
    std::vector<data::simulation::SharedRecord> added;
    added.reserve(latest.Size() - first_new);
    for (std::size_t i = first_new; i < latest.Size(); ++i) {
      py::getattr(latest[i], "get");  // AttributeError for what is no record
      added.push_back(std::make_shared<const foundation::records::Json>(ToJson(latest[i])));
    }
    Append(added, latest.Size());
    known_ = latest.Size();
    last_ = known_ ? py::reinterpret_borrow<py::object>(latest[known_ - 1]) : py::object();
  }

  py::object rows_ = py::list();
  std::size_t shown_{0};  // how many events have a row
  py::object last_;       // of the engine's list at the last look, and how many there were
  std::size_t known_{0};
};

}  // namespace aerodt::communication::python
