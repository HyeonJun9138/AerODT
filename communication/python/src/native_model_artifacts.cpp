#include "aerodt/communication/python/native_model_artifacts.hpp"

#include <algorithm>
#include <array>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <system_error>

#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace aerodt::communication::python {
namespace {

constexpr std::array<std::string_view, 3> kKinds{"pilot", "manual", "flight_runner"};

[[nodiscard]] bool IsVariant(std::string_view text) {
  return !text.empty() && std::all_of(text.begin(), text.end(), [](char letter) {
    return (letter >= 'a' && letter <= 'z') || (letter >= '0' && letter <= '9') || letter == '_';
  });
}

[[nodiscard]] std::string FileName(std::string_view kind, std::string_view variant) {
  const std::string stem = "aerodt_uam_" + std::string(kind) + "_" + std::string(variant);
#ifdef _WIN32
  return stem + (kind == "flight_runner" ? ".exe" : ".dll");
#else
  return kind == "flight_runner" ? stem : "lib" + stem + ".so";
#endif
}

}  // namespace

std::filesystem::path PathInEnvironment(const char* variable) {
#ifdef _WIN32  // the environment of the program itself, not the copy the C library made of it
  const std::wstring name(variable, variable + std::char_traits<char>::length(variable));
  const DWORD size = GetEnvironmentVariableW(name.c_str(), nullptr, 0);
  if (!size) return {};
  std::wstring text(size, L'\0');
  text.resize(GetEnvironmentVariableW(name.c_str(), text.data(), size));
  return text;
#else
  const char* text = std::getenv(variable);
  return text ? text : "";
#endif
}

std::filesystem::path ModelFolder(const std::filesystem::path& root) {
  if (auto named = PathInEnvironment("AERODT_NATIVE_MODEL_DIRECTORY"); !named.empty()) return named;
#ifdef _WIN32
  constexpr const char* kBuild = "windows-release";
#else
  constexpr const char* kBuild = "linux-release";
#endif
  return root / "data/workspace/build/aerodt" / kBuild / "bin/vehicle_models";
}

std::filesystem::path ArtifactPath(std::string_view kind, std::string_view variant, const std::filesystem::path& root) {
  if (std::find(kKinds.begin(), kKinds.end(), kind) == kKinds.end() || !IsVariant(variant)) {
    throw std::invalid_argument("Invalid native model artifact");
  }
  const std::string name = FileName(kind, variant);
  auto file = ModelFolder(root) / name;
  std::error_code problem;
  if (std::filesystem::is_regular_file(file, problem)) return file.make_preferred();
  throw std::invalid_argument("flight_model: 선택한 모델의 실행 파일을 빌드, 배포하세요: " + name);
}

}  // namespace aerodt::communication::python
