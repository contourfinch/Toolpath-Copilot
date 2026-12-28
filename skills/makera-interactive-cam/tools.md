# Interactive project tools

Start with `cam_project_status` and return to it after interruption. All relative project references resolve inside the session root. Native MCP tools require absolute paths. The selected STEP, brief, state, local versions and Git branches belong to one job.

## Playback analysis

The dashboard computes the screen automatically when a supported stock snapshot and complete saved motion are available. `cam_project_status` includes aggregate playback counts. In Playback analysis, pick a finding to jump to its peak. Dark marks above the plot show its occurrences. The arrows beside Peak step between them. Use `inspect_cam_playback` offline with these arguments.

- `{}` lists operations, their evidence status and counts of 1 mm intervals by color and entry. An entry can also be red, green or purple.
- `{"setup":"top","operation_id":"<id>","filter":"findings"}` ranks similar events by affected red travel intervals. Each finding includes a representative peak, estimated removal rate when available, event and distinct layer counts, and a possible change to investigate.
- `{"setup":"top","operation_id":"<id>","filter":"events","finding_id":"F001"}` returns the travel ranges, XY bounds and representative peaks for one finding. Omit finding_id for all red events in travel order. IDs are local to the operation and replay. Use zero-based offset and limit to page results.
- `{"setup":"top","operation_id":"<id>","filter":"entry","limit":5}` returns the five matching intervals with the most estimated removal. Substitute the setup and ID from the list. Interval filters are red (default), green, gray, purple, entry and all. Limit is 1–50, default 8.
- `{"setup":"top","operation_id":"<id>","interval":3788}` inspects travel from 3788 to 3789 mm directly. Indices start at zero. Check the historical flag before using an interval to advise on the current revision.

Each new contact after a discontinuity or at least two grid pitches of travel without removal counts as an entry. Motion can be lateral, ramp, plunge, rising or mixed. Axial is the peak height of a newly cut vertical band. For flat lateral cuts, radial_mm is equivalent width, calculated as removed volume divided by travel and peak axial depth, capped at cutter diameter. This average can mask short spikes and partial contact. The raw peak projected span (span_mm) is diagnostic only. Mixed moves, plunges, curved edges and unresolved depth have no equivalent width. Gray covers zero removal and negligible grid residuals at most one cubic grid cell in volume and 1% of a pitch in depth. Residuals stay in the volume record.

Consecutive red intervals form events, split at new contact, discontinuity, motion change or a change in lateral cutting level. A finding groups lateral events of the same kind whose XY bounds differ from a fixed representative by at most the largest of a cutter diameter, 1 mm or two grid pitches. Layers count distinct Studio Z levels with a tenth-pitch tolerance (minimum 0.0005 mm). Nonlevel events remain individual. Group by the flagged settings, axial depth or removal rate. Effective width remains visible on individual intervals and never creates a finding. Similarity indicates a possible recurring cause. Check the original motion and stock before proposing edits.

Green means the supported checks are within the matched recipe. Red means a known comparison exceeds the recipe. Purple means unresolved evidence in the absence of a known exceedance. Examples include an unmatched cutter or material, a ramp with unknown feed and curved edges. For flat lateral cuts, compare axial depth against nominal stepdown with a one-cell margin. Compare estimated removal rate against nominal feed × stepdown × stepover with a margin of nominal feed × stepdown × grid pitch. Width alone never determines color, even for full-width cuts. Use configured feed and RPM. Provide `configuration.flutes_by_tool` keyed by exact cutter ID only for verified flute counts. Otherwise use feed per revolution. These comparisons cannot certify safe loading.

Example patches for `update_cam_dashboard` follow. Omit unanswered fields. Each array replaces its prior contents. Read the previous list first.

```json
{
  "phase":"Plan",
  "setup":"top",
  "profile":{"machine":"Z1 Pro","cutters":["User-confirmed 3.175 mm flat, 12 mm usable reach"]},
  "configuration":{"material":"Maple","stock_mm":[80,60,15],"scope":"Top only","workholding":"Bonded backing","backing":"No penetration"},
  "preferences":{"mode":"collaborative","simulation":"phase","analysis":"ask","guide":"ask","optimization":"ask","priorities":["accuracy"],"trial_limit":1,"pause_at":["before finishing"]},
  "decision":"Preserve outside walls",
  "plan":["Clear open pocket","Finish pocket walls"],
  "features":[{"id":"F1","name":"Pocket","face_ids":[3,4],"critical":true,"requirement":"Preserve floor","operation_ids":[],"status":"planned"}],
  "risks":["Confirm wall access"],
  "next":"Confirm the proposed operation"
}
```

Project preferences override workshop defaults. `remember_cam_workshop` takes confirmed=true and a partial profile containing machine, cutters, materials, fixtures or preferences. Lists are strings and can include measured dimensions and catalog IDs. The optional profile.defaults object accepts the same structured choices as project preferences. Only persist user-approved defaults. Preserve existing workshop_defaults when replacing a list. Replace the whole named list after reading existing entries. Store no credentials.

## Revisions

- Use `checkpoint_cam_project` with message and optionally branch (new simple slug) or save_live. Always read the returned head. A checkpoint without a material change can reuse the existing commit.
- Use `compare_cam_revisions` with left and right from history (short Git hashes, HEAD or current). Report the two summaries in chat. Distinguish job-wide accuracy from setup travel.
- To restore, reconcile manual edits, preserve unsaved work and checkpoint first. Get explicit user direction. `restore_cam_revision` with revision and confirmed=true creates a new local branch. It changes disk state only. Use `open_project` with a new backup on a working copy of the returned .mks, confirm the live operation order and stock, and recheck evidence. Never discard work to resolve a dirty tree.
- Keep the entire project folder and hidden .git folder for backups. Git stores the STEP, native projects and structured state. Heavy artifacts, local configuration and the static dashboard are outside Git. Keep artifacts for historical inspection. Use refresh_template=true to reinstall viewer code. Missing stock requires recovering the matching stored artifact or an authorized new simulation.
- The model view supports face picking and highlight by source face IDs. The other tabs light up as evidence arrives. Use ISO and orthographic presets, drag, Shift-drag, wheel, opacity, sections and the timeline. Placement shows the original blank or a matched incoming Studio stock snapshot in that setup's pose, with a Before cut / After cut switch and labeled work origin. Use the dashboard/index.html#placement link for transfers. The dashed outline is the original stock. A datum can lie in cleared space. A placement view does not confirm workholding or a probe contact point. Simulation plays all available operation end states across setups. Studio snapshots and reconstructed intermediate stock are labeled separately. Playback analysis uses complete saved line pairs and the matching stock interval to estimate mm³ removed in each millimetre of displayed travel, preserving the short final interval. It omits missing and sampled motion. The marker follows a contributing cutter position with the end stock held fixed. No controller output, force or time is inferred. Studio clips, when captured, are separate entries. In Clusters, mark findings and export JSON in descending volume order. Pass the file in chat. Check its source and analysis identifiers against cam_project_status before using finding IDs.
