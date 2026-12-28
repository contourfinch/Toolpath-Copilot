"""Build a standalone interactive 3D setup guide, with no machine connection."""
import argparse
import base64
import copy
import html
import hashlib
import json
import math
import os
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sequence", type=Path)
    parser.add_argument("--exclusive", action="store_true", help="Refuse to replace an existing guide")
    args = parser.parse_args()
    build(args.plan.resolve(), args.output.resolve(), args.sequence.resolve() if args.sequence else None, args.exclusive)


def build(plan_path, output, sequence_path=None, exclusive=False):
    if exclusive and output.exists():
        raise FileExistsError('Refusing to overwrite an existing guide')
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    if "stock_accuracy" in plan and not all(plan.get(k) for k in ("native_stock", "placement_model_file", "fixture_mesh_file")):
        raise ValueError("stock_accuracy requires a completed native_stock setup chain, placement STEP and fixture")
    if sum(bool(plan.get(k)) for k in ('expected_stock','access_stock','native_stock'))>1:
        raise ValueError('Choose one stock source: STEP snapshots, directional access or native simulation')
    if 'access_stock' in plan:
        from setup_guide_access import validate_access_stock
        validate_access_stock(plan)
    # Catch malformed evidence before tessellation and cumulative stock verification.
    for step in plan.get('steps', []):
        if isinstance(step, dict) and step.get('show_evidence', True) and step.get('native_evidence') is not None:
            validate_native_binding(step, step['native_evidence'])
    base = plan_path.parent
    if plan.get('pcb_stock'):
        if any(plan.get(k) for k in ('placement_model_file', 'stock_mesh_file', 'expected_stock', 'access_stock', 'native_stock')) or sequence_path:
            raise ValueError('PCB material stages use their own artwork/actions and explicit poses, not another stock contract')
        from setup_guide_pcb import prepare_pcb
        validate_steps(plan)
        stages = prepare_pcb(plan, base, check_rigid)
        fixture = json.loads((base / plan['fixture_mesh_file']).read_text(encoding='utf-8'))
    elif plan.get("placement_model_file"):
        if sequence_path:
            raise ValueError("Orientation-only placement uses explicit per-step rigid poses, not sequence binding")
        stages = placement_geometry(plan, base)
        fixture = json.loads((base / plan["fixture_mesh_file"]).read_text(encoding="utf-8"))
    if "stock_mesh_file" not in plan and "fixture_mesh_file" not in plan:
        if len(plan.get("steps", [])) > 1:
            raise ValueError("Multi-setup guides require bed/workholding placement: supply placement_model_file and fixture_mesh_file, or 3D stock/fixture assets")
        if sequence_path:
            raise ValueError("Sequence binding requires the 3D guide contract; image steps must identify their own setups")
        page = build_image_guide(plan, plan_path.parent)
        write_guide(output, page, exclusive)
        return
    if not plan.get("placement_model_file") and not plan.get('pcb_stock'):
        stages = json.loads((base / plan["stock_mesh_file"]).read_text(encoding="utf-8"))
        fixture = json.loads((base / plan["fixture_mesh_file"]).read_text(encoding="utf-8"))
    verified_stock={}
    accuracy=None
    if plan.get('native_stock'):
        if not plan.get('placement_model_file'):
            raise ValueError('Native stock requires a hashed placement STEP and explicit physical poses')
        from setup_guide_native import attach_native_stock
        verified_stock=attach_native_stock(plan,stages,base,check_rigid)
        if "stock_accuracy" in plan:
            from setup_guide_accuracy import bind_stock_accuracy
            accuracy=bind_stock_accuracy(plan,stages,base)
            del plan["stock_accuracy"]  # Keep host attachment paths out of the portable guide.
        expand_stock_sequence(plan,stages)
    elif plan.get("expected_stock"):
        if not plan.get("placement_model_file"):
            raise ValueError("expected_stock requires the hashed placement STEP and explicit physical poses")
        from setup_guide_stock import attach_expected_stock
        attach_expected_stock(plan, stages, base, output.parent/(output.stem+"-cad"))
        expand_stock_sequence(plan, stages)
    elif plan.get("access_stock"):
        if not plan.get("placement_model_file"):
            raise ValueError("Directional stock requires the hashed placement STEP and setup poses")
        from setup_guide_access import attach_access_stock
        attach_access_stock(plan,stages,base,output.parent/(output.stem+"-stock"))
        expand_stock_sequence(plan,stages)
    if sequence_path:
        attach_sequence(plan,sequence_path,output.parent,fixture)
    attach_stock_envelopes(plan, stages)
    attach_cad_links(plan,stages,(base/plan["stock_mesh_file"]).parent if plan.get("stock_mesh_file") else base,output.parent)
    attach_step_native_evidence(plan,base,verified_stock)
    embed_capture_images(plan,base)
    data = {"plan": plan, "stock": stages, "fixture": fixture}
    if accuracy:
        data["stock_accuracy"]=accuracy
    render_guide(data,output,exclusive)


def render_guide(data, output, exclusive=False):
    """Render prepared geometry/evidence using only the shared template."""
    validate(data["plan"],data["stock"],data["fixture"])
    payload = json.dumps(data, separators=(",", ":")).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    template = (ROOT / "setup-guide/template.html").read_text(encoding="utf-8")
    if data.get("stock_accuracy"):
        template = template.replace("<!-- STOCK_ACCURACY_TAB -->", (ROOT / "setup-guide/accuracy-panel.html").read_text(encoding="utf-8"))
        template = template.replace("/* STOCK_ACCURACY_CONTROLS */", (ROOT / "setup-guide/accuracy-panel.js").read_text(encoding="utf-8"))
    else:
        template = template.replace("<!-- STOCK_ACCURACY_TAB -->", "").replace("/* STOCK_ACCURACY_CONTROLS */", "")
    runtime = (ROOT / "setup-guide/vendor/three.min.js").read_text(encoding="utf-8")
    license_text = (ROOT / "setup-guide/vendor/three.LICENSE").read_text(encoding="utf-8")
    pcb_runtime = (ROOT / 'setup-guide/pcb.js').read_text(encoding='utf-8') if data['stock'].get('pcb') else ''
    page = template.replace("/* THREE_RUNTIME */", runtime).replace('/* PCB_RUNTIME */', pcb_runtime).replace("/* GUIDE_DATA */", payload).replace("<!-- THREE_LICENSE -->",html.escape(license_text))
    write_guide(output, page, exclusive)
    stock_label='exported native stock' if data['stock'].get('representation')=='native_simulation_stock' else 'nominal stock'
    print(f"Guide: {output} ({len(page):,} characters); {stock_label} and illustrative fixture labeled")


def placement_geometry(plan, base):
    """Show the actual target pose without fabricating a partially cut stock state."""
    validate_steps(plan)
    scale = plan.get("placement_model_scale", 1)
    if type(scale) not in (int,float) or not math.isfinite(scale) or scale <= 0:
        raise ValueError("placement_model_scale must be finite and positive")
    path = (base / plan["placement_model_file"]).resolve()
    if path.suffix.lower() not in (".step", ".stp"):
        raise ValueError("Placement model must be a STEP file")
    if hashlib.sha256(path.read_bytes()).hexdigest() != plan.get("source_sha256"):
        raise ValueError("Placement source SHA256 does not match the plan")
    from build123d import import_step
    shape = import_step(path)
    vertices, triangles = shape.tessellate(.1 / scale)
    target = {"positions":[[float(x)*scale for x in v] for v in vertices],
              "triangles":triangles, "classification":"nominal_cad_not_simulated"}
    plan["target_state"] = "orientation-reference"
    for step in plan["steps"]:
        if step.get("stock_shape", "rectangular") != "rectangular":
            raise ValueError("Orientation-only placement currently supports rectangular stock envelopes")
        if not isinstance(step.get("contact_description"),str) or not step["contact_description"].strip():
            raise ValueError("Placement steps require contact_description naming support and gripping lands")
        check_rigid(step.get("part_to_cam_column_major"))
        check_rigid(step.get("part_to_fixture_column_major"))
        size = step.get("stock_mm", {})
        dims = [size.get(k) for k in ("length","width","height")]
        if any(type(x) not in (int,float) or not math.isfinite(x) or x <= 0 for x in dims):
            raise ValueError("Placement steps require positive stock_mm length/width/height")
        step["stock"] = "orientation-reference"
        step["placement_only"] = True
        step["stock_envelope"] = {"size_mm":dims, "cam_to_fixture_column_major":
            compose_rigid(step["part_to_fixture_column_major"], inverse_rigid(step["part_to_cam_column_major"]))}
    return {"units":"mm", "states":{"orientation-reference":target}}


def compose_rigid(a, b):
    return [sum(a[k*4+r]*b[c*4+k] for k in range(4)) for c in range(4) for r in range(4)]


def expand_stock_sequence(plan, stages):
    """Show incoming stock, machining result and transfer as distinct guide steps."""
    spec=next(plan[k] for k in ('native_stock','access_stock','expected_stock') if plan.get(k))
    results = {r["after_step"] for r in spec["results"]}
    expanded, previous = [], None
    for step in plan["steps"]:
        if step["id"] not in results:
            expanded.append(step)
            continue
        if previous is not None:
            lift = handling_step(previous, previous["id"]+"--lift", "Lift clear before changing pose", "lift")
            lift["lifted"] = True
            lift["part_to_fixture_column_major"][14] += 55
            if lift.get("stock_envelope"):
                lift["stock_envelope"]["cam_to_fixture_column_major"][14] += 55
            for key in ("top_z_mm","origin_z_mm","camera_focus_z_mm"):
                if key in lift:
                    lift[key] += 55
            lift.pop("probe_point_mm",None)
            lift["instructions"] = ["After machining is stopped, release/reposition the recorded workholding or part/fixture assembly for the next setup.",
                "The displayed lift is an orientation illustration, not a checked motion trajectory or an instruction to break a bonded fixture."]
            expanded.append(lift)
        incoming = stages["states"][step["stock"]]["previous_state"]
        seat = handling_step(step, step["id"]+"--seat", ("Seat raw stock" if previous is None else "Re-seat the previous result")+" — "+step["title"], "seat")
        seat["stock"] = incoming
        seat["phase"] = "Setup "+step["id"]+" · incoming stock"
        seat["expected_scope"] = "Incoming stock before this setup; no new material removed"
        seat["instructions"] = ["Place the incoming stock in the displayed pose using the recorded supports and gripping lands.",
            step.get("contact_description", "Use the recorded workholding."), "Re-establish the datum before cutting: "+step["datum"]]
        seat["expected_limitations"] = stages["states"][incoming].get("limitations", [])
        expanded.append(seat)
        step["step_kind"] = "result"
        step["phase"] = "Setup "+step["id"]+" · machining result"
        step["incoming_stock"] = incoming
        step["title"] = "After machining — "+step["title"]
        expanded.append(step)
        previous = step
    plan["steps"] = expanded
    plan["stock_sequence_expanded"] = True


def handling_step(source, id, title, kind):
    step = copy.deepcopy(source)
    for key in ("operation_ids","project","simulation","evidence","incoming_stock"):
        step.pop(key,None)
    step.update(id=id, title=title, step_kind=kind, show_evidence=False)
    if kind == "lift":
        step["phase"] = "Manual re-fixturing"
        step["expected_scope"] = "Carry the previous result unchanged"
    return step


def attach_stock_envelopes(plan, stages):
    """Legacy mesh plans use the initial blank envelope in the same part frame."""
    positions = stages["states"][plan["steps"][0]["stock"]]["positions"]
    low = [min(v[i] for v in positions) for i in range(3)]
    high = [max(v[i] for v in positions) for i in range(3)]
    centre = [(a+b)/2 for a,b in zip(low,high)]
    translation = [1,0,0,0,0,1,0,0,0,0,1,0,*centre,1]
    for step in plan["steps"]:
        if "stock_envelope" not in step:
            step["stock_envelope"] = {"size_mm":[b-a for a,b in zip(low,high)],
                "cam_to_fixture_column_major":compose_rigid(step["part_to_fixture_column_major"], translation)}


def inverse_rigid(m):
    result = [m[r*4+c] if c < 3 and r < 3 else 0 for c in range(4) for r in range(4)]
    for r in range(3):
        result[12+r] = -sum(result[k*4+r]*m[12+k] for k in range(3))
    result[15] = 1
    return result


def embed_capture_images(plan, base):
    for step in plan["steps"]:
        for item in step.get("evidence", []):
            check_evidence_link(item)
            if item.get("role") not in ("cad_image", "stock_image", "paths_image"):
                continue
            data = (base/item["path"]).read_bytes()
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Guide capture evidence must be PNG")
            item["image_data_url"] = "data:image/png;base64," + base64.b64encode(data).decode("ascii")


def write_guide(output, page, exclusive):
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x" if exclusive else "w", encoding="utf-8") as handle:
        handle.write(page)


def build_image_guide(plan, base):
    """Use recorded views when no trustworthy intermediate stock mesh exists."""
    validate_steps(plan)
    cards = []
    images = 0
    for index, step in enumerate(plan["steps"]):
        evidence = {"cad_image":[],"stock_image":[]}
        for item in step.get("evidence", []):
            check_evidence_link(item)
            path = base / item["path"]
            if path.suffix.lower() != ".png":
                raise ValueError("Image-guide evidence must be a local PNG capture")
            content = path.read_bytes()
            if not content.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Evidence is not a PNG capture")
            encoded = base64.b64encode(content).decode("ascii")
            caption = html.escape(item.get("label", "Recorded view — see setup inspection for completion status"))
            role = "cad_image" if item.get("role") == "cad_image" else "stock_image"
            evidence[role].append(f'<figure><img alt="{caption}" src="data:image/png;base64,{encoded}"><figcaption>{caption}</figcaption></figure>')
            images += 1
        instructions = "".join(f"<li>{html.escape(line)}</li>" for line in step["instructions"])
        project = f'<p>Project: {html.escape(step["project"])}</p>' if step.get("project") else ""
        hidden = " hidden" if index else ""
        cad = "".join(evidence["cad_image"]) or "<p>No CAD capture supplied for this step.</p>"
        stock = "".join(evidence["stock_image"]) or "<p>No actual simulation capture supplied for this step.</p>"
        cards.append(f'<section{hidden}><h2>{index+1}. {html.escape(step["title"])}</h2><p>{html.escape(step["phase"])}</p><p>Datum: {html.escape(step["datum"])}</p>{project}<ol>{instructions}</ol><div class="comparison"><div><h3>CAD reference</h3>{cad}</div><div><h3>Actual simulation evidence</h3>{stock}</div></div></section>')
    if not images:
        raise ValueError("Image guide needs at least one recorded PNG view")
    title = html.escape(plan.get("title", "Multi-setup milling guide"))
    return f'''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><style>body{{font:17px system-ui;max-width:1500px;margin:2rem auto;padding:0 1rem;background:#f3f5f7;color:#162636}}section{{background:white;padding:1.5rem;border-radius:12px}}img{{max-width:100%;height:auto}}button{{padding:.7rem 1rem;margin:.5rem}}nav{{position:sticky;top:0;background:#f3f5f7;padding:.5rem}}li{{margin:.6rem 0}}figcaption{{font-size:.9rem}}.comparison{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}}figure{{margin:0 0 16px}}@media(max-width:850px){{.comparison{{grid-template-columns:1fr}}}}</style>
<h1>{title}</h1><p>Image-based setup guide: intermediate 3D stock is unavailable. Views describe their own setup, not cumulative stock carried between projects. Fixture fit and physical registration require verification; no machine or probe actions are executed.</p>
<nav><button id="previous">Previous</button><span id="status" aria-live="polite"></span><button id="next">Next</button></nav>{"".join(cards)}
<script>const cards=[...document.querySelectorAll('section')];let current=0;function show(index){{current=index;cards.forEach((card,i)=>card.hidden=i!==index);document.getElementById('status').textContent=`Step ${{index+1}} / ${{cards.length}}`;document.getElementById('previous').disabled=index===0;document.getElementById('next').disabled=index===cards.length-1;}}document.getElementById('previous').onclick=()=>show(current-1);document.getElementById('next').onclick=()=>show(current+1);show(0);</script></html>'''


def attach_sequence(plan, path, output_dir, fixture):
    sequence = json.loads(path.read_text(encoding="utf-8"))
    if sequence.get("source_sha256") != plan.get("source_sha256"):
        raise ValueError("CAM sequence belongs to another source part")
    # Physical setup IDs link the guide to actual saved native poses.
    for step in plan["steps"]:
        setup_id = step.get("setup_id")
        if setup_id is None:
            continue
        setup = next(s for s in sequence["setups"] if s["id"] == setup_id)
        matrix = setup["part_to_cam_column_major"].copy()
        support = step.get("stock_support_z_mm",fixture["stock_support_z_mm"])
        lift = step.get("lift_offset_mm",40) if step.get("lifted") else 0
        matrix[14] += support + setup["stock_mm"]["height"]/2 + lift
        step["part_to_fixture_column_major"] = matrix
        step["project"] = setup["project"]
        if not step.get("show_evidence"):
            continue
        inspection,completed = inspection_completion(path.parent,setup)
        step["simulation"] = {"completion_verified":completed,"scope":"independent_setup_blank",
            "quality_verdict":inspection.get("verdict","unverified"),"operation_ids":setup.get("operation_ids",[])}
        images = setup["artifacts"]["stock_images"][:2]
        step["simulation"]["completion_verified"] = completed and bool(images) and all(image in inspection.get("stock_images",[]) for image in images)
        step["evidence"] = []
        for image in images:
            content = (path.parent/image).read_bytes()
            if not content.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Native evidence must be a PNG capture")
            caption = "Completed native stock — independent blank" if completed and image in inspection.get("stock_images",[]) else "Recorded native stock — completion unverified"
            item = {"role":"stock_image","label":caption,"path":relative_link(path.parent/image,output_dir),
                    "image_data_url":"data:image/png;base64,"+base64.b64encode(content).decode()}
            step["evidence"].append(item)
        for key,label in [("model_images","Native CAD capture used for review")]:
            for image in setup["artifacts"].get(key,[])[:1]:
                step["evidence"].append({"role":"cad_image","label":label,"path":relative_link(path.parent/image,output_dir)})
        for name,label in [(setup["project"],"Saved CAM project"),(setup.get("inspection"),"Setup inspection/completion record"),("review.md","Full illustrated CAM review")]:
            if name and (path.parent/name).is_file():
                step["evidence"].append({"label":label,"path":relative_link(path.parent/name,output_dir)})
    plan["cam_sequence_status"] = sequence.get("task_status","unknown")


def inspection_completion(base,setup,verified_stock=None):
    if not setup.get("inspection") or not (base/setup["inspection"]).is_file():
        return {},False
    report = json.loads((base/setup["inspection"]).read_text(encoding="utf-8"))
    expected = setup.get("operation_ids",[])
    records = report.get("setups",[report])
    record = next((r for r in records if r.get("path_ids") == expected),{})
    state = record.get("simulation_state",{})
    if verified_stock and verified_stock['checkpoint_count']>1:
        return record,cached_inspection_completed(base,setup,record,verified_stock)
    engine,playback = state.get("engine",{}),state.get("playback",{})
    evidence = state.get("completion_evidence",{})
    observation = evidence.get("native_finished_observation",{})
    finished = evidence.get("finished_state",state)
    witnessed = (observation.get("finished") is True and observation.get("path_ids") == expected) or (
        finished.get("engine",{}).get("finished") is True and finished.get("path_ids") == expected)
    endpoint = isinstance(playback.get("maximum"),(int,float)) and playback["maximum"]>0 and playback.get("value")==playback["maximum"]
    completed = bool(expected) and record.get("completed") is True and witnessed and endpoint and engine.get("pending_load") is False and engine.get("pending_seek") is False
    return record,completed


def cached_inspection_completed(base,setup,record,verified):
    from makera_planning.native_stock import validate_snapshot_endpoint
    if record.get('completed') is not True or verified['operation_ids']!=setup.get('operation_ids') or not record.get('stock_snapshot'):
        return False
    snapshot=((base/setup['inspection']).parent/record['stock_snapshot']).resolve()
    if snapshot!=verified['snapshot_path']:
        return False
    state=record.get('simulation_state',{})
    if state.get('completion_evidence',{}).get('native_finished_observation')!=verified['completion'].get('completion_evidence',{}).get('native_finished_observation'):
        return False
    try:
        validate_snapshot_endpoint({'completion':state},verified['completion']['path_ids'])
    except (ValueError,KeyError,TypeError):
        return False
    return True


def validate_native_binding(step, binding):
    ids = binding.get("path_ids") if isinstance(binding, dict) else None
    if (not isinstance(ids, list) or not ids or not all(isinstance(s, str) and s.strip() for s in ids)
            or len(set(ids)) != len(ids) or not isinstance(binding.get("inspection_file"), str)
            or not binding["inspection_file"].strip()):
        raise ValueError(f"Step {step.get('id', '?')} native_evidence requires inspection_file and path_ids. "
                         "Copy the exact nonempty list of distinct ordered toolpath IDs from the matching inspection record.")


def attach_step_native_evidence(plan,base,verified_stock=None):
    """Bind captures to their actual native operation set, including PCB stages."""
    for step in plan['steps']:
        binding = step.get('native_evidence')
        if not step.get('show_evidence',True):
            if plan.get('pcb_stock'):
                step['evidence'] = [e for e in step.get('evidence',[]) if e.get('role') not in ('stock_image','paths_image')]
            continue
        if binding is None:
            continue
        validate_native_binding(step, binding)
        check_evidence_link({'path':binding['inspection_file']})
        verified=(verified_stock or {}).get(step.get('id'))
        record,completed = inspection_completion(base,{'inspection':binding['inspection_file'],'operation_ids':binding['path_ids']},verified)
        step['simulation'] = {'completion_verified':completed,'quality_verdict':record.get('verdict','unverified'),
            'scope':record.get('scope','Independent native setup blank; earlier stock is not carried into this preview.')}
        step['evidence'] = [e for e in step.get('evidence',[]) if e.get('role') not in ('stock_image','paths_image')]
        root = (base/binding['inspection_file']).parent
        for field,role,label in [('stock_images','stock_image','Unaltered native stock capture'),('model_images','paths_image','Native cutting paths')]:
            for name in record.get(field,[]):
                check_evidence_link({'path':name})
                step['evidence'].append({'path':relative_link(root/name,base),'role':role,
                    'label':label+(' — completion verified; quality needs review' if completed else ' — completion unverified')})
        if not any(e.get('path')==binding['inspection_file'] for e in step.get('evidence',[])):
            step.setdefault('evidence',[]).append({'path':binding['inspection_file'],'label':'Native inspection/completion record'})
        if not record:
            step['simulation_missing_reason'] = 'No native inspection record matches this exact operation set.'
        elif not record.get('stock_images'):
            step['simulation_missing_reason'] = ('Native simulation completed, but no stock capture is linked. ' if completed else 'No stock capture is linked. ')+"Add the PNG paths to this setup's inspection stock_images."
        else:
            step.pop('simulation_missing_reason',None)


def relative_link(path,output_dir):
    return Path(os.path.relpath(path,output_dir)).as_posix()


def attach_cad_links(plan,stages,base,output_dir):
    attach_project_links(plan,base,output_dir)
    if plan.get("placement_model_file"):
        path=relative_link(base/plan["placement_model_file"],output_dir)
        for step in plan["steps"]:
            native_source=stages['states'][step['stock']].get('native_source')
            if native_source:
                for key,label in [('snapshot_file','Native stock snapshot'),('columns_file','Native stock columns (gzip)')]:
                    step.setdefault('evidence',[]).append({'label':label,'path':relative_link(base/native_source[key],output_dir)})
            stock_file = stages["states"][step["stock"]].get("step")
            if stock_file:
                step.setdefault("evidence",[]).append({"label":"Cumulative expected stock STEP — scaled source coordinates",
                    "path":relative_link(base/stock_file,output_dir)})
            mesh_file=stages['states'][step['stock']].get('mesh_file')
            if mesh_file:
                step.setdefault('evidence',[]).append({'label':'Nominal remaining stock mesh (STL)',
                    'path':relative_link(base/mesh_file,output_dir)})
            if not any(item["path"]==path for item in step.get("evidence",[])):
                step.setdefault("evidence",[]).append({"label":"Finished target STEP — original source scale","path":path})
        return
    target = plan.get("target_state",plan["steps"][-1]["stock"])
    for step in plan["steps"]:
        for state,label in [(step["stock"],"Expected stock STEP — source coordinates"),(target,"Finished target STEP — source coordinates")]:
            name = stages["states"][state].get("step")
            if name and (base/name).is_file():
                link = relative_link(base/name,output_dir)
                if not any(item["path"]==link for item in step.get("evidence",[])):
                    step.setdefault("evidence",[]).append({"label":label,"path":link})


def attach_project_links(plan,base,output_dir):
    for step in plan["steps"]:
        if step.get("project") and (base/step["project"]).is_file():
            path=relative_link(base/step["project"],output_dir)
            evidence=step.setdefault("evidence",[])
            if not any(item["path"]==path for item in evidence):
                evidence.append({"label":"Saved CAM project","path":path})


def validate(plan, stages, fixture):
    if plan.get("units") != "mm" or stages.get("units") != "mm" or fixture.get("units") != "mm":
        raise ValueError("All guide coordinates must explicitly use mm")
    validate_steps(plan)
    if "bed" not in fixture.get("parts", {}):
        raise ValueError("Setup placement requires a bed reference mesh")
    for name, part in fixture["parts"].items():
        fixture["parts"][name] = normalize_mesh(part, f"fixture.parts.{name}")
    for name, state in stages["states"].items():
        if not (stages.get("pcb") and isinstance(state, dict) and state.get("pcb")):
            stages["states"][name] = normalize_mesh(state, f"stock.states.{name}")
    if plan.get("target_state",plan["steps"][-1].get("stock")) not in stages["states"]:
        raise ValueError("Guide target overlay must name a separate valid stock/target mesh")
    for step in plan["steps"]:
        mode = step.get("fixture_mode", "vise")
        if not any(mode in p.get("fixture_modes", [p.get("fixture_mode", "vise")]) for n,p in fixture["parts"].items() if n != "bed"):
            raise ValueError("Setup placement needs visible workholding geometry for its fixture_mode")
        if step.get("stock") not in stages["states"]:
            raise ValueError("Unknown stock state")
        check_rigid(step.get("part_to_fixture_column_major"))
        classification = stages["states"][step["stock"]].get("classification")
        native=classification=='native_simulation_stock' and stages.get('representation')=='native_simulation_stock' and plan.get('native_stock')
        if classification != "nominal_cad_not_simulated" and not native and not (stages.get('pcb') and classification == 'illustrated_pcb_not_simulated'):
            raise ValueError("This guide template only labels nominal CAD stock; simulation mesh needs a separate contract")
        for item in step.get("evidence",[]):
            check_evidence_link(item)


def normalize_mesh(mesh, label):
    """Keep one renderer contract; accept flat triangle indices at the input boundary."""
    if not isinstance(mesh, dict):
        raise ValueError(f"{label}: mesh must be an object")
    positions = mesh.get("positions")
    if not isinstance(positions, (list, tuple)) or not positions or any(
        not isinstance(p, (list, tuple)) or len(p) != 3 or
        any(type(v) not in (int, float) or not math.isfinite(v) for v in p)
        for p in positions
    ):
        raise ValueError(f"{label}.positions: expected finite XYZ triplets")
    triangles = mesh.get("triangles")
    if "indices" in mesh:
        indices = mesh["indices"]
        if not isinstance(indices, (list, tuple)) or len(indices) % 3:
            raise ValueError(f"{label}.indices: expected flat triangle indices in groups of three")
        grouped = [list(indices[i:i+3]) for i in range(0, len(indices), 3)]
        if "triangles" in mesh and triangles != grouped:
            raise ValueError(f"{label}: triangles and indices disagree")
        triangles = grouped
    if not isinstance(triangles, (list, tuple)) or any(
        not isinstance(t, (list, tuple)) or len(t) != 3 or
        any(type(i) is not int or not 0 <= i < len(positions) for i in t)
        for t in triangles
    ):
        raise ValueError(f"{label}.triangles: expected index triplets within the positions array")
    return {**{k: v for k, v in mesh.items() if k != "indices"}, "triangles": triangles}


def validate_steps(plan):
    if plan.get("units") != "mm" or not isinstance(plan.get("steps"), list) or not plan["steps"]:
        raise ValueError("Guide requires mm units and steps")
    ids = set()
    for step in plan["steps"]:
        if not all(isinstance(step.get(k),str) and step[k] for k in ["id","title","phase","datum"]):
            raise ValueError("Every step needs its labels and datum")
        if step["id"] in ids:
            raise ValueError("Guide step IDs must be unique")
        ids.add(step["id"])
        if not isinstance(step.get("instructions"),list) or not step["instructions"] or not all(isinstance(s,str) and s for s in step["instructions"]):
            raise ValueError("Step instructions must be text")
        validate_presentation(step.get("presentation", {}))


def validate_presentation(presentation):
    if not isinstance(presentation,dict):
        raise ValueError("Step presentation must be an object")
    if presentation.get("stock_quality","nominal") not in ("nominal","coarse"):
        raise ValueError("Stock presentation quality must be nominal or coarse")
    if presentation.get('result_view','3d') not in ('3d','face'):
        raise ValueError('Result view must be 3d or face')
    actions = presentation.get("actions", {})
    if not isinstance(actions,dict) or any(k not in ("seat","result","lift","manual") for k in actions):
        raise ValueError("Presentation actions use seat/result/lift/manual keys")
    for lines in actions.values():
        if not isinstance(lines,list) or len(lines)>3 or not all(isinstance(s,str) and 0<len(s)<=140 for s in lines):
            raise ValueError("Presentation actions need at most three short lines (140 characters each)")
    if "notice" in presentation and (not isinstance(presentation["notice"],str) or len(presentation["notice"])>160):
        raise ValueError("Presentation notice must be short (160 characters)")
    annotations = presentation.get("annotations", [])
    if not isinstance(annotations,list) or len(annotations)>6:
        raise ValueError("Presentation needs at most six visual annotations")
    for item in annotations:
        if not isinstance(item,dict) or not isinstance(item.get("label"),str) or not 0<len(item["label"])<=48:
            raise ValueError("Visual annotations need a short label")
        if item.get("frame","part") not in ("part","fixture") or item.get("kind") not in ("grip","keep","datum"):
            raise ValueError("Annotation frame/kind must identify its coordinates and purpose")
        for key in ("point_mm","offset_mm"):
            v=item.get(key)
            if not isinstance(v,list) or len(v)!=3 or not all(type(n) in (int,float) and math.isfinite(n) for n in v):
                raise ValueError("Annotation points and label offsets need three finite mm coordinates")
        if sum(n*n for n in item["offset_mm"])<1e-8:
            raise ValueError("Annotation label offset must be nonzero")


def check_evidence_link(item):
    path = item.get("path", "")
    if not isinstance(path,str) or not path or urlsplit(path).scheme or path.startswith(("/","\\")) or "\\" in path:
        raise ValueError("Evidence must be a relative artifact link, not an executable or remote URL")


def check_rigid(matrix):
    if not isinstance(matrix, list) or len(matrix) != 16 or not all(type(v) in (int,float) and math.isfinite(v) for v in matrix):
        raise ValueError("Each physical pose needs a finite column-major 4x4 matrix")
    if any(abs(matrix[i]-v) > 1e-8 for i,v in zip([3,7,11,15],[0,0,0,1])):
        raise ValueError("Invalid homogeneous frame")
    cols = [matrix[i:i+3] for i in [0,4,8]]
    for i in range(3):
        for j in range(3):
            if abs(sum(a*b for a,b in zip(cols[i],cols[j]))-(1 if i==j else 0)) > 1e-7:
                raise ValueError("Pose must be rigid, without scaling or shear")
    a,b,c = cols
    det = a[0]*(b[1]*c[2]-b[2]*c[1])-b[0]*(a[1]*c[2]-a[2]*c[1])+c[0]*(a[1]*b[2]-a[2]*b[1])
    if abs(det-1) > 1e-7:
        raise ValueError("Reflected pose is not a physical rotation")


if __name__ == "__main__":
    main()
