#pragma once

// SHA-256 and SHA-512, for identifiers and revision stamps of saved records.

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace aerodt::foundation::hash {

[[nodiscard]] std::array<std::uint8_t, 32> Sha256(std::string_view data);
[[nodiscard]] std::array<std::uint8_t, 64> Sha512(std::string_view data);
// Lowercase hexadecimal, as hashlib's hexdigest().
[[nodiscard]] std::string Sha256Hex(std::string_view data);

// SHA-256 of a text that is too long to be put together first: it is added piece by piece.
class Sha256Stream {
 public:
  void Add(std::string_view data);
  // Of everything added so far. More may follow.
  [[nodiscard]] std::array<std::uint8_t, 32> Digest() const;
  [[nodiscard]] std::string HexDigest() const;

 private:
  std::array<std::uint32_t, 8> state_{0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  std::array<char, 64> rest_{};  // what does not fill a block yet
  std::size_t rest_size_{};
  std::uint64_t size_{};
};

}  // namespace aerodt::foundation::hash
