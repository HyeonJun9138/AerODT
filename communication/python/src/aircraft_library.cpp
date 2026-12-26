#include "aerodt/communication/python/aircraft_library.hpp"

#include <array>
#include <cstdio>
#include <system_error>

#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include "aerodt/foundation/records/problem.hpp"

namespace aerodt::communication::python {
namespace {

[[nodiscard]] std::string TextOf(const std::filesystem::path& path) {
  const auto text = path.u8string();
  return {text.begin(), text.end()};
}

// Where the file is, whatever folder the program works in later. A name without a folder is left to the system's search.
[[nodiscard]] std::filesystem::path FullPath(const std::filesystem::path& file) {
  if (!file.has_parent_path()) return file;
  std::error_code problem;
  auto full = std::filesystem::absolute(file, problem);
  return problem ? file : full.make_preferred();
}

#ifdef _WIN32

// Text with one number, as printf writes it.
template <typename Number>
[[nodiscard]] std::string Written(const char* format, Number number) {
  std::array<char, 32> letters{};
  std::snprintf(letters.data(), letters.size(), format, number);
  return letters.data();
}

// What the system says about its error number, without the full stop and the line end. Of an accident it knows nothing to say.
[[nodiscard]] std::string SystemText(DWORD code) {
  wchar_t* letters = nullptr;
  DWORD size = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                              nullptr, code, 0, reinterpret_cast<wchar_t*>(&letters), 0, nullptr);
  while (size && (letters[size - 1] <= L' ' || letters[size - 1] == L'.')) --size;
  const std::filesystem::path text(std::wstring(letters ? letters : L"", size));
  LocalFree(letters);
  return "[WinError " + std::to_string(static_cast<int>(code)) + "] " +
         (size ? TextOf(text) : Written("Windows Error 0x%lx", code));
}

struct NamedAccident {
  DWORD code;
  const char* name;
};
constexpr std::array<NamedAccident, 15> kAccidentNames{{
    {EXCEPTION_DATATYPE_MISALIGNMENT, "datatype misalignment"},
    {EXCEPTION_SINGLE_STEP, "single step"},
    {EXCEPTION_ARRAY_BOUNDS_EXCEEDED, "array bounds exceeded"},
    {EXCEPTION_FLT_DENORMAL_OPERAND, "floating-point operand denormal"},
    {EXCEPTION_FLT_DIVIDE_BY_ZERO, "float divide by zero"},
    {EXCEPTION_FLT_INEXACT_RESULT, "float inexact"},
    {EXCEPTION_FLT_INVALID_OPERATION, "float invalid operation"},
    {EXCEPTION_FLT_OVERFLOW, "float overflow"},
    {EXCEPTION_FLT_STACK_CHECK, "stack over/underflow"},
    {EXCEPTION_FLT_UNDERFLOW, "float underflow"},
    {EXCEPTION_INT_DIVIDE_BY_ZERO, "integer divide by zero"},
    {EXCEPTION_INT_OVERFLOW, "integer overflow"},
    {EXCEPTION_PRIV_INSTRUCTION, "privileged instruction"},
    {EXCEPTION_NONCONTINUABLE_EXCEPTION, "nocontinuable"},
    {EXCEPTION_STACK_OVERFLOW, "stack overflow"},
}};

// In the words ctypes has for it: people know them from the records of earlier days.
[[nodiscard]] std::string TextOf(const LibraryAccident& accident) {
  if (accident.code == EXCEPTION_ACCESS_VIOLATION) {
    return std::string("exception: access violation ") + (accident.writing ? "writing" : "reading") +
           Written(" 0x%016llX", static_cast<unsigned long long>(accident.address));
  }
  for (const auto& [code, name] : kAccidentNames) {
    if (code == accident.code) return std::string("exception: ") + name;
  }
  return SystemText(accident.code);
}

// The libraries an aircraft model needs are looked for beside it and in the system, never in the folder the program happens
// to run in.
[[nodiscard]] void* Load(const std::filesystem::path& file) {
  const DWORD places = LOAD_LIBRARY_SEARCH_DEFAULT_DIRS | (file.has_parent_path() ? LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR : 0);
  if (HMODULE module = LoadLibraryExW(file.c_str(), nullptr, places)) return module;
  const DWORD code = GetLastError();
  if (code == ERROR_MOD_NOT_FOUND) {
    throw LibraryProblem(LibraryProblem::Kind::kNotFound,
                         "Could not find module '" + TextOf(file) +
                             "' (or one of its dependencies). Try using the full path with constructor syntax.",
                         code);
  }
  throw LibraryProblem(LibraryProblem::Kind::kRefused, SystemText(code), code);
}

#else

[[nodiscard]] void* Load(const std::filesystem::path& file) {
  if (void* module = dlopen(file.c_str(), RTLD_NOW | RTLD_LOCAL)) return module;
  const char* text = dlerror();
  throw LibraryProblem(LibraryProblem::Kind::kRefused, text ? text : TextOf(file));
}

#endif

}  // namespace

#ifdef _MSC_VER

int KeepAccident(const _EXCEPTION_POINTERS* told, LibraryAccident& accident) {
  const EXCEPTION_RECORD& record = *told->ExceptionRecord;
  if (record.ExceptionCode == EXCEPTION_BREAKPOINT) return EXCEPTION_CONTINUE_SEARCH;
  accident = {.code = record.ExceptionCode, .writing = record.ExceptionInformation[0] != 0, .address = record.ExceptionInformation[1]};
  return EXCEPTION_EXECUTE_HANDLER;
}

void ThrowAccident(const LibraryAccident& accident) {
  throw foundation::records::Problem(foundation::records::ProblemKind::kSystem, TextOf(accident));
}

#endif

LibraryFunctions::LibraryFunctions(const std::filesystem::path& file, std::string beginning)
    : file_(FullPath(file)), beginning_(std::move(beginning)), module_(Load(file_)) {}

void* LibraryFunctions::Find(const std::string& name) const {
#ifdef _WIN32
  return reinterpret_cast<void*>(GetProcAddress(static_cast<HMODULE>(module_), name.c_str()));
#else
  return dlsym(module_, name.c_str());
#endif
}

}  // namespace aerodt::communication::python
