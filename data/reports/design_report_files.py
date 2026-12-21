"""Completed, immutable design-report artifacts. No simulation state is owned here."""
import hashlib
import json
import re
import uuid
from pathlib import Path


class DesignReportFiles:
    def __init__(self, directory):
        self.directory = Path(directory)

    def save(self, document, archive, metadata):
        identifier = uuid.uuid4().hex
        target = self.directory / identifier
        target.mkdir(parents=True, exist_ok=False)
        for name, content in [('report.docx', document), ('figures_and_data.zip', archive)]:
            temporary = target / (name + '.tmp')
            temporary.write_bytes(content)
            temporary.replace(target / name)
        manifest = dict(metadata, report_id=identifier, files={
            'report.docx': hashlib.sha256(document).hexdigest(),
            'figures_and_data.zip': hashlib.sha256(archive).hexdigest()})
        # Publication marker written last; partial writes cannot be downloaded.
        (target / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
        return identifier

    def download(self, identifier, kind):
        if not re.fullmatch(r'[a-f0-9]{32}', identifier):
            return None
        name = {'word': 'report.docx', 'assets': 'figures_and_data.zip'}.get(kind)
        if not name:
            return None
        target = self.directory / identifier
        if not (target / 'manifest.json').is_file() or not (target / name).is_file():
            return None
        return target / name
