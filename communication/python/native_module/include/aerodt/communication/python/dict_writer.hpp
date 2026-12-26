#pragma once

// A Python dictionary that several hands write (foundation/records/record_writer.hpp). A name that is written again keeps its
// place. Needs Python's lock.

#include <pybind11/pybind11.h>

#include <memory>
#include <span>
#include <string_view>
#include <utility>

#include "aerodt/foundation/records/record_writer.hpp"

namespace aerodt::communication::python {

class DictWriter final : public foundation::records::RecordWriter {
 public:
  explicit DictWriter(pybind11::dict record = pybind11::dict()) : record_(std::move(record)) {}

  void Set(std::string_view name, foundation::records::Json value) override;
  void SetTuple(std::string_view name, std::span<const double> values) override;
  [[nodiscard]] std::unique_ptr<foundation::records::RecordWriter> Open(std::string_view name) override;
  [[nodiscard]] std::unique_ptr<foundation::records::RecordWriter> Append(std::string_view name) override;

  // Every member of a Python dictionary, the same objects.
  void Update(const pybind11::dict& other);

  [[nodiscard]] const pybind11::dict& Record() const { return record_; }

 private:
  pybind11::dict record_;
};

}  // namespace aerodt::communication::python
