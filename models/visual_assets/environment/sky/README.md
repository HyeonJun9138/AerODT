# Heaps of cumulus

Four volumes of cloud, computed for AerODT and not taken from anywhere: a large-eddy simulation of moist air over a warm
ground (`tools/visual_assets/build_cloud_fields.py`). `fair_*` are small heaps of a fine day (cover about .14), `broken_*`
towers that have grown together (about .4). `a` and `b` are different hours, so that one day is not like the other.

A volume is 24,576 m wide and 3,072 m high, 256 x 256 x 32 cells of 96 m, and repeats sideways. The flat floor of its
clouds lies 72 m above its bottom. File: `CFLD`, the length of a head (4 bytes, little endian), the head as JSON (`n`,
`layers`, `step`, `up`, `tops` in metres above the floor, `rims`: how many metres the skins have to move for which share
of the sky), then deflated: how far inside the skin a cell lies (`(v/255*2-1)*384` m), and on a coarser grid how fresh the
skin is. Read by `visualization/web/cloud_field.js`.
