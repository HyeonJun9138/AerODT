#pragma once

// One Python object for an immutable C++ value that many hold.
//
// Turning a long record into dicts and lists takes as long as the record is big, and a screen asks for the same one again and
// again. The object is made at the first question and given again as long as the C++ value lives, so `route.boarding is
// route.boarding` holds. Whoever changes the object changes only the object: copy it first, as
// with any shared dict.
//
// It is always made from the C++ value. The dict that Python handed over is not it: its owner may go on changing it, and
// Python would then read something else than C++ calculates with.
//
// `std::shared_ptr<const Json>` is converted this way everywhere (record_casters.hpp), so a list of events
// (`BindList<std::shared_ptr<const Json>>`) gives the same dict for the same event at every look; the session tells new events
// from old ones by `is`.

#include <pybind11/pybind11.h>

#include <functional>
#include <memory>

namespace aerodt::communication::python {

// The object made for `value`, by `make` when there is none yet. Holds the GIL; the value must be immutable.
[[nodiscard]] pybind11::object SharedFace(const std::shared_ptr<const void>& value,
                                          const std::function<pybind11::object()>& make);
// A dict that belongs to a shared C++ object, for what Python remembers about it. It is as old as the object, not as the Python
// object that shows it, and lies in a table of its own: an object and its first member have one address.
[[nodiscard]] pybind11::dict NotesOf(const std::shared_ptr<const void>& object);
// Lets go of the faces and notes whose value is gone. That happens by itself now and then; whoever drops a day asks for it.
void ForgetDeadFaces();
// For tests: how many are kept.
[[nodiscard]] std::size_t FacesKept();

}  // namespace aerodt::communication::python
