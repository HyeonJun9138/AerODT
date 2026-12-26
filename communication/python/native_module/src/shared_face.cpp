#include "aerodt/communication/python/shared_face.hpp"

#include <algorithm>
#include <unordered_map>
#include <utility>
#include <vector>

namespace aerodt::communication::python {
namespace {

// Python objects that belong to C++ values, by the address of the value. Guarded by the GIL.
class Keeper {
 public:
  pybind11::object Of(const std::shared_ptr<const void>& value, const std::function<pybind11::object()>& make) {
    const auto found = by_address_.find(value.get());
    if (found != by_address_.end() && !found->second.value.expired()) return found->second.object;
    pybind11::object made = make();
    auto& entry = by_address_[value.get()];
    const pybind11::object before = std::move(entry.object);  // of a value that lived at this address earlier
    entry = {value, made};
    if (by_address_.size() >= sweep_at_) Sweep();  // when the table has doubled
    return made;
  }
  void Sweep() {
    std::vector<pybind11::object> dropped;  // released after the table is whole again: releasing can run Python code
    for (auto at = by_address_.begin(); at != by_address_.end();) {
      if (!at->second.value.expired()) {
        ++at;
        continue;
      }
      dropped.push_back(std::move(at->second.object));
      at = by_address_.erase(at);
    }
    sweep_at_ = std::max<std::size_t>(256, 2 * by_address_.size());
  }
  [[nodiscard]] std::size_t Size() const { return by_address_.size(); }

 private:
  struct Kept {
    std::weak_ptr<const void> value;
    pybind11::object object;
  };
  std::unordered_map<const void*, Kept> by_address_;
  std::size_t sweep_at_{256};
};

// Never destroyed: at the end of the process the interpreter may be gone first.
Keeper& Faces() {
  static auto* const faces = new Keeper;
  return *faces;
}
Keeper& Notes() {
  static auto* const notes = new Keeper;
  return *notes;
}

}  // namespace

pybind11::object SharedFace(const std::shared_ptr<const void>& value, const std::function<pybind11::object()>& make) {
  return value ? Faces().Of(value, make) : pybind11::none();
}

pybind11::dict NotesOf(const std::shared_ptr<const void>& object) {
  return pybind11::reinterpret_steal<pybind11::dict>(Notes().Of(object, [] { return pybind11::dict(); }).release());
}

void ForgetDeadFaces() {
  Faces().Sweep();
  Notes().Sweep();
}

std::size_t FacesKept() { return Faces().Size() + Notes().Size(); }

}  // namespace aerodt::communication::python
