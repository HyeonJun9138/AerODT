"""Check final Word/PDF structure in addition to page-by-page visual review."""
from pathlib import Path
import json,hashlib,re,zipfile
from docx import Document
from pypdf import PdfReader
ROOT=Path(__file__).resolve().parents[3]
OUT=ROOT/'data/workspace/documents/20261007_uam_traffic_evaluation'
def main():
    docpath=OUT/'uam_traffic_evaluation_report_20261007.docx'
    pdfpath=OUT/'qa/final_report.pdf'
    meta=json.loads((OUT/'report_structure.json').read_text(encoding='utf-8'))
    d=Document(docpath);pdf=PdfReader(pdfpath)
    assert len(pdf.pages)==len(meta['planned_pages']),(len(pdf.pages),len(meta['planned_pages']))
    assert len(d.tables)==meta['tables']
    assert len(d.inline_shapes)==meta['figures']
    full='\n'.join(p.text for p in d.paragraphs)+'\n'+'\n'.join(c.text for t in d.tables for r in t.rows for c in r.cells)
    assert '720' in full and '90회' in full and '12.444760' in full
    assert '미완료' in full and '91개 통과' in full
    assert len(re.findall(r'^그림 \d+ ',full,re.M))==meta['figures']
    no_space=lambda x:''.join(x.split())
    page_checks=[]
    for i,p in enumerate(pdf.pages):
        text=p.extract_text()
        if i:
            assert no_space(meta['planned_pages'][i]) in no_space(text)[:250],(i+1,meta['planned_pages'][i],text[:200])
        assert '내부 레이아웃 검수용' not in text
        page_checks.append({'page':i+1,'heading':meta['planned_pages'][i],'text_characters':len(text),'images':len(p.images)})
    with zipfile.ZipFile(docpath) as z:
        for name in z.namelist():
            if name.startswith('word/header') and name.endswith('.xml'):
                assert '계산 진행 중' not in z.read(name).decode('utf-8')
    result={'status':'passed','pages':len(pdf.pages),'figures':len(d.inline_shapes),'tables':len(d.tables),
       'document_sha256':hashlib.sha256(docpath.read_bytes()).hexdigest(),'pdf_sha256':hashlib.sha256(pdfpath.read_bytes()).hexdigest(),
       'page_checks':page_checks,'note':'Structure/content gate only; visual_review.json records separate human-visible PNG inspection.'}
    (OUT/'qa/content_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='page_checks'},ensure_ascii=False))
if __name__=='__main__':main()
