#pragma once

// A file of lines that is only added to.
//
// What the disk does not take (it is full, or somebody has locked the file) waits here and goes first the next time: no line
// is cut by the one after it, and nothing is lost when there is room again soon.

#include <filesystem>
#include <fstream>
#include <string>
#include <string_view>

namespace aerodt::solutions::aam::mission {

class LineFile {
 public:
  // Behind what the file already holds. Throws std::filesystem::filesystem_error.
  void Open(const std::filesystem::path& path);
  // What still waits is given up.
  void Close();
  // `line` without its end, which is the one of the system. While very much waits for the disk, a new line is refused as Flush does.
  void Add(std::string_view line);
  // Everything added is handed to the system. Throws std::system_error with the name of the file.
  void Flush();

 private:
  std::ofstream file_;  // keeps nothing back itself: only so is it known how much has been written
  std::string name_;
  std::string waiting_;
};

}  // namespace aerodt::solutions::aam::mission
