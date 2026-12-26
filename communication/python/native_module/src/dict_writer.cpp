#include "aerodt/communication/python/dict_writer.hpp"

#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {
namespace {

pybind11::object NameOf(std::string_view name) {
  PyObject* const text = PyUnicode_FromStringAndSize(name.data(), static_cast<Py_ssize_t>(name.size()));
  if (text == nullptr) throw pybind11::error_already_set();
  return pybind11::reinterpret_steal<pybind11::object>(text);
}

void Put(const pybind11::dict& record, std::string_view name, const pybind11::object& value) {
  if (PyDict_SetItem(record.ptr(), NameOf(name).ptr(), value.ptr()) != 0) throw pybind11::error_already_set();
}

}  // namespace

void DictWriter::Set(std::string_view name, foundation::records::Json value) { Put(record_, name, FromJson(value)); }

void DictWriter::SetTuple(std::string_view name, std::span<const double> values) {
  pybind11::tuple tuple(values.size());
  for (std::size_t i = 0; i < values.size(); ++i) tuple[i] = pybind11::float_(values[i]);
  Put(record_, name, tuple);
}

std::unique_ptr<foundation::records::RecordWriter> DictWriter::Open(std::string_view name) {
  PyObject* const found = PyDict_GetItemWithError(record_.ptr(), NameOf(name).ptr());
  if (found == nullptr && PyErr_Occurred()) throw pybind11::error_already_set();
  if (found != nullptr && PyDict_Check(found)) {
    return std::make_unique<DictWriter>(pybind11::reinterpret_borrow<pybind11::dict>(found));
  }
  pybind11::dict inner;
  Put(record_, name, inner);
  return std::make_unique<DictWriter>(std::move(inner));
}

std::unique_ptr<foundation::records::RecordWriter> DictWriter::Append(std::string_view name) {
  PyObject* list = PyDict_GetItemWithError(record_.ptr(), NameOf(name).ptr());
  if (list == nullptr && PyErr_Occurred()) throw pybind11::error_already_set();
  if (list == nullptr || !PyList_Check(list)) {
    const pybind11::list made;
    Put(record_, name, made);
    list = made.ptr();  // the record holds it
  }
  pybind11::dict inner;
  if (PyList_Append(list, inner.ptr()) != 0) throw pybind11::error_already_set();
  return std::make_unique<DictWriter>(std::move(inner));
}

void DictWriter::Update(const pybind11::dict& other) {
  if (PyDict_Update(record_.ptr(), other.ptr()) != 0) throw pybind11::error_already_set();
}

}  // namespace aerodt::communication::python
