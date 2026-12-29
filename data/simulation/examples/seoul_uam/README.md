# Korea UAM example network

This directory contains the versioned inputs used by the default AeroDT UAM
demonstration. They are source fixtures, not runtime logs.

- `vertiports.json`: 19 vertiports grouped as 18 Seoul metropolitan-area sites and 1 Ulsan test site
- `routes.json`: 81 route nodes and 261 directed links. The routes of the metropolitan area keep to the design criteria of
  `models/src/route_criteria.cpp`: every way between two pads is flown on the wing
- `examples/seoul_day.csv`: the day `POST /api/simulation/scenario/example` opens, 1,373 flights with 114 aircraft, made by the
  scheduler of the integrated operations. Every flight states the charge it needs before it leaves
- `examples/fpl_all.csv`: 1,825 flights that somebody else planned without regard to the battery, up to 75 km long.
  It keeps the readers and the engine honest about schedules from outside; many of its flights run out of charge

The directory keeps its historical `seoul_uam` name for compatibility with
existing first-start seeding code. The restored definitions themselves retain
the authored `수도권` and `울산` groups.

The dashboard copies a file to `data/workspace/simulation` only when the
corresponding workspace file is absent. Existing operator edits are never
overwritten. Runtime recordings, caches and generated runs remain in the
ignored workspace.
