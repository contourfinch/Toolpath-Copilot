# Targeted native-stock inspections

Use these offline MCP tools to investigate a specific stock discrepancy or a
required final-review question. Keep interactive edits within the user's requested
verification scope; running a simulation alone does not request these inspections.
They read saved completed native material and produce measurements and plots.
They do not attach to Studio, edit CAM, predict cuts or certify machining.

| Question | Tool | Select |
|---|---|---|
| Is a nominally flat face left proud, stepped or gouged? | `inspect_planar_stock` | Actual coplanar CAD faces, a bounded search along their outward normal, and any edge margin/ROI. |
| Does this particular tab still join the part to retained waste? | `inspect_stock_connection` | Bulk root and substantial waste anchors inside a corridor isolated from other bridges. |
| Where is excess/missing material in a pocket, thin feature or hidden region? | `inspect_stock_sections` | A source-frame plane and local U/V bounds through the suspected region. |

Prefer these shared tools over writing another per-job plotting script. The
whole-part `compare_stock_to_model` remains the global accuracy calculation;
sections are a cheaper local diagnostic, computed directly from CAD and native
material rather than the global viewer's capped displayed point cloud.

## Shared inputs and results

Every tool takes absolute `snapshot_path`, `source_step_path` and a **new**
`output_directory`. `pitch_mm` starts at the saved native pitch when omitted. Oversized planar overviews may use a coarser reported pitch. Up to eight
queries may share one call. They require a settled, witnessed endpoint, intact
snapshot/column hashes, the exact STEP used for export, verified seed readback
when present, and consistent rigid source/native frames. A standalone snapshot
does not independently validate the preceding setup chain or physical re-clamping.
It also does not reconstruct the intersection of independent rotary/3-axis
stage exports; use the global comparison for that combined result and label any
single-stage local inspection accordingly.

All query coordinates are millimetres in that immutable STEP's source frame,
before CAM placement. Convert live native-world positions/normals using the
recorded model transform. A probe/job corner is not the source origin. Do not
relabel a different STEP or bypass a source-hash mismatch to reuse stock.
Scaled/sheared source frames are rejected.

Results include `report.json`, PNG diagrams, and full `NN.samples.npz` numerical
arrays. Read NPZ with `numpy.load(path, allow_pickle=False)`. The tool response
provides their absolute paths, bounded measurements, provenance and limitations;
the first PNG is also returned inline. Inspect it and the structured result
together, and open the remaining PNGs when a call contains multiple queries.
Reports retain query parameters,
source/native transforms, endpoint IDs, hashes, native/inspection pitches and
the actual sampled bounds. Partial boundary strips smaller than the selected
pitch are not silently counted as sampled. Inputs and CAM remain unchanged.

Plots supplement the native stock captures required by the guide/reference
contract. A local result does not replace full feature coverage or establish
whole-job completion. Preserve the existing correction budget and user scope.

## Planar faces

Supply `faces` entries with a label and either:

- `source_face_indices`: one-based BRep face indices in the saved STEP. These are
  **not** document-local Studio mesh/face IDs. Group only coplanar faces with the
  same outward normal.
- `plane`: `{origin_mm:[x,y,z], normal:[nx,ny,nz]}`. The tool finds matching CAD
  faces with that outward normal; actual face interiors, holes and recessed
  areas determine the mask. Optional `u_direction` must be perpendicular to the
  normal. Otherwise a deterministic local U/V frame is returned.

For example, the query shape below describes an illustrative top face; derive
its coordinates and ranges from the current model, rather than copying them:

```json
{
  "label": "Suspected top ledge",
  "plane": {"origin_mm": [0, 0, 5], "normal": [0, 0, 1]},
  "u_direction": [1, 0, 0],
  "uv_bounds_mm": [0, 0, 20, 10],
  "edge_margin_mm": 0.15,
  "search_outward_mm": 0.5,
  "search_inward_mm": 0.5,
  "depth_step_mm": 0.025,
  "reporting_distance_mm": 0.1
}
```

Positive first-material offsets indicate excess; negative offsets indicate a
first hit below the nominal face. The boundary lies between depth samples and
the native XY sampling can add orientation-dependent uncertainty. A finer
`depth_step_mm` does not recover detail absent from the native stock.

Read `measured_count`, all censored counts and `multiple_material_runs_count`.
Material already present at the outer search limit is censored excess, not an
exact height. No material found in the window is censored, not zero deviation.
Nominal points outside the snapshot blank are reported separately. A deeper
wall may supply a hit; identify that surface with a local section before treating
the first-hit map as the intended face. The reporting distance is not a user
acceptance tolerance. Retained tabs/waste coplanar with a protection model remain
inside its mask unless a documented ROI excludes them.

Trace an unexplained ledge/gouge through setup endpoints first. If necessary,
inspect ordered prefixes with the same source plane, U/V frame, margin and search
range. A later planar skim cannot restore material already removed.

## One connection at a time

Supply `connections` entries with `label`, `roi_bounds_mm`, `root_bounds_mm` and
`waste_bounds_mm`, each box containing `min`/`max` source XYZ. Anchor boxes must
be inside the ROI, disjoint at the sampled cells, and contain occupied material.
Use a root within substantial part material and waste that actually survives the
current setup. Do not put an anchor on a nominal tab tip and assume it is waste.

The search uses six-neighbour 3D occupied-cell connectivity within the ROI.
Optional `allowed_boxes_mm` restricts it to the union of supplied corridor boxes;
`exclude_boxes_mm` removes known alternate routes. Isolate each intended tab from
other tabs and remote waste paths. A broad connected component can hide a locally
severed bridge. Check the relevant height range and every machining pose that
could damage it, then check the release endpoint separately.

`connected` is true/false only when both anchors have sampled material. An empty
anchor produces null with `anchor_has_no_sampled_material`: check whether the
anchor is misplaced or its material was lost. This is not a passing retention
result. The diagram is one slice of the 3D calculation; dashed anchor outlines
are projections from outside that slice. Optional `slice_axis` and
`slice_position_mm` change only this illustration; its actual sampled coordinate
is recorded. Connectivity does not measure stiffness or guarantee a nominal
tab thickness. Sub-pitch ligaments and air gaps can be missed.

## Local accuracy sections

Supply `sections` entries with `label`, `plane`, optional perpendicular
`u_direction`, and `uv_bounds_mm:[umin,vmin,umax,vmax]`. The source frame may be
oblique to the saved native grid. The tool samples zero-thickness sections at
the same grid centres in the CAD and recorded stock: blue excess, red missing
CAD material, gray matching material. `deflection_mm` defaults to 0.015 for CAD
tessellation. Sample counts and areas are local planar measurements, not volumes
or whole-part IoU. Sections on an exact solid boundary have edge/parity ambiguity;
use a nearby interior section or the planar tool for a boundary-height question.

Keep the ROI small and relevant. A plane map/section is capped at 250,000 grid
cells, a connection at 2,000,000 cells, rays at 10,001 depth samples and each call
at 20,000,000 evaluated points. When planar pitch is omitted, an oversized face can return a coarser overview in whole multiples of the native spacing. Read `measurements[].pitch_mm`, the limitations and `provenance.adaptive_planar_sampling`. This never changes the simulation grid. Narrow the window and specify native pitch for a local defect. Explicit pitch is never coarsened. If it exceeds a limit, restrict `uv_bounds_mm` or split the query. Use identical spacing and regions for before/after comparisons.
