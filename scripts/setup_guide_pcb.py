"""PCB material-state illustrations; never native stock simulation or CAM geometry."""
import copy
import hashlib
import math
import re
import xml.etree.ElementTree as ET

SVG_NS = 'http://www.w3.org/2000/svg'
ET.register_namespace('', SVG_NS)
CUTS = {'register', 'isolate', 'open_mask', 'drill', 'profile'}


def prepare_pcb(plan, base, check_rigid):
    spec = copy.deepcopy(plan['pcb_stock'])
    dims = [positive(spec['stock_mm'][k]) for k in ('length', 'width', 'height')]
    offset = point(spec.get('artwork_offset_mm', [0, 0]))
    assets = {}
    outline = read_outline(spec, base, assets)
    if any(abs(p[0]) >= dims[0]/2 or abs(p[1]) >= dims[1]/2 for p in outline):
        raise ValueError('PCB outline must fit strictly inside the centered stock')
    faces = read_faces(spec['faces'], base, assets, dims, offset)
    holes = validate_holes(spec.get('holes', []), dims)
    registration = validate_holes(spec.get('registration_holes', []), dims)
    validate_hole_placement(holes, registration, outline)
    profile = prepare_profile(spec.get('profile'), outline, dims)
    states = build_states(plan, dims, faces, holes, registration, profile, check_rigid)
    return {'units': 'mm', 'representation': 'pcb_material_states', 'states': states,
        'pcb': {'size_mm': dims, 'faces': faces, 'outline': outline, 'holes': holes,
                'registration_holes': registration, 'profile': profile,
                'isolation_width_mm': positive(spec.get('isolation_width_mm', .2)),
                'source_sha256': assets, 'scope': 'Illustration from declared artwork/actions, not native simulation.'}}


def read_faces(sources, base, assets, dims, offset):
    faces = {}
    for side, source in sources.items():
        if side not in ('top', 'bottom'):
            raise ValueError('PCB faces use top/bottom')
        copper = read_asset(base, source['copper_svg_file'], assets)
        faces[side] = {'copper_svg': copper_svg(copper, source['copper_color'], dims, offset)}
        if source.get('mask_gerber_file'):
            mask = read_asset(base, source['mask_gerber_file'], assets)
            faces[side].update(read_mask(mask, dims, offset))
        add_mask_openings(faces[side], source.get('additional_mask_openings', []), dims)
    if 'top' not in faces:
        raise ValueError('PCB needs at least top copper artwork')
    return faces


def add_mask_openings(face, openings, dims):
    """Explicit extra exposure circles in centered stock XY, independent of artwork offset."""
    if not openings:
        return
    if 'mask_svg' not in face:
        raise ValueError('Additional openings require original mask artwork')
    root, ids = ET.fromstring(face['mask_svg']), set()
    for opening in openings:
        center, diameter = point(opening['center_mm']), positive(opening['diameter_mm'])
        name, reason = opening.get('id'), opening.get('reason')
        if not isinstance(name, str) or not name or name in ids or not isinstance(reason, str) or not reason.strip():
            raise ValueError('Additional mask openings need unique IDs and an explicit reason')
        if any(abs(v)+diameter/2 >= bound/2 for v, bound in zip(center, dims)):
            raise ValueError('Additional mask openings must fit inside the stock')
        ids.add(name)
        ET.SubElement(root, '{'+SVG_NS+'}circle', {
            'cx': str(center[0]), 'cy': str(-center[1]), 'r': str(diameter/2),
            'fill': 'white', 'data-opening-id': name})
    face['mask_svg'] = ET.tostring(root, encoding='unicode')
    face['mask_opening_count'] += len(openings)
    face['additional_mask_openings'] = copy.deepcopy(openings)


def validate_hole_placement(holes, registration, outline):
    for h in registration:
        if inside(h['center_mm'], outline) or min(segment_distance(h['center_mm'], a, b) for a, b in zip(outline, outline[1:]+outline[:1])) <= h['diameter_mm']/2:
            raise ValueError('Registration bores must be entirely in off-board waste')
    for h in holes:
        if not inside(h['center_mm'], outline) or min(segment_distance(h['center_mm'], a, b) for a, b in zip(outline, outline[1:]+outline[:1])) <= h['diameter_mm']/2:
            raise ValueError('Board holes must fit entirely inside the outline')
    for i, h in enumerate(holes+registration):
        if any(math.dist(h['center_mm'], other['center_mm']) <= (h['diameter_mm']+other['diameter_mm'])/2 for other in (holes+registration)[:i]):
            raise ValueError('PCB illustration does not support overlapping holes')


def build_states(plan, dims, faces, holes, registration, profile, check_rigid):
    state = {'faces': {s: 'raw' for s in faces}, 'drilled_groups': [], 'registered': False,
             'profiled': False, 'released': False}
    states, current_side, previous = {}, 'top', None
    all_groups = {h['group'] for h in holes}
    for step in plan['steps']:
        action = step['pcb_action']
        kind, side = action['kind'], action.get('side', current_side)
        action['side'] = side
        check_rigid(step.get('part_to_cam_column_major'))
        check_rigid(step.get('part_to_fixture_column_major'))
        if side not in faces or any(abs(step[k][10] - (1 if side == 'top' else -1)) > 1e-7 for k in ('part_to_cam_column_major','part_to_fixture_column_major')):
            raise ValueError('PCB side must match the explicit rigid source-to-CAM pose; flip artwork once')
        if side != current_side and kind != 'flip':
            raise ValueError('A physical side change requires an explicit manual flip stage')
        apply_action(state, action, faces, all_groups, profile, registration)
        current_side = side
        if kind in CUTS and not step.get('tool'):
            raise ValueError('PCB cutting stages must name the actual operation/tool')
        step['step_kind'] = 'result' if kind in CUTS else 'manual'
        step['show_evidence'] = kind in CUTS
        step['stock'] = step['id']
        step['expected_scope'] = 'Illustrated PCB material state; not native simulation or a cutter-swept stock proof.'
        if kind in CUTS:
            step.setdefault('simulation_missing_reason', 'Native capture unavailable for this operation.')
        else:
            step['simulation_missing_reason'] = 'Manual coating, curing or handling stage; Makera does not simulate applying solder mask.'
        # A caller-supplied boolean cannot certify a native capture.
        step.pop('simulation', None)
        corners = [[x*dims[0]/2, y*dims[1]/2, z*dims[2]/2] for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
        states[step['id']] = {'positions': corners, 'triangles': [],
            'classification': 'illustrated_pcb_not_simulated', 'pcb': copy.deepcopy(state),
            **({'previous_state': previous} if previous else {})}
        previous = step['id']
    return states


def apply_action(state, action, faces, groups, profile, registration):
    kind, side = action['kind'], action.get('side', 'top')
    if state['released']:
        raise ValueError('No machining or coating after manual release')
    if kind == 'seat':
        return
    if kind == 'register':
        if not registration or state['registered'] or any(v != 'raw' for v in state['faces'].values()):
            raise ValueError('Make declared waste registration once, before coating/isolation')
        state['registered'] = True
    elif kind in ('isolate', 'coat_cure', 'open_mask'):
        expected, result = {'isolate': ('raw', 'isolated'), 'coat_cure': ('isolated', 'coated'), 'open_mask': ('coated', 'open')}[kind]
        if state['faces'][side] != expected or state['drilled_groups'] or state['profiled']:
            raise ValueError('PCB requires isolation, coating/cure, then mask removal, before board drilling/profile')
        if kind != 'isolate' and 'mask_svg' not in faces[side]:
            raise ValueError('Mask stages require supplied mask openings')
        state['faces'][side] = result
    elif kind == 'flip':
        if registration and not state['registered']:
            raise ValueError('Establish waste registration before relying on it for a flip')
    elif kind == 'drill':
        if any(state['faces'][s] != ('open' if 'mask_svg' in f else 'isolated') for s, f in faces.items()):
            raise ValueError('Board drilling must follow BOTH faces: copper, coating/cure and mask removal')
        selected = action.get('groups', [])
        if not selected or len(selected) != len(set(selected)) or not set(selected) <= groups or set(selected) & set(state['drilled_groups']) or state['profiled']:
            raise ValueError('Drilling needs new declared hole groups, before profiling')
        state['drilled_groups'].extend(selected)
    elif kind == 'profile':
        if not profile or set(state['drilled_groups']) != groups or state['profiled'] or any(state['faces'][s] != ('open' if 'mask_svg' in f else 'isolated') for s, f in faces.items()):
            raise ValueError('Outline follows all face work and board holes, with declared retention')
        if side != profile['side']:
            raise ValueError('Profile side differs from its declared tab frame')
        state['profiled'] = True
    elif kind == 'release':
        if not state['profiled']:
            raise ValueError('Manual tab cutting/dressing and release follows the retained outline')
        state['released'] = True
    else:
        raise ValueError('Unsupported PCB action: '+str(kind))


def read_asset(base, name, assets):
    path = (base/name).resolve()
    raw = path.read_bytes()
    assets[name] = hashlib.sha256(raw).hexdigest()
    return raw.decode('utf-8-sig')


def read_outline(spec, base, assets):
    if 'outline_points_mm' in spec:
        points = [point(p) for p in spec['outline_points_mm']]
    else:
        from build123d import Wire, import_dxf
        name = spec['outline_dxf_file']
        read_asset(base, name, assets)
        wires = Wire.combine(import_dxf(base/name).edges())
        if len(wires) != 1 or not wires[0].is_closed:
            raise ValueError('PCB outline DXF must have one closed centerline wire in centered source coordinates')
        wire = wires[0]
        n = max(32, math.ceil(wire.length/positive(spec.get('outline_sample_pitch_mm', .15))))
        points = [[wire.position_at(i/n).X, wire.position_at(i/n).Y] for i in range(n)]
    if len(points) > 2 and points[0] == points[-1]:
        points.pop()
    if len(points) < 3 or len(points) > 20000 or abs(sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(points, points[1:]+points[:1]))) < 1e-6:
        raise ValueError('PCB needs a nondegenerate closed outline (3..20000 points)')
    return points


def copper_svg(text, color, dims, offset):
    if not re.fullmatch(r'#[0-9a-fA-F]{6}', color):
        raise ValueError('Copper selection needs its explicit #RRGGBB preview color')
    # KiCad previews can include white/black drill marks. Only copper-colored
    # primitives survive. Never treat a complete preview as a pre-drilled face.
    root = ET.fromstring(text)
    allowed = {'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'title', 'desc'}
    def select(node, inherited):
        tag = node.tag.split('}')[-1]
        if tag not in allowed or any(k.lower().startswith('on') or k.split('}')[-1] in ('href', 'src') or 'url(' in v.lower() for k, v in node.attrib.items()):
            raise ValueError('Unsupported or externally linked copper SVG content: '+tag)
        style = dict(re.findall(r'([\w-]+)\s*:\s*([^;]+)', node.get('style', '')))
        paint = {**inherited, **style, **{k: v for k, v in node.attrib.items() if k in ('fill', 'stroke')}}
        attrs = {k: v for k, v in node.attrib.items() if k not in ('style', 'fill', 'stroke')}
        if tag == 'svg':
            for key in ('width', 'height', 'viewBox'):
                attrs.pop(key, None)
        clone = ET.Element(node.tag, attrs)
        for key, value in paint.items():
            if key in ('fill', 'stroke'):
                clone.set(key, 'white' if value.lower() == color.lower() else 'none')
            else:
                clone.set(key, value)
        children = [select(child, paint) for child in node]
        clone.extend(c for c in children if c is not None)
        if tag in ('svg', 'g'):
            return clone if len(clone) else None
        return clone if tag not in ('title', 'desc') and color.lower() in (paint.get('fill', '').lower(), paint.get('stroke', '').lower()) else None
    result = select(root, {})
    if result is None:
        raise ValueError('No primitives matched the copper color')
    # Root viewport is replaced by stock bounds; geometry retains all transforms.
    result.tag = '{'+SVG_NS+'}g'
    return wrap_svg(ET.tostring(result, encoding='unicode'), dims, offset)


def read_mask(text, dims, offset):
    """Strict exercised Gerber subset: absolute mm, circular flashes/closed regions."""
    fmt = re.search(r'%FSLAX(\d)(\d)Y\1\2\*%', text)
    if not fmt or '%MOMM*%' not in text or '%TF.FileFunction,Soldermask,' not in text or '%TF.FilePolarity,Negative*%' not in text:
        raise ValueError('Mask requires declared absolute-mm soldermask openings with Negative file polarity')
    factor = 10**int(fmt[2])
    apertures = {int(i): positive(d) for i, d in re.findall(r'%ADD(\d+)C,([\d.]+)\*%', text)}
    current, region, last, mode, openings = None, None, None, 'G01', []
    coord = re.compile(r'X(-?\d+)Y(-?\d+)(?:I(-?\d+)J(-?\d+))?D0([123])\*')
    for line in (s.strip() for s in text.splitlines() if s.strip()):
        if line.startswith(('G04', '%TF.', '%TO.', '%TD')) or line in ('%MOMM*%', '%LPD*%', 'G75*', 'M02*') or fmt[0] == line:
            continue
        if re.fullmatch(r'%ADD\d+C,[\d.]+\*%', line):
            continue
        if line in ('G01*', 'G02*', 'G03*'):
            mode = line[:3]
            continue
        if re.fullmatch(r'D\d+\*', line):
            current = int(line[1:-1])
            continue
        if line == 'G36*' and region is None:
            region = []
            continue
        if line == 'G37*' and region and last == first:
            openings.append('<path d="'+' '.join(region)+' Z" fill="white"/>')
            region = None
            continue
        match = coord.fullmatch(line)
        if not match:
            raise ValueError('Unsupported mask Gerber construct: '+line[:100])
        x, y, op = int(match[1])/factor, -int(match[2])/factor, int(match[5])
        if op == 3 and region is None and current in apertures:
            openings.append(f'<circle cx="{x}" cy="{y}" r="{apertures[current]/2}" fill="white"/>')
        elif op == 2 and region == []:
            region.append(f'M{x} {y}')
            first = (x, y)
        elif op == 1 and region:
            if mode == 'G01':
                region.append(f'L{x} {y}')
            elif match[3] is not None and last:
                i, j = int(match[3])/factor, -int(match[4])/factor
                radius = math.hypot(i, j)
                if radius <= 0 or abs(math.hypot(x-last[0]-i, y-last[1]-j)-radius) > 1e-5:
                    raise ValueError('Invalid circular mask arc')
                start = math.atan2(-j, -i)
                end = math.atan2(y-last[1]-j, x-last[0]-i)
                sweep = ((end-start) if mode == 'G02' else (start-end)) % (2*math.pi)
                region.append(f'A{radius} {radius} 0 {int(sweep > math.pi)} {int(mode == "G02")} {x} {y}')
            else:
                raise ValueError('Mask arcs need explicit center offsets')
        else:
            raise ValueError('Unsupported mask stroke, flash or region')
        last = (x, y)
    if region is not None or not openings:
        raise ValueError('Mask needs complete closed openings')
    return {'mask_svg': wrap_svg(''.join(openings), dims, offset), 'mask_opening_count': len(openings)}


def wrap_svg(content, dims, offset):
    w, h = dims[:2]
    return f'<svg xmlns="{SVG_NS}" width="2048" height="{round(2048*h/w)}" viewBox="{-w/2} {-h/2} {w} {h}"><g transform="translate({offset[0]} {-offset[1]})">{content}</g></svg>'


def validate_holes(holes, dims):
    result, ids = [], set()
    for h in holes:
        center, diameter = point(h['center_mm']), positive(h['diameter_mm'])
        if not h.get('id') or h['id'] in ids or not isinstance(h.get('group'), str) or not h['group'] or any(abs(v)+diameter/2 >= bound/2 for v, bound in zip(center, dims)):
            raise ValueError('Holes need unique IDs, role groups and full containment in stock')
        ids.add(h['id'])
        result.append({**h, 'center_mm': center, 'diameter_mm': diameter})
    return result


def prepare_profile(profile, outline, dims):
    if not profile:
        return None
    from build123d import Face, Wire, offset
    diameter = positive(profile['cutter_diameter_mm'])
    depth = positive(profile['end_depth_mm'])
    if depth < dims[2] or profile.get('side') not in ('top', 'bottom'):
        raise ValueError('Profile must declare a through-stock depth and side')
    wire = Wire.make_polygon([(*p, 0) for p in outline], close=True)
    outer = offset(Face(wire), amount=diameter).faces()[0].outer_wire()
    count = max(32, math.ceil(outer.length/.15))
    profile = {**profile, 'outer': [[outer.position_at(i/count).X, outer.position_at(i/count).Y] for i in range(count)]}
    tabs = []
    for tab in profile.get('tabs', []):
        center = point(tab['center_mm'])
        a, c = min(zip(outline, outline[1:]+outline[:1]), key=lambda edge: segment_distance(center, *edge))
        if segment_distance(center, a, c) > .3:
            raise ValueError('Tab center must lie on the source-frame outline; transform native setup XY once')
        length = math.dist(a, c)
        tangent = [(c[k]-a[k])/length for k in (0, 1)]
        t = sum((center[k]-a[k])*tangent[k] for k in (0, 1))
        center = [a[k]+max(0,min(length,t))*tangent[k] for k in (0, 1)]
        normal = [tangent[1], -tangent[0]]
        if inside([center[k]+normal[k]*.01 for k in (0, 1)], outline):
            normal = [-v for v in normal]
        width, height = positive(tab['width_mm']), positive(tab['native_height_mm'])
        peak = height-(depth-dims[2])
        # Conservative triangular-ramp core at the worst radial cutter section.
        core_peak = peak-height*diameter/width
        if core_peak <= 0 or peak > dims[2]:
            raise ValueError('Tab has no conservative retained core, or extends above stock')
        tabs.append({**tab, 'center_mm': center, 'tangent': tangent, 'normal': normal,
                     'peak_mm': core_peak, 'connected_width_mm': width*core_peak/height})
    if not tabs and not profile.get('retention_reason'):
        raise ValueError('Profile needs actual read-back tabs or an explicit alternate retention/release reason')
    profile['tabs'] = tabs
    return profile


def positive(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError('Expected a positive finite dimension')
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError('Expected a positive finite dimension')
    return result


def point(value):
    if not isinstance(value, list) or len(value) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) for v in value):
        raise ValueError('PCB XY coordinates need two finite mm values')
    return value


def inside(p, polygon):
    x, y = p
    result = False
    for a, b in zip(polygon, polygon[1:]+polygon[:1]):
        if (a[1] > y) != (b[1] > y) and x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]:
            result = not result
    return result


def segment_distance(p, a, b):
    length2 = sum((b[i]-a[i])**2 for i in (0, 1))
    t = max(0, min(1, sum((p[i]-a[i])*(b[i]-a[i]) for i in (0, 1))/length2)) if length2 else 0
    return math.dist(p, [a[i]+t*(b[i]-a[i]) for i in (0, 1)])
