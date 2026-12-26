// Lets the tests put the text functions, the tables of cells and the faults of a JSON text next to Python's own.
#include <cstdint>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/csv_rows.hpp"
#include "aerodt/foundation/records/loose_values.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

using namespace aerodt::foundation;

AERODT_PYTHON_BINDING(text_checks) {
  module.def("is_blank", [](std::uint32_t code) { return text::IsBlank(static_cast<char32_t>(code)); });
  module.def("is_letter", [](std::uint32_t code) { return text::IsLetter(static_cast<char32_t>(code)); });
  module.def("is_printable", [](std::uint32_t code) { return text::IsPrintable(static_cast<char32_t>(code)); });
  module.def("digit", [](std::uint32_t code) { return text::DigitValue(static_cast<char32_t>(code)); });
  module.def("is_letter_or_number", [](std::uint32_t code) { return text::IsLetterOrNumber(static_cast<char32_t>(code)); });
  // Texts cross as bytes: a lone surrogate has no other way.
  module.def("stripped", [](const std::string& given) { return py::bytes(std::string(text::Stripped(given))); });
  module.def("character_count", [](const std::string& given) { return text::CharacterCount(given); });
  module.def("whole_number", [](const std::string& given) { return text::WholeNumberIn(given); });
  module.def("word_in", [](const std::string& given) { return py::bytes(text::WordIn(given)); });
  module.def("general", &numeric::GeneralText);
  module.def("loose_text", [](const records::Json& given) { return py::bytes(records::LooseText(given)); });
  module.def("quoted", [](const std::string& given) { return py::bytes(text::Quoted(given)); });
  module.def("csv_rows", [](const std::string& given) {
    std::vector<std::vector<std::string>> rows;
    std::vector<std::string> cells;
    records::CsvReader reader(given);
    while (reader.Next(cells)) rows.push_back(cells);
    return rows;
  });
  module.def("read_csv", [](const std::string& given) { return records::ReadCsv(given); });
  module.def("csv_text", [](const std::vector<std::vector<std::string>>& rows, const std::string& line_end) {
    std::string written;
    for (const auto& cells : rows) records::AppendCsvRow(written, cells, line_end);
    return written;
  });
}
