#pragma once

// Errors that a calculation survives, told apart as Python tells them apart.
//
// The day engine goes on after some errors: a flight that raises RuntimeError, ValueError or OSError has lost its pilot, a
// ground control that raises KeyError has no such vertiport. Everything else must get through. The C++ classes do not say
// which is which (a missing field is an std::invalid_argument here and a KeyError there, an overflow is an std::runtime_error),
// and an error can come from a function written in Python. So C++ code asks:
//
//   } catch (const std::exception& problem) {
//     if (!IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kValue, ProblemKind::kSystem})) throw;
//     NativeFailed(aircraft, now, problem.what());
//   }
//
// The flight library is an exception: whatever it throws reached Python as RuntimeError, through its C interface. The one place
// that calls it turns every std::exception into Problem(ProblemKind::kRuntime, problem.what()).

#include <exception>
#include <initializer_list>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::foundation::records {

enum class ProblemKind {
  kOther,       // nothing the engine survives: TypeError, IndexError, OverflowError, ZeroDivisionError, a failed assertion ...
  kRuntime,     // RuntimeError
  kValue,       // ValueError
  kSystem,      // OSError
  kMissingKey,  // KeyError
};

// An error that knows its kind itself: one that came from Python, or one C++ code throws for the engine to catch.
class Problem : public std::exception {
 public:
  Problem(ProblemKind kind, std::string text) : kind_(kind), text_(std::move(text)) {}
  [[nodiscard]] ProblemKind Kind() const { return kind_; }
  // What `str(problem)` gives in Python.
  [[nodiscard]] const char* what() const noexcept override { return text_.c_str(); }

 private:
  ProblemKind kind_;
  std::string text_;
};

// The kind of Python exception the same error becomes at the border, so that a handler does the same on either side of it.
[[nodiscard]] inline ProblemKind KindOf(const std::exception& problem) {
  if (const auto* const known = dynamic_cast<const Problem*>(&problem)) return known->Kind();
  if (dynamic_cast<const MissingField*>(&problem) || dynamic_cast<const MissingKey*>(&problem)) return ProblemKind::kMissingKey;
  if (dynamic_cast<const std::system_error*>(&problem)) return ProblemKind::kSystem;  // files and streams too
  // A std::domain_error here, but no ValueError in Python: what survives those does not survive this one.
  if (dynamic_cast<const numeric::ZeroDivision*>(&problem)) return ProblemKind::kOther;
  if (dynamic_cast<const std::overflow_error*>(&problem) || dynamic_cast<const std::out_of_range*>(&problem))
    return ProblemKind::kOther;
  if (dynamic_cast<const std::range_error*>(&problem) || dynamic_cast<const std::domain_error*>(&problem) ||
      dynamic_cast<const std::invalid_argument*>(&problem) || dynamic_cast<const std::length_error*>(&problem))
    return ProblemKind::kValue;
  if (dynamic_cast<const std::runtime_error*>(&problem) || dynamic_cast<const std::logic_error*>(&problem))
    return ProblemKind::kRuntime;
  return ProblemKind::kOther;  // std::bad_optional_access, where Python had a TypeError about None, and the like
}

[[nodiscard]] inline bool IsOneOf(const std::exception& problem, std::initializer_list<ProblemKind> kinds) {
  const ProblemKind kind = KindOf(problem);
  for (const ProblemKind wanted : kinds)
    if (kind == wanted) return true;
  return false;
}

}  // namespace aerodt::foundation::records
