"""Tessellates a STEP assembly into a compact triangle mesh for the game, with
only the standard library. Faces are triangulated in each surface's own
parameter space from their sampled edges, so planes, cylinders, cones, spheres
and tori come out right; other surfaces are flattened onto a best-fit plane.
Fasteners and other small solids, and small holes, are left out.

Usage: steptess.py file.step out.bin config.json
"""
import json
import math
import re
import struct
import sys
import time
from array import array

step_path, out_path, config_path = sys.argv[1], sys.argv[2], sys.argv[3]
with open(config_path, encoding='utf-8') as f:
    CFG = json.load(f)

# mm in each unit of the file: 1 for a file in millimetres, 25.4 for one in inches. The sizes below
# are all in mm, whatever the file's unit.
UNIT = CFG.get('unitScale', 1.0)
MIN_SOLID = CFG.get('minSolid', 25.0) / UNIT      # mm: solids smaller than this across are left out
MIN_HOLE = CFG.get('minHole', 12.0) / UNIT        # mm: holes smaller than this are filled in
MIN_FACE = CFG.get('minFace', 4.0) / UNIT         # mm: faces smaller than this are left out
MIN_CURVED = CFG.get('minCurved', 12.0) / UNIT    # mm: curved faces smaller than this are left out
TOL = CFG.get('tolerance', 0.8) / UNIT            # mm: how far a chord may stray from an arc
MAX_SEGS = CFG.get('maxSegments', 36)      # most segments in a full circle
MIN_SEGS = CFG.get('minSegments', 6)
DEFAULT_COLOR = CFG.get('defaultColor', [0.62, 0.64, 0.67])
SKIP = [s.lower() for s in CFG.get('skip', [])]
GROUPS = CFG.get('groups', {})             # group name -> product names (prefix match) that go in it
# group name -> {'from': [groups], 'box': [[x, y, z], [x, y, z]]}: solids of those groups whose middle, in robot
# metres, is inside the box go to this group instead. For parts of one CAD part that move apart, such as a
# hinged flap drawn in the same part as the frame it is hinged to.
REGIONS = CFG.get('regions', {})
RECOLOR = CFG.get('recolor', [])           # [name prefix, [r, g, b]] for parts with no color of their own
PAINT = CFG.get('paint', [])               # [name prefix, [r, g, b]] for parts drawn in that color whatever the CAD says
OWN_COLORS = CFG.get('ownColors', True)    # false: the CAD's own colors are ignored, for CAD colored by part type rather than as built

t0 = time.time()
data = open(step_path, 'rb').read()
DEGREES = b"'DEGREE'" in data[:5000000] or b"PLANE_ANGLE_UNIT() SI_UNIT($,.DEGREE.)" in data[:5000000]
start = data.find(b'DATA;')
end = data.find(b'ENDSEC;', start)

# ---- Index: where each entity's text is, and the ids of the kinds read up front. ----
HEAD = re.compile(rb'#(\d+)\s*=\s*([A-Z_0-9]*)')
WANT = {b'STYLED_ITEM', b'OVER_RIDING_STYLED_ITEM', b'PRODUCT', b'PRODUCT_DEFINITION', b'PRODUCT_DEFINITION_FORMATION',
        b'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE', b'PRODUCT_DEFINITION_SHAPE', b'SHAPE_DEFINITION_REPRESENTATION',
        b'NEXT_ASSEMBLY_USAGE_OCCURRENCE', b'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION', b'SHAPE_REPRESENTATION_RELATIONSHIP',
        b'SHAPE_REPRESENTATION', b'ADVANCED_BREP_SHAPE_REPRESENTATION', b'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
        b'FACETED_BREP_SHAPE_REPRESENTATION', b''}
ids = array('q')
offs = array('q')
kinds = {}
for m in HEAD.finditer(data, start, end):
    eid = int(m.group(1))
    ids.append(eid)
    offs.append(m.end(1))
    k = m.group(2)
    if k in WANT:
        kinds.setdefault(k.decode(), []).append(eid)
maxid = max(ids)
loc = array('q', [-1]) * (maxid + 2)
loc_end = array('q', [-1]) * (maxid + 2)
for i in range(len(ids)):
    loc[ids[i]] = offs[i]
    loc_end[ids[i]] = offs[i + 1] if i + 1 < len(ids) else end
del ids, offs
print(f'indexed {maxid} ids in {time.time() - t0:.1f}s', flush=True)

TOK = re.compile(rb"\s*(?:('(?:[^']|'')*')|#(\d+)|(\.[A-Za-z_][A-Za-z_0-9]*\.)|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([A-Za-z_][A-Za-z_0-9]*)|([(),$*=]))")


class R(int):
    """A reference to another entity."""


def tokens(body):
    out = []
    for m in TOK.finditer(body):
        s, r, e, n, k, p = m.groups()
        if r is not None:
            out.append(('r', int(r)))
        elif n is not None:
            out.append(('n', float(n)))
        elif p is not None:
            out.append(('p', p))
        elif k is not None:
            out.append(('k', k.decode()))
        elif s is not None:
            out.append(('s', s[1:-1].decode('latin-1')))
        elif e is not None:
            out.append(('e', e.decode()))
    return out


def parse_list(toks, i):
    i += 1
    out = []
    while i < len(toks):
        t, v = toks[i]
        if t == 'p':
            if v == b')':
                return out, i + 1
            if v == b',':
                i += 1
                continue
            if v == b'(':
                sub, i = parse_list(toks, i)
                out.append(sub)
                continue
            out.append(None)
            i += 1
            continue
        if t == 'k':
            if i + 1 < len(toks) and toks[i + 1] == ('p', b'('):
                sub, i = parse_list(toks, i + 1)
                out.append((v, sub))
                continue
            out.append(v)
        elif t == 'r':
            out.append(R(v))
        else:
            out.append(v)
        i += 1
    return out, i


cache = {}


def get(eid):
    """(TYPE, args), or ('COMPLEX', {TYPE: args}) for a complex entity."""
    hit = cache.get(eid)
    if hit is not None:
        return hit
    a, b = loc[eid], loc_end[eid]
    body = data[a:b]
    semi = body.rfind(b';')
    if semi >= 0:
        body = body[:semi]
    eq = body.find(b'=')
    toks = tokens(body[eq + 1:])
    if not toks:
        res = ('?', [])
    elif toks[0][0] == 'k':
        args, _ = parse_list(toks, 1)
        res = (toks[0][1], args)
    else:
        parts = {}
        i = 1
        while i < len(toks) and toks[i] != ('p', b')'):
            if toks[i][0] == 'k':
                name = toks[i][1]
                args, i = parse_list(toks, i + 1)
                parts[name] = args
            else:
                i += 1
        res = ('COMPLEX', parts)
    cache[eid] = res
    return res


# ---- Vector helpers ----
def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def mul(a, s): return (a[0] * s, a[1] * s, a[2] * s)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def norm(a):
    n = math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
    return (a[0] / n, a[1] / n, a[2] / n) if n > 1e-12 else (0.0, 0.0, 1.0)


def point(eid):
    t, a = get(eid)
    c = a[1]
    return (c[0], c[1], c[2] if len(c) > 2 else 0.0)


def direction(eid):
    t, a = get(eid)
    c = a[1]
    return norm((c[0], c[1], c[2] if len(c) > 2 else 0.0))


def placement(eid):
    t, a = get(eid)
    o = point(a[1])
    z = direction(a[2]) if len(a) > 2 and a[2] is not None else (0.0, 0.0, 1.0)
    x = direction(a[3]) if len(a) > 3 and a[3] is not None else (1.0, 0.0, 0.0)
    x = sub(x, mul(z, dot(x, z)))
    if math.sqrt(dot(x, x)) < 1e-9:
        x = (1.0, 0.0, 0.0) if abs(z[0]) < 0.9 else (0.0, 1.0, 0.0)
        x = sub(x, mul(z, dot(x, z)))
    x = norm(x)
    y = cross(z, x)
    return o, x, y, z


def segs_for(angle, radius):
    if radius <= 1e-9:
        return 1
    step = 2 * math.acos(max(-1.0, 1 - TOL / radius))
    step = min(max(step, 2 * math.pi / MAX_SEGS), 2 * math.pi / MIN_SEGS)
    return max(1, int(math.ceil(abs(angle) / step - 1e-9)))


# ---- B-splines ----
def expand_knots(mults, knots):
    U = []
    for m, k in zip(mults, knots):
        U.extend([k] * int(m))
    return U


def deboor(p, U, Pw, t):
    n = len(Pw) - 1
    if t >= U[n + 1]:
        k = n
    elif t <= U[p]:
        k = p
    else:
        lo, hi = p, n + 1
        k = (lo + hi) // 2
        while t < U[k] or t >= U[k + 1]:
            if t < U[k]:
                hi = k
            else:
                lo = k
            k = (lo + hi) // 2
    d = [list(Pw[j + k - p]) for j in range(p + 1)]
    for r in range(1, p + 1):
        for j in range(p, r - 1, -1):
            i = j + k - p
            den = U[i + p - r + 1] - U[i]
            al = 0.0 if den == 0 else (t - U[i]) / den
            a, b = d[j - 1], d[j]
            d[j] = [a[c] + (b[c] - a[c]) * al for c in range(4)]
    x, y, z, w = d[p]
    w = w if abs(w) > 1e-12 else 1e-12
    return (x / w, y / w, z / w)


def bspline_curve_samples(eid):
    t, a = get(eid)
    if t == 'COMPLEX':
        b = a.get('B_SPLINE_CURVE')
        k = a.get('B_SPLINE_CURVE_WITH_KNOTS')
        w = a.get('RATIONAL_B_SPLINE_CURVE')
        degree, cps = int(b[0]), b[1]
        mults, knots = k[0], k[1]
        weights = w[0] if w else None
    else:
        degree, cps = int(a[1]), a[2]
        mults, knots = a[6], a[7]
        weights = None
    ctrl = [point(c) for c in cps]
    ws = weights or [1.0] * len(ctrl)
    Pw = [(c[0] * wt, c[1] * wt, c[2] * wt, wt) for c, wt in zip(ctrl, ws)]
    U = expand_knots(mults, knots)
    lo, hi = U[degree], U[len(ctrl)]
    # Enough samples to follow the curve; more for long, bendy curves.
    length = sum(math.dist(ctrl[i], ctrl[i + 1]) for i in range(len(ctrl) - 1))
    n = max(8, min(160, len(ctrl) * 3, int(length / 4) + 8))
    return [deboor(degree, U, Pw, lo + (hi - lo) * i / n) for i in range(n + 1)]


def slice_samples(pts, p0, p1, sense, closed_same):
    def nearest(p):
        best, bi = 1e30, 0
        for i, q in enumerate(pts):
            d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2
            if d < best:
                best, bi = d, i
        return bi
    if not sense:
        pts = pts[::-1]
    i0, i1 = nearest(p0), nearest(p1)
    closed = math.dist(pts[0], pts[-1]) < 1e-6
    if closed_same:
        out = pts[i0:] + pts[1:i0 + 1] if closed else pts[:]
    elif i1 >= i0:
        out = pts[i0:i1 + 1]
    elif closed:
        out = pts[i0:] + pts[1:i1 + 1]
    else:
        out = pts[i1:i0 + 1][::-1]
    out = list(out)
    if len(out) < 2:
        out = [p0, p1]
    out[0] = p0
    out[-1] = p1
    return out


curve_samples = {}


def sample_curve(cid, p0, p1, sense):
    """Points along a curve from p0 to p1, which are on it."""
    t, a = get(cid)
    same = math.dist(p0, p1) < 1e-6
    if t in ('SURFACE_CURVE', 'SEAM_CURVE', 'INTERSECTION_CURVE'):
        return sample_curve(a[1], p0, p1, sense)
    if t == 'TRIMMED_CURVE':
        return sample_curve(a[1], p0, p1, sense)
    if t == 'LINE':
        return [p0, p1]
    if t in ('CIRCLE', 'ELLIPSE'):
        o, x, y, z = placement(a[1])
        ra = a[2]
        rb = a[3] if t == 'ELLIPSE' else ra

        def ang(p):
            d = sub(p, o)
            return math.atan2(dot(d, y) / rb, dot(d, x) / ra)
        a0, a1 = ang(p0), ang(p1)
        if sense:
            d = (a1 - a0) % (2 * math.pi)
            if d < 1e-7 or same:
                d = 2 * math.pi
        else:
            d = -((a0 - a1) % (2 * math.pi))
            if d > -1e-7 or same:
                d = -2 * math.pi
        n = segs_for(d, max(ra, rb))
        out = [p0]
        for i in range(1, n):
            th = a0 + d * i / n
            out.append(add(o, add(mul(x, ra * math.cos(th)), mul(y, rb * math.sin(th)))))
        out.append(p1)
        return out
    if t == 'B_SPLINE_CURVE_WITH_KNOTS' or (t == 'COMPLEX' and 'B_SPLINE_CURVE_WITH_KNOTS' in a):
        pts = curve_samples.get(cid)
        if pts is None:
            pts = bspline_curve_samples(cid)
            curve_samples[cid] = pts
        return slice_samples(pts, p0, p1, sense, same)
    if t == 'POLYLINE':
        pts = [point(r) for r in a[1]]
        return slice_samples(pts, p0, p1, sense, same)
    return [p0, p1]


edge_samples = {}


def vertex_point(vid):
    t, a = get(vid)
    return point(a[1])


def edge_points(eid):
    """Points along an edge, from its first vertex to its second."""
    hit = edge_samples.get(eid)
    if hit is not None:
        return hit
    t, a = get(eid)
    p0, p1 = vertex_point(a[1]), vertex_point(a[2])
    pts = sample_curve(a[3], p0, p1, a[4] != '.F.')
    edge_samples[eid] = pts
    return pts


def loop_points(lid):
    t, a = get(lid)
    if t == 'VERTEX_LOOP':
        return 'vertex', vertex_point(a[1])
    if t == 'POLY_LOOP':
        return 'loop', [point(r) for r in a[1]]
    out = []
    for oe in a[1]:
        _, oa = get(oe)
        pts = edge_points(oa[3])
        if oa[4] == '.F.':
            pts = pts[::-1]
        out.extend(pts[:-1])
    # Drop repeats.
    clean = []
    for p in out:
        if not clean or math.dist(clean[-1], p) > 1e-7:
            clean.append(p)
    while len(clean) > 1 and math.dist(clean[0], clean[-1]) < 1e-7:
        clean.pop()
    return 'loop', clean


# ---- 2D triangulation ----
def area2d(pts):
    s = 0.0
    for i in range(len(pts)):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i]
        s += x0 * y1 - x1 * y0
    return s / 2


def cr(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def seg_cross(a, b, c, d):
    """Whether segments ab and cd properly cross."""
    d1, d2 = cr(a, b, c), cr(a, b, d)
    d3, d4 = cr(c, d, a), cr(c, d, b)
    return ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0)) and abs(d1) > 1e-12 and abs(d2) > 1e-12 and abs(d3) > 1e-12 and abs(d4) > 1e-12


def bridge_holes(outer, holes):
    """outer, holes: lists of (x, y, index). Returns one polygon with the holes cut in."""
    holes = sorted(holes, key=lambda h: -max(p[0] for p in h))
    for hi, h in enumerate(holes):
        m = max(range(len(h)), key=lambda k: h[k][0])
        M = h[m]
        others = holes[hi + 1:]
        order = sorted(range(len(outer)), key=lambda k: (outer[k][0] - M[0]) ** 2 + (outer[k][1] - M[1]) ** 2)
        best = order[0]
        for k in order[:48]:
            P = outer[k]
            ok = True
            for poly in [outer, h] + others:
                n = len(poly)
                for j in range(n):
                    a, b = poly[j - 1], poly[j]
                    if a is P or b is P or a is M or b is M:
                        continue
                    if seg_cross(M, P, a, b):
                        ok = False
                        break
                if not ok:
                    break
            if ok:
                best = k
                break
        outer = outer[:best + 1] + h[m:] + h[:m + 1] + outer[best:]
    return outer


def earclip(poly):
    """poly: CCW list of (x, y, index). Returns triangles of indices."""
    n = len(poly)
    if n < 3:
        return []
    prev = list(range(-1, n - 1))
    prev[0] = n - 1
    nxt = list(range(1, n + 1))
    nxt[-1] = 0
    tris = []
    remaining = n
    i = 0
    guard = 0
    while remaining > 3:
        a, c = prev[i], nxt[i]
        pa, pb, pc = poly[a], poly[i], poly[c]
        c0 = cr(pa, pb, pc)
        ear = c0 > 1e-12
        if ear:
            j = nxt[c]
            while j != a:
                p = poly[j]
                if not ((p[0] == pa[0] and p[1] == pa[1]) or (p[0] == pb[0] and p[1] == pb[1]) or (p[0] == pc[0] and p[1] == pc[1])):
                    if cr(pa, pb, p) >= 0 and cr(pb, pc, p) >= 0 and cr(pc, pa, p) >= 0:
                        ear = False
                        break
                j = nxt[j]
        if ear:
            tris.append((pa[2], pb[2], pc[2]))
            nxt[a] = c
            prev[c] = a
            remaining -= 1
            guard = 0
            i = a
            continue
        i = nxt[i]
        guard += 1
        if guard > remaining:
            # No ear: drop a flat corner if there is one, else fan out what is left.
            k = i
            dropped = False
            for _ in range(remaining):
                if abs(cr(poly[prev[k]], poly[k], poly[nxt[k]])) <= 1e-9:
                    nxt[prev[k]] = nxt[k]
                    prev[nxt[k]] = prev[k]
                    remaining -= 1
                    i = nxt[k]
                    dropped = True
                    break
                k = nxt[k]
            guard = 0
            if not dropped:
                first = i
                k = nxt[first]
                while nxt[k] != first:
                    tris.append((poly[first][2], poly[k][2], poly[nxt[k]][2]))
                    k = nxt[k]
                return tris
    if remaining == 3:
        tris.append((poly[prev[i]][2], poly[i][2], poly[nxt[i]][2]))
    return tris


# ---- Surfaces ----
TAU = 2 * math.pi


def surface_map(sid):
    """(uv(p), normal(p), periods (pu, pv) or None) for a surface, or None to flatten."""
    t, a = get(sid)
    if t == 'PLANE':
        o, x, y, z = placement(a[1])
        return (lambda p: (dot(sub(p, o), x), dot(sub(p, o), y))), (lambda p: z), (None, None), 'plane'
    if t == 'CYLINDRICAL_SURFACE':
        o, x, y, z = placement(a[1])
        r = a[2]

        def uv(p):
            d = sub(p, o)
            return math.atan2(dot(d, y), dot(d, x)) * r, dot(d, z)

        def nrm(p):
            d = sub(p, o)
            return norm(sub(d, mul(z, dot(d, z))))
        return uv, nrm, (TAU * r, None), 'cyl'
    if t == 'CONICAL_SURFACE':
        o, x, y, z = placement(a[1])
        r, ang = a[2], a[3] * (math.pi / 180 if DEGREES else 1)
        scale = max(r, 1.0 / UNIT)
        ca, sa = math.cos(ang), math.sin(ang)

        def uv(p):
            d = sub(p, o)
            return math.atan2(dot(d, y), dot(d, x)) * scale, dot(d, z)

        def nrm(p):
            d = sub(p, o)
            rad = norm(sub(d, mul(z, dot(d, z))))
            return norm(sub(mul(rad, ca), mul(z, sa)))
        return uv, nrm, (TAU * scale, None), 'cone'
    if t == 'SPHERICAL_SURFACE':
        o, x, y, z = placement(a[1])
        r = a[2]

        def uv(p):
            d = sub(p, o)
            return math.atan2(dot(d, y), dot(d, x)) * r, math.asin(max(-1.0, min(1.0, dot(d, z) / r))) * r
        return uv, (lambda p: norm(sub(p, o))), (TAU * r, None), 'sphere'
    if t in ('TOROIDAL_SURFACE', 'DEGENERATE_TOROIDAL_SURFACE'):
        o, x, y, z = placement(a[1])
        R, r = a[2], a[3]

        def parts(p):
            d = sub(p, o)
            th = math.atan2(dot(d, y), dot(d, x))
            rad = add(mul(x, math.cos(th)), mul(y, math.sin(th)))
            w = sub(d, mul(rad, R))
            return th, rad, w

        def uv(p):
            th, rad, w = parts(p)
            return th * R, math.atan2(dot(w, z), dot(w, rad)) * r

        def nrm(p):
            return norm(parts(p)[2])
        return uv, nrm, (TAU * R, TAU * r), 'torus'
    return None


def newell(pts):
    nx = ny = nz = 0.0
    for i in range(len(pts)):
        a, b = pts[i - 1], pts[i]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    return norm((nx, ny, nz))


def bbox_diag(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    zs = [p[2] for p in pts]
    return math.dist((min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs)))


def unwrap(vals, period):
    out = [vals[0]]
    for v in vals[1:]:
        d = v - out[-1]
        d -= period * round(d / period)
        out.append(out[-1] + d)
    total = out[-1] - out[0]
    d = vals[0] - out[-1]
    d -= period * round(d / period)
    total += d
    return out, total


AXIS = {}
NONE_WHY = {}


def _none(why):
    NONE_WHY[why] = NONE_WHY.get(why, 0) + 1
    return None


def tess_face(fid):
    """(points, normals, triangles) for a face, in the solid's own frame, or None."""
    t, a = get(fid)
    if t not in ('ADVANCED_FACE', 'FACE_SURFACE'):
        return _none(1)
    same = a[3] != '.F.'
    loops = []
    apex = None
    for b in a[1]:
        bt, ba = get(b)
        kind, lp = loop_points(ba[1])
        if kind == 'vertex':
            apex = lp
            continue
        if len(lp) >= 2:
            loops.append((lp, bt == 'FACE_OUTER_BOUND'))
    if not loops:
        return _none(2)
    allpts = [p for lp, _ in loops for p in lp]
    smap = surface_map(a[2])
    diag = bbox_diag(allpts + ([apex] if apex else []))
    if diag < (MIN_FACE if smap is None or smap[3] == 'plane' else MIN_CURVED):
        return _none(3)

    if smap is None:
        # Flattened onto the plane that best fits its outer edge.
        outer = max(loops, key=lambda l: bbox_diag(l[0]))[0]
        n = newell(outer)
        x = norm(cross(n, (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)))
        y = cross(n, x)
        o = outer[0]
        uvf = lambda p: (dot(sub(p, o), x), dot(sub(p, o), y))
        nf = lambda p: n
        periods = (None, None)
        kind = 'flat'
    else:
        uvf, nf, periods, kind = smap
    AXIS.clear()
    if kind in ('cone', 'sphere'):
        o_, x_, y_, z_ = placement(get(a[2])[1][1])
        AXIS.update(o=o_, z=z_, r=get(a[2])[1][2])

    # Holes too small to see are filled in.
    if len(loops) > 1:
        outer_i = next((i for i, l in enumerate(loops) if l[1]), None)
        if outer_i is None:
            outer_i = max(range(len(loops)), key=lambda i: bbox_diag(loops[i][0]))
        loops = [l for i, l in enumerate(loops) if i == outer_i or bbox_diag(l[0]) >= MIN_HOLE]

    pts = []
    uvs = []
    rings = []  # per loop: list of (u, v, index), wraps (u, v)
    for lp, is_outer in loops:
        raw = [uvf(p) for p in lp]
        us = [q[0] for q in raw]
        vs = [q[1] for q in raw]
        wu = wv = 0.0
        if periods[0]:
            # A point on the axis has no angle of its own: it takes its neighbour's.
            if AXIS.get('o') is not None:
                o_, z_ = AXIS['o'], AXIS['z']
                near = [math.dist(sub(p, o_), mul(z_, dot(sub(p, o_), z_))) < 1e-6 for p in lp]
                if not all(near):
                    for _ in range(2):
                        for i in range(len(lp)):
                            if near[i]:
                                us[i] = us[i - 1] if not near[i - 1] else us[(i + 1) % len(lp)]
            us, wu = unwrap(us, periods[0])
        if periods[1]:
            vs, wv = unwrap(vs, periods[1])
        base = len(pts)
        pts.extend(lp)
        ring = [(us[i], vs[i], base + i) for i in range(len(lp))]
        rings.append((ring, round(wu / periods[0]) if periods[0] else 0, round(wv / periods[1]) if periods[1] else 0, is_outer))

    tris = []
    wrapping = [r for r in rings if r[1] != 0 or r[2] != 0]
    plain = [r for r in rings if r[1] == 0 and r[2] == 0]
    if wrapping:
        if any(r[2] != 0 for r in wrapping) or periods[0] is None:
            return _none(4)
        P = periods[0]

        def increasing(ring, turns):
            return ring if turns > 0 else ring[::-1]
        if len(wrapping) == 2:
            A = increasing(wrapping[0][0], wrapping[0][1])
            B = increasing(wrapping[1][0], wrapping[1][1])
            # Start B where A starts.
            u0 = A[0][0]
            k = min(range(len(B)), key=lambda i: abs(((B[i][0] - u0 + P / 2) % P) - P / 2))
            B = B[k:] + B[:k]
            shift = u0 - B[0][0] + (((B[0][0] - u0 + P / 2) % P) - P / 2)
            B = [(q[0] + shift, q[1], q[2]) for q in B]
            # Make u climb steadily through one turn.
            def climb(ring):
                out = [ring[0]]
                for q in ring[1:]:
                    u = q[0]
                    while u < out[-1][0] - P / 2:
                        u += P
                    while u > out[-1][0] + P / 2:
                        u -= P
                    out.append((u, q[1], q[2]))
                return out
            A = climb(A)
            B = climb(B)
            A = A + [(A[0][0] + P, A[0][1], A[0][2])]
            B = B + [(B[0][0] + P, B[0][1], B[0][2])]
            lowA = sum(q[1] for q in A) / len(A) < sum(q[1] for q in B) / len(B)
            i = j = 0
            while i < len(A) - 1 or j < len(B) - 1:
                if j == len(B) - 1 or (i < len(A) - 1 and A[i + 1][0] <= B[j + 1][0]):
                    tri = (A[i][2], A[i + 1][2], B[j][2])
                    i += 1
                else:
                    tri = (A[i][2], B[j + 1][2], B[j][2])
                    j += 1
                tris.append(tri if lowA else (tri[0], tri[2], tri[1]))
        elif len(wrapping) == 1:
            ring = increasing(wrapping[0][0], wrapping[0][1])
            if apex is None:
                if kind != 'sphere':
                    return _none(5)
                # The pole on the cap's side.
                centre = tuple(sum(p[i] for p in pts) / len(pts) for i in range(3))
                o_, z_, r_ = AXIS['o'], AXIS['z'], AXIS['r']
                apex = add(o_, mul(z_, r_ if dot(sub(centre, o_), z_) >= 0 else -r_))
            ai = len(pts)
            pts.append(apex)
            av = uvf(apex)[1]
            up = av > sum(q[1] for q in ring) / len(ring)
            for k in range(len(ring)):
                q0, q1 = ring[k], ring[(k + 1) % len(ring)]
                tris.append((q0[2], q1[2], ai) if up else (q1[2], q0[2], ai))
        else:
            return _none(6)
    else:
        # Outer loop counter-clockwise, holes clockwise, holes cut in, then ears clipped.
        if not plain:
            return _none(7)
        outer_i = next((i for i, r in enumerate(plain) if r[3]), None)
        if outer_i is None or len(plain) == 1:
            outer_i = max(range(len(plain)), key=lambda i: abs(area2d([(q[0], q[1]) for q in plain[i][0]])))
        outer = plain[outer_i][0]
        if area2d([(q[0], q[1]) for q in outer]) < 0:
            outer = outer[::-1]
        holes = []
        mu = sum(q[0] for q in outer) / len(outer)
        mv = sum(q[1] for q in outer) / len(outer)
        for i, r in enumerate(plain):
            if i == outer_i:
                continue
            h = r[0]
            # Shift a hole by whole turns to sit with the outer loop.
            su = sv = 0.0
            if periods[0]:
                hu = sum(q[0] for q in h) / len(h)
                su = periods[0] * round((mu - hu) / periods[0])
            if periods[1]:
                hv = sum(q[1] for q in h) / len(h)
                sv = periods[1] * round((mv - hv) / periods[1])
            h = [(q[0] + su, q[1] + sv, q[2]) for q in h]
            if area2d([(q[0], q[1]) for q in h]) > 0:
                h = h[::-1]
            holes.append(h)
        poly = bridge_holes(outer, holes) if holes else outer
        tris = earclip(poly)
    if not tris:
        return _none(8)
    normals = [nf(p) for p in pts]
    if kind == 'flat':
        # A flattened face's normal is only known up to its sign; pick the one its triangles agree with.
        pass
    if not same:
        tris = [(t0_, t2_, t1_) for t0_, t1_, t2_ in tris]
        normals = [mul(n, -1) for n in normals]
    return pts, normals, tris


# ---- Solids ----
def solid_faces(sid):
    t, a = get(sid)
    shells = []
    if t == 'MANIFOLD_SOLID_BREP':
        shells = [a[1]]
    elif t == 'BREP_WITH_VOIDS':
        shells = [a[1]]
    elif t == 'SHELL_BASED_SURFACE_MODEL':
        shells = list(a[1])
    elif t == 'FACETED_BREP':
        shells = [a[1]]
    faces = []
    for s in shells:
        st, sa = get(s)
        if st == 'ORIENTED_CLOSED_SHELL':
            st, sa = get(sa[2])
        if st in ('CLOSED_SHELL', 'OPEN_SHELL'):
            faces.extend(sa[1])
    return faces


SOLID_TYPES = {'MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL', 'FACETED_BREP'}


def solid_bbox_diag(sid):
    pts = []
    for f in solid_faces(sid):
        t, a = get(f)
        for b in a[1]:
            _, ba = get(b)
            lt, la = get(ba[1])
            if lt == 'EDGE_LOOP':
                for oe in la[1]:
                    _, oa = get(oe)
                    _, ea = get(oa[3])
                    pts.append(vertex_point(ea[1]))
                    pts.append(vertex_point(ea[2]))
    if not pts:
        return 0.0
    return bbox_diag(pts)


# ---- Colors ----
def find_colour(eid, depth=0):
    if depth > 12 or eid is None:
        return None
    t, a = get(eid)
    if t == 'COLOUR_RGB':
        return (a[1], a[2], a[3])
    if t == 'DRAUGHTING_PRE_DEFINED_COLOUR':
        named = {'black': (0.05, 0.05, 0.05), 'white': (0.95, 0.95, 0.95), 'red': (0.8, 0.1, 0.1), 'green': (0.1, 0.6, 0.2),
                 'blue': (0.1, 0.2, 0.8), 'yellow': (0.95, 0.8, 0.1), 'magenta': (0.8, 0.1, 0.8), 'cyan': (0.1, 0.8, 0.8)}
        return named.get(a[0], None)

    def walk(v):
        if isinstance(v, R):
            return find_colour(v, depth + 1)
        if isinstance(v, list):
            for x in v:
                c = walk(x)
                if c:
                    return c
        if isinstance(v, tuple) and len(v) == 2 and isinstance(v[1], list):
            return walk(v[1])
        return None
    if t == 'COMPLEX':
        for v in a.values():
            c = walk(v)
            if c:
                return c
        return None
    return walk(a)


item_colour = {}
for kind in ('STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM'):
    for sid in kinds.get(kind, []):
        t, a = get(sid)
        c = find_colour(a[1][0] if a[1] else None) if a[1] else None
        if c:
            item_colour[int(a[2])] = c
cache.clear()
print(f'{len(item_colour)} colored items', flush=True)

# ---- Assembly ----
products, pdf, pd, pds, sdr, nauo, cdsr, srr, reps = {}, {}, {}, {}, {}, {}, [], [], {}
for eid in kinds.get('PRODUCT', []):
    t, a = get(eid)
    products[eid] = a[1] or a[0] or '?'
for k in ('PRODUCT_DEFINITION_FORMATION', 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE'):
    for eid in kinds.get(k, []):
        pdf[eid] = int(get(eid)[1][2])
for eid in kinds.get('PRODUCT_DEFINITION', []):
    pd[eid] = int(get(eid)[1][2])
for eid in kinds.get('PRODUCT_DEFINITION_SHAPE', []):
    d = get(eid)[1][2]
    if isinstance(d, R):
        pds[eid] = int(d)
for eid in kinds.get('SHAPE_DEFINITION_REPRESENTATION', []):
    a = get(eid)[1]
    sdr[int(a[0])] = int(a[1])
for eid in kinds.get('NEXT_ASSEMBLY_USAGE_OCCURRENCE', []):
    a = get(eid)[1]
    # Some exports leave every occurrence's name blank: the part is then known by its product's name.
    nauo[eid] = (int(a[3]), int(a[4]), (a[1] or '').strip())
for eid in kinds.get('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION', []):
    a = get(eid)[1]
    cdsr.append((int(a[0]), int(a[1])))
for eid in kinds.get('SHAPE_REPRESENTATION_RELATIONSHIP', []):
    a = get(eid)[1]
    srr.append((int(a[2]), int(a[3])))
for k in ('SHAPE_REPRESENTATION', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION', 'FACETED_BREP_SHAPE_REPRESENTATION'):
    for eid in kinds.get(k, []):
        reps[eid] = [int(r) for r in get(eid)[1][1] if isinstance(r, R)]
rrwt = {}
for eid in kinds.get('', []):
    t, a = get(eid)
    if t == 'COMPLEX' and 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION' in a:
        rr = a['REPRESENTATION_RELATIONSHIP']
        rrwt[eid] = (int(rr[2]), int(rr[3]), int(a['REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION'][0]))
    elif t == 'COMPLEX':
        cache.pop(eid, None)


def m_from(o, x, y, z):
    return [[x[0], y[0], z[0], o[0]], [x[1], y[1], z[1], o[1]], [x[2], y[2], z[2], o[2]], [0, 0, 0, 1]]


def mmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def minv(m):
    r = [[m[j][i] for j in range(3)] for i in range(3)]
    t = [-sum(r[i][k] * m[k][3] for k in range(3)) for i in range(3)]
    return [r[0] + [t[0]], r[1] + [t[1]], r[2] + [t[2]], [0, 0, 0, 1]]


def apply(m, p):
    return (m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
            m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
            m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3])


def applyn(m, n):
    return (m[0][0] * n[0] + m[0][1] * n[1] + m[0][2] * n[2],
            m[1][0] * n[0] + m[1][1] * n[1] + m[1][2] * n[2],
            m[2][0] * n[0] + m[2][1] * n[1] + m[2][2] * n[2])


I4 = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]


def itd_matrix(itd):
    a = get(itd)[1]
    return mmul(m_from(*placement(a[2])), minv(m_from(*placement(a[3]))))


def name_of(pdid):
    return products.get(pdf.get(pd.get(pdid)), '?')


pd_rep = {}
for pdsid, defn in pds.items():
    if pdsid in sdr and defn in pd:
        pd_rep[defn] = sdr[pdsid]
own_reps = set(pd_rep.values())
rep_links = {}
for a_, b_ in srr:
    rep_links.setdefault(a_, []).append(b_)
    rep_links.setdefault(b_, []).append(a_)

occ_transform = {}
nauo_of_pds = {p: d for p, d in pds.items() if d in nauo}
for rr, prod in cdsr:
    occ = nauo_of_pds.get(prod)
    if occ is None or rr not in rrwt:
        continue
    occ_transform[occ] = itd_matrix(rrwt[rr][2])
children = {}
child_set = set()
for occ, (parent, child, label) in nauo.items():
    children.setdefault(parent, []).append(occ)
    child_set.add(child)


def rep_solids(rep, m, out, seen):
    """Solids of a representation, with their placements."""
    if rep in seen:
        return
    seen.add(rep)
    for item in reps.get(rep, []):
        t, a = get(item)
        if t in SOLID_TYPES:
            out.append((item, m))
        elif t == 'MAPPED_ITEM':
            rm = get(a[1])[1]
            origin = m_from(*placement(rm[0]))
            target = m_from(*placement(a[2]))
            rep_solids(int(rm[1]), mmul(m, mmul(target, minv(origin))), out, seen)
    for other in rep_links.get(rep, []):
        if other not in own_reps or other == rep:
            rep_solids(other, m, out, seen)


instances = []  # (solid, matrix, path names)


def walk(pdid, m, path, label=None):
    name = re.sub(r'_\d+$', '', label) if label else name_of(pdid)
    path = path + [name]
    if any(any(n.lower().startswith(s) for s in SKIP) for n in path):
        return
    kids = children.get(pdid)
    if proxy_of is None and any(name.lower().startswith(x) for x in PROXY):
        key = len(proxies)
        proxies.append([])
        for occ in kids or []:
            pass
        collect(pdid, m, proxies[key])
        return
    if kids:
        for occ in kids:
            child = nauo[occ][1]
            walk(child, mmul(m, occ_transform.get(occ, I4)), path, nauo[occ][2])
    if pdid in pd_rep:
        found = []
        rep_solids(pd_rep[pdid], m, found, set(own_reps - {pd_rep[pdid]}) if kids else set())
        for s, sm in found:
            instances.append((s, sm, path))


PROXY = [s.lower() for s in CFG.get('proxy', [])]
proxies = []
proxy_of = None


def collect(pdid, m, out):
    """Every solid under a product, placed, for drawing it as a simple stand-in."""
    for occ in children.get(pdid, []):
        collect(nauo[occ][1], mmul(m, occ_transform.get(occ, I4)), out)
    if pdid in pd_rep:
        found = []
        rep_solids(pd_rep[pdid], m, found, set(own_reps - {pd_rep[pdid]}) if children.get(pdid) else set())
        out.extend(found)


roots = [p for p in pd if p not in child_set and (children.get(p) or p in pd_rep)]
for r in roots:
    walk(r, I4, [])
print(f'{len(instances)} solid instances from {len(roots)} roots', flush=True)

# ---- Frame: CAD millimetres to robot metres ----
F = CFG['frame']            # rows: robot x, y, z as CAD axis combinations
O = [c / UNIT for c in CFG['origin']]  # CAD point, mm, that becomes the robot's origin (frame centre at the floor), in the file's units
K = UNIT / 1000
TO_ROBOT = [[F[0][0] * K, F[0][1] * K, F[0][2] * K, 0], [F[1][0] * K, F[1][1] * K, F[1][2] * K, 0],
            [F[2][0] * K, F[2][1] * K, F[2][2] * K, 0], [0, 0, 0, 1]]
TO_ROBOT = mmul(TO_ROBOT, [[1, 0, 0, -O[0]], [0, 1, 0, -O[1]], [0, 0, 1, -O[2]], [0, 0, 0, 1]])
ROT = [[F[i][j] for j in range(3)] + [0] for i in range(3)] + [[0, 0, 0, 1]]

group_names = ['body'] + [g for g in GROUPS if g != 'body'] + [g for g in REGIONS if g != 'body' and g not in GROUPS]
meshes = {g: {'pos': [], 'nrm': [], 'col': [], 'idx': []} for g in group_names}
solid_cache = {}
import collections
FACE_STATS = collections.Counter()
skipped_small = 0
stats = {}
stats2 = {}
t1 = time.time()
for n_done, (sid, m, path) in enumerate(instances):
    if sid not in solid_cache:
        cache.clear()
        edge_samples.clear()
        curve_samples.clear()
        if solid_bbox_diag(sid) < MIN_SOLID:
            solid_cache[sid] = None
        else:
            base = item_colour.get(sid)
            faces = []
            for f in solid_faces(sid):
                try:
                    res = tess_face(f)
                    FACE_STATS['ok' if res else 'none'] += 1
                except Exception as e:  # A face that cannot be read is left out.
                    res = None
                    FACE_STATS['error'] += 1
                    FACE_STATS['err:' + type(e).__name__ + ':' + str(e)[:60]] += 1
                if res:
                    faces.append((res, item_colour.get(int(f), base)))
            solid_cache[sid] = faces
    faces = solid_cache[sid]
    if faces is None:
        skipped_small += 1
        continue
    # A group's names match any part or assembly on the instance's path by how its name starts, or,
    # given with slashes such as 'top/part', the path from the top down by how it starts. A name
    # ending in '$' matches exactly: 'top/assembly$' takes the assembly's own solids but none of
    # the parts inside it. Instance numbers such as ' <2>' are left out of the names.
    plain = [re.sub(r' <\d+>$', '', n) for n in path]
    joined = '/'.join(plain)

    def matches(x):
        if x.endswith('$'):
            return joined == x[:-1]
        return joined.startswith(x) if '/' in x else any(n.startswith(x) for n in plain)

    group = next((g for g, names in GROUPS.items() if any(matches(x) for x in names)), 'body')
    full = mmul(TO_ROBOT, m)
    if REGIONS and faces:
        placed = [apply(full, p) for (pts, _n, _t), _c in faces for p in pts]
        middle = [(min(p[i] for p in placed) + max(p[i] for p in placed)) / 2 for i in range(3)]
        for region, rule in REGIONS.items():
            lo, hi = rule['box']
            if group in rule.get('from', ['body']) and all(lo[i] <= middle[i] <= hi[i] for i in range(3)):
                group = region
                break
    target = meshes[group]
    rot = mmul(ROT, m)
    leaf = path[-1]
    fallback = next((c for prefix, c in RECOLOR if any(n.startswith(prefix) for n in path)), DEFAULT_COLOR)
    paint = next((c for prefix, c in PAINT if any(n.startswith(prefix) for n in path)), None)
    ntri = 0
    for (pts, nrms, tris), colour in faces:
        colour = paint or (colour if OWN_COLORS else None) or fallback
        base = len(target['pos']) // 3
        for p in pts:
            target['pos'].extend(apply(full, p))
        for nv in nrms:
            target['nrm'].extend(applyn(rot, nv))
        rgb = (int(colour[0] * 255), int(colour[1] * 255), int(colour[2] * 255))
        target['col'].extend(rgb * len(pts))
        for t_ in tris:
            target['idx'].extend((t_[0] + base, t_[1] + base, t_[2] + base))
        ntri += len(tris)
    stats[leaf] = stats.get(leaf, 0) + ntri
    top = ' / '.join(path[1:3])
    stats2[top] = stats2.get(top, 0) + ntri
    if n_done % 200 == 0:
        print(f'  {n_done}/{len(instances)} instances, {time.time() - t1:.0f}s', flush=True)

# ---- Stand-ins: wheels drawn as plain tyres with a hub ----
def solid_points(sid):
    pts = []
    for f in solid_faces(sid):
        t, a = get(f)
        for b in a[1]:
            _, ba = get(b)
            lt, la = get(ba[1])
            if lt == 'EDGE_LOOP':
                for oe in la[1]:
                    _, oa = get(oe)
                    _, ea = get(oa[3])
                    pts.append(vertex_point(ea[1]))
    return pts


TYRE = CFG.get('tyreColor', [0.1, 0.1, 0.11])
HUB = CFG.get('hubColor', [0.55, 0.57, 0.6])
for solids in proxies:
    cache.clear()
    pts = []
    for sid, m in solids:
        full = mmul(TO_ROBOT, m)
        pts.extend(apply(full, p) for p in solid_points(sid))
    if not pts:
        continue
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    cx, cy, cz = [(lo[i] + hi[i]) / 2 for i in range(3)]
    r = max(hi[0] - lo[0], hi[1] - lo[1]) / 2
    w = hi[2] - lo[2]
    target = meshes['body']
    N = 20

    def ring(radius, z, colour, normal_out):
        base = len(target['pos']) // 3
        for k in range(N):
            th = TAU * k / N
            target['pos'].extend((cx + radius * math.cos(th), cy + radius * math.sin(th), z))
            target['nrm'].extend((math.cos(th), math.sin(th), 0.0) if normal_out else (0.0, 0.0, 1.0 if z > cz else -1.0))
            target['col'].extend(int(c * 255) for c in colour)
        return base
    # Tread.
    a0 = ring(r, cz - w / 2, TYRE, True)
    a1 = ring(r, cz + w / 2, TYRE, True)
    for k in range(N):
        k1 = (k + 1) % N
        target['idx'].extend((a0 + k, a0 + k1, a1 + k1, a0 + k, a1 + k1, a1 + k))
    # Side walls, with a lighter hub in the middle.
    for z in (cz - w / 2, cz + w / 2):
        outer = ring(r, z, TYRE, False)
        inner = ring(r * 0.55, z, HUB, False)
        hub = ring(r * 0.55, z, HUB, False)
        centre = len(target['pos']) // 3
        target['pos'].extend((cx, cy, z))
        target['nrm'].extend((0.0, 0.0, 1.0 if z > cz else -1.0))
        target['col'].extend(int(c * 255) for c in HUB)
        for k in range(N):
            k1 = (k + 1) % N
            if z > cz:
                target['idx'].extend((outer + k, outer + k1, inner + k1, outer + k, inner + k1, inner + k, hub + k, hub + k1, centre))
            else:
                target['idx'].extend((outer + k1, outer + k, inner + k, outer + k1, inner + k, inner + k1, hub + k1, hub + k, centre))
print(f'{len(proxies)} wheels drawn as stand-ins')

# ---- Write ----
SCALE = 1 / 2000  # metres per unit: half a millimetre
header = {'scale': SCALE, 'groups': []}
blobs = []
for g in group_names:
    mesh = meshes[g]
    nv = len(mesh['pos']) // 3
    nt = len(mesh['idx']) // 3
    if nv == 0:
        continue
    pos = array('h', (max(-32767, min(32767, int(round(v / SCALE)))) for v in mesh['pos']))
    nrm = array('b', (max(-127, min(127, int(round(v * 127)))) for v in mesh['nrm']))
    col = array('B', mesh['col'])
    idx = array('I', mesh['idx'])
    xs, ys, zs = mesh['pos'][0::3], mesh['pos'][1::3], mesh['pos'][2::3]
    header['groups'].append({'name': g, 'vertices': nv, 'triangles': nt,
                             'min': [min(xs), min(ys), min(zs)], 'max': [max(xs), max(ys), max(zs)]})
    for blob in (pos, nrm, col, idx):
        b = blob.tobytes()
        b += b'\0' * ((-len(b)) % 4)
        blobs.append(b)
hb = json.dumps(header).encode()
hb += b' ' * ((-len(hb)) % 4)
with open(out_path, 'wb') as f:
    f.write(b'DSM1')
    f.write(struct.pack('<I', len(hb)))
    f.write(hb)
    for b in blobs:
        f.write(b)
print(json.dumps(header['groups']))
print(dict(FACE_STATS.most_common(12)), NONE_WHY)
print(f'skipped {skipped_small} small solid instances; {time.time() - t0:.0f}s total')
for name, n in sorted(stats.items(), key=lambda kv: -kv[1])[:30]:
    print(f'{n:8d} {name}')
print('--- by assembly')
for name, n in sorted(stats2.items(), key=lambda kv: -kv[1])[:30]:
    print(f'{n:8d} {name}')
