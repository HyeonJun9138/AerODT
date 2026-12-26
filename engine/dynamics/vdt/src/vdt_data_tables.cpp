#include "aerodt/engine/dynamics/vdt/vdt_data_tables.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iterator>
#include <limits>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::engine::dynamics::vdt {
namespace {

using foundation::records::CsvRow;
using foundation::records::MissingField;
using foundation::records::ReadCsv;
using foundation::records::RealFromText;
using foundation::text::Stripped;

// What pandas takes for a missing value.
constexpr std::array<std::string_view, 19> kMissing{
    "",      "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN",
    "<NA>",  "N/A",  "NA",       "NULL", "NaN",    "None",     "n/a",  "nan",  "null",
};

[[nodiscard]] bool IsBlankLine(const CsvRow& row) { return row.empty() || (row.size() == 1 && Stripped(row[0]).empty()); }

}  // namespace

std::string ReadDataFile(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);
  std::string text{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
  if (!file.is_open() || file.bad()) {
    const std::u8string name = path.u8string();
    throw std::runtime_error("cannot read the file " + std::string(name.begin(), name.end()));
  }
  return text;
}

std::string ReadDataFile(const std::filesystem::path& folder, std::string_view name) {
  return ReadDataFile(folder / std::u8string(name.begin(), name.end()));
}

double NumberIn(std::string_view cell) {
  const std::optional<double> number = RealFromText(cell);
  if (!number) throw std::invalid_argument("could not convert string to float: '" + std::string(cell) + "'");
  return *number;
}

ParameterTable ParameterTable::FromCsv(std::string_view text) {
  const std::vector<CsvRow> rows = ReadCsv(text);
  if (rows.empty()) throw std::invalid_argument("a parameter file without a first row");
  ParameterTable table;
  for (std::size_t i = 1; i < rows.size(); ++i) {
    if (rows[i].size() < 2) continue;
    const std::string_view value = Stripped(rows[i][1]);
    const std::optional<double> number = RealFromText(value);
    table.Set(Stripped(rows[i][0]), number ? Value(*number) : Value(std::string(value)));
  }
  return table;
}

const ParameterTable::Value* ParameterTable::Find(std::string_view name) const { return rows_.Find(std::string(name)); }

void ParameterTable::Set(std::string_view name, Value value) { rows_.Set(std::string(name), std::move(value)); }

double ParameterTable::Number(std::string_view name) const {
  const Value* const value = Find(name);
  if (!value) throw MissingField(std::string(name));
  if (const double* const number = std::get_if<double>(value)) return *number;
  const std::string& text = std::get<std::string>(*value);
  throw std::invalid_argument("the parameter " + std::string(name) + " is not a number: '" + text + "'");
}

double ParameterTable::NumberOr(std::string_view name, double fallback) const { return Find(name) ? Number(name) : fallback; }

double ParameterTable::FiniteOr(std::string_view name, double fallback) const {
  const Value* const value = Find(name);
  const double* const number = value ? std::get_if<double>(value) : nullptr;
  return number && std::isfinite(*number) ? *number : fallback;
}

std::optional<double> ParameterTable::Positive(std::string_view name) const {
  const double value = FiniteOr(name, 0.0);
  return value > 0.0 ? std::optional(value) : std::nullopt;
}

std::string ParameterTable::Text(std::string_view name) const {
  const Value* const value = Find(name);
  if (!value) throw MissingField(std::string(name));
  if (const double* const number = std::get_if<double>(value)) return foundation::numeric::ShortestText(*number);
  return std::get<std::string>(*value);
}

DataTable DataTable::FromCsv(std::string_view text) {
  std::vector<CsvRow> rows = ReadCsv(text);
  std::erase_if(rows, IsBlankLine);
  if (rows.empty()) throw std::invalid_argument("a table without a first row");
  DataTable table;
  table.names_ = std::move(rows.front());
  rows.erase(rows.begin());
  for (const CsvRow& row : rows) {
    if (row.size() > table.names_.size()) throw std::invalid_argument("a row of a table is longer than its first row");
  }
  table.rows_ = std::move(rows);
  return table;
}

bool DataTable::Has(std::string_view name) const { return std::find(names_.begin(), names_.end(), name) != names_.end(); }

std::optional<std::string_view> DataTable::Cell(std::size_t row, std::string_view name) const {
  const auto found = std::find(names_.begin(), names_.end(), name);
  if (found == names_.end()) throw MissingField(std::string(name));
  const CsvRow& cells = rows_.at(row);
  const auto column = static_cast<std::size_t>(found - names_.begin());
  if (column >= cells.size()) return std::nullopt;
  const bool missing = std::find(kMissing.begin(), kMissing.end(), cells[column]) != kMissing.end();
  return missing ? std::nullopt : std::optional<std::string_view>(cells[column]);
}

double DataTable::Number(std::size_t row, std::string_view name) const {
  const std::optional<std::string_view> cell = Cell(row, name);
  return cell ? NumberIn(*cell) : std::numeric_limits<double>::quiet_NaN();
}

std::vector<double> DataTable::Numbers(std::string_view name) const {
  if (!Has(name)) throw MissingField(std::string(name));
  std::vector<double> numbers;
  numbers.reserve(rows_.size());
  for (std::size_t row = 0; row < rows_.size(); ++row) numbers.push_back(Number(row, name));
  return numbers;
}

}  // namespace aerodt::engine::dynamics::vdt
