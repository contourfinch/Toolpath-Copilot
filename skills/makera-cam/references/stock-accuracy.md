# Stock accuracy in the guide

For complete STEP proposals [analyze_stock_clusters](stock-clusters.md) produces this comparison and the focused review together. Use the immutable input STEP and the final completed cumulative native stock.
`compare_stock_to_model` voxelizes the STEP on the native stock lattice using its
saved engine-to-source transform. It does not convert stock to STEP or align the
result by a best fit. The tool is offline and does not attach to Studio.

## Prepare the comparison

Finish the physical setup order and `native_stock` snapshot chain in the guide
plan. Keep the original STEP, every snapshot manifest and its compressed columns.
Reusing images, a single setup on a fresh blank or a nominal target mesh does not
establish a cumulative result. See [native stock](native-stock.md).

Use the SHA-256 of the immutable STEP returned as `source_sha256` by the stock export. A single unscaled setup can omit `source_sha256` or `units` for comparison only. The tool derives missing fields from the actual STEP and native millimetre convention, checks the snapshot independently and returns `inferred_plan_fields`. Preserve the full fields in setup guides. Any conflicting supplied value, changed STEP or wrong operation order must be corrected at its source.

A minimal explicit comparison plan has this shape.

```json
{
  "units": "mm",
  "source_sha256": "<original STEP SHA-256>",
  "steps": [{"id":"top","operation_ids":["<cut 1 ID>","<cut 2 ID>"]}],
  "native_stock": {"results":[{"after_step":"top","snapshot_file":"final-stock.json"}]}
}
```

Write a scope JSON beside the output. Coordinates are millimetres in the scaled
source frame, before CAM placement. Use the machining scope agreed for the task;
record the evaluated region and every excluded holding-stock or tab region.
The region must contain the entire target. Masks suppress only stock outside
the target, so they cannot erase overcut into the part.

```json
{
  "id": "part-region-v1",
  "label": "Part region; holding stock and tabs excluded",
  "excluded": ["Outer holding stock", "Saved tab boxes"],
  "roi_bounds_mm": {"min": [-21, -16, -1], "max": [21, 16, 11]},
  "exclude_boxes_mm": [
    {"min": [19, -2, 0], "max": [25, 2, 2]}
  ]
}
```

The numbers above illustrate the format, not a default model or exclusion.
Omit `roi_bounds_mm` to evaluate the full blank. Do not mask all material outside
the CAD: filled holes and unfinished pockets are excess material. Retain the raw
full-blank volumes and excluded volume in the saved analysis. Across benchmark
strategies, use the same region and reporting threshold and disclose grid-pitch
differences. Upsampling cannot recover detail absent from the native simulation.
Above one billion lattice cells the comparison measures the engine-axis window
around `roi_bounds_mm`. Scoped scores are unchanged. Cropping makes finished-part IoU and release unavailable. See `provenance.lattice_crop`.

Mixed rotary/3-axis processes cannot carry native stock across modes. Export one
unseeded result per stage and combine them in the guide plan:

```json
"native_stock": {
  "combination": "independent_stage_intersection",
  "blank_stage": "rotary",
  "results": [
    {"after_step": "end", "snapshot_file": "end-stock.json"},
    {"after_step": "rotary", "snapshot_file": "rotary-stock.json"}
  ]
}
```

`blank_stage` names the stage whose blank is the physical blank (the rotary
cylinder). Removal is subtractive. The comparison therefore intersects all stage
results, and the guide shows each setup's stock as the physical blank intersected
with the results so far. Every preview blank must enclose the physical blank, or
the comparison fails. Earlier stages are resampled at their nearest native column,
so expect up to one cell of error at stage boundaries. Use this plan for both
`compare_stock_to_model` and `build_setup_guide`.

## Compare and build

Call `analyze_stock_clusters` for complete proposals or `compare_stock_to_model` for accuracy alone. Both use these absolute paths.

```json
{
  "plan_path": "<output>/guide-plan.json",
  "source_step_path": "<input>/input.step",
  "scope_path": "<output>/accuracy-scope.json",
  "output_directory": "<output>/accuracy-v01",
  "tolerance_mm": 0.2
}
```

The output directory must be new. The tool saves `metrics.json`, the overlay
geometry and a standalone interactive overlay. It verifies source identity,
settled endpoints and ordered snapshot/seed lineage. A changed input requires a
new analysis; do not copy old scores into a new proposal.

Add the returned `stock_accuracy` fields to the guide plan, with file paths
relative to that plan or absolute paths:

```json
"stock_accuracy": {
  "metrics_file": "accuracy-v01/metrics.json",
  "overlay_file": "accuracy-v01/overlay.html"
}
```

Call `build_setup_guide` with the updated plan and a new HTML path. The guide
embeds the Accuracy view, including layer switches, standard views and sections;
the result remains usable as one offline HTML file. Use the shared tool/template
instead of writing an analysis page per job.

## Read the result

Show both IoUs and a separate release result. Supply `tabs` to either tool using
the exact axis, side and bounds from the retention report. Only these explicit
boxes outside the target define virtual cuts. Keep the same boxes in the
scope exclusions when omitting planned tabs from scoped IoU.

- `scoped_iou` (legacy `iou`) measures overlap within the declared review area.
- `finished_part_iou` uses the full grid after the virtual cuts. Retain all
  six-connected stock components that overlap the target. Missing CAD always
  counts. Detached waste drops out even when it lies inside the scope.
- For `finished_part_basis=estimated`, always label the number an **estimate**.
  The part still connects to surrounding stock. Protect the intersection of
  three filled CAD silhouettes expanded by one grid cell. Excess reachable
  from the outer blank beyond that guard is treated as waste. This heuristic
  can hide errors near contacts. Inspect orange in **Show difference** and
  review the original blue scoped excess before drawing conclusions.
- Report `release.status` independently. Only `released_on_grid` passes the
  virtual check. No tabs supplied or a cropped grid means unverified. A high
  score cannot clear a failed release, blocked passage or gouge.

Show scoped excess material, overcut, surface P95, surface fraction within the
reporting distance, native grid pitch and scope. Blue is excess, red is overcut,
and gray is excluded stock. Surface measurements cover eligible voxel surfaces;
the saved report records their coverage and sampling limitations. The default
0.2 mm reporting distance is not a machining acceptance tolerance. Simulation
transfer adjustments are recorded separately.

Inspect localized discrepancies in the overlay before changing CAM. Distinguish
sampling at the native pitch from a meaningful missing cut or gouge. Keep the
task's existing repair budget and completion requirements. Missing or unsupported
native stock produces unavailable accuracy, never an invented zero error.

## Local diagnostic evidence

Use the existing comparison and stock tools to answer a concrete discrepancy:

| Question | Useful evidence | Limit |
|---|---|---|
| Where is excess or missing material? | `compare_stock_to_model` overlay, source-frame sections and located extrema | A high global score can hide a small damaged face; inspect the marked region. |
| Which pass first changes this region? | Ordered-prefix snapshots; `compare_simulation_stock` for a verified same-setup before/after pair | Different poses need source-frame correspondence, not direct column subtraction. |
| Is a plane locally flat? | `inspect_planar_stock` with actual coplanar CAD face coverage | A deeper wall can supply a first hit. Read censoring and multiple-run counts. |
| Does this tab reach retained waste? | `inspect_stock_connection` inside its own local corridor | Other bridges inside the ROI can supply an alternate route. No strength certificate. |
| What does CAD/native material look like through this region? | `inspect_stock_sections` at explicit source-frame planes | Zero-thickness sampled sections; areas are not error volumes. |

Read [targeted stock inspections](stock-inspections.md) for query schemas and
interpretation. Prefer these tools to a new per-job plot script. The offline
`makera_planning.native_stock.read_snapshot` / `sample_native_points` helpers
remain available for a diagnostic outside their supported scope.

For a plane map, use actual CAD face coverage and distinguish intended recesses
from gouges. A ray through an inside wall may meet a different part surface;
identify the local surface interval rather than taking an arbitrary first hit as
that wall. Report out-of-range searches as censored, not zero deviation. Optional
heatmaps or connectivity sections should display the recorded stock, with units,
source axes and sampling stated; do not write a second stock-removal simulator.

Compare a suspect source-frame region before and after a cardinal stock transfer
before changing CAM. Reindexing/resampling and reported `reload_adjustment` can
change narrow air gaps. Locate the changed samples and retain the recorded added
volume; a nonzero adjustment does not explain an unrelated gouge. Keep transfer
uncertainty separate from cutter access, finite-radius residuals and actual cuts.
