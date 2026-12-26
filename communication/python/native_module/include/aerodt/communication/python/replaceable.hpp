#pragma once

// Methods of a C++ object that Python may replace. A test puts its own function in the place of one method of one engine
// (`engine._departure_blockers = lambda flight, route: []`), a study puts one on the class, and a
// subclass in Python defines methods of its own. The C++ code that calls such a method has to
// reach the replacement, and must cost nothing when there is none:
//
//   class ReplaceableEngine final : public ScenarioEngine, public HoldsPython {
//     enum Method { kSameFato, ... };
//     bool SameFato(const std::string& port, const std::string& a, const std::string& b) const override {
//       return methods.Call<bool>(kSameFato, *this, [&] { return ScenarioEngine::SameFato(port, a, b); }, port, a, b);
//     }
//     int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }  // and the seats
//     void ReleasePython() override { methods.ReleasePython(); }
//     mutable Replacements methods{"_same_fato", ...};   // in the order of the enumeration
//   };
//   py::class_<ReplaceableEngine> engine(module, "ScenarioEngine", CollectsCycles<ReplaceableEngine>());
//   DefineReplaceable(engine, &ReplaceableEngine::methods, "_same_fato", &ScenarioEngine::SameFato, py::arg("port"), ...);
//   AddReplaceableMethods(engine, &ReplaceableEngine::methods);
//
// The Python class is defined with
//
//   class ScenarioEngine(ReplaceableMethods, _native.ScenarioEngine):      # foundation/replaceable.py
//
// and calls `self._use_methods_of_class()` in its __init__, after the constructor of the C++ class and before anything that
// calls a method. A C++ constructor cannot reach a method of Python: it only stores, and the work is a call of its own.
//
// The arguments are made before `Call` runs. Numbers, texts and shared_ptr go in as they are. Whatever is made for Python (a name,
// a dict, a list of rows) needs the lock, which a flying engine does not hold, and only when there is somebody to hand it to:
//
//     const auto native = [&] { return ScenarioEngine::Remaining(aircraft, include_queue); };
//     if (!methods.Replaced(kRemaining)) return native();
//     const py::gil_scoped_acquire lock;
//     py::dict named;
//     if (!include_queue) named["include_queue"] = include_queue;      // what the Python caller leaves out stays out
//     return methods.Call<double>(kRemaining, *this, native, aircraft, **named);
//
// Always bind such a method with DefineReplaceable and never with `.def(name, &Engine::Method)`: a pointer to a virtual method
// goes to the replacement again, and a replacement that asks the original (`original = engine._step`) would call itself until
// the stack is full.
//
// `Any()` false means that no Python function can be reached, so that a whole run may go on
// without the interpreter lock. A function may be put on or taken back meanwhile (monkeypatch undoes its work while the thread
// of the session still flies): the call that is on its way asks again as soon as it has the lock.

#include <pybind11/pybind11.h>

#include <atomic>
#include <initializer_list>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/communication/python/python_object.hpp"

namespace aerodt::communication::python {

class Replacements final : public HoldsPython {
 public:
  Replacements(std::initializer_list<const char*> names) : replaced_(names.size()) {
    for (const char* name : names) {
      place_.emplace(name, methods_.size());
      methods_.push_back({name, {}, false});
    }
  }
  Replacements(const Replacements&) = delete;
  Replacements& operator=(const Replacements&) = delete;

  [[nodiscard]] bool Any() const { return count_.load(std::memory_order_relaxed) != 0; }
  [[nodiscard]] bool Knows(const std::string& name) const { return place_.count(name) != 0; }
  [[nodiscard]] std::size_t Place(const std::string& name) const { return place_.at(name); }

  // The methods that Python answers now.
  [[nodiscard]] std::vector<std::string> Names() const {
    std::vector<std::string> names;
    for (std::size_t place = 0; place < methods_.size(); ++place) {
      if (replaced_[place].load(std::memory_order_relaxed)) names.emplace_back(methods_[place].name);
    }
    return names;
  }

  // Somebody put a function of his own on this very object. A method of the class does not count.
  [[nodiscard]] bool OnObject(std::size_t method) const {
    if (!replaced_[method].load(std::memory_order_relaxed)) return false;
    const pybind11::gil_scoped_acquire lock;
    return methods_[method].function && !methods_[method].of_class;
  }

  // A function of Python is asked instead, be it of this very object or of its class.
  [[nodiscard]] bool Replaced(std::size_t method) const { return replaced_[method].load(std::memory_order_relaxed); }

  // `function` None puts the native method back. With `of_class` the function is an ordinary
  // method of the Python class and gets the object as its first argument: a bound method here
  // would keep the object alive until the garbage collector comes by.
  void Set(const std::string& name, pybind11::object function, bool of_class) {
    const std::size_t place = Place(name);
    Method& method = methods_[place];
    if (method.function) --count_;
    const pybind11::object before = std::move(method.function);  // let go of last: that can run Python code
    method.function = function.is_none() ? pybind11::object() : std::move(function);
    method.of_class = of_class;
    replaced_[place] = static_cast<bool>(method.function);
    if (method.function) ++count_;
  }

  // The replacement's answer, or that of `native`.
  template <typename Result, typename Self, typename Native, typename... Arguments>
  Result Call(std::size_t method, const Self& self, Native&& native, Arguments&&... arguments) const {
    if (!Any()) return native();
    if (original_.table == this && original_.method == method) {
      original_ = {};
      return native();
    }
    if (!replaced_[method].load(std::memory_order_relaxed)) return native();
    {
      const pybind11::gil_scoped_acquire lock;
      // Kept here: the function may be replaced while it runs. It may be gone since this thread began to wait for the lock.
      const pybind11::object function = methods_[method].function;
      const char* const name = methods_[method].name;
      if (function && methods_[method].of_class)
        return CallPython<Result>(name, function, pybind11::cast(&self, pybind11::return_value_policy::reference),
                                  std::forward<Arguments>(arguments)...);
      if (function) return CallPython<Result>(name, function, std::forward<Arguments>(arguments)...);
    }
    return native();
  }

  // While it lives, the next call of `method` on this thread goes to the C++ method also when it is replaced.
  class Original {
   public:
    Original(const Replacements& methods, std::size_t method) {
      if (methods.Any()) original_ = {&methods, method};
    }
    ~Original() { original_ = {}; }
    Original(const Original&) = delete;
    Original& operator=(const Original&) = delete;
  };

  int VisitPython(visitproc visit, void* arg) const override {
    for (const Method& method : methods_) Py_VISIT(method.function.ptr());
    return 0;
  }
  void ReleasePython() override {
    count_ = 0;
    for (std::size_t place = 0; place < methods_.size(); ++place) {
      replaced_[place] = false;
      const pybind11::object gone = std::move(methods_[place].function);
    }
  }

 private:
  struct Asked {
    const Replacements* table;
    std::size_t method;
  };
  struct Method {
    const char* name;
    pybind11::object function;
    bool of_class;
  };
  std::vector<Method> methods_;                       // read and written with the interpreter lock
  std::unordered_map<std::string, std::size_t> place_;
  std::vector<std::atomic<bool>> replaced_;           // these two are also read by a thread that flies without it
  std::atomic<std::size_t> count_{0};
  static inline thread_local Asked original_{nullptr, 0};
};

namespace detail {

// The names foundation/replaceable.py looks at whenever an attribute is set.
template <typename Self, typename... Options>
void RememberReplaceable(pybind11::class_<Self, Options...>& type, const char* name) {
  if (!pybind11::hasattr(type, "_replaceable_names")) type.attr("_replaceable_names") = pybind11::set();
  type.attr("_replaceable_names").attr("add")(name);
}

}  // namespace detail

// The C++ method under its Python name. Whoever calls it from Python gets the C++ method itself, also while a replacement
// stands in front of it for the C++ callers.
template <typename Self, typename... Options, typename Base, typename Result, typename... Arguments, typename... Extra>
void DefineReplaceable(pybind11::class_<Self, Options...>& type, Replacements Self::* methods, const char* name,
                       Result (Base::*method)(Arguments...), const Extra&... extra) {
  detail::RememberReplaceable(type, name);
  type.def(name, [methods, method, asked = std::string(name)](Self& self, Arguments... arguments) -> Result {
    detail::CheckThread(self);
    const Replacements& table = self.*methods;
    const Replacements::Original original(table, table.Place(asked));
    return (self.*method)(std::forward<Arguments>(arguments)...);
  }, extra...);
}
template <typename Self, typename... Options, typename Base, typename Result, typename... Arguments, typename... Extra>
void DefineReplaceable(pybind11::class_<Self, Options...>& type, Replacements Self::* methods, const char* name,
                       Result (Base::*method)(Arguments...) const, const Extra&... extra) {
  detail::RememberReplaceable(type, name);
  type.def(name, [methods, method, asked = std::string(name)](const Self& self, Arguments... arguments) -> Result {
    detail::CheckThread(self);
    const Replacements& table = self.*methods;
    const Replacements::Original original(table, table.Place(asked));
    return (self.*method)(std::forward<Arguments>(arguments)...);
  }, extra...);
}

// A method that nobody replaces, because it is not virtual. Python refuses a function in its place.
template <typename Self, typename... Options, typename Base, typename Result, typename... Arguments, typename... Extra>
void DefineMethod(pybind11::class_<Self, Options...>& type, const char* name, Result (Base::*method)(Arguments...),
                  const Extra&... extra) {
  type.def(name, [method](Self& self, Arguments... arguments) -> Result {
    detail::CheckThread(self);
    return (self.*method)(std::forward<Arguments>(arguments)...);
  }, extra...);
}
template <typename Self, typename... Options, typename Base, typename Result, typename... Arguments, typename... Extra>
void DefineMethod(pybind11::class_<Self, Options...>& type, const char* name, Result (Base::*method)(Arguments...) const,
                  const Extra&... extra) {
  type.def(name, [method](const Self& self, Arguments... arguments) -> Result {
    detail::CheckThread(self);
    return (self.*method)(std::forward<Arguments>(arguments)...);
  }, extra...);
}

// What foundation/replaceable.py needs on the class.
template <typename Self, typename... Options>
void AddReplaceableMethods(pybind11::class_<Self, Options...>& type, Replacements Self::* methods) {
  namespace py = pybind11;
  type.def("_replaced", [methods](const Self& self) { return (self.*methods).Any(); })
      .def("_replace", [methods](Self& self, const std::string& name, py::object function, bool of_class) {
        (self.*methods).Set(name, std::move(function), of_class);
      }, py::arg("name"), py::arg("function"), py::arg("of_class") = false)
      // Methods that a Python subclass defines itself stand in for the native ones.
      .def("_use_methods_of_class", [methods](py::object self) {
        auto& table = self.cast<Self&>().*methods;
        const py::object native = py::type::of<Self>();
        const py::tuple order = py::type::of(self).attr("__mro__");
        std::unordered_map<std::string, bool> seen;
        for (auto base : order) {
          if (base.is(native)) break;
          for (auto entry : py::dict(base.attr("__dict__"))) {
            const auto name = entry.first.cast<std::string>();
            if (!table.Knows(name) || !seen.emplace(name, true).second) continue;
            const auto value = py::reinterpret_borrow<py::object>(entry.second);
            // A static method is called without the object.
            if (PyObject_IsInstance(value.ptr(), reinterpret_cast<PyObject*>(&PyStaticMethod_Type)) == 1)
              table.Set(name, value.attr("__func__"), false);
            else
              table.Set(name, value, true);
          }
        }
      });
}

}  // namespace aerodt::communication::python
