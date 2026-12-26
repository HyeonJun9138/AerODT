#pragma once

// Aircraft models (aircraft_library.hpp) between Python and C++.

namespace aerodt::communication::python {

// From now on a LibraryProblem reaches Python as what ctypes raised for the same file: FileNotFoundError when it or a library
// it needs is not there, AttributeError when a function is missing, OSError for the rest. Called by a binding that loads one.
void TranslateLibraryProblems();

}  // namespace aerodt::communication::python
