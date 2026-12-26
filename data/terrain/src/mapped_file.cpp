#include "aerodt/data/terrain/mapped_file.hpp"

#include <string>
#include <system_error>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#endif

namespace aerodt::data::terrain {
namespace {

// The operating system's last error as the plain error number every system shares: ENOENT, EACCES, ...
[[noreturn]] void Refuse(const std::filesystem::path& path) {
#ifdef _WIN32
  const std::error_code found(static_cast<int>(GetLastError()), std::system_category());
#else
  const std::error_code found(errno, std::system_category());
#endif
  const std::error_condition known = found.default_error_condition();
  throw std::filesystem::filesystem_error("the file cannot be mapped", path,
                                          known.category() == std::generic_category()
                                              ? std::error_code(known.value(), std::generic_category())
                                              : found);
}

}  // namespace

#ifdef _WIN32

namespace {

struct Handle {
  HANDLE value;
  ~Handle() {
    if (value != nullptr && value != INVALID_HANDLE_VALUE) CloseHandle(value);
  }
};

}  // namespace

MappedFile::MappedFile(const std::filesystem::path& path) {
  const Handle file{CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                                FILE_ATTRIBUTE_NORMAL, nullptr)};
  if (file.value == INVALID_HANDLE_VALUE) Refuse(path);
  LARGE_INTEGER size{};
  if (!GetFileSizeEx(file.value, &size)) Refuse(path);
  if (size.QuadPart == 0) return;  // nothing to map
  const Handle mapping{CreateFileMappingW(file.value, nullptr, PAGE_READONLY, 0, 0, nullptr)};
  if (mapping.value == nullptr) Refuse(path);
  // The view keeps the file; both handles may go.
  const void* const view = MapViewOfFile(mapping.value, FILE_MAP_READ, 0, 0, 0);
  if (view == nullptr) Refuse(path);
  bytes_ = {static_cast<const std::byte*>(view), static_cast<std::size_t>(size.QuadPart)};
}

MappedFile::~MappedFile() {
  if (!bytes_.empty()) UnmapViewOfFile(bytes_.data());
}

#else

MappedFile::MappedFile(const std::filesystem::path& path) {
  const int file = open(path.c_str(), O_RDONLY | O_CLOEXEC);
  if (file < 0) Refuse(path);
  struct stat status {};
  void* view = nullptr;
  const bool sized = fstat(file, &status) == 0;
  const std::size_t size = sized ? static_cast<std::size_t>(status.st_size) : 0;
  if (size > 0) view = mmap(nullptr, size, PROT_READ, MAP_SHARED, file, 0);
  const int problem = errno;
  close(file);  // the mapping keeps the file
  errno = problem;
  if (!sized || view == MAP_FAILED) Refuse(path);
  if (size > 0) bytes_ = {static_cast<const std::byte*>(view), size};
}

MappedFile::~MappedFile() {
  if (!bytes_.empty()) munmap(const_cast<std::byte*>(bytes_.data()), bytes_.size());
}

#endif

std::filesystem::path PathOf(std::string_view utf8) {
  return std::filesystem::path(std::u8string(utf8.begin(), utf8.end()));
}

}  // namespace aerodt::data::terrain
