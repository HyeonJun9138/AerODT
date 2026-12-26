#pragma once

// A part that a record may lack: the route of a parked aircraft, the leg of one that nobody flies by hand.
//
//   PartPtr<const Route> route;   // null: it stands
//
// It is a std::shared_ptr in all but one thing: to read through it while it is null is an error that the caller hears of, an
// AttributeError in Python, and not the end of the program. A server full of visitors goes on after a question about an aircraft
// that has no route any more.

#include <exception>
#include <memory>
#include <string>
#include <string_view>
#include <typeinfo>
#include <utility>

namespace aerodt::foundation::records {

class MissingPart final : public std::exception {
 public:
  // `of` names the record that lacks it, when that is known.
  explicit MissingPart(const std::type_info& part, std::string_view of = {});
  [[nodiscard]] const char* what() const noexcept override { return text_.c_str(); }

 private:
  std::string text_;
};

[[noreturn]] void ThrowMissingPart(const std::type_info& part);

template <typename Value>
class PartPtr : public std::shared_ptr<Value> {
 public:
  using std::shared_ptr<Value>::shared_ptr;
  PartPtr() = default;
  PartPtr(const std::shared_ptr<Value>& given) : std::shared_ptr<Value>(given) {}
  PartPtr(std::shared_ptr<Value>&& given) noexcept : std::shared_ptr<Value>(std::move(given)) {}

  [[nodiscard]] Value& operator*() const {
    if (!this->get()) [[unlikely]] ThrowMissingPart(typeid(Value));
    return *this->get();
  }
  [[nodiscard]] Value* operator->() const { return &**this; }
};

}  // namespace aerodt::foundation::records
