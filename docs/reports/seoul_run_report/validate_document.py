"""Check final Word content, native pagination and preserved template structures."""
from pathlib import Path
import hashlib,json,re,sys,zipfile,subprocess
from docx import Document
from pypdf import PdfReader
ROOT=Path(__file__).resolve().parents[3];OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report'
def main():
    meta=json.loads((OUT/'report_structure.json').read_text(encoding='utf-8'));dp=Path(meta['document'])
    pp=Path(sys.argv[1]) if len(sys.argv)>1 else OUT/'qa/report_v2.pdf'
    d=Document(dp);pdf=PdfReader(pp);assert len(pdf.pages)==meta['expected_pages']==39
    assert len(d.tables)==meta['tables']==24 and len(d.inline_shapes)==meta['figures']==33
    full='\n'.join(p.text for p in d.paragraphs)+'\n'+'\n'.join(c.text for t in d.tables for r in t.rows for c in r.cells)
    for required in ['1,964','1,768','1,767','1,773','1,772','7,487','1.655981','617,341','718','record_only','이착륙 공용 F1 F2','이착륙 공용 F1 F2 F3 F4','f7b650d57a75de67-525e41']:
        assert required in full,required
    for forbidden in ['9d3eee8b8683bfc1-358709','1,141','1,030','952편','1.645070','TODO','계산 진행 중']:
        assert forbidden not in full,forbidden
    assert [int(n) for n in re.findall(r'^그림 (\d+) ',full,re.M)]==list(range(1,34))
    normalize=lambda x:''.join(x.split())
    pages=[]
    for i,p in enumerate(pdf.pages):
        text=p.extract_text();nt=normalize(text)
        if i:assert normalize(meta['page_headings'][i]) in nt[:250],(i+1,text[:250])
        assert len(text)>120 and '2026년10월9일' in nt
        assert re.search(r'2026\s*년\s*10\s*월\s*9\s*일\s*\|\s*'+str(i+1)+r'(?!\d)',text), (i+1,text[:160])
        pages.append({'page':i+1,'heading':meta['page_headings'][i],'text_chars':len(text),'images':len(p.images)})
    inv=json.loads((OUT/'qa/template/reference_inventory.json').read_text(encoding='utf-8'))
    ref=OUT/'qa/template/reference.docx';assert hashlib.sha256(ref.read_bytes()).hexdigest()==inv['sha256']
    with zipfile.ZipFile(ref) as a,zipfile.ZipFile(dp) as b:
        for item in inv['parts']:
            if item['role']=='preserve':assert a.read(item['path'])==b.read(item['path']),item['path']
    assert d.sections[0]._sectPr.xml==Document(ref).sections[0]._sectPr.xml
    result={'status':'passed','pages':39,'figures':33,'tables':24,'document_sha256':hashlib.sha256(dp.read_bytes()).hexdigest(),
        'pdf_sha256':hashlib.sha256(pp.read_bytes()).hexdigest(),'qa_pdf':str(pp),'page_checks':pages,'template_preserve_parts':67,
        'scope':'Content and package checks; visual review is recorded separately.'}
    (OUT/'qa/content_validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    skill=Path.home()/'.codex/plugins/cache/openai-primary-runtime/documents/26.1007.11041/skills/documents/scripts'
    for tool in ['section_audit.py','style_lint.py','heading_audit.py','images_audit.py','fields_report.py']:
        args=[sys.executable,str(skill/tool),str(dp)]
        if tool=='style_lint.py':args+=['--json',str(OUT/'qa/final_style.json')]
        p=subprocess.run(args,capture_output=True,text=True,encoding='utf-8',errors='replace')
        (OUT/'qa'/('final_'+tool+'.txt')).write_text(p.stdout+'\n'+p.stderr,encoding='utf-8');assert p.returncode==0
    print(json.dumps({k:v for k,v in result.items() if k!='page_checks'},ensure_ascii=False))
if __name__=='__main__':main()
