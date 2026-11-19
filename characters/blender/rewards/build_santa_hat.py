"""Build the Santa hat reward, fitted to the stock dodi: the worked example of a reward accessory.

    blender --background --python-exit-code 1 --python characters/blender/rewards/build_santa_hat.py

A red cap that stands on the crown in front of the antennae and flops over to
dodi's left, with a white fur brim and a pompom on the tip. The rim is dropped
onto the hood ray by ray, so it sits on the curved head. Goes on
``socket_head_top``.
"""

from __future__ import annotations

import os
import sys

from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import reward_kit as rk  # noqa: E402

NAME = "santa_hat"
SOCKET = "socket_head_top"

PALETTE = {
    "felt": ("#d8343c", "#a62430"),
    "fur": ("#fffaf0", "#d9d2c3"),
}

SPOT = (0.0, -0.205)  # on the crown, seen from above (x, y): in front of the antennae
TILT_FORWARD = 10.0  # degrees
TILT_SIDE = -6.0  # degrees; negative leans to dodi's left, the way the tip flops
RIM_RADIUS = 0.064
AROUND = 32
FUR_RADIUS = 0.021  # the brim's roll
FUR_PRESS = 0.003  # how far the brim presses into the head
POMPOM = 0.036

# The cap's spine from the rim's middle: (along the hat's axis, sideways to dodi's left), then its
# radius there. It rises, bends over and hangs down beside the head.
SPINE = [(0.0, 0.0), (0.035, 0.002), (0.07, 0.008), (0.1, 0.022), (0.122, 0.045), (0.132, 0.073), (0.128, 0.1), (0.112, 0.122), (0.09, 0.136)]
RADII = [RIM_RADIUS, 0.06, 0.053, 0.045, 0.037, 0.03, 0.024, 0.019, 0.015]


def main() -> None:
    fit = rk.begin(NAME, SOCKET)
    mats = rk.materials(PALETTE)
    axis, e1, _e2 = rk.frame(rk.tilted(TILT_FORWARD, TILT_SIDE))
    base, _normal = rk.drop(fit.head, Vector((SPOT[0], SPOT[1], 0.9)))
    rim = rk.seat_ring(fit.head, base, axis, RIM_RADIUS, around=AROUND)
    middle = sum(rim, Vector()) / len(rim)

    spine = [middle + axis * up + e1 * side for up, side in SPINE]
    # More rings than control points, so the bend is smooth.
    fine = rk.smooth_path([a.lerp(b, t) for a, b in zip(spine, spine[1:]) for t in (0.0, 0.34, 0.67)] + [spine[-1]], 2)
    last = len(RADII) - 1
    radii = [RADII[i // 3] + (RADII[min(i // 3 + 1, last)] - RADII[i // 3]) * (i % 3) / 3 for i in range(len(fine))]
    rings = rk.spine_rings(fine, radii, AROUND, first=rim, blend=5)
    tip = fine[-1] + (fine[-1] - fine[-2]).normalized() * 0.012
    cap = rk.loft("cap", rings, mats["felt"], end=tip)

    # The brim rolls round the outside of the rim, resting on the head all the way.
    outside = [p + (p - middle).normalized() * (FUR_RADIUS * 0.45) for p in rim]
    brim = rk.rest_path(fit.head, outside, axis, FUR_RADIUS * 0.8 - FUR_PRESS)
    parts = [
        cap,
        rk.fluff("brim", brim, FUR_RADIUS, mats["fur"], lumpy=0.1, max_tris=1500),
        rk.pompom("pompom", tip + (fine[-1] - fine[-2]).normalized() * (POMPOM * 0.5), POMPOM, mats["fur"]),
    ]
    rk.finish(
        fit,
        parts,
        title="Santa hat",
        title_de="Weihnachtsmütze",
        description="A red Santa hat with a white fur brim and a pompom.",
    )


if __name__ == "__main__":
    main()
