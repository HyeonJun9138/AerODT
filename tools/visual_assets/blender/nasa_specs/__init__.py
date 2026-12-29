"""What each NASA reference aircraft is made of: one module an aircraft, called by blender/nasa_family.py.

model(N) draws it with the library N and says nothing about nodes: parts are named `<rig group>__<part>` and
nasa_rigs.py says which node each group goes on. Numbers are metres, read off the reference models
(nasa_shapes/<aircraft>.json, written by fit_nasa_shapes.py) or decided here.
"""
