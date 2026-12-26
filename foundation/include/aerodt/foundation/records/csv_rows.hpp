#pragma once

// Tables as text: rows of cells parted by commas, read and written cell by cell as Python's csv module does.
// Cells are texts; what they mean is the business of whoever reads the table.

#include <cstddef>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace aerodt::foundation::records {

// The text is not a table. The words are those of csv.Error.
class CsvError : public std::runtime_error {
 public:
  using std::runtime_error::runtime_error;
};

using CsvRow = std::vector<std::string>;

// Reads a table row by row. The text has to outlive the reader.
//
// A line ends at a line feed, and carriage returns may stand in front of it. A cell in double quotes may hold commas, line
// ends and doubled quotes; in any other cell a quote is a letter like the rest. A quote that is never closed takes the rest
// of the text.
class CsvReader {
 public:
  explicit CsvReader(std::string_view text) : text_(text) {}

  // Puts the next row into `cells`, or answers false when there is none. An empty line is a row without cells.
  // Throws CsvError for a carriage return in the middle of a line, and for a cell of more than 131072 characters.
  [[nodiscard]] bool Next(CsvRow& cells);

 private:
  std::string_view text_;
  std::size_t at_{0};
};

// All rows of a file as Python opens it with encoding "utf-8-sig": without a byte order mark in front, and every \r\n and \r is
// a line end like \n, also inside quotes. Throws CsvError for a cell that is too long.
[[nodiscard]] std::vector<CsvRow> ReadCsv(std::string_view text);

// Adds a row and its line end to the text. Cells with a comma, a quote or a line end in them stand in quotes.
void AppendCsvRow(std::string& text, std::span<const std::string> cells, std::string_view line_end = "\n");

}  // namespace aerodt::foundation::records
