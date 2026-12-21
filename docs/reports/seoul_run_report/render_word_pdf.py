"""Rasterize the native Word PDF with the packaged document renderer."""
import importlib.util, sys, os
from pathlib import Path

document, pdf, output = map(Path, sys.argv[1:4])
# The packaged renderer and Poppler live in a local tool cache, never in this repository.
skill = Path(os.environ['AERODT_RENDER_DOCX_SCRIPT'])
os.environ['PATH'] = os.environ['AERODT_POPPLER_BIN'] + os.pathsep + os.environ['PATH']
spec = importlib.util.spec_from_file_location('packaged_render_docx', skill)
renderer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)
assert pdf.is_file() and pdf.stat().st_size > 1000
renderer.convert_to_pdf = lambda *args, **kwargs: (str(pdf), 'Native Word conversion; bundled Windows runtime has no LibreOffice.')
sys.argv = [str(skill), str(document), '--output_dir', str(output), '--dpi', '110']
renderer.main()
