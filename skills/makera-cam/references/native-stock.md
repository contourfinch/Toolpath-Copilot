# Native stock across physical setups

Use completed Makera stock for the final 3D guide. The bridge exports native
material intervals; it does not estimate cuts from the finished target or cutter
access. Keep the workholding plan and immutable target separate from this evidence.

## Combined preview and prefix reuse

Prefer simulate_setup for rectangular STEP projects. The returned snapshot_files are the ordered manifests through the completed setup. For an incoming setup use incoming_stock_path and a new snapshot_path. Supply image_path and the numeric camera for a matched stock view. Verify the same stock pitch and placement. Do not repeat the individual load, finish, export or capture steps below after success.

When intentionally iterating a long setup from the original blank, use a stable absolute cache_directory instead of snapshot_path on the first run and revisions. The bridge automatically prepares the longest verified prefix and checkpoints the remaining cuts. Supply the entire new ordered list each time. Check reused_count in cache and simulated_path_ids. A disk-only full hit has live_preview=false. Requesting a camera or picture on a full hit needs actual playback. Never use a blank cache instead of incoming stock. For a short one-off setup use snapshot_path. Keep all manifests for the guide. Never reuse a snapshot by filename alone.

## Individual controls for simulation, export and continuation

1. Use one immutable, already scaled source STEP for every setup/project. Keep its
   bytes unchanged. Orient imported models with native rigid transforms before CAM.
2. Save the project. Run `simulation_start` with that setup's complete ordered
   `path_ids`, or its next contiguous group after loading a verified checkpoint.
   Start playback, wait for `engine.running` before seeking, and wait
   for a settled endpoint with `completion_evidence`. Critique stock against CAD
   and capture useful stock-only views as described in [inspection](inspection.md).
3. Before exiting Preview or disconnecting, call `simulation_export_stock`:

   ```json
   {"path":"<absolute output>/top-stock.json",
    "source_step_path":"<absolute input>/part.step"}
   ```

   It writes a new JSON manifest and companion `.columns.bin.gz`. Keep both.
   When several STEP model groups exist, supply the `model_id` of the common
   source part, not the carrier reference. The manifest binds native columns,
   completion, operation IDs, source hash and the model's actual coordinate frame.
4. Exit Preview, select the next Top/Bottom setup or open the next saved side
   project with a new backup. Finish placement, stock configuration and CAM first.
   Call `simulation_load_stock` with the preceding snapshot's `path`, the same
   `source_step_path` and, if needed, the target part's `model_id`.
5. Start the next simulation at the returned pitch, without changing its project,
   pose, stock or setup after loading. Export its completed stock before leaving
   Preview. The export verifies the initialized native bytes against the prepared
   saved-stock hash. Continue in physical order; do not insert redundant cuts just
   to clear a fresh preview blank.

Export requires a simulation started and observed through this bridge connection;
an earlier screenshot or a preview completed before attachment is insufficient.
Loading stages stock for the **next** simulation only. It is not saved in `.mks`
and must be repeated after reconnecting, reopening or restarting a preview.

For repeated work within one setup, optionally use `simulation_cache`:
`prepare` with the full ordered plan restores its longest valid prefix;
simulate a remaining operation or group with the existing tools, then
`checkpoint` through its last ID. Exit Preview and prepare again before the
next group. This is an optimization, not a requirement to simulate every edit.
Use ordinary full simulation when cheaper. An all-hit result supplies ordered
`snapshot_files` for the guide and a final snapshot on disk, not a
live Preview. If a short preview finishes with an inconsistent slider endpoint,
do not cache it; use ordinary full simulation rather than retrying unchanged.
See [cache scope and limits](../../../docs/stock-carryover.md#optional-simulation-cache).

## Final guide data

For final stock-versus-CAD measurements, use `compare_stock_to_model` and attach
the returned `stock_accuracy` to the guide plan. See [stock accuracy](stock-accuracy.md)
for the scope JSON, exclusion masks and embedded Accuracy view. This is separate
from the before/after removal-volume diagnostic below.

For a specific rough-to-finish question, export the incoming stock, reload it
in the same setup, simulate the selected finish and export its stock. Call
`compare_simulation_stock` with `before_path` and `after_path`. The report
gives removed volume and a source-STEP location to inspect. Its thickness
estimate measures distance to air in the incoming stock on the reported grid.
Thin wall skins and sparse features warrant a local section. Instantaneous tool
engagement also depends on the cutter shape and the order of its moves.

Keep the placement STEP, matching `source_sha256`, fixture mesh and actual rigid
per-setup CAM/fixture poses from the setup plan. Add one result per physical
setup, in the same order as `steps`, using actual operation IDs:

```json
"native_stock": {
  "display_pitch_mm": 0.2,
  "results": [
    {"after_step":"top", "snapshot_file":"top-stock.json"},
    {"after_step":"bottom", "snapshot_file":"bottom-stock.json"}
  ]
}
```

For cached/incremental results, replace a setup's `snapshot_file` with
`snapshot_files: ["rough-stock.json", "finish-stock.json"]`, listing every
checkpoint in order through that setup's final result. Their actual completed
operation groups must concatenate to the step's complete `operation_ids`.
The first checkpoint starts from the blank; each subsequent checkpoint, including
the first on Bottom, must have loaded its immediate predecessor. Whole-setup
exports and checkpoint chains can be mixed; no replay is needed just for the guide.

Use `simulation_cache prepare` to check current CAM fingerprints before reusing
cached stock. The offline guide validates saved source/payload hashes, operation
coverage and seed lineage; it does not inspect live Studio settings. For cached
`native_evidence`, inspection records retain logical setup `path_ids`, the actual
last-suffix `simulation_state`, and `stock_snapshot` naming that final manifest
relative to the inspection file. Do not invent a whole-setup completion witness.

Snapshot paths resolve beside the guide plan. The builder derives each stock's
source frame from its manifest, validates completed operations and the preceding
snapshot's verified load, and adds incoming/result/lift/re-seat views. Supply only
the physical setup records; do not duplicate those handling phases. Keep actual
PNG captures and `native_evidence` bindings beside the interactive stock. Build
the single final guide from these files after the inspection records are finalized.

Use `native_stock` for completed simulations; do not manufacture nominal
intermediate STEP files or removal intents to imitate the simulation.
If native stock is unavailable, use orientation-only placement in the final guide
and identify the missing stock progression.
PCB copper/coating stages still use [pcb_stock](pcb-guide.md).

## Supported scope

The pinned build supports ordinary rectangular 3-axis stock, the same physical
blank, and rigid cardinal setup rotations. Top/Bottom in one project already
share a native world frame; the tool determines the transform, so do not add a
manual flip. A side project that changes the vertical axis conservatively samples
the saved material at the native pitch before re-encoding its columns. It never
uses the target to invent removed volume.

Makera stores at most 20 material intervals per column. If reorientation exceeds
that limit, conversion can fill the smallest air gaps up to two native grid cells;
added volume and maximum gap are reported in `reload_adjustment`. Larger gaps
fail rather than dropping solid material. An explicit `max_reorientation_gap_mm`
can permit a larger conservative conversion after reviewing its fidelity; zero
forbids gap filling. Report this added material separately from machining errors.
Same-axis transfers preserve continuous
native interval endpoints. Only the guide display is resampled at its display pitch.

Rotary projects with cylindrical stock support export only. The snapshot records
`stock_mode: "rotary"`. Its native grid is the axis-aligned stock box: engine X
runs along the rotary axis and the columns span the diameter. Use it for final
stock and comparison with `compare_stock_to_model`. Loading rotary stock, or
carrying stock between a 3-axis setup and a rotary setup, is unsupported. For mixed
processes, combine independent stage exports instead; see
[stock accuracy](stock-accuracy.md).

Arbitrary angles, changed blanks, rotary reload and native coating simulation are
outside this contract. A completed simulation establishes completion, not acceptable
finish, sound tabs, fixture stiffness or physical machine clearance.
