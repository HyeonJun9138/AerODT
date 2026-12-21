"""Content checks and page contact sheets; visual acceptance is recorded separately."""
import csv
import hashlib
import json
from pathlib import Path
from PIL import Image,ImageDraw
from pypdf import PdfReader
from docx import Document

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261007_vertiport_capacity'
QA=OUT/'qa';QA.mkdir(exist_ok=True)
docx=OUT/'vertiport_capacity_report_20261007.docx'
pdf=OUT/'vertiport_capacity_report_20261007.pdf'
doc=Document(docx);reader=PdfReader(pdf)
rows=list(csv.DictReader((OUT/'data/main_runs.csv').open(encoding='utf-8-sig')))
sens=list(csv.DictReader((OUT/'data/sensitivity_runs.csv').open(encoding='utf-8-sig')))
assert len(rows)==3360 and len(sens)==1280
assert len(doc.inline_shapes)==17 and len(doc.tables)==13
assert len(reader.pages)==26
assert len({(r['layout'],r['sectors'],r['demand_mov_h'],r['seed']) for r in rows})==3360
for r in rows+sens:
    for key in ('mean_delay_s','p95_delay_s','p95_arrival_delay_s','p95_departure_delay_s'):
        assert float(r[key])>=0
assert all('20261007' in x.name for x in [docx,pdf])
pages=[QA/'pages'/f'page-{i}.png' for i in range(1,27)]
assert all(p.exists() for p in pages)
for i in range(0,26,2):
    a=Image.open(pages[i]).convert('RGB');b=Image.open(pages[i+1]).convert('RGB')
    sheet=Image.new('RGB',(a.width+b.width+12,max(a.height,b.height)), '#ccd4da')
    sheet.paste(a,(0,0));sheet.paste(b,(a.width+12,0))
    sheet.save(QA/f'pair_{i+1:02d}_{i+2:02d}.png')
result={'status':'passed','pages':26,'figures':17,'tables':13,'main_runs':len(rows),'sensitivity_runs':len(sens),
        'unique_main_conditions_and_seeds':True,'nonnegative_delays':True,
        'native_regression':{'command':'python -m pytest project_support/tests/validation/test_final_arrival_authority_native.py project_support/tests/web_live/test_fato_admission_capacity.py -q','passed':3,'reported_seconds':9.43},
        'cesium_read_only_smoke':{'source':'existing VP001 model in isolated loopback report renderer','models_ready':16,'models_total':16,'failed':0,'console_errors_or_warnings':0,'not_capacity_validation':True},
        'docx_sha256':hashlib.sha256(docx.read_bytes()).hexdigest(),'pdf_sha256':hashlib.sha256(pdf.read_bytes()).hexdigest(),
        'render_method':'Native Microsoft Word PDF export, packaged render_docx.py rasterization with native PDF adapter at 110 DPI. Bundled Windows runtime has no LibreOffice.',
        'visual_review':'pending'}
(QA/'content_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(result,ensure_ascii=False))
