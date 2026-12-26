#include "aerodt/foundation/records/csv_rows.hpp"

#include <utility>

namespace aerodt::foundation::records {
namespace {

constexpr std::size_t kLongestCell = 131072;  // characters

// Where in a row the reader stands.
enum class Place { kRowStart, kCellStart, kCell, kQuoted, kQuoteInQuoted, kLineEnd };

bool IsLineEnd(char letter) { return letter == '\n' || letter == '\r'; }

}  // namespace

bool CsvReader::Next(CsvRow& cells) {
  cells.clear();
  if (at_ >= text_.size()) return false;
  std::string cell;
  std::size_t characters = 0;
  const auto add = [&](char letter) {
    if ((static_cast<unsigned char>(letter) & 0xC0) != 0x80 && ++characters > kLongestCell)
      throw CsvError("field larger than field limit (" + std::to_string(kLongestCell) + ")");
    cell += letter;
  };
  const auto save = [&] {
    cells.push_back(std::move(cell));
    cell.clear();
    characters = 0;
  };

  Place place = Place::kRowStart;
  while (at_ < text_.size()) {
    const char letter = text_[at_++];
    switch (place) {
      case Place::kRowStart:
      case Place::kCellStart:
        if (IsLineEnd(letter)) {
          if (place == Place::kCellStart) save();
          place = Place::kLineEnd;
        } else if (letter == '"') {
          place = Place::kQuoted;
        } else if (letter == ',') {
          save();
          place = Place::kCellStart;
        } else {
          add(letter);
          place = Place::kCell;
        }
        break;
      case Place::kQuoted:
        if (letter == '"') {
          place = Place::kQuoteInQuoted;
        } else {
          add(letter);
        }
        break;
      case Place::kCell:
      case Place::kQuoteInQuoted:
        if (IsLineEnd(letter)) {
          save();
          place = Place::kLineEnd;
        } else if (letter == ',') {
          save();
          place = Place::kCellStart;
        } else {
          add(letter);  // also what stands behind a closing quote
          place = place == Place::kQuoteInQuoted && letter == '"' ? Place::kQuoted : Place::kCell;
        }
        break;
      case Place::kLineEnd:
        if (!IsLineEnd(letter))
          throw CsvError("new-line character seen in unquoted field - do you need to open the file with newline=''?");
        break;
    }
    if (letter == '\n' && place == Place::kLineEnd) return true;
  }
  if (place != Place::kRowStart && place != Place::kLineEnd) save();
  return true;
}

std::vector<CsvRow> ReadCsv(std::string_view text) {
  constexpr std::string_view kByteOrderMark = "\xEF\xBB\xBF";
  if (text.starts_with(kByteOrderMark)) text.remove_prefix(kByteOrderMark.size());
  std::string lines;
  lines.reserve(text.size());
  for (std::size_t at = 0; at < text.size(); ++at) {
    if (text[at] == '\r' && at + 1 < text.size() && text[at + 1] == '\n') continue;
    lines += text[at] == '\r' ? '\n' : text[at];
  }
  std::vector<CsvRow> rows;
  CsvReader reader(lines);
  for (CsvRow row; reader.Next(row);) rows.push_back(row);
  return rows;
}

void AppendCsvRow(std::string& text, std::span<const std::string> cells, std::string_view line_end) {
  for (std::size_t i = 0; i < cells.size(); ++i) {
    const std::string& cell = cells[i];
    if (i != 0) text += ',';
    // A row of one empty cell would read back as an empty line.
    if (cell.find_first_of("\",\n\r") == std::string::npos && !(cell.empty() && cells.size() == 1)) {
      text += cell;
      continue;
    }
    text += '"';
    for (const char letter : cell) {
      if (letter == '"') text += '"';
      text += letter;
    }
    text += '"';
  }
  text += line_end;
}

}  // namespace aerodt::foundation::records
