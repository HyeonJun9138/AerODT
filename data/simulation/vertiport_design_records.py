"""Vertiport studio studies on disk: a hand-drawn design with its operating
procedure and fee table, numbered VD001 upwards. See `study_records`.
"""
from .study_records import StudyRecords

ID_PREFIX = "VD"


class VertiportDesignRecords(StudyRecords):
    def __init__(self, path):
        super().__init__(path, ID_PREFIX)
