# Rain: finer, and always falling

2027-01-03. The owner: the drops of the rain are too large, make them finer, smaller and real; and look at the way it falls, which
changes with the aircraft, and runs upwards when the aircraft descends.

## What it was

* Streaks of about two pixels across and up to 64 long, with a bright head, one to five to a quad: separate white dashes.
* Drops fell at 6.5 m/s, and the picture showed the whole speed of the eye against them. KP-2A sinks at up to 19 m/s, so the rain
  ran up the picture. That is the true relative motion, and it looks wrong through a lens that travels with the aircraft. In cruise
  the streaks came level out of one point ahead.

## What it is now (`visualization/web/precipitation_volume.js`, read by both screens)

* **Size.** A drop is .8 to 2.1 mm across, drawn no thinner than a soft hair (.66 px radius), at most 44 px long and fading at both
  ends (for a picture 850 px high; larger ones in step, an upright phone by its width). Heavy rain is more drops, hardly larger ones.
* **Number.** A quad in the middle distance is a window of 2 x 2 drops, further off 8 x 3, each with its own place, length and
  strength. The number of quads is as before.
* **Fall.** 8 m/s for rain, 1.25 m/s for snow (`RAIN_FALL`, `SNOW_FALL`; quarters of a metre, because the clock wraps on those).
* **What is felt of the eye's own speed** (`feltMotion`): slow moves almost whole, fast ones up to a limit: 11 m/s over the ground,
  10 m/s upwards, 40 % of the fall downwards. So an average drop leans at most 54 degrees in cruise, and the slowest drop still falls in the
  steepest descent. The boxes of drops are carried along with the eye by the rest (`carried`), so the drops move the way their
  streaks point.
* A change of view or a flight on fast forward is no speed. A held clock holds the drops, and the view may go round them.
* Water thrown up by the rotors (`rotor_spray.js`, `rotor_dust.js`) is as fine as the rain. The look of the snow is unchanged.

## Measured

* KP-2A by hand, climbing at 25 m/s and sinking at 19 m/s, 659 pictures: the rain went down the picture in every one, at 5.3 to
  14.9 m/s. By the old rule it would have gone up in 201.
* The draw, 31 times over against once, at 2064 x 1136: .11 to .17 ms a picture on an RTX 4090.
