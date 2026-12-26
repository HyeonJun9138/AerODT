#pragma once

// From a Python object to the C++ object behind it (foundation/native_seat.py).

#include <pybind11/pybind11.h>

#include <memory>

namespace aerodt::communication::python {

// The `native_seat` of the object when asking it is the same as asking the object: the class of the object is one that only
// passes everything on, not one derived from it, and nobody has put another function in the place of a method, neither on the
// class, nor on one it derives from, nor on the object. An empty object otherwise: then Python has to be asked.
//
// Python code can change the answer at any time. Ask again before every run.
[[nodiscard]] pybind11::object NativeBehind(pybind11::handle given);

// Whether the class of the object is one of C++. A Python class derived from such a class may have methods of its own, and
// those count.
[[nodiscard]] bool IsOfCppClass(pybind11::handle given);

// The C++ face of what Python hands over for a seat, null for None: the C++ object itself, the one behind a class that only
// passes on, or an `Adapter` that asks Python. The adapter keeps a handle: the object has to live as long as the face.
template <typename Seat, typename Adapter>
[[nodiscard]] std::shared_ptr<Seat> SeatOf(pybind11::handle given) {
  if (given.is_none()) return nullptr;
  if (IsOfCppClass(given) && pybind11::isinstance<Seat>(given)) return given.cast<std::shared_ptr<Seat>>();
  if (const pybind11::object native = NativeBehind(given)) return native.cast<std::shared_ptr<Seat>>();
  return std::make_shared<Adapter>(given);
}

}  // namespace aerodt::communication::python
