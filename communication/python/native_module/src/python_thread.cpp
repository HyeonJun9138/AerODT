#include "aerodt/communication/python/python_thread.hpp"

#include <stdexcept>

namespace aerodt::communication::python {

namespace py = pybind11;

namespace {

// Whoever has a thread, with the name of the method that ends it and whether it takes its work from others. Never freed: it is
// asked when the interpreter ends.
[[nodiscard]] py::dict Kept() {
  static PyObject* const kept = PyDict_New();
  return py::reinterpret_borrow<py::dict>(kept);
}

bool ending = false;  // with the interpreter lock

void StopAll() {
  ending = true;
  const py::dict kept = Kept();
  const auto first_of = [&kept](bool takers) {
    for (const auto& [key, entry] : kept)
      if (py::reinterpret_borrow<py::tuple>(entry)[2].cast<bool>() == takers) return py::reinterpret_borrow<py::object>(key);
    return py::object();
  };
  for (const bool takers : {false, true}) {
    while (const py::object key = first_of(takers)) {
      const py::tuple entry = kept.attr("pop")(key);
      try {
        entry[0].attr(entry[1])();
      } catch (py::error_already_set& error) {
        error.discard_as_unraisable("the end of a thread");
      }
    }
  }
}

}  // namespace

PythonThread::PythonThread(const std::string& name) {
  state_.emplace();
  try {
    py::module_::import("threading").attr("current_thread")().attr("name") = name;
  } catch (py::error_already_set& error) {
    error.discard_as_unraisable("the name of a thread");
  }
  unlocked_.emplace();
}

PythonThread::~PythonThread() {
  unlocked_.reset();
  try {
    const py::module_ threading = py::module_::import("threading");
    const py::object lock = threading.attr("_active_limbo_lock");
    lock.attr("acquire")();
    PyObject* const active = py::object(threading.attr("_active")).ptr();
    const py::object number = threading.attr("get_ident")();
    if (PyDict_DelItem(active, number.ptr()) != 0) PyErr_Clear();
    lock.attr("release")();
  } catch (py::error_already_set& error) {
    error.discard_as_unraisable("the end of a thread");
  }
  state_.reset();
}

void KeepWhileRunning(const py::object& object, const char* stop, EndOrder end) {
  if (ending) throw std::runtime_error("the interpreter ends: no thread begins any more");
  static bool asked = false;  // with the interpreter lock
  if (!asked) {
    py::module_::import("atexit").attr("register")(py::cpp_function(&StopAll));
    asked = true;
  }
  Kept()[py::int_(reinterpret_cast<std::uintptr_t>(object.ptr()))] = py::make_tuple(object, stop, end == EndOrder::kTakers);
}

void LetGo(const py::object& object) {
  Kept().attr("pop")(py::int_(reinterpret_cast<std::uintptr_t>(object.ptr())), py::none());
}

}  // namespace aerodt::communication::python
