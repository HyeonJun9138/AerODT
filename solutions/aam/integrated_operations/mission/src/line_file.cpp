#include "aerodt/solutions/aam/mission/line_file.hpp"

#include <cerrno>
#include <cstddef>
#include <system_error>

namespace aerodt::solutions::aam::mission {

namespace {

constexpr std::size_t kMostWaiting = std::size_t{16} << 20;

[[nodiscard]] std::error_code LastError() { return {errno ? errno : EIO, std::generic_category()}; }

}  // namespace

void LineFile::Open(const std::filesystem::path& path) {
  Close();
  name_ = path.filename().string();
  file_.rdbuf()->pubsetbuf(nullptr, 0);  // libstdc++ wants to know it before the file is open, MSVC after
  errno = 0;
  file_.open(path, std::ios::app);
  if (file_) {
    file_.rdbuf()->pubsetbuf(nullptr, 0);
    return;
  }
  const std::error_code why = LastError();
  file_.clear();
  throw std::filesystem::filesystem_error("cannot open", path, why);
}

void LineFile::Close() {
  file_.close();
  file_.clear();
  waiting_.clear();
}

void LineFile::Add(std::string_view line) {
  if (waiting_.size() > kMostWaiting) Flush();
  waiting_.append(line).push_back('\n');
}

void LineFile::Flush() {
  if (waiting_.empty()) return;
  errno = 0;
  const std::streamsize written = file_.rdbuf()->sputn(waiting_.data(), static_cast<std::streamsize>(waiting_.size()));
  waiting_.erase(0, static_cast<std::size_t>(written));
  if (!waiting_.empty()) throw std::system_error(LastError(), name_);
}

}  // namespace aerodt::solutions::aam::mission
