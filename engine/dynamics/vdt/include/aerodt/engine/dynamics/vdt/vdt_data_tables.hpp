#pragma once

// The files of an aircraft database of the VDT delivery: `parameter,value` files, one for each component
// (vendor/dynamic/utils/module.py), and tables whose first row names the columns, which the delivery reads with pandas.

#include <cstddef>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::dynamics::vdt {

// The whole text of a file. std::runtime_error names one that cannot be read.
[[nodiscard]] std::string ReadDataFile(const std::filesystem::path& path);
// That of a file in a folder, by its name in UTF-8: tables name the parts of an aircraft, and those are files.
[[nodiscard]] std::string ReadDataFile(const std::filesystem::path& folder, std::string_view name);

// A cell that has to be a number. Throws std::invalid_argument for any other text.
[[nodiscard]] double NumberIn(std::string_view cell);

// What a `parameter,value` file says of a component. A value that reads as a number is one; blank cells, names and the
// names of other files stay text.
class ParameterTable {
 public:
  using Value = std::variant<double, std::string>;
  using Rows = foundation::records::OrderedMap<std::string, Value>;

  ParameterTable() = default;
  explicit ParameterTable(Rows rows) : rows_(std::move(rows)) {}
  // The first row is a title, rows of a single cell are skipped, and the last of several rows with one name counts.
  // Throws std::invalid_argument for an empty text.
  [[nodiscard]] static ParameterTable FromCsv(std::string_view text);

  [[nodiscard]] const Rows& All() const { return rows_; }
  [[nodiscard]] const Value* Find(std::string_view name) const;
  void Set(std::string_view name, Value value);

  // A number the model cannot do without. Throws MissingField without the row, std::invalid_argument for a text in it.
  [[nodiscard]] double Number(std::string_view name) const;
  // The fallback stands in for a missing row only.
  [[nodiscard]] double NumberOr(std::string_view name, double fallback) const;
  // The fallback stands in for a missing row, for a text and for what is not finite.
  [[nodiscard]] double FiniteOr(std::string_view name, double fallback) const;
  // A rating or a limit: a finite number above zero, or nothing.
  [[nodiscard]] std::optional<double> Positive(std::string_view name) const;
  // The value as text, a number as Python writes it. Throws MissingField.
  [[nodiscard]] std::string Text(std::string_view name) const;

 private:
  Rows rows_;
};

// A table whose first row names its columns. Blank lines do not count. A cell is missing where the row ends before it,
// where it is empty, and where it says NA, null, nan or the like.
class DataTable {
 public:
  // Throws std::invalid_argument for a text without a first row and for a row longer than that one.
  [[nodiscard]] static DataTable FromCsv(std::string_view text);

  [[nodiscard]] const std::vector<std::string>& Names() const { return names_; }
  [[nodiscard]] bool Has(std::string_view name) const;
  [[nodiscard]] std::size_t RowCount() const { return rows_.size(); }
  // The cells below throw MissingField for a name that no column has.
  [[nodiscard]] std::optional<std::string_view> Cell(std::size_t row, std::string_view name) const;
  // A missing cell is not a number. Throws std::invalid_argument for a text.
  [[nodiscard]] double Number(std::size_t row, std::string_view name) const;
  // A whole column, from top to bottom.
  [[nodiscard]] std::vector<double> Numbers(std::string_view name) const;

 private:
  std::vector<std::string> names_;
  std::vector<foundation::records::CsvRow> rows_;
};

}  // namespace aerodt::engine::dynamics::vdt
