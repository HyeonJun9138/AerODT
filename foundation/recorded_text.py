"""Texts in files written before 26 December 2026, as a screen shows them now."""
import re


def with_commas(text):
    """Parts of a text that were joined with a middle dot, joined with a comma. A file without the text gives None, as before."""
    return re.sub(r"\s*\u00b7\s*", ", ", text) if isinstance(text, str) else text
