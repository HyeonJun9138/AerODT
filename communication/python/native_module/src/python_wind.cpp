#include "aerodt/communication/python/python_wind.hpp"

#include <utility>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"

namespace py = pybind11;

namespace aerodt::communication::python {
namespace {

using engine::contracts::WindField;
using engine::contracts::WindVelocity;

[[nodiscard]] WindVelocity VelocityFrom(const py::object& answer) {
  const Items parts(answer);
  if (parts.Size() != 3) throw py::value_error("a wind has a part to the north, to the east and down");
  return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
}

class PythonWind final : public WindField {
 public:
  explicit PythonWind(py::object field) : field_(std::move(field)), at_height_(field_.Attribute("at_height")) {}

  [[nodiscard]] WindVelocity At(double time_s) const override {
    const py::gil_scoped_acquire lock;
    return VelocityFrom(CallPython<py::object>("wind field", field_.Get(), time_s));
  }
  [[nodiscard]] WindVelocity AtHeight(double time_s, double agl_m) const override {
    if (at_height_.Get().is_none()) return At(time_s);
    const py::gil_scoped_acquire lock;
    return VelocityFrom(CallPython<py::object>("at_height", at_height_.Get(), time_s, agl_m));
  }
  [[nodiscard]] const py::object& Field() const { return field_.Get(); }
  int Visit(visitproc visit, void* arg) const {
    Py_VISIT(field_.Get().ptr());
    Py_VISIT(at_height_.Get().ptr());
    return 0;
  }

 private:
  HeldObject field_;
  HeldObject at_height_;
};

}  // namespace

std::shared_ptr<const WindField> WindFieldFrom(const py::object& field) {
  if (field.is_none()) return nullptr;
  if (py::isinstance<WindField>(field)) return field.cast<std::shared_ptr<WindField>>();
  return std::make_shared<const PythonWind>(field);
}

py::object ObjectOf(const std::shared_ptr<const WindField>& field) {
  if (!field) return py::none();
  if (const auto* const python = dynamic_cast<const PythonWind*>(field.get())) return python->Field();
  return py::cast(std::const_pointer_cast<WindField>(field));
}

int VisitWind(const WindField* field, visitproc visit, void* arg) {
  const auto* const python = dynamic_cast<const PythonWind*>(field);
  return python ? python->Visit(visit, arg) : 0;
}

}  // namespace aerodt::communication::python
