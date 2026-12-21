"""Publication figures from immutable design coordinates and actual browser renders."""
import io
import math

import numpy as np
import matplotlib
from matplotlib import font_manager
from matplotlib.figure import Figure
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.patches import Polygon, Circle, Rectangle
from matplotlib.lines import Line2D
from matplotlib.ticker import MaxNLocator
from PIL import Image, ImageChops, ImageDraw, ImageFont

COLORS = {'C': '#da8a30', 'F': '#18839b', 'G': '#7160aa'}
ROLES = {'takeoff': '#238ca5', 'landing': '#cc6748', 'both': '#875caf'}


def report_font():
    for family in ['Malgun Gothic', 'Noto Sans CJK KR', 'Noto Sans CJK JP', 'NanumGothic']:
        try:
            return family, font_manager.findfont(family, fallback_to_default=False)
        except ValueError:
            continue
    raise ValueError('서버에 한글 보고서 글꼴이 필요합니다. 맑은 고딕 또는 Noto Sans CJK를 설치해 주세요.')


def save(fig, prefix, assets):
    FigureCanvasAgg(fig)
    for extension in ['png', 'svg']:
        output = io.BytesIO()
        fig.savefig(output, format=extension, dpi=220, bbox_inches='tight', pad_inches=.12, facecolor='white')
        assets[f'figures/{prefix}.{extension}'] = output.getvalue()
    fig.clear()


def route_plot(section, boundaries, prefix, assets):
    points = section['ports'] + section['nodes'] + section['fatos']
    if not points:
        return
    xs, ys = [p['longitude'] for p in points], [p['latitude'] for p in points]
    width, height = max(.008, max(xs) - min(xs)), max(.008, max(ys) - min(ys))
    midx, midy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    xlim = (midx - width * .60, midx + width * .60)
    ylim = (midy - height * .64, midy + height * .64)
    fig = Figure(figsize=(10, 6.5))
    ax = fig.subplots()
    ax.set_facecolor('#f8fbfc')
    for feature in boundaries.get('features', []):
        geometry = feature['geometry']
        polygons = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
        for rings in polygons:
            points_array = np.array(rings[0])
            low, high = points_array.min(axis=0), points_array.max(axis=0)
            if high[0] < xlim[0] or low[0] > xlim[1] or high[1] < ylim[0] or low[1] > ylim[1]:
                continue
            ax.add_patch(Polygon(points_array, facecolor='#f1f4f2', edgecolor='#ccd4d7', lw=.7, zorder=0))
    byid = {p['id']: p for p in section['nodes'] + section['fatos']}
    for link in section['links']:
        a, b = byid[link['from']], byid[link['to']]
        ax.plot([a['longitude'], b['longitude']], [a['latitude'], b['latitude']],
                color=COLORS.get(link['segment'], '#6b7880'), lw=1.6, alpha=.82, zorder=2)
    ax.scatter([n['longitude'] for n in section['nodes']], [n['latitude'] for n in section['nodes']],
               s=10, c='white', edgecolors='#456c7a', lw=.5, zorder=3)
    ax.set(xlim=xlim, ylim=ylim, xlabel='경도 Longitude (°)', ylabel='위도 Latitude (°)')
    ax.set_aspect(1 / max(.05, math.cos(math.radians(sum(ylim) / 2))))
    ax.ticklabel_format(useOffset=False, style='plain')
    ax.xaxis.set_major_locator(MaxNLocator(nbins=4))
    ax.yaxis.set_major_locator(MaxNLocator(nbins=5))
    ax.grid(color='#dbe2e6', lw=.5, ls=':')
    # Short facility IDs plus the document register keep dense network labels legible.
    occupied = []
    for p in sorted(section['ports'], key=lambda p: -p['latitude']):
        x, y = p['longitude'], p['latitude']
        ax.scatter([x], [y], marker='s', s=65, color='#153e4d', edgecolors='white', zorder=5)
        u, v = (x - xlim[0]) / (xlim[1] - xlim[0]), (y - ylim[0]) / (ylim[1] - ylim[0])
        chosen = None
        for dx, dy in [(0, .045), (.09, .02), (-.09, .02), (0, -.06), (.09, -.05), (-.09, -.05), (0, .10)]:
            cx, cy = min(.94, max(.06, u + dx)), min(.96, max(.04, v + dy))
            if all(abs(cx - px) > .10 or abs(cy - py) > .047 for px, py in occupied):
                chosen = (cx, cy)
                break
        if chosen is None:
            continue  # Registry still includes every ID; no overlapping labels.
        occupied.append(chosen)
        ax.annotate(p['id'], (x, y), xytext=chosen, textcoords='axes fraction', ha='center', va='center',
                    fontsize=9, color='#173e4d', weight='bold',
                    bbox=dict(facecolor='white', edgecolor='none', alpha=.95, pad=2),
                    arrowprops=dict(arrowstyle='-', color='#7894a0', lw=.6), zorder=6)
    handles = [Line2D([0], [0], c=COLORS[s], lw=2, label=label) for s, label in [('C', 'C 상승'), ('F', 'F 순항'), ('G', 'G 강하')]]
    handles.append(Line2D([0], [0], marker='s', ls='', color='#153e4d', label='버티포트'))
    ax.legend(handles=handles, loc='upper center', bbox_to_anchor=(.5, -.14), ncol=4, frameon=False)
    ax.annotate('N', xy=(.96, .95), xytext=(.96, .81), xycoords='axes fraction', ha='center',
                weight='bold', arrowprops=dict(arrowstyle='-|>', color='#173e4d'))
    fig.subplots_adjust(bottom=.18, left=.10, right=.98, top=.98)
    save(fig, prefix, assets)


def layout_plot(port, prefix, assets):
    layout = port['layout']
    h = math.radians(port['heading_deg'])
    co, si = math.cos(h), math.sin(h)

    def undo(points):
        a = np.array(points)
        return np.column_stack((a[:, 0] * co - a[:, 1] * si, a[:, 0] * si + a[:, 1] * co))

    fig = Figure(figsize=(6.4, 5.3))
    ax = fig.subplots()
    poly = undo(layout['platform'].get('outline_m', layout['platform']['corners_m']))
    ax.add_patch(Polygon(poly, fc='#f5f7f7', ec='#8a9ba4', lw=1.1))
    for edge in layout['edges']:
        line, half = undo(edge['points_m']), edge['width_m'] / 2
        for a, b in zip(line, line[1:]):
            d = b - a
            norm = np.linalg.norm(d)
            if norm < 1e-6:
                continue
            normal = np.array([-d[1], d[0]]) / norm * half
            ax.add_patch(Polygon([a + normal, b + normal, b - normal, a - normal], fc='#d3dee1', ec='none', zorder=1))
        for point in line:
            ax.add_patch(Circle(point, half, fc='#d3dee1', ec='none', zorder=1))
        ax.plot(line[:, 0], line[:, 1], ls=(0, (1.5, 2.1)), lw=.8, c='#92a7ae', zorder=2)
    for kind in ['fatos', 'gates']:
        for item in layout[kind]:
            center = undo([item['center_m']])[0]
            color = ROLES.get(item.get('role'), '#875caf') if kind == 'fatos' else '#667e97'
            if kind == 'fatos':
                ax.add_patch(Circle(center, item['safety_radius_m'], fill=False, ls=(0, (2, 2)), ec=color, lw=.7, zorder=3))
            ax.add_patch(Circle(center, item['radius_m'], fc='white' if kind == 'fatos' else '#e9f0f4', ec=color, lw=1, zorder=4))
            ax.text(*center, item['id'], ha='center', va='center', color=color, fontsize=16, zorder=5)
    for item in layout.get('chargers', []):
        xy = undo([item['center_m']])[0]
        size = layout['dimensions']['charger_size_m']
        ax.add_patch(Rectangle(xy - size / 2, size, size, color='#a48122', zorder=6))
    low, high = poly.min(axis=0), poly.max(axis=0)
    pad = max(high - low) * .06
    ax.set_xlim(low[0] - pad, high[0] + pad)
    ax.set_ylim(low[1] - pad * 3, high[1] + pad)
    ax.set_aspect('equal')
    ax.axis('off')
    origin = np.array([high[0] - pad, low[1] - pad * 1.5])
    direction = np.array([-si, co]) * pad * 1.2
    ax.annotate('', xy=origin + direction, xytext=origin, arrowprops=dict(arrowstyle='-|>', lw=.85, color='#435867'))
    ax.text(*(origin + direction * 1.3), 'N', ha='center', fontsize=11)
    length = 20 if max(high - low) >= 90 else 10
    ax.plot([low[0], low[0] + length], [low[1] - pad * 1.4] * 2, color='#526774', lw=1.5)
    ax.text(low[0] + length / 2, low[1] - pad * 2.5, f'{length} m', ha='center', fontsize=11)
    save(fig, prefix, assets)


def montage(model, layout, font_path):
    canvas = Image.new('RGB', (3000, 1120), 'white')
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype(font_path, 46)
    draw.text((45, 12), '(a) 실제 3D 모델', fill='#355766', font=font)
    draw.text((1580, 12), '(b) 지상 배치도', fill='#355766', font=font)
    for data, box in [(model, (25, 90, 1515, 1095)), (layout, (1550, 90, 2970, 1095))]:
        image = Image.open(io.BytesIO(data)).convert('RGB')
        difference = ImageChops.difference(image, Image.new('RGB', image.size, 'white')).convert('L')
        bounds = difference.point(lambda v: 255 if v > 20 else 0).getbbox()
        if bounds is None:
            raise ValueError('시설 그림이 비어 있습니다. 3D 모델이 준비된 뒤 다시 생성해 주세요.')
        image = image.crop((max(0, bounds[0] - 15), max(0, bounds[1] - 15), min(image.width, bounds[2] + 15), min(image.height, bounds[3] + 15)))
        scale = min((box[2] - box[0]) / image.width, (box[3] - box[1]) / image.height)
        image = image.resize((round(image.width * scale), round(image.height * scale)), Image.Resampling.LANCZOS)
        canvas.paste(image, (box[0] + (box[2] - box[0] - image.width) // 2, box[1] + (box[3] - box[1] - image.height) // 2))
    stream = io.BytesIO()
    canvas.save(stream, format='PNG')
    return stream.getvalue()


def figures(snapshot, models, boundaries):
    family, font_path = report_font()
    assets = {}
    with matplotlib.rc_context({'font.family': family, 'axes.unicode_minus': False, 'font.size': 10,
                                'svg.fonttype': 'path', 'axes.edgecolor': '#bbc7ce', 'axes.labelcolor': '#415462'}):
        if snapshot['kind'] != 'vertiports':
            for index, section in enumerate(snapshot['sections'], 1):
                route_plot(section, boundaries, f'network_{index:03}', assets)
        if snapshot['kind'] != 'routes':
            for index, port in enumerate(snapshot['ports'], 1):
                prefix = f'figure_{index:03}'
                layout_plot(port, prefix + '_layout', assets)
                assets[f'figures/{prefix}_3d.png'] = models[port['id']]
                assets[f'figures/{prefix}.png'] = montage(models[port['id']], assets[f'figures/{prefix}_layout.png'], font_path)
    return assets
