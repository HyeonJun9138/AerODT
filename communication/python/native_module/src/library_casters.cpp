#include "aerodt/communication/python/library_casters.hpp"

#include <pybind11/pybind11.h>

#include <exception>

#include "aerodt/communication/python/aircraft_library.hpp"

namespace aerodt::communication::python {
namespace {

namespace py = pybind11;

void Raise(const LibraryProblem& problem) {
  switch (problem.Reason()) {
    case LibraryProblem::Kind::kNotFound:
      py::set_error(PyExc_FileNotFoundError, problem.what());
      return;
    case LibraryProblem::Kind::kFunctionMissing:
      py::set_error(PyExc_AttributeError, problem.what());
      return;
    case LibraryProblem::Kind::kRefused:
      break;
  }
#ifdef _WIN32
  PyErr_SetFromWindowsErr(static_cast<int>(problem.SystemCode()));
#else
  py::set_error(PyExc_OSError, problem.what());
#endif
}

}  // namespace

void TranslateLibraryProblems() {
  static const bool known = [] {
    py::register_local_exception_translator([](std::exception_ptr given) {
      try {
        if (given) std::rethrow_exception(given);
      } catch (const LibraryProblem& problem) {
        Raise(problem);
      }
    });
    return true;
  }();
  static_cast<void>(known);
}

}  // namespace aerodt::communication::python
