#pragma once

// A compiled aircraft model: a library with a C interface, made by platform/server/uam_flight_runner for one model and never
// by this program's own build. This is how one is loaded and how its functions are found. What they do is in native_pilot.hpp
// (aerodt_pilot_*, the pilots of a day) and in manual_runtime.hpp (aerodt_manual_*, the cockpit).

#include <cstdint>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>

#ifdef _MSC_VER
#include <excpt.h>
#endif

namespace aerodt::communication::python {

// The file is no aircraft model that can be used here.
class LibraryProblem : public std::runtime_error {
 public:
  enum class Kind { kNotFound, kRefused, kFunctionMissing };
  LibraryProblem(Kind kind, const std::string& text, std::uint32_t system_code = 0)
      : std::runtime_error(text), kind_(kind), system_code_(system_code) {}
  [[nodiscard]] Kind Reason() const { return kind_; }
  [[nodiscard]] std::uint32_t SystemCode() const { return system_code_; }

 private:
  Kind kind_;
  std::uint32_t system_code_;
};

#ifdef _MSC_VER
// What stopped a function of a library: it read where it must not, divided by zero ...
struct LibraryAccident {
  std::uint32_t code{};  // of the system; 0: none
  bool writing{};        // the next one was to be written to, not read
  std::uintptr_t address{};
};
// Keeps what the system tells, and lets the caller go on. A breakpoint is left to the debugger.
[[nodiscard]] int KeepAccident(const _EXCEPTION_POINTERS* told, LibraryAccident& accident);
// Throws records::Problem of the kind kSystem.
[[noreturn]] void ThrowAccident(const LibraryAccident& accident);
#endif

// One C function of a library. A library is made elsewhere and can fail in ways that would end the whole program: called through
// this, such a failure is an error of the one flight.
template <typename Signature>
class LibraryFunction;

template <typename Answer, typename... Parameters>
class LibraryFunction<Answer(Parameters...)> {
 public:
  using Pointer = Answer (*)(Parameters...);

  LibraryFunction() = default;
  explicit LibraryFunction(Pointer function) : function_(function) {}

  [[nodiscard]] explicit operator bool() const { return function_ != nullptr; }  // an older library may not have it

  Answer operator()(Parameters... arguments) const {
#ifdef _MSC_VER
    LibraryAccident accident;
    if constexpr (std::is_void_v<Answer>) {
      Call(accident, arguments...);
      if (accident.code) ThrowAccident(accident);
    } else {
      const Answer answer = Call(accident, arguments...);
      if (accident.code) ThrowAccident(accident);
      return answer;
    }
#else
    return function_(arguments...);
#endif
  }

 private:
#ifdef _MSC_VER
  // The compiler allows no object with a destructor in here.
  Answer Call(LibraryAccident& accident, Parameters... arguments) const {
    __try {
      return function_(arguments...);
    } __except (KeepAccident(GetExceptionInformation(), accident)) {
      return Answer();
    }
  }
#endif

  Pointer function_{};
};

// The C functions of one library, asked for by their names without the common beginning.
class LibraryFunctions {
 public:
  // Loads the file with the libraries beside it. It stays loaded until the program ends, so loading it again is cheap and what
  // Take() found stays valid. Throws LibraryProblem.
  LibraryFunctions(const std::filesystem::path& file, std::string beginning);

  // The full path it was loaded from.
  [[nodiscard]] const std::filesystem::path& File() const { return file_; }

  // Throws LibraryProblem when the library does not have it.
  template <typename Signature>
  void Take(LibraryFunction<Signature>& function, const char* name) const {
    TakeIf(function, name);
    if (!function) {
      throw LibraryProblem(LibraryProblem::Kind::kFunctionMissing, "function '" + beginning_ + name + "' not found");
    }
  }
  // Nothing when it does not have it: an older library.
  template <typename Signature>
  void TakeIf(LibraryFunction<Signature>& function, const char* name) const {
    using Function = LibraryFunction<Signature>;
    function = Function(reinterpret_cast<typename Function::Pointer>(Find(beginning_ + name)));
  }

 private:
  [[nodiscard]] void* Find(const std::string& name) const;

  std::filesystem::path file_;
  std::string beginning_;
  void* module_{};
};

}  // namespace aerodt::communication::python
