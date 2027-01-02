# The air of the rotors on the ground

2027-01-03. The owner, with the page that showed a tan cloud under a KP-2A at 96 % of its rotor speed: the effect on the ground
should follow the RPM; not yellowish, but white or another natural colour; no leaves; only air, particles, rain and snow.

## What it was

* On a vertiport deck hardly anything was to be seen, even at full rotor speed: a grey dust of low strength, held back to 39 % as
  long as the aircraft stood on its gear, which is exactly when it is strongest.
* On loose ground it turned the colour of soil. In rain and snow there was none.
* VoloCity had none at all from outside. Its flight frame (`pilotMatrix`), which the lamps and this effect read, was only filled in
  the cockpit view.

## What it is now (`visualization/web/rotor_dust.js`)

* **RPM.** The thrust, and with it the amount of air, goes with the square of the speed: `blowOf(share)`. Reach, height, streak
  length and the pace of the clock follow the same share. On KP-2A: a faint ring at 44 %, clear at 67 %, across the whole pad at
  96 %. No standing cut for a measured shaft. It thins out from 1.2 m and is gone at 8 m.
* **Colour.** White in the light of the hour: the horizon colour of the scene with most of its hue taken out. No colour is written
  into the shader, and a test holds that. Loose ground makes it denser, not darker or browner.
* **Weather.** `u_fallen` says what lies on the floor. Rain: a thinner, finer mist and more drops. Snow: a whiter, higher powder. The
  spray off a wet deck (`rotor_spray.js`) is as before.
* **Three kinds of quads in one draw:** streaks that lie on the floor, billows that roll up at the front, grains (nine specks to a
  quad). 288 quads at full detail, 96 at the lowest, 64 on a phone; the fewer there are, the stronger each is drawn.
* **Size.** From the disk area of all rotors, 1 for KP-2A: a small drone blows a ring of its own size, Joby and AMVLab a wider one.

Both screens, the operations map and the flight room, draw this one file.

## Measured

At 2312 x 1188 with the sheet across the whole pad: 0.24 ms a picture on an RTX 4090 (median of five turns, the draw
sixty times over against once; spread 0.19 to 0.27). One draw call as before.
