#pragma once

// A thread that C++ makes and that Python knows by a name, and the objects that have such a thread.

#include <pybind11/pybind11.h>

#include <optional>
#include <string>

namespace aerodt::communication::python {

// The first thing a thread makes and the last it gives up: one Python state for its whole life, so that the calls of Python it
// makes do not each build one, and its name in `threading.enumerate()`. Between the two the thread has no interpreter lock.
// At its end Python forgets the thread, as 3.13 does by itself: otherwise the next one that gets the same number of the
// operating system would have its name.
class PythonThread {
 public:
  explicit PythonThread(const std::string& name);
  ~PythonThread();
  PythonThread(const PythonThread&) = delete;
  PythonThread& operator=(const PythonThread&) = delete;

 private:
  std::optional<pybind11::gil_scoped_acquire> state_;
  std::optional<pybind11::gil_scoped_release> unlocked_;
};

// Which threads end first when the interpreter ends: those that give others work. A recorder is closed by one thread at a time,
// so nobody may still be handing it lines.
enum class EndOrder { kGivers, kTakers };

// `object` has a thread. It stays alive until LetGo, or else until the interpreter ends, which calls `object.<stop>()` first: a
// thread that asks for the lock of an interpreter that is gone never ends. Call it before the thread begins. A RuntimeError once
// the interpreter ends: nobody would stop that thread.
void KeepWhileRunning(const pybind11::object& object, const char* stop, EndOrder end = EndOrder::kTakers);
// The thread has ended.
void LetGo(const pybind11::object& object);

}  // namespace aerodt::communication::python
