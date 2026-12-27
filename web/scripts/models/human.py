"""Cuts the CC0 Human Base Meshes skeleton and skull (Blender Studio) into named bones for pack.mjs.

  pip install bpy==5.3.1
  python human.py human_base_meshes_bundle.blend OUT_DIR

Writes OUT_DIR/<model>.json and .bin: one entry per bone, already smooth, +Y up, front facing +Z, in metres. Left and
right are the skeleton's own. Scripts inside the .blend are never run. See README.md for the next step."""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np

from skull_bones import segment

SOURCE, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
bpy.ops.wm.open_mainfile(filepath=SOURCE, use_scripts=False)
BONE = 'GEO-skeletion.'  # the bundle's own spelling
FINGERS = ['thumb', 'index', 'middle', 'ring', 'little']


def surface(obj, level, faces=None):
    """The object's smooth surface: vertices, normals, triangles and each triangle's label (faces: one per base face)."""
    copy = obj.copy()
    copy.data = obj.data.copy()
    copy.parent = None
    copy.matrix_world = obj.matrix_world
    bpy.context.scene.collection.objects.link(copy)
    mesh = copy.data
    names = sorted(set(faces)) if faces is not None else []
    mesh.materials.clear()
    for _ in names or [0]:
        mesh.materials.append(bpy.data.materials.new('part'))
    index = [names.index(name) for name in faces] if names else [0] * len(mesh.polygons)
    mesh.polygons.foreach_set('material_index', np.array(index, dtype=np.int32))
    mesh.polygons.foreach_set('use_smooth', np.ones(len(mesh.polygons), dtype=bool))
    for modifier in copy.modifiers:
        if modifier.type in ('SUBSURF', 'MULTIRES'):
            modifier.show_viewport = True
            modifier.levels = level
    if level == 0:
        for modifier in [m for m in copy.modifiers if m.type in ('SUBSURF', 'MULTIRES')]:
            copy.modifiers.remove(modifier)
    bpy.context.view_layer.update()
    made = copy.evaluated_get(bpy.context.evaluated_depsgraph_get())
    out = made.to_mesh()
    out.calc_loop_triangles()
    count = len(out.vertices)
    points = np.zeros(count * 3); out.vertices.foreach_get('co', points)
    normals = np.zeros(count * 3); out.vertices.foreach_get('normal', normals)
    triangles = np.zeros(len(out.loop_triangles) * 3, dtype=np.int32); out.loop_triangles.foreach_get('vertices', triangles)
    label = np.zeros(len(out.loop_triangles), dtype=np.int32); out.loop_triangles.foreach_get('material_index', label)
    matrix = np.array(obj.matrix_world)
    points = points.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
    normals = normals.reshape(-1, 3) @ np.linalg.inv(matrix[:3, :3])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)
    triangles = triangles.reshape(-1, 3)
    if np.linalg.det(matrix[:3, :3]) < 0:
        triangles = triangles[:, ::-1]
    made.to_mesh_clear()
    bpy.data.objects.remove(copy)
    return points, normals, triangles, [names[i] for i in label] if names else None


def pieces(points, triangles):
    """The separate closed pieces of a mesh, as triangle index lists with each piece's vertices."""
    parent = np.arange(len(points))

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    for a, b, c in triangles:
        ra, rb, rc = root(a), root(b), root(c)
        parent[rb] = ra
        parent[rc] = ra
    roots = np.array([root(t[0]) for t in triangles])
    return [np.where(roots == r)[0] for r in np.unique(roots)]


class Model:
    def __init__(self, origin):
        self.parts, self.data, self.origin = [], [], np.array(origin)

    def add(self, node, points, normals, triangles, target):
        used, index = np.unique(triangles, return_inverse=True)
        turn = lambda v: np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1).astype('<f4')
        arrays = [turn(points[used] - self.origin), turn(normals[used]), index.reshape(-1, 3).astype('<u4')]
        self.parts.append({'node': node, 'vertices': len(used), 'triangles': len(triangles), 'target': target})
        self.data += arrays

    def save(self, name):
        with open(os.path.join(OUT, name + '.bin'), 'wb') as file:
            for array in self.data:
                file.write(array.tobytes())
        with open(os.path.join(OUT, name + '.json'), 'w') as file:
            json.dump(self.parts, file)
        print(name, len(self.parts), 'parts', sum(p['triangles'] for p in self.parts), 'triangles')


def add_skull(model, obj, level, error, faces, rounds):
    points, normals, triangles, labels = borders(*surface(obj, level, faces), rounds)
    for name in sorted(set(labels)):
        model.add(name, points, normals, triangles[labels == name], error)


def pisiform(points, triangles, side):
    """The carpals' triquetrum and pisiform are one piece with a neck between them: the pisiform is the lobe on the palm
    side of it. Tries flat cuts facing roughly the palm and takes the one that parts the two lobes
    through the least bone for their size. Returns which triangles are the pisiform."""
    palm = np.array([-1.0 if side == 'L' else 1.0, 0, 0])  # the palm faces the body
    middle = points[triangles].mean(1)
    edges = points[np.unique(np.sort(np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]), 1), axis=0)]
    best = None
    for tilt in np.radians([0, 10, 20, 30, 40]):
        for turn in np.radians(range(0, 360, 30)) if tilt else [0.0]:
            way = palm * np.cos(tilt) + np.array([0, np.cos(turn), np.sin(turn)]) * np.sin(tilt)
            along = middle @ way
            u = np.cross(way, [0, 0, 1]); u /= np.linalg.norm(u)
            v = np.cross(way, u)
            for share in np.linspace(50, 82, 17):  # how much of the surface stays with the triquetrum
                cut = np.percentile(along, share)
                a, b = edges[:, 0] @ way - cut, edges[:, 1] @ way - cut
                cross = edges[a * b < 0]
                a, b = a[a * b < 0], b[a * b < 0]
                at = cross[:, 0] + (cross[:, 1] - cross[:, 0]) * (a / (a - b))[:, None]
                at = at - at.mean(0)
                angle = np.arctan2(at @ v, at @ u)
                x, y = (at @ u)[np.argsort(angle)], (at @ v)[np.argsort(angle)]
                area = abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))) / 2
                neck = area / min(share, 100 - share)
                if best is None or neck < best[0]:
                    best = (neck, along > cut, share, np.degrees(tilt))
    print('pisiform', side, f'{100 - best[2]:.0f}% of the surface, tilted {best[3]:.0f} degrees')
    return best[1]


def borders(points, normals, triangles, labels, rounds):
    """Parts labelled triangle by triangle meet in a zigzag. This spreads the labels over the surface a little and cuts
    the triangles where two are equal, so each border is a smooth line. Returns the new mesh and its labels."""
    names = sorted(set(labels))
    index = np.array([names.index(name) for name in labels])
    field = np.zeros((len(points), len(names)))
    for k in range(3):
        np.add.at(field, (triangles[:, k], index), 1)
    pairs = np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]])
    field /= np.maximum(field.sum(1, keepdims=True), 1)
    for _ in range(rounds):
        total = field.copy()
        count = np.ones(len(points))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(total, pairs[:, a], field[pairs[:, b]])
            np.add.at(count, pairs[:, a], 1)
        field = total / count[:, None]
    own = field.argmax(1)
    corner = own[triangles]
    whole = (corner[:, 0] == corner[:, 1]) & (corner[:, 1] == corner[:, 2])
    more, turned, made, found, said = [], [], {}, [], []

    def between(u, v):
        u, v = min(u, v), max(u, v)
        if (u, v) not in made:
            du = field[u, own[u]] - field[u, own[v]]
            dv = field[v, own[v]] - field[v, own[u]]
            t = min(0.95, max(0.05, du / max(du + dv, 1e-9)))
            made[u, v] = len(points) + len(more)
            more.append(points[u] * (1 - t) + points[v] * t)
            turned.append(normals[u] * (1 - t) + normals[v] * t)
        return made[u, v]
    for t in np.where(~whole)[0]:
        a, b, c = triangles[t]
        la, lb, lc = own[a], own[b], own[c]
        if la != lb and lb != lc and la != lc:
            ab, bc, ca = between(a, b), between(b, c), between(c, a)
            mid = len(points) + len(more)
            more.append(points[[a, b, c]].mean(0))
            turned.append(normals[[a, b, c]].mean(0))
            found += [(a, ab, mid), (a, mid, ca), (b, bc, mid), (b, mid, ab), (c, ca, mid), (c, mid, bc)]
            said += [la, la, lb, lb, lc, lc]
            continue
        while own[b] != own[c]:  # turned so that a is the odd one out
            a, b, c = b, c, a
        ab, ca = between(a, b), between(c, a)
        found += [(a, ab, ca), (ab, b, c), (ab, c, ca)]
        said += [own[a], own[b], own[b]]
    if more:
        turned = np.array(turned)
        points = np.concatenate([points, more])
        normals = np.concatenate([normals, turned / np.linalg.norm(turned, axis=1, keepdims=True)])
    kept = triangles[whole]
    triangles = np.concatenate([kept, np.array(found, dtype=np.int32).reshape(-1, 3)])
    index = np.concatenate([own[kept[:, 0]], np.array(said, dtype=int)])
    return points, normals, triangles, np.array(names)[index]


# ---- the whole skeleton ----
skull_faces, _, _ = segment(bpy.data.objects['Skull - Realistic'].data)
FINE, SMALL = 0.0003, 0.0002  # how far a simplified surface may move, in metres
hip = bpy.data.objects[BONE + 'hip'].matrix_world.translation
body = Model([hip.x, 0, 0])


def bone(node, name, level=2, error=FINE):
    points, normals, triangles, _ = surface(bpy.data.objects[BONE + name], level)
    body.add(node, points, normals, triangles, error)


add_skull(body, bpy.data.objects[BONE + 'skull'], 0, 0.0006, skull_faces, 1)
for i in range(1, 8):
    bone(f'c{i}', f'spine_cervical_c{i}')
for i in range(1, 13):
    bone(f't{i}', f'spine_thoracic_t{i}' if i in (1, 3, 11, 12) else f'spine_thoracic_{i}')
for i in range(1, 6):
    bone(f'l{i}', f'spine_lumbar_l{i}')
    if i < 5:
        bone(f'disc-l{i}', f'spine_lumbar_l{i}.5')
bone('sacrum', 'sacral')
bone('coccyx', 'coccygeal')

# Ribs and sternum: one object, 26 pieces. From the top, the ribs of each side in order; the two middle pieces are the sternum.
points, normals, triangles, _ = surface(bpy.data.objects[BONE + 'ripcage'], 2)
ribs = {'l': [], 'r': []}
middle = []
for piece in pieces(points, triangles):
    box = points[np.unique(triangles[piece])]
    x = box[:, 0].mean() - hip.x
    (middle if abs(x) < 0.01 else ribs['l' if x > 0 else 'r']).append((box[:, 2].max(), piece))
assert len(middle) == 2 and all(len(side) == 12 for side in ribs.values()), 'expected 12 pairs of ribs and a two-piece sternum'
for node, (_, piece) in zip(['manubrium', 'sternum-body'], sorted(middle, key=lambda item: -item[0])):
    body.add(node, points, normals, triangles[piece], FINE)
for side, found in ribs.items():
    for i, (_, piece) in enumerate(sorted(found, key=lambda item: -item[0])):
        body.add(f'rib{i + 1}-{side}', points, normals, triangles[piece], FINE)

# The two hip bones (each ilium, ischium and pubis fused, as in an adult).
points, normals, triangles, _ = surface(bpy.data.objects[BONE + 'hip'], 2)
for piece in pieces(points, triangles):
    side = 'l' if points[np.unique(triangles[piece])][:, 0].mean() > hip.x else 'r'
    body.add(f'hip-{side}', points, normals, triangles[piece], FINE)

# Wrist and ankle bones, by where each piece's middle lies on the left (x to the left, y back, z up, metres from the
# object's origin); the right side is the mirror image.
CARPALS = {'capitate': (.004, .002, -.003), 'scaphoid': (.002, -.007, .010), 'triquetrum': (-.008, .021, .001), 'hamate': (0, .013, -.010),
           'lunate': (-.001, .010, .012), 'trapezoid': (.006, -.015, -.003), 'trapezium': (-.005, -.022, -.002)}
TARSALS = {'navicular': (-.010, .005, .011), 'cuneiform-medial': (-.015, -.015, .004), 'cuneiform-intermediate': (-.001, -.009, .007),
           'cuneiform-lateral': (.009, -.005, -.002), 'cuboid': (.013, .010, -.013)}
for side in ('L', 'R'):
    s = side.lower()
    for name, level in (('clavicle', 2), ('shoulder_scapula', 2), ('arm_humerus', 2), ('arm_radius', 2), ('arm_ulna', 2), ('leg_femur', 2), ('leg_patella', 2), ('leg_tibula', 2), ('leg_fibula', 2), ('foot_talus', 2), ('foot_calcaneus', 2)):
        # The bundle has the two forearm bones' names the wrong way round: its "radius" has the hook at the elbow and ends at
        # the little finger, which is the ulna.
        node = {'tibula': 'tibia', 'radius': 'ulna', 'ulna': 'radius'}.get(name.split('_')[-1], name.split('_')[-1])
        bone(f'{node}-{s}', f'{name}.{side}', level)
    for name, wanted in (('hand_center', CARPALS), ('foot_center', TARSALS)):
        obj = bpy.data.objects[f'{BONE}{name}.{side}']
        points, normals, triangles, _ = surface(obj, 2)
        local = points - np.array(obj.matrix_world.translation)
        found = {}
        for piece in pieces(points, triangles):
            at = local[np.unique(triangles[piece])].mean(0) * np.array([1 if side == 'L' else -1, 1, 1])
            match = min(wanted, key=lambda key: np.linalg.norm(at - np.array(wanted[key])))
            assert np.linalg.norm(at - np.array(wanted[match])) < .004 and match not in found, (name, side, at)
            found[match] = piece
        assert len(found) == len(wanted)
        for node, piece in found.items():
            if node == 'triquetrum':
                lobe = pisiform(points, triangles[piece], side)
                p, n, t, label = borders(points, normals, triangles[piece], np.where(lobe, 'pisiform', 'triquetrum'), 2)
                for name in ('pisiform', 'triquetrum'):
                    body.add(f'{name}-{s}', p, n, t[label == name], SMALL)
                continue
            body.add(f'{node}-{s}', points, normals, triangles[piece], SMALL)
    for i, finger in enumerate(FINGERS, 1):
        bone(f'metacarpal{i}-{s}', f'metacarpal.{finger}.{side}', 2, SMALL)
        for row in ('proximal', 'middle', 'distal'):
            if not (row == 'middle' and i == 1):
                bone(f'finger-{row}{i}-{s}', f'{row}.{finger}.{side}', 2, SMALL)
        bone(f'metatarsal{i}-{s}', f'metatarsal.{i}.{side}', 2, SMALL)
        for row in ('proximal', 'middle', 'distal'):
            if not (row == 'middle' and i == 1):
                bone(f'toe-{row}{i}-{s}', f'{row}.{i}.{side}', 2, SMALL)
body.save('human-skeleton')

# ---- the skull on its own, in finer detail ----
skull = Model(list(bpy.data.objects['Skull - Realistic'].matrix_world.translation))
add_skull(skull, bpy.data.objects['Skull - Realistic'], 2, 0.00006, skull_faces, 10)
skull.save('human-skull')
