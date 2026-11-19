"""Shared scaffold for reward accessories: the ones a family earns through a game's milestones.

Every reward is built by its own ``build_<name>.py``; ``build_santa_hat.py``
in this folder is the worked example:

    blender --background --python-exit-code 1 --python characters/blender/rewards/build_santa_hat.py

A build imports the exported stock dodi, fits its parts to the real surface
with ray casts (like the stock accessories in ``characters/blender``) and
writes a folder the dodi CLI can push as it is:

    characters/rewards/<name>/asset.glb   the accessory
    characters/rewards/<name>/asset.md    kind, names, ``reward: true``

``REWARD_OUT`` names another folder to write to, for build scripts kept
outside this repository (they put this folder on ``sys.path``).

Rewards are not bundled with the apps (no ``kit.publish_to_web``): a family
gets them through a game's milestones.

Coordinates are Blender's: Z up, dodi faces -Y, +X is dodi's left.
"""

from __future__ import annotations

import json
import math
import os
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import kit  # noqa: E402
from kit import Blob  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CHARACTER = os.path.join(ROOT, "dodi", "dodi.glb")
OUT_ROOT = os.path.abspath(os.environ.get("REWARD_OUT") or os.path.join(ROOT, "rewards"))

MAX_TRIANGLES = 8000  # the accessory format's budget
SKIN = ("hood", "head", "body", "wing_L", "wing_R", "tail_0", "tail_1", "tail_2")

UP = Vector((0.0, 0.0, 1.0))
FRONT = Vector((0.0, -1.0, 0.0))  # the way dodi looks
BACK = Vector((0.0, 1.0, 0.0))
LEFT = Vector((1.0, 0.0, 0.0))  # dodi's left


# --------------------------------------------------------------------------
# The scene: dodi, the socket and what to fit against
# --------------------------------------------------------------------------


class PosedSurface:
    """Ray and distance queries against dodi in every pose of every clip, seen from a socket.

    An accessory rides rigidly on its socket's bone while other parts move on
    their own bones (the head above a collar, the wings beside a backpack).
    This holds each part in every sampled pose, moved into the socket's rest
    frame, so a fit made against it clears the character whatever the clip.
    """

    def __init__(self, names: Sequence[str], socket: str, samples: int = 8, jaw_open: float = 0.0) -> None:
        """``jaw_open`` (degrees) adds talking with the jaw that wide open, as the fit test checks it."""
        scene = bpy.context.scene
        arm = next(o for o in scene.objects if o.type == "ARMATURE")
        anim = arm.animation_data or arm.animation_data_create()
        for track in anim.nla_tracks:
            track.mute = True
        self._names, self._socket = tuple(names), socket
        self._rest = scene.objects[socket].matrix_world.copy()
        self._skins: list[kit.Skin] = []
        self._trees: list[BVHTree] = []
        poses: list[tuple[bpy.types.Action | None, float, float]] = [(None, 0.0, 0.0)]
        for action in bpy.data.actions:
            if not any(s.identifier.startswith("OB") for s in action.slots):
                continue  # a face (shape key) action
            start, end = action.frame_range
            poses += [(action, start + (end - start) * i / samples, 0.0) for i in range(samples)]
        talk = bpy.data.actions.get("talk")
        if jaw_open and talk is not None and "jaw" in arm.pose.bones:
            start, end = talk.frame_range
            poses += [(talk, start + (end - start) * i / 4, jaw_open) for i in range(4)]
        for action, frame, jaw in poses:
            anim.action = action
            if action is not None:
                anim.action_slot = next(s for s in action.slots if s.identifier.startswith("OB"))
            else:
                kit.rest_pose(arm)
            scene.frame_set(round(frame))
            if jaw:
                # The voice-driven jaw, written over the clip like the runtime does.
                bone = arm.pose.bones["jaw"]
                bone.rotation_mode = "QUATERNION"
                bone.rotation_quaternion = Euler((math.radians(jaw), 0.0, 0.0)).to_quaternion()
            bpy.context.view_layer.update()
            self._capture()
        anim.action = None
        kit.rest_pose(arm)
        scene.frame_set(0)
        bpy.context.view_layer.update()
        self.poses = len(poses)

    def _capture(self) -> None:
        """Keep the parts as they are posed now, moved into the socket's rest frame."""
        scene = bpy.context.scene
        to_rest = self._rest @ scene.objects[self._socket].matrix_world.inverted()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        # One surface per pose over all the parts, like the fit test.
        verts: list[Vector] = []
        polys: list[list[int]] = []
        for name in self._names:
            obj = scene.objects[name]
            evaluated = obj.evaluated_get(depsgraph)
            mesh = evaluated.to_mesh()
            world = to_rest @ obj.matrix_world
            base = len(verts)
            verts += [world @ v.co for v in mesh.vertices]
            polys += [[base + i for i in p.vertices] for p in mesh.polygons]
            evaluated.to_mesh_clear()
        self._skins.append(kit.Skin(verts, polys))
        self._trees.append(self._skins[-1].tree)

    def cast(self, origin: Vector, direction: Vector, distance: float) -> tuple[Vector, Vector] | None:
        """The first hit along the ray in any pose, as (point, outward normal), or None."""
        best = None
        d = direction.normalized()
        for tree in self._trees:
            hit, normal, _index, dist = tree.ray_cast(origin, d, distance)
            if hit is not None and (best is None or dist < best[0]):
                best = (dist, hit, normal if normal.dot(d) < 0 else -normal)
        return None if best is None else (best[1], best[2])

    def depth(self, point: Vector) -> float:
        """How deep ``point`` is inside the character in its worst pose (metres;
        negative: that far outside in every pose)."""
        worst = -1.0
        for skin in self._skins:
            worst = max(worst, -skin.gap(point)[0])
        return worst


@dataclass
class Fit:
    """The open build: dodi imported, the socket found, surfaces to cast against."""

    name: str
    socket_name: str
    socket: Vector
    character: list[bpy.types.Object]
    head: kit.Surface  # hood + head, at rest (rigid with the head sockets, bar the jaw)
    body: kit.Surface  # the body, at rest (rigid with socket_back)
    antennae: list[bpy.types.Object]
    _posed: dict[tuple[str, ...], PosedSurface] = field(default_factory=dict)

    def posed(self, names: Sequence[str] = SKIN) -> PosedSurface:
        """``names`` in every pose of every clip, in this socket's frame (cached; takes a few seconds)."""
        key = tuple(names)
        if key not in self._posed:
            self._posed[key] = PosedSurface(key, self.socket_name)
            print(f"[{self.name}] fitting against {self._posed[key].poses} poses of {', '.join(key)}")
        return self._posed[key]


def begin(name: str, socket: str) -> Fit:
    """A fresh scene with the stock dodi in it."""
    kit.reset_scene()
    bpy.ops.import_scene.gltf(filepath=CHARACTER)
    bpy.context.view_layer.update()
    scene = bpy.context.scene
    objects = list(scene.objects)
    return Fit(
        name=name,
        socket_name=socket,
        socket=scene.objects[socket].matrix_world.translation.copy(),
        character=objects,
        head=kit.Surface([scene.objects["hood"], scene.objects["head"]]),
        body=kit.Surface([scene.objects["body"]]),
        antennae=[o for o in objects if o.name.startswith("antenna")],
    )


def materials(palette: dict[str, tuple[str, str]]) -> dict[str, bpy.types.Material]:
    """``{key: (base, shade)}`` (sRGB hex; shade is the toon shadow tone) as toon materials."""
    return {key: kit.toon_material(key, base, shade) for key, (base, shade) in palette.items()}


def antenna_gap(fit: Fit, parts: Sequence[bpy.types.Object]) -> float:
    """The smallest distance between the parts and dodi's antennae at rest (they must stay 3 mm apart)."""
    return min(
        (o.matrix_world @ v.co - w.co).length
        for p in parts
        for w in p.data.vertices
        for o in fit.antennae
        for v in o.data.vertices
    )


def finish(
    fit: Fit,
    parts: Sequence[bpy.types.Object],
    *,
    title: str,
    title_de: str,
    description: str,
) -> str:
    """Hang the parts on the socket, export ``asset.glb`` and write ``asset.md`` (keeping a pushed asset's id).

    ``parts`` are meshes in world coordinates (as built on dodi). Returns the
    path of the written .glb.
    """
    scene = bpy.context.scene
    out_dir = os.path.join(OUT_ROOT, fit.name)
    os.makedirs(out_dir, exist_ok=True)
    tris = sum(kit.triangle_count(p) for p in parts)
    if tris > MAX_TRIANGLES:
        raise RuntimeError(f"{fit.name}: {tris} triangles, the budget is {MAX_TRIANGLES}")
    for part in parts:
        for mat in part.data.materials:
            if "shade_color" not in mat and not mat.get("unlit"):
                raise RuntimeError(f"{fit.name}: material {mat.name} on {part.name} is not a toon material")
    print(f"[{fit.name}] {len(parts)} meshes, {tris} triangles, {antenna_gap(fit, parts) * 1000:.1f} mm from the antennae")

    root = kit.link(bpy.data.objects.new(fit.name, None))
    attach = kit.link(bpy.data.objects.new("attach", None))
    attach.empty_display_type = "ARROWS"
    attach.empty_display_size = 0.04
    attach.parent = root
    shift = Matrix.Translation(-fit.socket)
    for part in parts:
        part.data.transform(shift)
        part.parent = root
    if "character" in scene:
        del scene["character"]  # the imported dodi's manifest; this file is an accessory
    scene["accessory"] = json.dumps(
        {"format": "accessory", "version": 1, "name": fit.name, "socket": fit.socket_name, "fitted_to": "dodi"}
    )
    bpy.context.view_layer.update()
    out = os.path.join(out_dir, "asset.glb")
    kit.export_accessory(out, root)

    # asset.md: the build owns the names and the description; a pushed asset keeps its asset_id.
    meta = os.path.join(out_dir, "asset.md")
    asset_id = None
    if os.path.exists(meta):
        with open(meta, encoding="utf-8") as handle:
            asset_id = next((line.split(":", 1)[1].strip() for line in handle if line.startswith("asset_id:")), None)
    with open(meta, "w", encoding="utf-8") as handle:
        handle.write(
            "---\n"
            "kind: accessory\n"
            f"name: {title}\n"
            f"description: {description}\n"
            + (f"asset_id: {asset_id}\n" if asset_id else "")
            + "reward: true\n"
            "names:\n"
            f"  de: {title_de}\n"
            "---\n\n"
            f"Built by build_{fit.name}.py. Worn on {fit.socket_name}.\n"
        )
    print(f"[{fit.name}] wrote {out} ({os.path.getsize(out) / 1024:.0f} kB)")
    return out


# --------------------------------------------------------------------------
# Frames and paths
# --------------------------------------------------------------------------


def frame(axis: Vector, towards: Vector = LEFT) -> tuple[Vector, Vector, Vector]:
    """(axis, e1, e2): a right-handed frame whose e1 is ``towards`` made square to ``axis``."""
    axis = axis.normalized()
    e1 = towards - axis * towards.dot(axis)
    if e1.length < 1e-6:
        e1 = UP - axis * UP.dot(axis)
    e1.normalize()
    return axis, e1, axis.cross(e1).normalized()


def tilted(forward: float = 0.0, side: float = 0.0) -> Vector:
    """Straight up, tipped ``forward`` degrees towards the beak and ``side`` degrees to dodi's right (-x)."""
    tilt = Matrix.Rotation(math.radians(-side), 3, "Y") @ Matrix.Rotation(math.radians(forward), 3, "X")
    return (tilt @ UP).normalized()


def circle(center: Vector, e1: Vector, e2: Vector, radius: float, count: int) -> list[Vector]:
    return [
        center + (e1 * math.cos(a) + e2 * math.sin(a)) * radius
        for a in (2.0 * math.pi * i / count for i in range(count))
    ]


def smooth_path(points: list[Vector], passes: int = 3, *, closed: bool = False) -> list[Vector]:
    for _ in range(passes):
        if closed:
            n = len(points)
            points = [(points[i - 1] + points[i] * 2 + points[(i + 1) % n]) / 4 for i in range(n)]
        else:
            points = [points[0]] + [(a + b * 2 + c) / 4 for a, b, c in zip(points, points[1:], points[2:])] + [points[-1]]
    return points


def bezier(a: Vector, b: Vector, c: Vector, count: int = 12) -> list[Vector]:
    """Points on the quadratic curve from ``a`` to ``c`` pulled towards ``b``."""
    return [a * (1 - t) ** 2 + b * (2 * t * (1 - t)) + c * t**2 for t in (i / (count - 1) for i in range(count))]


# --------------------------------------------------------------------------
# Meshes
# --------------------------------------------------------------------------


def _object(name: str, bm: bmesh.types.BMesh, mats: Sequence[bpy.types.Material], sharp: float | None) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for face in bm.faces:
        face.smooth = True
    if sharp is not None:
        limit = math.radians(sharp)
        for edge in bm.edges:
            if len(edge.link_faces) == 2 and edge.calc_face_angle() > limit:
                edge.smooth = False
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = kit.link(bpy.data.objects.new(name, mesh))
    for mat in mats:
        obj.data.materials.append(mat)
    return obj


def _mats(material) -> list[bpy.types.Material]:
    return list(material) if isinstance(material, (list, tuple)) else [material]


def loft(
    name: str,
    rings: list[list[Vector]],
    material,
    *,
    start: Vector | None = None,
    end: Vector | None = None,
    cap_start: bool = False,
    cap_end: bool = False,
    slot: Callable[[int, int], int] | None = None,
    sharp: float | None = None,
) -> bpy.types.Object:
    """A skin over closed ``rings`` (all the same length, same winding).

    ``start`` / ``end`` close an end with a point (a tip); ``cap_start`` /
    ``cap_end`` close it flat. ``material`` may be a list, with ``slot(ring
    index, vertex index)`` picking the material of each quad. ``sharp`` keeps
    edges sharper than that many degrees crisp (everything is smooth otherwise).
    """
    bm = bmesh.new()
    rows = [[bm.verts.new(p) for p in ring] for ring in rings]
    count = len(rings[0])
    for j in range(len(rows) - 1):
        for i in range(count):
            k = (i + 1) % count
            face = bm.faces.new((rows[j][i], rows[j][k], rows[j + 1][k], rows[j + 1][i]))
            if slot is not None:
                face.material_index = slot(j, i)
    for point, row, index in ((start, rows[0], 0), (end, rows[-1], len(rows) - 1)):
        if point is None:
            continue
        tip = bm.verts.new(point)
        for i in range(count):
            face = bm.faces.new((row[i], row[(i + 1) % count], tip))
            if slot is not None:
                face.material_index = slot(index, i)
    if cap_start:
        bm.faces.new(rows[0])
    if cap_end:
        bm.faces.new(rows[-1])
    return _object(name, bm, _mats(material), sharp)


def lathe(
    name: str,
    profile: list[tuple[float, float]],
    origin: Vector,
    axis: Vector,
    material,
    *,
    around: int = 28,
    slot: Callable[[int, int], int] | None = None,
    sharp: float | None = None,
) -> bpy.types.Object:
    """Turn ``profile`` ((radius, height along the axis) points) round ``axis`` through ``origin``.
    A first or last point with radius 0 closes that end with a tip."""
    axis, e1, e2 = frame(axis)
    start = end = None
    if profile[0][0] <= 1e-9:
        start, profile = origin + axis * profile[0][1], profile[1:]
    if profile[-1][0] <= 1e-9:
        end, profile = origin + axis * profile[-1][1], profile[:-1]
    rings = [circle(origin + axis * h, e1, e2, r, around) for r, h in profile]
    return loft(name, rings, material, start=start, end=end, slot=slot, sharp=sharp)


def spine_rings(
    spine: list[Vector],
    radii: list[float],
    around: int,
    *,
    first: list[Vector] | None = None,
    blend: int = 4,
    towards: Vector = LEFT,
) -> list[list[Vector]]:
    """Round rings along a bent ``spine`` (one per point), each square to it, never twisting.

    ``first`` replaces the first ring (say a rim cast onto the head, wound the
    same way as ``circle``); the next ``blend`` rings ease from its shape into
    true circles.
    """
    rings = []
    tangent = (spine[1] - spine[0]).normalized()
    _, e1, e2 = frame(tangent, towards)
    for i, (center, radius) in enumerate(zip(spine, radii)):
        nxt = (spine[min(i + 1, len(spine) - 1)] - spine[max(i - 1, 0)]).normalized()
        turn = tangent.rotation_difference(nxt)
        e1, e2, tangent = turn @ e1, turn @ e2, nxt
        rings.append(circle(center, e1, e2, radius, around))
    if first is not None:
        offsets = [p - q for p, q in zip(first, rings[0])]
        for j in range(min(blend, len(rings))):
            keep = 1.0 - kit.smoothstep(0.0, 1.0, j / blend)
            rings[j] = [q + o * keep for q, o in zip(rings[j], offsets)]
    return rings


def ring_tube(name: str, points: list[Vector], radius: float, material, *, sides: int = 8) -> bpy.types.Object:
    """A closed round tube through ``points`` (``kit.tube`` is the open-ended one)."""
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_mode = "ROUND"
    curve.bevel_depth = radius
    curve.bevel_resolution = max(1, sides // 4)
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for p, co in zip(spline.points, points):
        p.co = (*co, 1.0)
    spline.use_cyclic_u = True
    holder = kit.link(bpy.data.objects.new(f"{name}_curve", curve))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(holder.evaluated_get(depsgraph))
    bpy.data.objects.remove(holder)
    bpy.data.curves.remove(curve)
    mesh.name = name
    obj = kit.link(bpy.data.objects.new(name, mesh))
    obj.data.shade_smooth()
    obj.data.materials.append(material)
    return obj


def tube(name: str, points: list[Vector], radius: float, material, *, sides: int = 8) -> bpy.types.Object:
    """An open round tube with capped ends (``kit.tube`` taking Vectors)."""
    return kit.tube(name, [tuple(p) for p in points], radius, material, sides=sides)


def ball(
    name: str,
    center: Vector,
    radii,
    material,
    *,
    rotation: Matrix | None = None,
    segments: int = 16,
    rings: int = 10,
) -> bpy.types.Object:
    """A sphere or ellipsoid (``radii``: one number or (x, y, z)), optionally turned by ``rotation`` (3x3)."""
    size = Vector((radii,) * 3 if isinstance(radii, (int, float)) else radii)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=1.0)
    turn = (rotation or Matrix.Identity(3)).to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ turn @ Matrix.Diagonal((*size, 1.0)), verts=bm.verts)
    return _object(name, bm, _mats(material), None)


def box(
    name: str,
    center: Vector,
    size,
    material,
    *,
    rotation: Matrix | None = None,
    bevel: float = 0.004,
) -> bpy.types.Object:
    """A box of ``size`` (x, y, z) with rounded edges, optionally turned by ``rotation`` (3x3)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.transform(bm, matrix=Matrix.Diagonal((*size, 1.0)), verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, profile=0.5, affect="EDGES")
    turn = (rotation or Matrix.Identity(3)).to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ turn, verts=bm.verts)
    return _object(name, bm, _mats(material), 50.0 if bevel <= 0 else None)


def plate(
    name: str,
    outline: list[tuple[float, float]],
    origin: Vector,
    u: Vector,
    v: Vector,
    thickness: float,
    material,
    *,
    bevel: float = 0.0,
    sharp: float | None = 40.0,
) -> bpy.types.Object:
    """A flat shape: the 2D ``outline`` (in the u, v plane through ``origin``) given ``thickness``,
    centred on the plane. ``bevel`` rounds its rim. Concave outlines (stars, hearts) are fine."""
    n = u.cross(v).normalized()
    count = len(outline)
    area = sum(outline[i][0] * outline[(i + 1) % count][1] - outline[(i + 1) % count][0] * outline[i][1] for i in range(count))
    if area < 0:
        outline = outline[::-1]  # counter-clockwise, so "inwards" below is right

    def inset(distance: float) -> list[tuple[float, float]]:
        out = []
        for i in range(count):
            (ax, ay), (bx, by), (cx, cy) = outline[i - 1], outline[i], outline[(i + 1) % count]
            d1 = Vector((bx - ax, by - ay)).normalized()
            d2 = Vector((cx - bx, cy - by)).normalized()
            normal = Vector((-(d1.y + d2.y), d1.x + d2.x))
            if normal.length < 1e-9:
                normal = Vector((-d1.y, d1.x))
            normal.normalize()
            out.append((bx + normal.x * distance, by + normal.y * distance))
        return out

    half = thickness / 2
    layers = [(-half, bevel), (-half + bevel, 0.0), (half - bevel, 0.0), (half, bevel)] if bevel > 0 else [(-half, 0.0), (half, 0.0)]
    rings = [[origin + u * x + v * y + n * h for x, y in (inset(d) if d else outline)] for h, d in layers]
    return loft(name, rings, material, cap_start=True, cap_end=True, sharp=sharp)


def star_outline(points: int, outer: float, inner: float, turn: float = 90.0) -> list[tuple[float, float]]:
    """A star with ``points`` tips; ``turn`` is the first tip's direction in degrees (90: up)."""
    out = []
    for i in range(points * 2):
        a = math.radians(turn) + math.pi * i / points
        r = outer if i % 2 == 0 else inner
        out.append((math.cos(a) * r, math.sin(a) * r))
    return out


def heart_outline(size: float, count: int = 40) -> list[tuple[float, float]]:
    """A heart about ``size`` wide and tall, its point down, centred near its middle."""
    out = []
    for i in range(count):
        t = 2.0 * math.pi * i / count
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        out.append((x * size / 32, (y + 2.5) * size / 32))
    return out


# --------------------------------------------------------------------------
# Soft parts
# --------------------------------------------------------------------------


def fluff(
    name: str,
    points: list[Vector],
    radius: float,
    material,
    *,
    closed: bool = True,
    lumpy: float = 0.25,
    max_tris: int = 1400,
) -> bpy.types.Object:
    """A fluffy roll along ``points`` (fur trim, tinsel): overlapping blobs that swell and shrink a little.
    Space the points about ``radius`` apart."""
    blobs = []
    for i, p in enumerate(points):
        wobble = 1.0 + lumpy * math.sin(i * 2.399963)  # the golden angle: no visible repeat
        blobs.append(Blob(tuple(p), radius * wobble * 0.8))
    obj = kit.blob_mesh(name, blobs, material, resolution=max(0.0025, radius * 0.22), max_tris=max_tris)
    return obj


def pompom(name: str, center: Vector, radius: float, material, *, max_tris: int = 700) -> bpy.types.Object:
    """A fluffy ball: a few lumps melted together."""
    lumps = [Blob(tuple(center), radius * 0.86)]
    for i in range(7):
        a = 2.0 * math.pi * i / 7
        d = Vector((math.cos(a), math.sin(a), 0.55 if i % 2 else -0.35)).normalized()
        lumps.append(Blob(tuple(center + d * radius * 0.42), radius * 0.5))
    return kit.blob_mesh(name, lumps, material, resolution=max(0.0025, radius * 0.11), max_tris=max_tris)


# --------------------------------------------------------------------------
# Fitting
# --------------------------------------------------------------------------


def drop(surface, point: Vector, direction: Vector = -UP, reach: float = 1.0) -> tuple[Vector, Vector]:
    """Where a ray from ``point - direction * reach`` towards ``direction`` first meets ``surface``:
    (point on the skin, outward normal). Raises when it misses."""
    d = direction.normalized()
    hit = surface.cast(point - d * reach, d, reach * 2)
    if hit is None:
        raise RuntimeError(f"nothing under ({point.x:+.3f}, {point.y:+.3f}, {point.z:+.3f})")
    return hit


def seat_ring(
    surface,
    base: Vector,
    axis: Vector,
    radius: float,
    *,
    around: int = 36,
    press: float = 0.002,
    towards: Vector = LEFT,
) -> list[Vector]:
    """A rim that sits on a curved surface: a circle of ``radius`` round ``axis`` through ``base``,
    each point dropped along the axis onto the skin and pressed ``press`` into it (so it reads as
    touching). Wound like ``circle`` with the same frame."""
    axis, e1, e2 = frame(axis, towards)
    ring = []
    for p in circle(base, e1, e2, radius, around):
        hit = surface.cast(p + axis * 0.15, -axis, 0.4)
        if hit is None:
            raise RuntimeError(f"the rim misses the surface at ({p.x:+.3f}, {p.y:+.3f}, {p.z:+.3f})")
        ring.append(hit[0] - axis * press)
    return ring


def rest_path(surface, points: list[Vector], axis: Vector, gap: float) -> list[Vector]:
    """Each point moved along ``axis`` onto the skin, then held ``gap`` off it along the skin's
    normal: the centre line of a roll of radius r that presses p into the skin is ``gap = r - p``."""
    out = []
    for p in points:
        skin, normal = drop(surface, p, -axis.normalized(), 0.2)
        out.append(skin + normal * gap)
    return out


def deepest(posed: PosedSurface, parts: Sequence[bpy.types.Object]) -> tuple[float, str]:
    """(depth, part name): how deep the parts' deepest vertex is inside dodi in its worst pose.
    The fit test allows 6 mm; negative means clear in every pose."""
    worst, culprit = -1.0, ""
    for part in parts:
        for v in part.data.vertices:
            d = posed.depth(part.matrix_world @ v.co)
            if d > worst:
                worst, culprit = d, part.name
    return worst, culprit


def move(parts: Sequence[bpy.types.Object], offset: Vector) -> None:
    """Shift built parts (their mesh data) by ``offset``."""
    shift = Matrix.Translation(offset)
    for part in parts:
        part.data.transform(shift)
