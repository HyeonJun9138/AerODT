#pragma once

// How the files of a run write text, times and numbers. JSON has no word for a number that is none, so it becomes null.

#include <chrono>
#include <cmath>
#include <ctime>
#include <iomanip>
#include <ostream>
#include <sstream>
#include <string>
#include <string_view>

namespace aerodt::data {

[[nodiscard]] inline std::string Escape(std::string_view value) {
  constexpr std::string_view kHexadecimal = "0123456789abcdef";
  std::string escaped;
  escaped.reserve(value.size());
  for (const char letter : value) {
    switch (letter) {
      case '\\': escaped += "\\\\"; break;
      case '"': escaped += "\\\""; break;
      case '\n': escaped += "\\n"; break;
      case '\r': escaped += "\\r"; break;
      case '\t': escaped += "\\t"; break;
      default: {
        const auto code = static_cast<unsigned char>(letter);
        if (code >= 0x20) {
          escaped += letter;
        } else {
          escaped += "\\u00";
          escaped += kHexadecimal[code >> 4];
          escaped += kHexadecimal[code & 0xF];
        }
      }
    }
  }
  return escaped;
}

// The time in UTC, by the pattern of std::put_time.
[[nodiscard]] inline std::string Timestamp(std::chrono::system_clock::time_point point, const char* pattern = "%Y-%m-%dT%H:%M:%SZ") {
  const auto value = std::chrono::system_clock::to_time_t(point);
  std::tm utc{};
#ifdef _WIN32
  gmtime_s(&utc, &value);
#else
  gmtime_r(&value, &utc);
#endif
  std::ostringstream output;
  output << std::put_time(&utc, pattern);
  return output.str();
}

struct Number {
  double value{};
};

inline std::ostream& operator<<(std::ostream& output, Number number) {
  return std::isfinite(number.value) ? output << number.value : output << "null";
}

}  // namespace aerodt::data
