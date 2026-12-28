# Offline machining and tab planning

Use the shared `makera_planning` library through `propose_workholding` when new
modeled tabs are needed. Retention geometry is **tabs only**: no enclosing walls,
frame, carrier fingers, support blocks or webs. If the user already supplied or
accepted a tabbed STEP, use it unchanged instead of calling the planner again.
Preserve actual waste stock through machining boundaries and operation order;
do not turn stock or a guide illustration into additional machining-reference CAD.

The MCP call accepts `{request_path, output_directory}`: absolute paths to a JSON
request and a **new** output directory. It does not attach to Studio. Paths inside
the JSON resolve beside that request. Inputs and outputs use millimetres in the
**scaled source frame**, before any saved part-to-CAM rotation/translation. Hash
the immutable original STEP and apply the authorized `model_scale` exactly once.
Exported STEP assets already have that scale baked in; use scale 1 for them.

## Tab proposal

1. Honor the requested tab count, locations and dimensions. For a new automatic
   proposal, supply width, thickness (`height_mm`), outward `extension_mm`, root
   overlap and minimum root area. Extension is measured from the sampled part
   surface; it is not enlarged to reach a blank edge. The automatic sampler does
   not reproduce hand-marked sites; use the approved modeled tabs in that case.
2. Supply later tool/exit corridors in `setups[].access_windows` and
   `keepout_boxes`. The library excludes conflicting tab candidates and checks
   actual part-root sections. Windows are checks, not instructions to generate
   or cut a carrier. The library does not calculate strength or grain effects.
3. Review `status`, `cam_ready`, `issues`, root data and the XY/XZ preview.
   Check `access_preview` for newly obstructed regions in all three projections.
   `ok` means the computation ran. Missing access windows remain unchecked.
   Infeasible tabs are reported, without a fallback frame or other added geometry.
4. The artifacts are `tabs.step`, individual `tab-*.step`, the unchanged scaled
   target and `protection-reference.step` containing only part plus tabs. Select
   every relevant part/tab mesh for CAM. Keep the finished target immutable.
   Verify tip contact in actual remaining stock and preserve it with boundaries
   and operation order. Do not add walls or lengthen accepted tabs to fill a gap.

Request example (synthetic dimensions; use the task's actual values):

```json
{
  "units": "mm", "model_file": "input.step", "model_sha256": "<sha256>",
  "model_scale": 1,
  "stock_bounds_mm": {"min": [-20,-15,-8], "max": [20,15,8]},
  "constraints": {
    "width_mm": 3, "height_mm": 1.5, "extension_mm": 5,
    "root_overlap_mm": 0.75, "min_root_area_mm2": 3, "count": 4
  },
  "setups": [{"id": "side", "direction": "+x", "cutter_clearance_mm": 1,
    "access_windows": [{"id": "bore", "min": [8,-5,-3], "max": [20,5,3]}]}],
  "keepout_boxes": []
}
```

Legacy carrier constraints `rail_width_mm`, `rail_band_mm` and `max_span_mm` are
rejected. They must not silently activate or approximate a carrier workflow.
Directions: `+z`, `-z`, `+x`, `-x`, `+y`, `-y`. Windows and keepouts are
source-frame XYZ boxes. Windows expand perpendicular to their approach by
`cutter_clearance_mm`. Sampling defaults to 9 tangent positions and 3 heights;
`constraints.tangent_samples` (3..21) and `height_samples` (1..7) are optional.
The planner requires one target solid. It searches ±X, ±Y and ±Z. To restrict
attachment to feasible directions supply `constraints.directions`, for example
`["+x","-x","+y","-y"]`. Width and height span the two remaining XYZ axes in
order. Keep all six when viable. Protect fixture contacts, mating faces, entry,
exit and registration areas with explicit keepouts.

List actual `approaches` available for machining the exterior. Each direction
points from the part toward the spindle. Include the clearance cutter's diameter
and usable reach from that stock face. Do not count a side operation confined to
a bore as full access to the side. Setup windows remain separate hard exclusions.
Omitting approaches assumes +Z and −Z rays, omitting diameter assumes a ray,
and omitting reach assumes full travel. These assumptions require review.

Prefer broad, accessible exterior flats away from edges or a local silhouette
on curved parts, such as a sphere's equator for opposed vertical approaches.
Check the part before and after each flip. The planner tests sampled surface
crossings, a transverse waste route, exact CAD roots on a shortlist and the
newly blocked volume across approaches. A diameter uses a sampled flat-ended
cutter envelope. It scores access, dressing clearance, attachment area, flatness,
exposure and extension, then compares spaced, balanced groups for combined
obstruction. `combined_blocked_mm3` is a screen, not simulated residue.
Inspect alternatives in retention.json when a proposed location blocks a
feature or relies on stock that will be removed. Check `axial_only` contacts
for a practical waste path. The sampled score does not check the holder, actual
strength, full tool motion or all possible layouts. `cam_ready` indicates
exported geometry only. Verify [release on the final stock](stock-clusters.md).

## Planning records and final guide

Record holding contacts, tab dimensions and datums before CAM. After simulation,
export each setup's completed native stock and load it into the next setup,
following [native stock](native-stock.md). Save captures and verdicts during
inspection, then build the final guide from those records. Actual simulated
waste may appear in the guide; that does not authorize adding it to the STEP.
Do not write another stock-removal algorithm or custom HTML page per job.
