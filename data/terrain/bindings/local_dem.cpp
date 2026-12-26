#include "aerodt/data/terrain/local_dem.hpp"

#include <memory>
#include <string>

#include "aerodt/communication/python/binding.hpp"

using aerodt::data::terrain::LocalDem;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::MissingField;
using aerodt::foundation::records::RecordError;

namespace {

// A manifest that is no table is an AttributeError and a field of the wrong kind a TypeError, as they were when Python asked
// the one for its fields and compared the other with a number.
[[nodiscard]] std::shared_ptr<LocalDem> Open(const std::string& directory, const Json& manifest) {
  if (!manifest.IsRecord()) throw py::attribute_error("the manifest is not a table");
  try {
    return std::make_shared<LocalDem>(aerodt::data::terrain::PathOf(directory), manifest);
  } catch (const MissingField&) {
    throw;
  } catch (const RecordError& problem) {
    throw py::type_error(problem.what());
  }
}

}  // namespace

AERODT_PYTHON_BINDING(local_dem, "terrain_source") {
  py::class_<LocalDem, aerodt::engine::contracts::TerrainSource, std::shared_ptr<LocalDem>>(module, "LocalDem")
      .def(py::init(&Open), py::arg("directory"), py::arg("manifest"))
      .def("sample_msl", &LocalDem::SampleMsl, py::arg("lon"), py::arg("lat"),
           "Height above mean sea level (EGM96) in metres, or None where the package has none.")
      .def("raster_value", &LocalDem::RasterValue, py::arg("file"), py::arg("lon"), py::arg("lat"))
      .def("close", &LocalDem::Close, py::call_guard<py::gil_scoped_release>());
}
