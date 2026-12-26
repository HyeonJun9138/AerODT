#pragma once

// Where one compiled model of an aircraft lies. Never another variant in its place.

#include <filesystem>
#include <string_view>

namespace aerodt::communication::python {

// The one folder with the compiled flight models: bin/vehicle_models in the build of the program folder `root`, filled by
// tools/build_native.py, or the folder that AERODT_NATIVE_MODEL_DIRECTORY names.
[[nodiscard]] std::filesystem::path ModelFolder(const std::filesystem::path& root);

// The file of `kind` ("pilot", "manual", "flight_runner") and `variant` in that folder. Throws std::invalid_argument for a name that
// is none and for a model that has not been built.
[[nodiscard]] std::filesystem::path ArtifactPath(std::string_view kind, std::string_view variant, const std::filesystem::path& root);

// The path an environment variable of the program names now. Empty when it is not set.
[[nodiscard]] std::filesystem::path PathInEnvironment(const char* variable);

}  // namespace aerodt::communication::python
