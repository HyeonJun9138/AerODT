"""Verify the rendered attachment, its evidence and the contents of the transfer ZIP."""
from __future__ import annotations

import argparse
import json
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from docx import Document
from PIL import Image
from pypdf import PdfReader
from build_figures import ROOT, sha


def verify(dst,review,archive):
    entries=json.loads((dst/"sources.json").read_text(encoding="utf-8"))
    if [e["number"] for e in entries]!=list(range(1,11)):
        raise ValueError("A numbered figure is missing")
    pdf=PdfReader(dst/"aerodt_patent_figures_ko.pdf")
    doc=Document(dst/"aerodt_patent_figures_ko.docx")
    if len(pdf.pages)!=10 or len(doc.inline_shapes)!=10:
        raise ValueError("Expected ten pages and ten in-document illustrations")
    compact=lambda s:re.sub(r"\s+","",s)
    checked_sources=set()
    originals=[]
    for e,page in zip(entries,pdf.pages):
        if compact(f"도 {e['number']} {e['title']}") not in compact(page.extract_text()):
            raise ValueError(f"Missing figure title on page {e['number']}")
        if abs(float(page.mediabox.width)-841.89)>1 or abs(float(page.mediabox.height)-595.28)>1:
            raise ValueError("Unexpected page size")
        with Image.open(review/f"page-{e['number']}.png") as im:
            im.verify()
        with Image.open(dst/e["png"]) as im:
            if im.size!=(3120,1640) or min(im.info["dpi"])<299:raise ValueError(e["png"])
            im.verify()
        xml=ET.parse(dst/e["svg"]);texts=xml.findall(".//{http://www.w3.org/2000/svg}text")
        if e["title"] not in [v.text for v in texts]:raise ValueError(e["svg"])
        for source in e["sources"]:
            if sha(ROOT/source["path"])!=source["sha256"]:
                raise ValueError("Source changed: "+source["path"])
            checked_sources.add(source["path"])
        for name in e["original_images"]:
            same=next(s for s in e["sources"] if Path(s["path"]).name==Path(name).name[3:])
            if sha(dst/name)!=same["sha256"]:raise ValueError(name)
            originals.append(name)
    if len(originals)!=6:raise ValueError("Missing archived screen file")
    if archive.exists():raise FileExistsError(archive)
    payload={p.relative_to(dst).as_posix():sha(p) for p in sorted(dst.rglob("*")) if p.is_file()
             and p.name!="checksums.sha256"}
    (dst/"checksums.sha256").write_text("".join(f"{v}  {k}\n" for k,v in payload.items()),encoding="utf-8")
    hashes={**payload,"checksums.sha256":sha(dst/"checksums.sha256")}
    archive.parent.mkdir(parents=True,exist_ok=True)
    prefix="aerodt_patent_figures/"
    with zipfile.ZipFile(archive,"x",zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name in hashes:z.write(dst/name,prefix+name)
    with zipfile.ZipFile(archive) as z:
        if z.testzip() is not None or sorted(z.namelist())!=sorted(prefix+n for n in hashes):
            raise ValueError("ZIP member or CRC mismatch")
        import hashlib
        for name,digest in hashes.items():
            with z.open(prefix+name) as f:
                if hashlib.file_digest(f,"sha256").hexdigest()!=digest:raise ValueError(name)
    return {"figures":10,"implementation_diagrams":6,"trajectory_plates":1,"screen_plates":3,
            "preserved_source_images":len(originals),"verified_source_files":len(checked_sources),
            "verified_docx_figures":10,"verified_pdf_pages":10,"paper":"A4 landscape",
            "rendered_pages":10,"print_image_size":[3120,1640],"nominal_dpi":300,
            "zip":archive.relative_to(ROOT).as_posix(),"zip_bytes":archive.stat().st_size,
            "zip_entries":len(hashes),"zip_sha256":sha(archive),
            "docx":sha(dst/"aerodt_patent_figures_ko.docx"),"pdf":sha(dst/"aerodt_patent_figures_ko.pdf"),
            "operation":"documentation only, no new flight or changes to AeroDT runtime"}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("destination","review","archive","evidence"):parser.add_argument(name,type=Path)
    args=parser.parse_args()
    report=verify(args.destination,args.review,args.archive)
    args.evidence.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(report,ensure_ascii=False))
