"""Editable SVG and matching print-resolution PNG for AeroDT technical figures."""
from __future__ import annotations

import base64
import io
import math
import os
from functools import lru_cache
from pathlib import Path
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw, ImageFont

W, H, SCALE = 1560, 820, 2
K, G, LIGHT, WHITE = "#191919", "#494949", "#f2f3f4", "#ffffff"


@lru_cache(maxsize=128)
def font(size, bold):
    path = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / ("malgunbd.ttf" if bold else "malgun.ttf")
    return ImageFont.truetype(str(path), round(size * SCALE))


class Plate:
    def __init__(self, number, title, topic, note):
        self.number = number
        self.svg = ET.Element("svg", {"xmlns": "http://www.w3.org/2000/svg",
                                      "viewBox": f"0 0 {W} {H}", "width": str(W), "height": str(H),
                                      "role": "img"})
        ET.SubElement(self.svg, "title").text = f"도 {number}. {title}"
        self.im = Image.new("RGB", (W*SCALE, H*SCALE), WHITE)
        self.draw = ImageDraw.Draw(self.im)
        self.text_boxes = []
        self.images = []
        self.rect(0, 0, W, H, fill=WHITE, stroke="none", width=0)
        self.text(48, 48, f"도 {number}", 25, bold=True)
        self.text(48, 100, title, 43, bold=True)
        self.text(1512, 49, f"AeroDT   /   {topic}", 22, align="right")
        self.line([(48, 748), (1512, 748)], color="#969696", width=1)
        self.text(48, 782, note, 24)

    def element(self, tag, **attrs):
        return ET.SubElement(self.svg, tag, {k.replace("_", "-"): str(v) for k, v in attrs.items()})

    def text(self, x, y, value, size=25, bold=False, align="left", color=K):
        value = str(value)
        an = {"left": "lm", "center": "mm", "right": "rm"}[align]
        face = font(size, bold)
        box = self.draw.textbbox((x*SCALE, y*SCALE), value, font=face, anchor=an)
        if min(box[:2]) < 0 or box[2] > W*SCALE or box[3] > H*SCALE:
            raise ValueError(f"Text outside figure {self.number}: {value} {box}")
        self.text_boxes.append((value, tuple(v/SCALE for v in box)))
        self.draw.text((x*SCALE, y*SCALE), value, fill=color, font=face, anchor=an)
        self.element("text", x=x, y=y, fill=color, font_family="Malgun Gothic, Noto Sans CJK KR, sans-serif",
                     font_size=size, font_weight="700" if bold else "400", dominant_baseline="central",
                     text_anchor={"left":"start","center":"middle","right":"end"}[align]).text = value

    def rect(self, x, y, w, h, fill=WHITE, stroke=K, width=2):
        self.element("rect", x=x, y=y, width=w, height=h, fill=fill, stroke=stroke, stroke_width=width)
        self.draw.rectangle((x*SCALE, y*SCALE, (x+w)*SCALE, (y+h)*SCALE),
                            fill=None if fill=="none" else fill, outline=None if stroke=="none" else stroke,
                            width=max(1, round(width*SCALE)))

    def ellipse(self, x, y, rx, ry, fill=WHITE, color=K, width=2):
        self.element("ellipse", cx=x, cy=y, rx=rx, ry=ry, fill=fill, stroke=color, stroke_width=width)
        self.draw.ellipse(((x-rx)*SCALE, (y-ry)*SCALE, (x+rx)*SCALE, (y+ry)*SCALE),
                          fill=None if fill=="none" else fill, outline=None if color=="none" else color,
                          width=max(1, round(width*SCALE)))

    def poly(self, points, fill=WHITE, color=K, width=2):
        self.element("polygon", points=" ".join(f"{x},{y}" for x,y in points),
                     fill=fill, stroke=color, stroke_width=width, stroke_linejoin="round")
        px = [(round(x*SCALE),round(y*SCALE)) for x,y in points]
        self.draw.polygon(px, fill=None if fill=="none" else fill)
        if color!="none":
            self.draw.line(px+[px[0]], fill=color, width=max(1,round(width*SCALE)), joint="curve")

    def line(self, points, color=K, width=2.5, dashed=False):
        attrs = dict(points=" ".join(f"{x},{y}" for x,y in points), fill="none", stroke=color,
                     stroke_width=width, stroke_linejoin="round")
        if dashed: attrs["stroke_dasharray"]="10 7"
        self.element("polyline", **attrs)
        if not dashed:
            self.draw.line([(round(x*SCALE), round(y*SCALE)) for x,y in points], fill=color,
                           width=max(1,round(width*SCALE)), joint="curve")
        else:
            # Continue the dash pattern across polyline vertices.
            phase=0.0
            for (x,y),(x1,y1) in zip(points,points[1:]):
                length=math.hypot(x1-x,y1-y)
                if not length: continue
                u,v=(x1-x)/length,(y1-y)/length
                pos=0.0
                while pos<length-1e-7:
                    draw=phase<10; step=min(length-pos,(10 if draw else 17)-phase)
                    if draw: self.draw.line(((x+u*pos)*SCALE,(y+v*pos)*SCALE,
                              (x+u*(pos+step))*SCALE,(y+v*(pos+step))*SCALE),
                              fill=color,width=max(1,round(width*SCALE)))
                    pos+=step;phase=(phase+step)%17

    def arrow(self, points, color=K, width=3, dashed=False, head=12):
        self.line(points,color,width,dashed)
        (xa,ya),(x,y)=points[-2:]
        ang=math.atan2(y-ya,x-xa)
        p=[(x,y)]+[(x-head*math.cos(ang+t),y-head*math.sin(ang+t)) for t in (.47,-.47)]
        self.poly(p,fill=color,color=color,width=1)

    def block(self, x,y,w,h,ref,title,lines=(), fill=WHITE):
        self.rect(x,y,w,h,fill=fill)
        if ref:
            self.text(x+18,y+22,ref,18,bold=True,color=G)
            ylabel=y+54
        else: ylabel=y+32
        self.text(x+18,ylabel,title,29,bold=True)
        for i,t in enumerate(lines):
            self.text(x+18,ylabel+39+31*i,t,24)
        for label,box in self.text_boxes[-(len(lines)+1+(1 if ref else 0)):]:
            if box[2]>x+w-5 or box[3]>y+h-3:
                raise ValueError(f"Text exceeds block {ref}: {label} {box}")

    def photo(self, path, x,y,w,h, crop=None):
        path=Path(path)
        with Image.open(path) as pic:
            original=pic.convert("RGB")
            if crop: original=original.crop(crop)
            k=min(w/original.width,h/original.height)
            dw,dh=original.width*k,original.height*k
            px,py=x+(w-dw)/2,y+(h-dh)/2
            resized=original.resize((round(dw*SCALE),round(dh*SCALE)),Image.Resampling.LANCZOS)
            self.im.paste(resized,(round(px*SCALE),round(py*SCALE)))
            if crop:
                buffer=io.BytesIO()
                original.save(buffer,format="PNG")
                body=buffer.getvalue()
            else: body=path.read_bytes()
        data=base64.b64encode(body).decode()
        self.element("image",x=px,y=py,width=dw,height=dh,href="data:image/png;base64,"+data)
        self.images.append(path)

    def save(self, base):
        self.im.save(base.with_suffix(".png"), dpi=(300,300), optimize=True)
        ET.ElementTree(self.svg).write(base.with_suffix(".svg"),encoding="utf-8",xml_declaration=True)
