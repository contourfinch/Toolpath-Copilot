# Local interactive setup guide

This document covers the guide format and how to build it. Agent workflow lives
in the [CAM skill](../skills/makera-cam/SKILL.md); contributor checks are listed
under [Developer checks](#developer-checks).

This separate offline generator consumes a setup-guide JSON record. It does not
connect to Studio or a physical machine. Run:

```
python scripts/build-setup-guide.py path/to/guide-plan.json --output path/to/guide.html
```

Agents can call the offline MCP tool `build_setup_guide` with absolute `plan_path`,
new HTML `path`, and optional `sequence_path` instead of running a shell. Existing
output is rejected (the CLI supports `--exclusive` for the same protection).
The CAM skill requires a guide automatically for physical flips/re-clamping,
including Top/Bottom; ordinary multiple operations need no separate guide.
Plan before CAM, collect evidence during simulation, finalize inspection records,
then build a single guide at the end.

The 3D guide puts the expected CAD viewport and actual native simulation captures
in separate, equally wide panels. Every machining-result step needs its own
capture; handling steps clear the previous image. Missing evidence is shown as
missing. Sequence binding reads the linked inspection record and checks matching
path IDs, native completion evidence, pending flags and endpoint before labeling
an image completed; completion is separate from the inspection quality verdict.
Expected stock/target STEP and saved project/inspection links remain local files.
The CAD-view selector switches between cumulative expected stock and the finished
target in its wireframe blank envelope. Its selection persists across Next/Previous.
The shared template owns all HTML/CSS/JavaScript. Agents supply the plan, geometry
and evidence files; they must not author or patch a custom HTML page.
Fixture parts and non-PCB stock states use finite `positions: [[x,y,z], ...]`
and `triangles: [[i,j,k], ...]`, with zero-based vertex indices. The builder also
accepts flat `indices: [i,j,k, ...]` and converts them to `triangles` in the HTML
payload without changing source files. Invalid vertices, missing/out-of-range
indices or conflicting index fields fail before HTML is written, naming the mesh.
The main view shows short actions and located arrows. Full notes, deduplicated
limitations and artifact links are in the closed **Setup details & files** section;
the viewport badge never contains the full scope paragraph. Optional per-step data:

```json
"presentation": {
  "actions": {
    "seat": ["Grip the marked waste rails.", "Re-zero on the marked corner."],
    "result": ["Keep the highlighted bridges for the next setup."],
    "lift": ["Lift clear, then turn the retained frame."]
  },
  "notice": "Rear recess remains unresolved.",
  "annotations": [{
    "label": "Keep bridge", "kind": "keep", "frame": "part",
    "point_mm": [20, 0, 5], "offset_mm": [10, 0, 15]
  }]
}
```

Actions allow at most three lines per phase, 140 characters each; notices allow
160 characters. Up to six annotations use `grip`, `keep` or `datum`, a short label,
a finite point and nonzero label offset in mm. `part` means the already scaled
source frame; `fixture` means bed coordinates. Arrows rotate with the part, clear
on the next step, hide on lifts and in wireframe view. They are illustrative
locations, not evidence of physical contact, stiffness or collision clearance.
Use a few widely spaced markers. Handling steps inherit the setup presentation.
For a deliberately conservative access envelope, set `stock_quality: "coarse"`
and explain the missing geometry briefly in `notice`. This changes the heading,
not the geometry or its validation, and must not imply a failed native cut.
Keep the run's input/output folders together for these links; geometry and PNG
images themselves are embedded in the HTML. Rendering alone does not seed the
next simulator; simulation_load_stock performs that separate operation.

Physical multi-setup guides require an interactive bed/workholding view. With
no intermediate stage meshes, use `placement_model_file` (source STEP), positive
`placement_model_scale`, matching `source_sha256`, and `fixture_mesh_file`.
Every step supplies rigid `part_to_cam_column_major` and
`part_to_fixture_column_major`, rectangular `stock_mm`, `contact_description`,
fixture mode and normal labels/instructions. The STEP is tessellated offline with
build123d, with scale baked once. The guide shows target orientation and a wireframe
blank envelope, explicitly not partially carved stock. Actual PNG evidence is
embedded beside the placement view without needing `sequence_path`. See the
complete plan example in `skills/makera-cam/references/manual-setups.md`.

## Cumulative expected stock contract

### PCB material stages

PCB guides use the shared `pcb_stock` alternative, with explicit manual/CNC
actions, centered stock/outline/hole geometry and per-face copper SVG/mask Gerber
assets. The viewer shows copper, isolated artwork, green cured mask, exposed pads,
later holes and the retained outline with conservative tapered-tab cores. Only
off-board, mask-free registration bores appear early. Board drilling is rejected
until all supplied faces finish isolation and mask work. The core draws sidewalls
only; each textured cap owns its face, avoiding coplanar depth flicker.

Read the [complete PCB contract](../skills/makera-cam/references/pcb-guide.md) for
the supported artwork subset, frames, native evidence binding and limits.

Native captures stay unaltered in the adjacent panel. Explicit per-step
`native_evidence` bindings work without a sequence file: exact operation IDs,
native completion evidence, endpoint and pending flags are checked before a
completed label. Manual steps clear cutting captures. Material-state illustrations
are neither native stock simulation nor certified cutter-swept geometry. No
per-case HTML or hardcoded coupon layout is needed. The same template continues
to support existing STEP/mesh guides.

### Captured native simulation stock

For completed ordinary 3-axis setups, use `native_stock` with the hashed placement
STEP, fixture assets and actual per-setup poses. The full [native stock contract](../skills/makera-cam/references/native-stock.md)
describes `simulation_export_stock`, `simulation_load_stock` and the guide schema.
Each ordered result names `after_step` and its `snapshot_file`; each snapshot
contains its own engine bounds and source transform. `display_pitch_mm` defaults
to 0.2 mm. Do not combine stock contracts.

The builder checks build/source/payload hashes, matching completed operations and
the preceding snapshot’s verified native load before calling stock cumulative.
Native material intervals are the source; display meshing does not predict cuts.
Reorientation can conservatively resample native material and fill bounded air
gaps to respect the engine’s 20-interval limit; adjustments remain in snapshots.
Read snapshot and compressed-column links in the collapsed setup details.

The old `access_stock` predictor is no longer available through MCP or the agent
skill. Its offline CLI reader remains for existing plans and regression fixtures.
New agent guides are built once after simulation critique and final inspection
records, using native snapshots. Orientation-only placement is a final fallback
when native stock is unavailable.

### Legacy supplied STEP snapshots

Existing supplied nominal STEP snapshots remain readable by the offline builder:

```json
"expected_stock": {
  "units": "mm", "coordinate_frame": "scaled_source",
  "initial_step_file": "expected/initial.step",
  "results": [{
    "after_step": "a", "step_file": "expected/after-a.step",
    "operation_ids": ["actual-operation-id"],
    "scope": "Pocket and cylindrical hole portions; perimeter retained",
    "limitations": ["Drill points remain uncut; cutter scallops are not modeled"]
  }]
}
```

Each corresponding machining step has the same `operation_ids`. All STEP snapshots
contain solid material in the **already scaled source frame**, not CAM or fixture
coordinates. The existing per-step rigid poses place them on the bed. The builder
checks that the initial blank contains the target, each result preserves finished
target material, and each result is a subset of its predecessor. It rejects added
material, wrong scale/frame, mismatched operation IDs and reversed/duplicate stages.
Containment uses a 0.00001 mm linear kernel tolerance for STEP round trips and
a volume tolerance of max(0.0001 mm3, contained-volume times 1e-8).
Handling steps inherit the previous result automatically. Unmodeled machining
needs an explicitly unchanged snapshot with a limitation, not an invented result.

Carrier plans can additionally declare:

```json
"require_connected_stock": true,
"retained_regions": [{
  "id": "bridge-root-and-span", "step_file": "expected/bridge.step",
  "reason": "Keep the part connected to the vise-gripped frame",
  "through_step": "last-side"
}]
```

These are fields inside `expected_stock`. Region STEP solids use the same scaled
source frame as the stock. They must survive every preceding result, including
the first rougher; omitted `through_step` means the last setup. Declare jaw/datum
lands as well as bridge volumes. `require_connected_stock` rejects separate loose
part/waste solids even if both remain in the file. The report records these CAD
checks, not a passed strength, fixture-fit or native-toolpath assessment. Inspect
the true bridge-to-part contact, since a tab box may meet only a thin flange.

For a tabbed plan, a result can supply `retained_material_step_file` alongside
`step_file`. In this mode `step_file` describes the nominal machining progression
without the sacrificial tabs; the additional file describes only the retained
tab solids. Do not generate enclosing walls, a frame or support fingers for this
field. Actual surrounding waste comes from stock/simulation, not added part CAD.
Use this field on every result in the sequence. The
builder checks the base states and retained-material states as two independently
shrinking sets, preserves the target in each base, then constructs their union.
Thus neither branch can add back material removed in an earlier setup. Declared
retained regions are checked in the retained-material branch; the combined result
must be valid and connected when required. This constructive proof avoids fragile
Boolean differences between a complex original target and its already-fused copy.
The composed STEP files are written in a new `<guide-name>-cad` folder beside the
HTML and linked as expected stock. This is still nominal geometry, not a simulator
stock transfer or proof that the native CAM uses the same protection reference.

Each `results[].after_step` identifies a machining-result record, not the entire
physical setup compressed into one view. The builder automatically expands these
records into **incoming stock / result / lift / re-seat** stages: the first view
shows the initial blank; each new seating view uses the previous result in the new
pose, before further cuts. Custom prerequisite/gate records stay in order. The
illustrated 55 mm lift is a presentation convention, not a checked motion path.
Supply the setup poses, supports, contacts and datum in the machining record;
do not independently insert duplicate seating/lift records for this mode. Legacy
stage-mesh plans keep their already explicit handling sequence.

Create each snapshot from the previous stock and only the nominal removals of that
stage. Preserve tabs, waste, skins and unresolved regions. Do not copy the finished
target into every stage or subtract all target voids before their assigned cuts.
CAD consistency cannot verify that an operation reaches the modeled result: keep
scope/limitations and actual simulation evidence visible. This legacy CAD
contract does not initialize the native simulator; use native_stock for that workflow. Existing supplied `stock_mesh_file` plans remain supported.

With no credible intermediate CAD, the orientation-only mode is a visibly degraded
fallback: the expected-stock selector is disabled. Report the missing progression.
STEP validation/tessellation uses local build123d; the offline MCP call has a
three-minute bound. No Studio bridge is attached.

## Stock accuracy

For a completed `native_stock` plan, call the offline MCP tool
`compare_stock_to_model` with absolute `plan_path`, `source_step_path`,
`scope_path` and a new `output_directory`. Add the returned `stock_accuracy`
object to the guide plan. Both paths may be absolute or relative to the plan.

```json
"stock_accuracy": {
  "metrics_file": "accuracy-v01/metrics.json",
  "overlay_file": "accuracy-v01/overlay.html"
}
```

Run `build_setup_guide` with this plan and a new HTML path. The builder checks
the STEP, scale, setup poses, ordered operations, every native checkpoint, final
stock, scope and overlay against the comparison. A presentation edit, such as a
new title, can reuse a matching comparison. The **Accuracy** tab embeds the
viewer in the guide file. Open `guide.html#accuracy` for direct access. The
tab shows the measured scope and supports layer toggles, standard views and
sections. See the [scope and measurement reference](../skills/makera-cam/references/stock-accuracy.md).

## Fixture assets and output files

Shared bed/vise/backed-clamp meshes and provenance are provided in
`fixtures/makera-z1-pro/scene.json` and `source.json`. Supply the mesh asset through
`fixture_mesh_file`. Adapt schematic holding geometry when a custom fixture is
chosen; generic vise contact does not
represent a custom cradle. Multi-step image-only builds are rejected. The legacy
single-step image renderer remains available for an isolated diagnostic page.

Add `--sequence path/to/setup-sequence.json` to bind actual saved CAM matrices,
project names and completed simulation captures. The source hash must match.
Sequence checks validate linked records, not cumulative simulation or physical
registration.

The generated HTML embeds its geometry, instructions and pinned Three.js runtime;
it opens locally without a CDN or server. Keep source part coordinates, physical
fixture poses and native CAM matrices distinct in the record. Nominal stage
geometry must be labeled as expected CAD. Optional simulation images are actual
evidence only when the accompanying record identifies their completed operations.
PNG evidence is embedded; links to full reports/projects remain relative to the
guide's output folder. Copy that folder if those links must remain usable.

The fixture library includes an attributed CC BY 4.0 reference bed plus an
original illustrative vise. Source data quality is visible in the guide. It does
not certify grip, machine clearance, calibration or physical machining safety.

Mixed 3-axis/rotary guides can use `fixtures/makera-z1-pro/mixed-process-scene.json`:
a schematic chuck, live centre and optional fabricated round soft jaws.
`fixture_modes` lets shared
parts appear in multiple fixture modes; individual jaws can declare their own
`nominal_grip_mm`. A rotary step uses `origin_z_mm` for the illustrated axis datum
while retaining `top_z_mm` for the stock surface. These envelopes are not measured
Makera replicas, and the diagrams do not establish accessory ownership or fit.

Three.js 0.160.1 is included under MIT; see vendor/three.LICENSE. Source:
https://www.npmjs.com/package/three/v/0.160.1 . No other application's code is used.

Native export/reload and guide details are documented in [stock carryover](../docs/stock-carryover.md).

## Developer checks

Run these commands from the repository root using the configured Python
environment:

| Check | What it verifies |
| --- | --- |
| `python tests/native-stock-test.py` | Native interval decoding, cardinal conversion, conservative gap limits and snapshot lineage |
| `python tests/setup-guide-test.py` | Plan and placement contract |
| `python tests/setup-guide-stock-test.py` | STEP lineage, target preservation, scale and invalid stock rejection |
| `python tests/setup-guide-access-test.py` | Directional access, undercuts, later drilling and closed meshes |
| `python tests/setup-guide-pcb-test.py` | PCB artwork parsing, process order and evidence binding |
| `node tests/setup-guide-ui-test.mjs` | Step navigation and controls using a DOM/math adapter |
| `node tests/setup-guide-scene-test.mjs [compiled-guide.html]` | Three.js geometry, parenting, visibility and camera bounds |
| `node tests/setup-guide-accuracy-test.mjs` | Accuracy attachment identity, cumulative stock, portable viewer and section navigation |

The automated UI and scene checks omit WebGL rendering. Inspect a generated
guide in a browser to verify its rendered appearance.

For jobs with `input.step`, `setup.json` and `expected-features.json`, run
`python scripts/validate-setup-sequence.py job-folder sequence.json` to check a
saved sequence against those records.

The synthetic PCB example is also a regression-test fixture. It contains no
calculated CAM or native simulation evidence. To inspect its presentation:

```
python scripts/build-setup-guide.py setup-guide/examples/pcb/guide-plan.json --output path/to/new-pcb-guide.html
```
