"""Check the final Word and native Word PDF alongside separate visual QA."""
from pathlib import Path
import json,hashlib,re,sys
from docx import Document
from pypdf import PdfReader
ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'data/workspace/documents/20261008_ulsan_run_report'

def main():
    meta=json.loads((OUT/'report_structure.json').read_text(encoding='utf-8'))
    dp=Path(meta['document']);pp=Path(sys.argv[1]) if len(sys.argv)>1 else OUT/'qa/final_report_v3.pdf'
    d=Document(dp);pdf=PdfReader(pp)
    assert len(pdf.pages)==meta['expected_pages']==37
    assert len(d.tables)==meta['tables']==26
    assert len(d.inline_shapes)==meta['figures']==26
    full='\n'.join(p.text for p in d.paragraphs)+'\n'+'\n'.join(c.text for t in d.tables for r in t.rows for c in r.cells)
    for required in ('1,141','952','1,030','1.645','97','37.96','703','record_only','9d3eee8b8683bfc1-358709'):
        assert required in full,required
    for forbidden in ('90회','6,120','12.444760','계산 진행 중','내부 레이아웃 검수용'):
        assert forbidden not in full,forbidden
    assert [int(x) for x in re.findall(r'^그림 (\d+) ',full,re.M)]==list(range(1,27))
    norm=lambda t:''.join(t.split())
    checks=[]
    for i,p in enumerate(pdf.pages):
        text=p.extract_text()
        if i:assert norm(meta['page_headings'][i]) in norm(text)[:250],(i+1,text[:250])
        assert len(text)>120
        assert '2026년10월8일' in norm(text),i+1
        checks.append({'page':i+1,'heading':meta['page_headings'][i],'text_characters':len(text),'images':len(p.images)})
    result={'status':'passed','pages':len(pdf.pages),'figures':26,'tables':26,'document_sha256':hashlib.sha256(dp.read_bytes()).hexdigest(),'pdf_sha256':hashlib.sha256(pp.read_bytes()).hexdigest(),'qa_pdf':str(pp),'page_checks':checks,'scope':'Structure and content checks; see visual_review.json for actual PNG inspection.'}
    (OUT/'qa/content_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='page_checks'},ensure_ascii=False))

if __name__=='__main__':main()
