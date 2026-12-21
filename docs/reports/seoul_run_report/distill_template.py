"""Record the retained Word package and its editable content slots."""
from pathlib import Path
import json,zipfile,hashlib,subprocess,sys
from docx import Document
ROOT=Path(__file__).resolve().parents[2];OUT=ROOT/'data/workspace/documents/20261009_seoul_run_report';Q=OUT/'qa/template';REF=Q/'reference.docx'
SKILL=Path.home()/'.codex/plugins/cache/openai-primary-runtime/documents/26.1007.11041/skills/documents'
def main():
    old=ROOT/'data/workspace/documents/20261008_ulsan_run_report/qa'
    reviewed=json.loads((old/'visual_review.json').read_text(encoding='utf-8'))
    sha=hashlib.sha256(REF.read_bytes()).hexdigest();assert reviewed['document_sha256']==sha and reviewed['pages']==37
    parts=[]
    editable={'word/document.xml','word/_rels/document.xml.rels','word/header1.xml','word/footer1.xml','docProps/core.xml','[Content_Types].xml'}
    with zipfile.ZipFile(REF) as z:
        for name in z.namelist():
            b=z.read(name);parts.append({'path':name,'bytes':len(b),'sha256':hashlib.sha256(b).hexdigest(),'role':'editable' if name in editable else 'preserve'})
    d=Document(REF);inventory={'sha256':sha,'pages':37,'sections':len(d.sections),'parts':parts,'prior_complete_visual_review':str(old/'visual_review.json'),'prior_page_pngs':str(old/'final_pages')}
    (Q/'reference_inventory.json').write_text(json.dumps(inventory,ensure_ascii=False,indent=2),encoding='utf-8')
    commands=[['section_audit.py',str(REF)],['style_lint.py',str(REF),'--json',str(Q/'reference_style.json')],['heading_audit.py',str(REF)],['images_audit.py',str(REF)],['fields_report.py',str(REF)],['content_controls.py',str(REF),'list','--json']]
    audit=[]
    for args in commands:
        p=subprocess.run([sys.executable,str(SKILL/'scripts'/args[0]),*args[1:]],capture_output=True,text=True,encoding='utf-8',errors='replace')
        (Q/(args[0]+'.txt')).write_text(p.stdout+'\n'+p.stderr,encoding='utf-8');audit.append({'tool':args[0],'returncode':p.returncode})
    (Q/'audit_commands.json').write_text(json.dumps(audit,indent=2),encoding='utf-8')
    text=f'''# Seoul report Word contract

Reference: {REF.as_posix()}
SHA256: {sha}
Reference has 37 pages and one section. The retained bytes are identical to the previously rendered and fully reviewed final Ulsan report. Every page's native Word PNG and full visual review are retained in {old.as_posix()}. No reference content is reinterpreted as an instruction.

## Page system
Letter portrait 8.5 by 11 inches. Top 0.70, bottom 0.65, left and right 0.75. Header and footer distance 0.30. One column and one section. Preserve sectPr byte semantics, theme, styles, numbering and original opaque parts.

## Typography and components
Use actual source paragraph styles: Normal Malgun Gothic 11pt, line 1.220833, after 7pt; Title 28pt bold black; Subtitle 14pt black; Heading 1 19pt bold black, before 24pt, after 13pt, page break before; Heading 2 12pt bold black, before 10pt, after 7pt; Caption 9pt, line 1.1, after 10pt. Header and Footer are 8pt. No new horizontal rules, title borders, decorative panels or themed headings.
Tables reuse the source pattern: total 7 inches, deliberate column grids, E7EEF3 light header with black bold text, D9D9D9 0.5pt borders. 9.5pt body unless a tabular coordinate appendix needs the existing 9pt dense pattern. Padding top/bottom 85 twips left/right 95. Line spacing 1.12. Vertically center, no row splitting, repeated header, no fixed row height.
Figures centered up to 7 inches wide, aspect preserved, keep image with caption. Facility pages use two pairs per page, 3D left and layout right. Caption numbering is rewritten sequentially for this report. Source figure parts stay preserved even if no longer referenced from the body.

## Editable slots and locators
word/document.xml w:body children except w:sectPr are the subject slots and are replaced for the standalone Seoul analysis. All original body text, tables, captions and drawings may be removed from this slot. Clone the documented title, analysis text with figure, numeric table and two-facility page patterns; add pages for 18 facilities. Narrative capacity per analysis page approximately 2 to 4 short paragraphs, one figure up to 5.6 inches high or a numeric table. No shrink-to-fit below source patterns.
word/header1.xml first w:p subject text becomes Seoul capital-region report; preserve paragraph style and layout. word/footer1.xml first text node changes the report date to 2026-10-09; preserve PAGE field. Refresh PAGE fields in native Word for render verification; no TOC, REF or NUMPAGES field exists.
docProps/core.xml title, subject and author become Seoul report metadata. word/_rels/document.xml.rels and [Content_Types].xml may add relationships for new figures; preserve existing relationships. All other package parts in reference_inventory.json are preserve-only, including original media, styles, font table, numbering, theme and custom XML. No content controls or footnotes need replacement; the audits record source features.

## Content flow
Title and result; source scope and time definitions; environment and routes; eighteen actual model/layout pairs; demand and outcomes; temporal performance and delay; facilities and unfinished flights; two different stall mechanisms; separation case and screening; participant procedures; energy; readonly Cesium verification; improvement and retest plan; coordinate and method appendices. Preserve all of these distinctions: historic empirical run, dated reference geometry, current native smoke tests, proposed future evaluation.

## Fidelity gates
Reference SHA must remain identical. All preserve-only parts byte-identical. The single section geometry must match. All final pages rendered with the packaged renderer using native Word PDF conversion and inspected at original PNG resolution. Header, footer and table/figure page patterns remain recognizably source-derived. Body content and its pagination intentionally differ because this is a new report on 18 facilities. Check that no visible Ulsan result, old date or old scenario ID survives.
'''
    (Q/'artifact.md').write_text(text,encoding='utf-8')
    print(json.dumps({'sha256':sha,'preserve_parts':sum(r['role']=='preserve' for r in parts),'audits':audit}))
if __name__=='__main__':main()
