#pragma once

// Finished entities (engine/contracts/live_entities.hpp) as Python sees them: a sequence of the dataclass TwinEntity, whose
// objects are made when somebody first looks at one, and kept. The entities themselves hold nothing of Python.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <memory>
#include <utility>
#include <vector>

#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/engine/contracts/live_entities.hpp"

namespace aerodt::communication::python {

class EntitiesFace final : public HoldsPython {
 public:
  explicit EntitiesFace(std::shared_ptr<const engine::contracts::LiveEntities> entities)
      : entities_(std::move(entities)), made_(entities_->All().size()) {}

  [[nodiscard]] const std::shared_ptr<const engine::contracts::LiveEntities>& Entities() const { return entities_; }
  [[nodiscard]] std::size_t Size() const { return made_.size(); }
  // With the interpreter lock.
  [[nodiscard]] pybind11::object At(std::size_t index) {
    if (!made_[index]) {
      pybind11::object made = ToPython(entities_->All()[index]);
      if (!made_[index]) made_[index] = std::move(made);  // another thread may have made it meanwhile: everybody gets the first
    }
    return made_[index];
  }

  int VisitPython(visitproc visit, void* arg) const override {
    for (const pybind11::object& entity : made_) Py_VISIT(entity.ptr());
    return 0;
  }
  void ReleasePython() override {
    for (pybind11::object& entity : made_) const pybind11::object gone = std::move(entity);
  }

 private:
  std::shared_ptr<const engine::contracts::LiveEntities> entities_;
  std::vector<pybind11::object> made_;
};

}  // namespace aerodt::communication::python
