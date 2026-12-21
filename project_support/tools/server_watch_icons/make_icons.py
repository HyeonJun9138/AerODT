"""Draws the two desktop icons of the server switch: on.ico (green, a play mark) and off.ico (red, a stop mark).

usage (web_venv): python project_support/tools/server_watch_icons/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SIZE = 1024  # drawn large and brought down, so the edges are smooth at every size Windows asks for


def disc(colour, edge):
    image = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.ellipse((40, 40, SIZE - 40, SIZE - 40), fill=edge)
    draw.ellipse((72, 72, SIZE - 72, SIZE - 72), fill=colour)
    return image, draw


def save(image, name):
    image.resize((256, 256), Image.LANCZOS).save(HERE / name, format='ICO',
                                                   sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


on, draw = disc('#16a34a', '#0f7a37')
# A play mark, set a little to the right so that it looks centred.
draw.polygon([(400, 300), (400, 724), (760, 512)], fill='#ffffff')
save(on, 'on.ico')

off, draw = disc('#dc2626', '#a61b1b')
draw.rounded_rectangle((340, 340, 684, 684), radius=44, fill='#ffffff')
save(off, 'off.ico')
print('written', sorted(p.name for p in HERE.glob('*.ico')))
