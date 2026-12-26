#pragma once

// A whole file as read-only memory: its pages are read when they are first touched, and shared by everybody
// who maps the same file. A raster of 52 MB costs nothing until a height in it is asked for.

#include <cstddef>
#include <filesystem>
#include <span>
#include <string_view>

namespace aerodt::data::terrain {

class MappedFile {
 public:
  // Throws std::filesystem::filesystem_error when the file cannot be opened.
  explicit MappedFile(const std::filesystem::path& path);
  ~MappedFile();
  MappedFile(const MappedFile&) = delete;
  MappedFile& operator=(const MappedFile&) = delete;

  [[nodiscard]] std::span<const std::byte> Bytes() const { return bytes_; }

 private:
  std::span<const std::byte> bytes_;
};

// A path out of UTF-8 text, on Windows too.
[[nodiscard]] std::filesystem::path PathOf(std::string_view utf8);

}  // namespace aerodt::data::terrain
