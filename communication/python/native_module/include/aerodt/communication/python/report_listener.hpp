#pragma once

// A Python function that hears the reports of the vertiport operators.
//
// The garbage collector does not see that the operators hold it. A function that itself holds the operators keeps both alive.

#include <pybind11/pybind11.h>

#include <memory>
#include <utility>

#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"

namespace aerodt::communication::python {

class PythonReportListener final : public engine::contracts::VertiportReportListener {
 public:
  explicit PythonReportListener(pybind11::object hear) : hear_(std::move(hear)) {}

  void Ingest(const std::shared_ptr<const engine::contracts::VertiportResourceReport>& report) override {
    const pybind11::gil_scoped_acquire lock;
    // Python cannot change it.
    CallPython<void>("listener", hear_.Get(), std::const_pointer_cast<engine::contracts::VertiportResourceReport>(report));
  }
  // `monitor.ingest` is a new object every time it is asked for, and equal to the one before.
  [[nodiscard]] bool IsSame(const engine::contracts::VertiportReportListener& other) const override {
    const auto* const python = dynamic_cast<const PythonReportListener*>(&other);
    const pybind11::gil_scoped_acquire lock;
    return python && hear_.Get().equal(python->hear_.Get());
  }

 private:
  HeldObject hear_;
};

}  // namespace aerodt::communication::python
