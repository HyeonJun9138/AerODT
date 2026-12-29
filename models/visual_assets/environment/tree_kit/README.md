# Tree kit

Plants of Seoul for drawing by the ten thousand. Made again at any time (a few minutes; Python with numpy, scipy and
Pillow, node with playwright-core and an installed browser, no other program):

    <python> tools/visual_assets/build_tree_kit.py

`only=zelkova_a,shrub_a` changes some plants of a kit that is there. The trees grow by rules
(`tools/visual_assets/tree_kit/species.py` holds one recipe a species); `shoot.html` takes their pictures.

Metres, z up, y north, x east, foot of the trunk at the origin. Leaves are stored neutral so that the season tints them
(`visualization/web/season_palette.js`).

| File | What | Loaded |
|---|---|---|
| `kit.json` | list of plants, places in the pictures and meshes | first |
| `impostor_color.webp`, `impostor_normal.webp` | far pictures, 2048 x 4096, `cell_px` 128 | computers |
| `impostor_color_half.webp`, `impostor_normal_half.webp` | the same at half size | phones |
| `near.bin`, `mid.bin` | near and middle meshes | on approach |
| `foliage_color.webp`, `foliage_normal.webp` (`_half`) | leaf atlas of the meshes, 2048 x 2048 | on approach |

## Far pictures

A look of a plant takes one row of `azimuths` cells for each of `elevations`. Rows are counted on: the sheet has
`R = size[1] / cell_px` lines and is two groups of `azimuths` cells wide, so for elevation e and azimuth k

    r = row + e;  column = azimuths * floor(r / R) + k;  line = r % R        (line 0 is the top of the picture)

Azimuth k is seen from compass bearing 360 k / azimuths, looking at the plant, flat (orthographic). A cell shows a
square of `span_m` metres round the point (0, 0, `centre_m`).

- Colour: RGB sRGB albedo without light. A is the covered share of the pixel, not a mask: winter twigs are far thinner
  than a pixel. Blend with it; ordinary mipmaps are then right.
- In looks with `tinted: true` leaves are green-grey, wood is brown-grey: `leaf = smoothstep(-.02, .05, g - r)`.
  Leaves: `linear(c) / linear(leaf_ref) * linear(tint)`, wood: `linear(c)`. Other looks hold their real colours.
- Normal: RGB * 2 - 1 is the direction of the surface in the plant's own frame, leaves already turned towards the round
  of the crown. A is how open the point is to the sky (own shade).
- They are drawn a little firmer than a photograph (`tools/visual_assets/tree_kit/pictures.py`, `crisp`), because they are
  shown up to three times enlarged beside near trees; light and cover are matched to the near mesh plant by plant (`DEPTH`).
- A plant without a `bare` look keeps `leaf` all year. Plants may share a picture (`row`) at another size: a small shrub
  in winter is a small maple whose trunk stands below the ground.

## Meshes

20 bytes a vertex: position float32 x 3, normal int8 x 4 (w = open to the sky), uv uint16 x 2; then uint16 indices from
`index_offset` on. For a plant and a look: `first`, `count` (indices), `base` (vertex that index 0 means), `vertices`,
`wood` (the first so many indices are solid wood, the rest are cards of leaves or twigs).
In the leaf atlas the normal is that of the card (x along u, y up the picture, z out of it), its A the shade between the
leaves; the vertex normal is the soft round of the crown. Cards are seen from both sides.
A near tree has a card for every spray (about 400), a middle tree one for every bough (about 90) with a picture of its own,
so that its leaves keep their size. Bark strips stand at u < 0.45, v > 0.745; everything else in the atlas is cards.

## Looking at it

`node tools/visual_assets/tree_kit/proof.mjs <kit folder> <scenes.json> <out folder>` draws plants of the kit in plain
WebGL2, near mesh, middle mesh and far picture beside each other, with the same light as the program.
