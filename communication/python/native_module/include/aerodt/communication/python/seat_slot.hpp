#pragma once

// One seat of an engine: what Python put there, and the C++ face of it that the engine calls.
//
//   SeatSlot<PilotSeat> pilots;                                      // member of ReplaceableEngine
//   pilots.Set(given, native ? native : std::make_shared<PythonPilots>(given));
//   engine.def_property("pilots", [](ReplaceableEngine& self) { return self.pilots.Given(); }, ...);
//
// The slot owns the Python object, and it alone: `engine.pilots is pilots` holds, a Python class derived from a C++ seat keeps
// its Python half (pybind11 keeps only the C++ half alive through a std::shared_ptr, and the overridden methods are gone when
// the last Python reference is), functions set on the object stay, and the garbage collector sees the reference. An adapter
// therefore keeps a pybind11::handle, not an object of its own.
//
// The same holds for a part that C++ makes itself and on which tests put functions (`engine._terminal.blockers = ...`, a new
// `_terminal` at every reset). What std::make_shared makes has the bare C++ type in Python and refuses the function, so the
// part is made by its Python class. The engine asks a virtual method for it, and the class in the bindings answers with
//
//   std::shared_ptr<TerminalReservations> MakeTerminal(const TerminalRules& rules) override {
//     const py::gil_scoped_acquire lock;
//     return terminal.Make<ReplaceableTerminal>(py::cast(this, py::return_value_policy::reference).attr("_terminal_class"),
//                                               rules.horizontal_m, ...);
//   }

#include <pybind11/pybind11.h>

#include <memory>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"

namespace aerodt::communication::python {

template <typename Seat>
class SeatSlot final : public HoldsPython {
 public:
  // Under the interpreter lock, never during a run. None and a null face empty the seat.
  void Set(pybind11::object given, std::shared_ptr<Seat> face) {
    const pybind11::object before = std::move(given_);  // let go of last: that can run Python code
    const std::shared_ptr<Seat> face_before = std::move(face_);
    given_ = given.is_none() ? pybind11::object() : std::move(given);
    face_ = std::move(face);
  }
  // A new object of a Python class that derives from the bound class `Bound` (which needs a std::shared_ptr holder).
  template <typename Bound, typename... Arguments>
  std::shared_ptr<Seat> Make(const pybind11::object& python_class, Arguments&&... arguments) {
    pybind11::object made = python_class(std::forward<Arguments>(arguments)...);
    auto face = made.template cast<std::shared_ptr<Bound>>();
    Set(std::move(made), std::move(face));
    return face_;
  }
  [[nodiscard]] pybind11::object Given() const { return given_ ? given_ : pybind11::none(); }
  [[nodiscard]] const std::shared_ptr<Seat>& Face() const { return face_; }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(given_.ptr());
    return 0;
  }
  void ReleasePython() override { Set(pybind11::none(), nullptr); }

 private:
  pybind11::object given_;
  std::shared_ptr<Seat> face_;
};

}  // namespace aerodt::communication::python
