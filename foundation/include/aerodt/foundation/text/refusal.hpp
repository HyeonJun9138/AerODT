#pragma once

// What somebody sent cannot be used, told in the words that person is shown.

#include <stdexcept>
#include <string>
#include <utility>

namespace aerodt::foundation::text {

// A ValueError in Python. The words may quote the text that was sent, and what() ends at the first NUL in it: Words() has
// every character.
class Refusal : public std::invalid_argument {
 public:
  explicit Refusal(std::string words) : std::invalid_argument(words), words_(std::move(words)) {}
  [[nodiscard]] const std::string& Words() const { return words_; }

 private:
  std::string words_;
};

}  // namespace aerodt::foundation::text
