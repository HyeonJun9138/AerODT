#include "aerodt/data/jsonl_run_logger.hpp"

#include <stdexcept>

#include "record_text.hpp"

namespace aerodt::data {

JsonlRunLogger::JsonlRunLogger(const std::filesystem::path& path) {
  if (path.has_parent_path()) {
    std::filesystem::create_directories(path.parent_path());
  }
  stream_.open(path, std::ios::out | std::ios::app);
  if (!stream_) {
    throw std::runtime_error("Unable to open AeroDT run log: " + path.string());
  }
}

void JsonlRunLogger::Write(const RunEvent& event) {
  const std::scoped_lock lock(mutex_);
  stream_ << "{\"timestamp\":\"" << Timestamp(event.timestamp)
          << "\",\"level\":\"" << foundation::diagnostics::ToString(event.level)
          << "\",\"component\":\"" << Escape(event.component)
          << "\",\"event\":\"" << Escape(event.event)
          << "\",\"message\":\"" << Escape(event.message) << "\"}\n";
  stream_.flush();
  if (!stream_) {
    stream_.clear();  // The next line is tried again: the disk may have room by then.
    throw std::runtime_error("Unable to append to the AeroDT run log.");
  }
}

}  // namespace aerodt::data
