#pragma once

// What an electric power train shows of itself, as the dicts the displays and the recorder read.

#include <pybind11/pybind11.h>

#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/engine/simulation/vdt_electric.hpp"
#include "aerodt/engine/simulation/vdt_original_drive.hpp"

namespace aerodt::communication::python {

// Of anything with a `WriteTo(RecordWriter&)`.
template <typename Written>
[[nodiscard]] pybind11::dict ToRecord(const Written& written) {
  DictWriter record;
  written.WriteTo(record);
  return record.Record();
}

[[nodiscard]] inline pybind11::dict OriginalDriveRecord(const engine::simulation::DriveTelemetry& drive) {
  DictWriter record;
  engine::simulation::WriteOriginalDrive(record, drive);
  return record.Record();
}

}  // namespace aerodt::communication::python
