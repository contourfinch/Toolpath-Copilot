# Final STEP review by region

For a complete STEP proposal, call `analyze_stock_clusters` once per final
revision. It produces the same accuracy metrics, overlay and `stock_accuracy`
guide fields as `compare_stock_to_model`. Do not run both for the same stock.
Report [both IoUs and the separate release check](stock-accuracy.md#read-the-result).
Keep the estimate label on a connected part. Cluster volumes use the original
scope so estimated waste cannot suppress a release blocker.
## Select the evidence

Read release, tab checks and skipped or blocked passages independently. The
default `actionable` view pages numeric findings, including individual family
members. Use `list_stock_clusters` with the same report_path, view, offset,
limit and any kind or priority filter. Follow next_offset to cover required
IDs. `view=all` includes summary rows. Older reports return all. The C ranking
is capped at 64. Check screened counts and triage.preview_risks in the whole
model. V previews lack full measurements. Flag uncertainty when evidence runs out.

- Account for every required ID, including release or passage blockers, deep
  missing material, potential thin edge loss and declared functional areas.
  Report every affected feature even when one picture explains a repeated pattern.
- `triage.inspect_ids` is an optional selection of representative sections.
  Choose any relevant IDs or skip optional images when the evidence is clear.
  Neither an empty list nor high IoU establishes success.
- `telemetry` covers the report across all pages. Detected counts include
  ranked C findings and V previews after screening. Actionable, summarized
  and inspected counts and distributions refer only to C findings. Depth
  statistics describe the distribution of per-finding sampled P95 and maximum
  distances. Percentiles use nearest rank. Unsigned long and short axes
  within 15 degrees of a scaled STEP axis count toward X, Y or Z. Others are
  oblique or unknown when unstable. These measurements carry no instructions.
- Inspected means a verified MCP section image was requested successfully.
  Uninspected IDs may have been reviewed numerically. Traces count separately.
  If useful, `list_stock_clusters(include_telemetry_ids=true,report_path=...)`
  also returns inspected_ids, uninspected_ids and traced_ids. Missing or
  partial history cannot establish what was reviewed.
- For unaccepted excess cores use per-report nearest-rank P90 volume including
  ties. Also review sampled P95 depth at least three times the larger of pitch
  and screen, long ridges (at least 15 widths and 30 pitches), cylinder-related
  rings, and recurring patterns. Do not rank gouges or blockers by this cutoff.
  Compare triage.excess_core_volume.summary_mm3 with eligible_mm3 per report.
  If distributed leftovers could change a feature verdict, check the largest
  summary ID and related regions before closing review. A high campaign-wide
  share can hide a poor individual result. Shallow variation and accepted
  excess generally stay in the human report.
- Set `functional:true` on regions for fits, seals, critical walls or other
  known contact features. Use unique labels. Supply known cutter_axis,
  feed_direction and previous_pass_direction as nonzero scaled STEP vectors.
  Never guess movement from a setup name. Bounds overlap is a hint only.
- Each inspection includes spread in X/Y/Z, principal directions, oriented
  spans and standard deviations, shape and box fill. Compare a sheet's short
  axis with the surface normal and a ridge's long axis with the boundary or
  known motion. Angles ignore sign. Local normals may change on curves.
  Unstable axes are omitted from alignment. A sampled box can underestimate
  extent. Check P95 and peak distance separately. A broad thin sheet on a fit
  matters even at one grid layer. A ridge near a pass can suggest a step or
  boundary issue. Confirm in sections and path traces before changing CAM.
- Families require a matching candidate face, class, regions, operations and
  similar size, depth and stable orientations. Three similar members promote
  a recurring pattern. Family grouping never changes either IoU or release.

For a measurement-only request, keep using the requested tool. No Studio
connection is needed for review. Keep native simulations at the requested pitch.

Use the [accuracy plan and scope](stock-accuracy.md), ordered snapshots and
immutable STEP. The required absolute paths are `plan_path`, `source_step_path`,
`scope_path` and a new `output_directory`. Add applicable fields as below.
All coordinates are millimetres in the scaled source frame. Example values
illustrate the format only.

```json
{
  "tabs": [{"axis":"x","side":1,"bounds_mm":{"min":[9,-2,-1],"max":[15,2,1]}}],
  "passages": [{"label":"F03 through portion","axis":"x","center_mm":[5,0],
                "diameter_mm":2.5,"interval_mm":[-10,10]}],
  "regions": [{"label":"F03","bounds_mm":{"min":[-10,2,-3],"max":[10,8,3]},
               "operation_ids":["real-generated-id"]}],
  "auto_passages":true,"screen_mm":0.2,"min_core_mm3":0.01,"limit":24
}
```

- Copy only axis, side (−1 or 1) and bounds_mm for **every** planned rectangular
  tab from the actual retention plan. Tab boxes are separate from scope exclusions.
  Never enlarge them to hide waste or treat an arbitrary excluded box as a tab.
  Keep nonrectangular, tapered or pre-modeled tabs without an original target
  and defensible cut boxes on the existing local inspection workflow. Record
  missing release evidence explicitly.
- Specify important through portions separately from their wider recesses.
  `center_mm` follows the two remaining XYZ axes in order (for X use Y,Z).
  `interval_mm` is the ordered axial extent to check. The whole sampled disk
  must be empty in CAD. Scope masks and accepted recesses never waive this test.
  Automatic discovery covers straight cardinal cylindrical corridors through
  the target. It can miss blind, angled or stepped features, and a partially
  filled passage may still fail its intended fit. Review skipped counts and
  inspect ambiguous openings with local sections.
- Region labels and operation IDs link findings to the plan by bounds overlap.
  Supply `accepted_excess_reason` only for an explicitly accepted deviation
  inside that precise region. It labels fully enclosed excess cores only.
  It cannot suppress gouges, blocked passages, or retention failures.
- Read `release` first. All tabs must reach waste before removal. After cutting
  only the explicit tab boxes outside the CAD, verify one intact target, no
  remaining path to outer waste and an unobstructed straight exit in an actual
  available direction. Check `straight_exit_vectors_source` against the fixture.
  The grid cannot certify strength or clearance during actual handling. A cropped
  grid cannot establish full release. Detached stock stays in the original metrics.
- Check every blocker, deep missing core, unexplained large excess, functional
  surface and repeated defect. Raw clusters use face connectivity. Thresholding
  distance from the CAD surface separates deeper regions joined by thin skins.
  For touching lobes, optionally set `split_neck_mm` to a physical neck width.
  This requests marker watershed on individual cores up to four million cells
  in their padded local box, with 2–32 interior seeds. Unresolved regions stay
  together. Large-blank streaming summaries omit this refinement.
  Missing centers far from surviving stock can indicate thin edge loss. Screen
  distances and minimum volumes are triage settings, never acceptance tolerances.
  Regions can overlap. Use original metrics for totals. Check screened counts and
  `additional_findings` before relying on the shortlist (limit 1–64). Summarize
  shallow finish variation together after ruling out fit, thin wall or edge damage.
- For independent findings from one report call `inspect_stock_clusters` with
  the absolute report_path and 1–6 unique cluster_ids. Images follow request order.
  A changed or missing image fails the batch. Resolve the report mismatch before use.
- For a finding call `inspect_stock_cluster` with `report_path` (absolute
  clusters.json) and `cluster_id` such as C003. Read the focused sections,
  bounds, source face votes and planned operations. Resolve face identities in
  the active Studio model. Confirm on adjacent sections or signed face maps as
  needed. Matching STEP faces are candidates, not selection IDs or proof of cause.
- `trace_stock_cluster` uses the same arguments. It tracks up to 4096 region
  samples through the exact saved setup or checkpoint sequence. Report the first
  changed interval and inspect any reappearance or transfer adjustment. Multiple
  path IDs in one interval cannot identify a single culprit. Use targeted prefix
  replay only when necessary and authorized. For persistent excess check the
  assigned operations, access, boundaries and depth. For missing stock replace
  the cause before replay. Do not cut deeper to repair missing material.

Open **All clusters** to locate screened regions on the original STEP.
Gold shows the selection and the ring marks the point used by the sections.
**Selected on part** keeps the surrounding geometry and **Isolate** fits
only the cluster. C IDs are ranked findings for inspection and tracing.
V IDs are extra visual previews beyond the ranked limit. Screening still
applies, and the map uses sampled points. Do not infer totals from it.

Preserve clusters.json, cluster-samples.npz, clusters.html, its PNGs, the normal
accuracy files and snapshots together. Link clusters.html in review.md, record
release, affected IDs, unresolved checks and any repairs in inspection.json,
then follow the existing critique budget and verdict rules. Missing evidence
does not establish success. Do not rewrite the evaluation scope to improve a score.
