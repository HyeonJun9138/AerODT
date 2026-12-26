#include "aerodt/communication/python/native_model_artifacts.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/path_casters.hpp"

namespace files = aerodt::communication::python;

AERODT_PYTHON_BINDING(native_model_artifacts) {
  module.def("artifact_path", [](const py::object& kind, const py::object& variant, const std::filesystem::path& root) {
    // Something that is no text is not the name of a kind either.
    const std::string_view name = py::isinstance<py::str>(kind) ? files::Text(kind) : std::string_view();
    return files::ArtifactPath(name, name.empty() ? std::string_view() : files::Text(variant), root);
  }, py::arg("kind"), py::arg("variant"), py::arg("root"));
  module.def("model_folder", &files::ModelFolder, py::arg("root"));
}
