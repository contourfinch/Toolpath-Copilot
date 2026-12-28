# PCB guide data for build_setup_guide

After finalizing the inspection records, write `guide-plan.json` and call the
offline `build_setup_guide` once with absolute
`plan_path` and a new HTML `path`. The shared template supplies the viewer and
native-evidence panel. Do not write HTML/JavaScript per run. It does not attach
to Studio, calculate paths or certify illustrated stock. Inspect CAM separately.

The plan has `title`, `units:"mm"`, `fixture_mesh_file`, explicit `steps` and
`pcb_stock` instead of the STEP/mesh stock contracts. No `sequence_path` is needed.
Adapt the supplied fixture asset to the actual stock/supports. A complete
synthetic example lives in `setup-guide/examples/pcb/guide-plan.json` in the repo.

## Geometry in one source frame

All 3D geometry is centered stock XY, Z ±height/2, in mm. Hole centers, outline
and tabs are already in that frame. Top/bottom artwork stays in its **unmirrored
manufacturing source frame**. `artwork_offset_mm` translates Gerber XY to centered
XY; SVG Y is down and is converted consistently. The physical rigid setup supplies
the flip exactly once. Do not auto-center each layer.

```json
"pcb_stock": {
  "stock_mm": {"length":70,"width":55,"height":1.5},
  "artwork_offset_mm": [-25,17.5],
  "outline_dxf_file": "board-outline-centered.dxf",
  "faces": {
    "top": {"copper_svg_file":"../input/preview-top.svg","copper_color":"#C83434","mask_gerber_file":"../input/gerbers/coupon-F_Mask.gbr"},
    "bottom": {"copper_svg_file":"../input/preview-bottom.svg","copper_color":"#4D7FC4","mask_gerber_file":"../input/gerbers/coupon-B_Mask.gbr"}
  },
  "holes": [{"id":"lead-1","group":"component","center_mm":[-10,0],"diameter_mm":0.8}],
  "registration_holes": [{"id":"registration-left","group":"waste","center_mm":[-30,0],"diameter_mm":4}],
  "isolation_width_mm": 0.243,
  "profile": {
    "side":"bottom","cutter_diameter_mm":1,"end_depth_mm":2.1,
    "tabs":[{"center_mm":[0,-17.5],"width_mm":4,"native_height_mm":1.4}]
  }
}
```

This fragment demonstrates fields, not a holding recipe or complete pin/tab
pattern. Derive stock, inventory, cutter width and tooling from the current case.
Use a single closed DXF centerline in centered source coordinates; it is sampled
at 0.15 mm along the wire by default (`outline_sample_pitch_mm` can reduce that).
Alternatively supply a simple polygon as `outline_points_mm`, without repeating
the final vertex. Preserve arcs/notches to the required illustration tolerance.
This outline is not an exact native cutter path or alternative CAM input.

Copper SVG support covers vector groups, paths and simple primitives with
inherited fill/stroke and transforms. Only `copper_color` primitives survive;
white/black drill-preview marks are excluded. Scripts, linked images, stylesheets,
external resources and unsupported primitives are rejected. SVG geometry units
must already match manufacturing mm coordinates; stock bounds replace its viewport.
Do not pass an arbitrarily scaled drawing.

Mask Gerber support is deliberately limited to declared negative-file-polarity
soldermask openings: absolute leading-zero mm XY format, dark circular flashes,
closed line/circular-arc regions with explicit XY and IJ. Unsupported macros,
clear polarity, aperture shapes, modal coordinates or strokes fail explicitly.
Do not silently remove layers or invert polarity. Omit mask files/stages only for
a face with no coating requirement. SHA256 values are embedded for source files
read by the converter. Derive `holes` from the drill inventory with actual
diameter/role; they appear only when their group is drilled.

Read actual count/centers from `get_contour_tabs`, transform setup XY to source
coordinates once, and include every placement. Reconcile the legacy field
`center_world_xy_mm` against the setup/native view; do not assume source XY after
a flip. Supply programmed width and native height above final profile depth.
The renderer shows conservative triangular-ramp cores including finite cutter
radius, not rectangular blocks or exact native ramp surfaces. Native captures
remain necessary. With no tabs, `profile.retention_reason` must explicitly name
alternative holding/manual release; adhesive inventory alone is not a decision.
A future verified rectangular tab mode needs a separate contract.

Requested exposure beyond the original mask uses per-face
`additional_mask_openings:[{id,center_mm:[x,y],diameter_mm,reason}]`.
These explicit circles use **centered stock XY**, so `artwork_offset_mm` is not
applied again. Supply the corresponding derived native CAM apertures as well;
the guide alone adds no toolpath. The renderer exposes them only at that face's
mask-removal stage, preserving the original Gerber and its recorded hash.

## Explicit stages, poses and tools

Each step needs `id`, `title`, `phase`, `datum`, nonempty `instructions`,
`fixture_mode`, rigid column-major `part_to_cam_column_major` and
`part_to_fixture_column_major`. Optional `contact_description` explains actual
grip/support. State actual XY/Z zero and how to locate them in `datum`.
Set `project` to that setup's saved `.mks` path relative to the plan; existing
files become CAM download links in PCB guides as well as STEP-based guides.
Supply `pcb_action:{"kind":"…","side":"top|bottom"}` on every step:

| Kind | Result / requirement |
|---|---|
| `seat` | Manual setup; no material change |
| `register` | Declared off-board bores only; once before isolation/coating |
| `isolate` | Raw copper → isolated tracks; `tool` names actual cutter |
| `coat_cure` | Isolated → green cured mask; manual stage |
| `open_mask` | Cured mask → exposed copper at supplied openings; name actual mask-removal cutter |
| `flip` | Manual physical side change; proper rigid rotation, never reflection |
| `drill` | Add `groups:["component",…]`; all supplied faces have finished copper/mask work |
| `profile` | All holes/face work finished; retain declared tabs or alternative |
| `release` | Manual tab cutting, dressing and adhesive release; remove waste last |

The generator derives states and rejects premature holes, mask removal before
cure, reflected poses, unknown/repeated hole groups and cuts after release. It
does not insert re-seating between operations in one setup. Optional
`presentation.actions.manual` / `.result` use ≤3 lines of ≤140 characters each;
`notice` uses ≤160 characters. Existing grip/keep/datum annotations are supported.
Use concrete actions and actual tool names, not “open apertures”.

## Native evidence is separate

On a cutting step, bind its actual inspection record:

```json
"native_evidence": {
  "inspection_file":"inspection.json",
  "path_ids":["actual-native-operation-id"]
}
```

The record (or matching member of `setups`) contains exactly those ordered
`path_ids`, `stock_images` and/or `model_images` as relative PNG paths, `scope`,
`verdict`, `completed` and actual `simulation_state` completion evidence. Only
matching records supply captures. A completed label additionally requires native
finished evidence, playback at its nonzero endpoint and no pending load/seek.
Completion and quality stay separate; a supplied boolean is insufficient.
Manual stages clear cutting captures. Failed/absent captures stay missing or
unverified; record failure reasons in `simulation_missing_reason` and the detailed
inspection record. Native colors stay unaltered. Makera does not simulate coating/
cure or carry physical masked stock across the flip. Illustrated isolation halos
do not verify copper continuity, cutter fit, tiny mask corners, tab strength or
machining quality.
