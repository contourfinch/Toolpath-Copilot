# Manual side setups

Read for physical flips/re-clamping, including Top/Bottom, and automatic guide
output. The separate-project workaround below applies to manual side faces beyond
Top/Bottom. Camera rotation and rotary indexing in one fixture are different.

PCB material stages use [the PCB guide contract](pcb-guide.md), including manual
coating/cure and mask removal. The native-stock workflow below does not
model coating. For all guides, explain XY and Z zero and their locating method
plainly; see [locating and zero](workholding.md#describe-locating-and-zero-plainly).

For simulation export, reload and cumulative guide data, read [native stock](native-stock.md).

## Plan first, calculate second

Use the accepted tabbed model as supplied. Physical flips do not authorize a
surrounding CAD carrier. Use [offline planning](planning.md) only when new modeled
tabs are needed; it adds tabs only. Preserve actual waste through boundaries and
operation order. Do not invent a second stock algorithm or hand-author the guide.

### Resolve side access before CAM

Group required bores, pockets and recessed faces by approach before choosing
holding contacts and stock-clearing order. The initial `list_features` axis summary includes off-page concave
cylindrical records; it counts surface records, not distinct holes or proven
entrances. Inspect the corresponding side views and source geometry, including
counterbores, intersecting passages and blind ends. Record a setup assignment or
a demonstrated limitation for every required family.

If waste blocks an entrance, check local access clearing, different grip lands
or a revised clearing/setup order before concluding the feature is tool-limited. Check access
windows against the actual target and retained roots; a convenient rectangle can
cut an adjacent mounting feature. Keep jaw-contact lands through later flips,
and specify any fitted support needed behind a thin retained rail.

Group required finishing and narrow-detail cleanup with the first useful physical
pose when access and workholding permit. A later cutter change alone is not a
reason to re-clamp into an orientation already machined. If a return is necessary
for access or retention, record that dependency; keep a release-only return free
of unfinished detail work when the task requests that sequence.

Separate depth from stock top, depth from the cleared mouth, flute engagement,
shank/shoulder passage and holder stickout. A deep counterbore can reduce the
remaining engagement; it does not prove holder clearance. Opposing passes need
verified source-frame intervals and an overlap inside the intended bore. Keep
conical blind tips separate from their cylindrical portions when assessing tools.

Check the entire rotated part/stock and fixture against the machine work area,
not only the depth of the selected hole. Do not turn a verified envelope failure
into an unspecified assumption. A larger-machine CAM diagnostic may illustrate
the remaining work, but must be excluded from a machine-ready recommendation.
Use the separate-project workflow below when native Top/Bottom cannot represent
the required pose. Exhaust a reasonable supported access/holding alternative
before leaving a family unattempted; explain a concrete remaining constraint.

For physical re-clamping or a separating profile, use this order:

1. **Plan before `create_toolpath`.** Inspect the complete part and available stock,
   fixture and cutters. Record the ordered setups in `setup-sequence.json` and the
   machining intents/dependencies in `plan.json`. For each setup identify incoming
   stock, pose, jaw/support contacts, surviving datums, required feature access and
   retained material. Where tabs are needed, specify their locations, width,
   depth interval, actual root section, exposed span and connection to both part
   and waste. Include access windows and final release order. Check that the first
   rougher and all later cuts preserve what subsequent setups need. Do not select
   retention only after the exterior paths have already removed the stock.
2. **Implement and update the same plan.** Resolve holding/access contradictions,
   then create/calculate CAM with the planned
   protection geometry and dependencies. Replace planned identifiers with actual
   saved setup/project/operation IDs. At each completed setup's stock review,
   export native stock and save the actual captures and verdicts. Load that snapshot
   before simulating the next physical setup. If CAM reveals a necessary change,
   revise the holding/stock plan and affected later stages before retrying.
3. **Finalize the inspection records.** Finish simulation critique and write
   `inspection.json` with the final operation IDs, completion states, captures and
   verdicts. Keep the saved projects, plan and setup sequence consistent with it.
4. **Build the final guide once.** Write `guide-plan.json` from those finalized
   records and call `build_setup_guide` to create `output/guide.html`. Include actual
   bed/workholding placement and the saved evidence, then link it at handoff.

For vise-held waste stock, check the first path's cutter envelope against the jaws
and retained lands before preview, and compare the smallest access gap with the
cutter and shank before a local repair. A calculation against a protected model
does not itself bound travel away from the clamps. Use supported local boundaries
when required. Do not repeatedly resimulate unchanged paths for guide formatting;
reuse completed captures and record the reason for each genuine CAM retry.

Keep the guide visual and concise. Supply each setup's `presentation` data using
the shared contract: up to three short actions for seating/result/lift, plus a few
located grip, retained-bridge and datum arrows. Use the actual part or fixture
coordinate frame. Describe only this pose's contacts, not every setup in every
step. Full instructions, scope, limitations and artifact links belong in the
renderer’s collapsed details; repeat no disclaimer paragraphs in labels. Keep a
specific unresolved issue in the short notice. The renderer owns the layout.

The final guide uses exported native stock, with before/after geometry in the
same pose. Keep its saved snapshot and unaltered stock captures linked separately.
Do not regenerate CAM merely to change guide formatting.

The sequence must be coherent before cutting, but need not predict a perfect
finish without simulation. Unspecified physical details remain documented
assumptions for the software proposal. A concrete missing protection capability
blocks the affected removal, not unrelated supported work. Keep ordinary single-
setup jobs proportional; this workflow does not require unnecessary tabs or a
multi-step presentation for every pocket.

Keep one immutable source part and a canonical part frame. Plan accessible
features, grip/support lands, surviving datum faces and cutter/probe access for
each physical setup. Preserve dimension and material constraints. Do not select
the smallest bounding-box axis alone or assume previously cut faces are suitable
for supporting/clamping. A new clamping pose requires re-establishing the datum.

Choose direct gripping of surviving lands or retained waste support from
the supplied blank and fixture inventory; do not silently enlarge stock to make
the preferred method possible. Temporary tabs belong to process stock, not the
finished target STEP. Do not model waste as added walls, a frame or support
fingers. Account for access clearing, actual entry depth and remaining tool
engagement while retaining the accepted tabs and actual holding lands.
Size an access opening from the local feature and the swept cutter/shank/holder
approach, with explicit clearance. A small bore does not justify clearing a whole
waste face. Preserve actual holding stock where access allows; a diagram's margin is
not a validated minimum or proof of actual holder clearance.
Probing waste establishes the target's position only while their relationship
remains stable; it does not establish the stiffness of a tabbed part.

For a tabbed part, distinguish the jaw-contact stock from the tabs
carrying cutting forces: grip substantial existing waste lands, not small tabs.
Do not add process webs or change approved tab geometry. Record actual
part-contact cross-section, exposed span and the
load path to the jaws after every cut. Geometry/connectivity alone do not establish
adequate stiffness or strength; unknown material/grain, forces and fixture behavior
remain explicit assumptions, not a passed structural check.
Resolve this holding strategy before the first exterior rougher. A guide's
schematic supports cannot replace retention, and a late tabbed contour cannot
repair earlier loss of gripping lands or bridge roots. Use the workholding
reference's tab-only retention and 3D protection guidance.

Complete other required faces before a separating profile. A deliberate return
to an earlier orientation for final tabbed release can be necessary. Check that
all earlier cuts preserve the eventual bridges, and use actual generated tab
positions/thickness when illustrating or validating retention. Distinguish an
open shoulder from a closed pocket: a closed inside boundary can leave corner
cusps at a free edge, and an outside silhouette pass does not automatically
remove them. Keep polygon approximation bounds distinct from measured finish.

The current ordinary native coordinates support Top/Bottom; arbitrary manual side
coordinates are not established. Use separate saved 3-axis projects when needed,
each imported from the original source and rigidly oriented with the required
face facing local machining Z. Preserve the current document before switching.
Apply transforms before CAM/outlines, re-read actual bounds, then derive depths
and selections from that pose. Do not reorient a shared model under existing CAM.

Record setup-sequence.json with source hash, units, ordered setup IDs, each actual
part-to-CAM matrix (column-major), stock dimensions, project path, datum/contact
faces, operation IDs and per-feature coverage. Check several asymmetric landmarks
numerically between setups. Rotation must remain rigid and right-handed; mirrored
images or recreated dimensions are insufficient. Keep the fixture/machine frame
separate from centered CAM coordinates and record unknown physical registration.
For a mode change, save each final get_studio_state response and link it as
`studio_state` in the sequence. Verify its actual mode, stock shape and dimensions;
keep operation IDs in the same order as the plan and native validation.

Validate each project's CAM locally, then account for the complete feature set
across the sequence. A local validator flagging features belonging to another
setup must not cause duplicate inaccessible operations. Report both local results
and sequence coverage rather than changing the single-project validator to claim
cross-project validation. Use verified native stock loading to carry material
between setups; independent raw-blank previews do not prove carry-over. Inspect completed stock and the previous setup's
finished features, support lands and adjacent fixture clearance.

Load the preceding native stock before the next simulation. Do not add diagnostic
clearing to the physical CAM proposal merely to remove an independent preview blank.

Prefer suitable planar pockets and matched drilling for simple features. Native
2D drill operations may use verified circular vectors if the 3D blind-hole path
is unsupported; verify actual tip/full-diameter depths and catalog point geometry.
Do not silently substitute flat pockets for conical drill tips or use hypothetical
tools without labeling their procurement/geometry assumptions.

The setup guide must consume the same sequence record: which stock state, pose,
contact faces, datum and project are relevant at each step. Label CAD placement versus captured native stock. Source-target geometry is an
orientation reference, not evidence that a toolpath removed that material. Fixture models
with inferred dimensions explain orientation but do not certify fit or clearance.

## Recess access across setups

Check recessed walls, shoulders and negative draft separately from the outer
silhouette. Facing-away normals and occlusion flag possible inaccessible material;
normal direction alone does not establish cutter, shank or holder access. Do not
assign a hidden region to a whole-model height-field finish without checking its
approach. A convincing overview can conceal substantial uncut stock underneath
a projecting edge.

First check whether an already planned re-clamping pose exposes the region. A
feature that looks triangular or curved from one side may become a planar pocket
with constant-section walls along another tool axis. Use a local pocket/profile
when that geometry permits it; an undercut in one pose does not inherently require
rotary machining or another fixture. Keep each mirrored/repeated recess explicit
in the inventory and associate its actual cutting operations with the exposed pose.

Derive the removal boundary from the exact floor/edges in that pose. Include a
small overlap into verified cleared space where needed for cutter-radius access
at an open endpoint; a boundary ending exactly at the apparent tip can leave a
cusp. Preserve adjoining walls and root blends, check internal radii against the
cutter, and distinguish removing the main residual wedge from finishing a tighter
corner. Inspect the local completed stock against the corresponding CAD faces.

## Automatic HTML handoff

For more than one physical setup, write `output/guide-plan.json` and call
`build_setup_guide(plan_path=<absolute JSON>, path=<new absolute output/guide.html>)`
before handoff, without asking the user to request a guide. Use the shared renderer. Author JSON and CAD assets, not HTML/CSS/JavaScript;
do not fork the page layout for an evaluation. The persistent CAD-view selector
switches between captured cumulative stock and wireframe blank/finished target.
Include every setup and any final return for release, in actual physical order. Explain the turn/flip,
surviving contact/grip lands, retained tabs, datum to re-establish, suitable
probing accessory and its assumptions, and which saved project/operations to use.
Link the HTML in the final answer. A guide never changes incomplete CAM to complete.

For every machining-result/setup step, place actual completed stock screenshots
beside its interactive native-stock view inside the HTML, with the saved project and
inspection record. Reuse final-critique captures from matching useful views; this
does not require simulating every individual operation again. Pure handling steps
need no new simulation. Missing/uncompleted evidence must be explicitly marked,
never replaced by nominal CAD or a screenshot from another setup. Include links to the source STEP and native snapshots. Use the actual rigid poses
and fixture assets, with one physical result record per setup; the builder adds
incoming/result/lift/re-seat views. It requires verified loading of the preceding
snapshot before calling the native sequence cumulative. Without native snapshots,
keep orientation-only placement and explicitly identify the missing progression.
Do not substitute the finished target for intermediate stock.

The launcher supplies `input/makera-fixture.json` and its provenance separately
from case-specific assets. Read compact `makera-fixture-info.json` for heights,
grip and part bounds, and `makera-fixture-source.json` for provenance; do not load
mesh vertex arrays into model context. Reuse these schematic fixtures, or adapt an output copy
for the actual holding method (custom cradle, jaws or clamps); show contact/support
lands and datum, not a generic vise that the plan does not actually use. State
unknown fit/dimensions. Include every physical setup and reuse actual simulation
PNG comparisons beside the 3D view. No new simulation is needed for placement.

Add `native_stock` to the final placement plan as documented in [native stock](native-stock.md).
Handling steps automatically carry the preceding native material state.

The renderer adjusts jaw spacing from `grip_width_mm` relative to the fixture's
`nominal_grip_mm`. Do not also bake that opening into the jaw vertices unless
you update the nominal grip accordingly; otherwise the illustrated gap doubles.

Orientation-only plan fields (paths are relative to the output plan):

```json
{
  "title": "Setup sequence", "units": "mm", "source_sha256": "<source hash>",
  "placement_model_file": "../input/input.step", "placement_model_scale": 1,
  "fixture_mesh_file": "../input/makera-fixture.json",
  "steps": [{
    "id": "a", "title": "First setup", "phase": "Top", "datum": "Surviving reference faces",
    "instructions": ["Explain seating, clamping, turn and re-referencing."],
    "contact_description": "Name supported lands and jaw/clamp contact faces",
    "project": "setup-a.mks", "fixture_mode": "vise", "stock_mm": {"length": 60, "width": 40, "height": 20},
    "part_to_cam_column_major": [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
    "part_to_fixture_column_major": [1,0,0,0,0,1,0,0,0,0,1,0,0,0,22,1],
    "top_z_mm": 32, "grip_width_mm": 60,
    "evidence": [
      {"role": "cad_image", "path": "a-cad.png", "label": "CAD in actual pose"},
      {"role": "stock_image", "path": "a-stock.png", "label": "Completed native preview"}
    ]
  }]
}
```

Replace example values with the actual saved geometry/pose/stock and chosen fixture.
The model scale is baked once into display vertices; both per-step matrices must
then be rigid, acting on those scaled source coordinates. Derive part-to-CAM from
the actual native source matrix by removing only its uniform scale from the 3x3
rotation. Record the separate fixture placement/registration. For stock centered
in CAM, placement at support height adds support+stock-height/2 to CAM Z; another
fixture arrangement needs its own verified transform. The builder derives the
wireframe blank from these two frames. It labels the finished target as an
orientation reference, not a partially carved or simulated stock state.

This mode supports rectangular stock envelopes and requires Python/build123d to
tessellate the STEP. Omit `sequence_path`; reconcile explicit matrices and captures
against setup-sequence.json yourself. The existing stage-mesh mode remains suitable
for supplied nominal stage assets/rotary fixtures. Multi-setup image-only plans
are rejected. On generation failure retain the plan and report the gap rather than
silently dropping fixture placement. Native stock lineage is checked separately;
fixture fit, holding forces and physical probe registration are not certified.

Choose the probing workflow by accessory and material. An ordinary Z/leveling
probe, conductive probe rod and 3D touch probe are not interchangeable. Do not
probe missing stock or hidden faces; do not infer mechanical squareness from a
height map. Never operate a machine or probe automatically while preparing a
software evaluation or setup guide.

For each re-reference, name an accessible surviving face/land or bore and its
expected coordinate/offset in the saved setup. Keep stock-top cutting depths,
centered native CAM coordinates and fixture coordinates distinct. Touching a
finished face does not make it the existing job's Z=0; explain the offset rather
than silently changing the work origin. Probe markers locate contact on solid
material; bore-centering and stylus-radius compensation are separate instructions.
