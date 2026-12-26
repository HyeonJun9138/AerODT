"""Python classes that only pass everything on to a C++ object, their `native_seat`.

A calculation in C++ that is given such an object talks to the C++ object itself, without Python, as long as Python has not
changed what the methods do. A class derived from it, a method replaced on the class or a function put on the object
(`ground_control.authorize = ...`) is asked through Python: communication/python/native_seat.hpp decides that.
"""


def passes_on(kind):
    """Class decorator: remember the methods as they are written."""
    kind._as_written = {name: value for name, value in vars(kind).items() if callable(value) and not name.startswith('__')}
    return kind
