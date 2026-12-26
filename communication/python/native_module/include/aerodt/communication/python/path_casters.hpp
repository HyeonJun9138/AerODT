#pragma once

// A path between Python (`str` or `pathlib.Path`) and std::filesystem::path. The copy of pybind11 in third_party does not
// contain its own header for that.

#include <pybind11/pybind11.h>

#include <filesystem>
#include <memory>
#include <string>

namespace pybind11::detail {

template <>
struct type_caster<std::filesystem::path> {
  PYBIND11_TYPE_CASTER(std::filesystem::path, const_name("os.PathLike"));

  bool load(handle source, bool) {
    object text = reinterpret_steal<object>(PyOS_FSPath(source.ptr()));
    if (text && PyBytes_Check(text.ptr())) text = reinterpret_steal<object>(PyUnicode_DecodeFSDefault(PyBytes_AS_STRING(text.ptr())));
    if (!text) {
      PyErr_Clear();
      return false;
    }
#ifdef _WIN32
    Py_ssize_t size = 0;
    const std::unique_ptr<wchar_t, decltype(&PyMem_Free)> letters(PyUnicode_AsWideCharString(text.ptr(), &size), &PyMem_Free);
    if (!letters) throw error_already_set();
    value = std::filesystem::path(std::wstring(letters.get(), static_cast<std::size_t>(size)));
#else
    const object bytes = reinterpret_steal<object>(PyUnicode_EncodeFSDefault(text.ptr()));
    if (!bytes) throw error_already_set();
    value = std::filesystem::path(std::string(PyBytes_AS_STRING(bytes.ptr()), static_cast<std::size_t>(PyBytes_GET_SIZE(bytes.ptr()))));
#endif
    return true;
  }

  static handle cast(const std::filesystem::path& path, return_value_policy, handle) {
    const auto& letters = path.native();
#ifdef _WIN32
    const object text = reinterpret_steal<object>(PyUnicode_FromWideChar(letters.data(), static_cast<Py_ssize_t>(letters.size())));
#else
    const object text = reinterpret_steal<object>(PyUnicode_DecodeFSDefaultAndSize(letters.data(), static_cast<Py_ssize_t>(letters.size())));
#endif
    if (!text) throw error_already_set();
    return module_::import("pathlib").attr("Path")(text).release();
  }
};

}  // namespace pybind11::detail
