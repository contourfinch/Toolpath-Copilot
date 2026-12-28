# Stock across setups

simulation_export_stock saves completed native remaining material as a JSON
manifest and gzip-compressed dexel columns. simulation_load_stock initializes
the next preview with that material. The final guide uses these snapshots through
`native_stock`; it no longer estimates removal from machining intents.

The [agent contract](../skills/makera-cam/references/native-stock.md) covers call
order and guide fields. Export before exiting Preview or disconnecting. Load
after choosing and configuring the next setup, then start simulation without
changing its context. One immutable source STEP identifies the coordinate frame.
Loading affects simulation only, not saved CAM or physical machines. Stock is
not persisted inside `.mks`; retain both snapshot files for later reload.

## Optional simulation cache

`simulation_cache` adds checkpoints within one rectangular Top/Bottom setup.
It does not replace ordinary simulation or require a simulation after each edit.
Use it when an expensive unchanged prefix will be reused; a full run can be
cheaper for short jobs. It never recalculates CAM.

1. Save, exit Preview, then call `simulation_cache` with `action: "prepare"`,
   an absolute `cache_directory`, immutable `source_step_path`, source `model_id`,
   complete ordered `path_ids` and optional `grid_pitch_mm` (default 0.1).
2. The result gives `reused_count` and `remaining_path_ids`. A partial hit stages
   the last matching stock for the next simulation in this connection. A miss
   clears any prior staged seed, so simulation starts from the native blank.
3. Use existing start/play/seek/status tools on the next remaining operation,
   or a contiguous group of remaining operations. After witnessed completion,
   call `simulation_cache` with `action: "checkpoint"`, the same arguments and
   `through_path_id` naming the last completed operation.
4. Repeat exit/prepare/simulate/checkpoint as useful. Exporting every operation
   permits finer reuse; exporting a group reduces startup, transfer and storage
   overhead. An all-hit result returns the final snapshot on disk and starts no
   live Preview. For a live review, use `simulation_load_stock` on an earlier
   checkpoint and simulate its suffix, or use ordinary full simulation.

Hashes combine canonical native operation JSON (including embedded cutter,
feed/depth/allowance and selected-face settings) with selected geometry,
transforms and owned generated output buffers. They roll over stock, source
frame, setup, source-file hash, engine builds and pitch. Names, path visibility,
processing time and camera state are excluded. Unreferenced imports do not
invalidate previous operations. Reordering or changing an earlier input
invalidates its suffix. Geometry hashes use the pinned native tessellation and
generated buffers, not only object IDs or bounding boxes; unknown dependencies
fail rather than being ignored. Save/reimport may change IDs and conservatively
miss the cache. Fresh output is still the caller's responsibility.

Each checkpoint retains a full compressed stock snapshot and a small
`<prefix hash>.cache.json` index. Payload/manifest hashes, completed simulation
inputs and verified preceding-stock seed history are checked before reuse.
Corrupt or absent checkpoints fall back to an earlier valid prefix. There is
no automatic eviction; delete an unused cache directory when finished. Native
snapshots are bounded to 4 GiB of uncompressed columns; capture, transfer,
reload and readback hold additional full-size copies and can require several
times that amount of available RAM. This is a size ceiling, not a memory budget.
Larger grids are rejected before cached simulation; ordinary simulation remains
available. Do not
change project, stock, source, pose, setup or operations between prepare and
simulation. Loading and preparation are not persisted across reconnects.

This first version begins from a fresh native blank in one setup; it cannot
start its root checkpoint from an external preceding-setup snapshot and refuses
to discard an already staged external seed. Stock
manifests truthfully record only the operations simulated in that session;
the cache index records cumulative history. `prepare` also returns ordered
`snapshot_files` for the valid prefix. An all-hit chain can be supplied directly
to the guide; a partial hit still needs its remaining operations simulated.
The guide accepts ordered exported checkpoint chains across setups too, including
manually exported groups loaded from the preceding setup. This does not add
external-root support to `simulation_cache` itself.

In `native_stock.results`, use either `snapshot_file` for a whole-setup export
or `snapshot_files` for an ordered chain. The guide checks every payload and
witnessed endpoint, exact operation coverage without gaps/repeats, stable frames
within a setup and verified parent-stock loading across all checkpoints/setups.
It renders only the final stock per setup and preserves actual suffix completion
IDs in its evidence. Current-CAM freshness remains the cache's fingerprint check;
the offline guide cannot detect live edits from saved operation IDs alone.

Cache checks cover append/reorder, cutter/settings/face/geometry/source/stock/pitch
changes, unchanged labels, partial completion, missing input witnesses, invalid
seed history and damaged manifests/payloads. A live 190 × 150 × 26 mm blank at
0.1 mm pitch exported 467,400,000 native bytes as a 3,157,292-byte checkpoint;
its reload preserved the exact bytes. The prefix remained reusable after an
unreferenced DXF import, an appended operation and a Studio restart. This exposed
the former 250 MB snapshot cap, first raised to 512 MiB and now 4 GiB. Layout
checks preserve pointer sizes above 2 GiB; offline boundary tests exercise the
ceiling without allocating multi-gigabyte payloads. Short-suffix testing also
exposed a native Preview endpoint issue: a very short operation can finish and
capture stock while the slider remains at zero, with or without changing speed.
Such a result is not cacheable; completion checks still require the settled
endpoint. Exit Preview and use ordinary full simulation as the fallback.

A live 300 × 210 × 3.2 mm plate at 0.1 mm pitch exported 1,033,200,000 native
bytes to a 6,959,322-byte checkpoint. Cache reuse, reload and native seed readback
passed; replaying the existing sequence on that stock produced byte-identical
final columns. A face-only preview stalled at slider 924/1000 and was not cached;
the complete six-operation fallback settled and exported successfully. The live
payload exercised about 985 MiB; the 4 GiB ceiling itself has offline boundary
coverage, not a full-size allocation trial.

A longer append trial (6 mm rough plus a layered 6 mm pocket in waste) produced
byte-identical final native columns with and without caching: 2,850,000 columns,
SHA256 `a3937b3401f15c458ff90a488c0d97230c08879984ff2301410eff2cb14a560a`,
matching source frames and an explicitly unseeded cold run. With the rough
checkpoint already available, restore/suffix/export took 64.317 seconds versus
246.384 seconds for full simulation/export (3.83× faster, 73.9% less wall time).
The cached run included 14.081 seconds of preparation, 35.063 seconds of native
simulation and 13.962 seconds of checkpoint work. An all-hit lookup took 3.941
seconds and started no Preview. These are one workload's measurements, not a
general speed guarantee; checkpointing can cost more than rerunning a short job.

## Native implementation

The bridge verifies the pinned Studio executable and `dexeltool.dll` hashes.
On the main thread, it observes native completion and copies `CompressVolume`
through `DexelMillingSession::VisitSharedVolumeWithVersion` while the native
shared-volume lock is held. Columns contain an interval count and up to 20 pairs
of continuous Z endpoints; each column is 164 bytes. Empty and multi-band columns
are preserved. Native array storage is never freed or replaced by the bridge.

Reload writes validated column bytes into the freshly allocated volume at the
pinned native initialization point. It checks grid dimensions, pitch, bounds,
stock, model pose and setup, then reads the initialized bytes back. A later
export must match their SHA256 to the prepared snapshot. Completion and operation
binding remain separate from visual machining quality.

Top/Bottom share a native world frame. Transfers that keep that vertical axis
preserve continuous intervals through column reindexing/Z reversal. Cardinal side
rotations that change it conservatively sample captured material at native pitch
and re-encode columns. They add stock around sampling boundaries rather than
inventing cuts. If more than 20 bands occur, the converter can fill the smallest
air gaps within a declared bound: two cells by default, configurable through
`max_reorientation_gap_mm`. Zero forbids gap filling. The manifest records adjusted
column count, added volume and maximum gap. Larger unapproved gaps reject loading;
solid intervals are never silently dropped.

The decoder validates payload length/hash, bounded allocation, finite ordered
intervals and engine bounds. The guide checks matching source hashes, exact
operation IDs, witnessed settled completion and the preceding snapshot's verified
load. The temporary stock grid permits up to one billion cells; arrays use the
actual requested dimensions rather than reserving that ceiling. Its display mesh
has a separate sampling pitch.

## Evidence and limits

An offline NIST-cover guide test reused six saved native checkpoint groups
(1+7+3 Top operations, then 3+3+1 Bottom operations), covering all 18 operations
without Studio attachment or simulation replay. Both final native payload hashes
and the 0.4 mm display meshes matched the previously recorded whole-setup exports:
Top `356044042efdf35f085ccd90abdc7e3c90c759d74b6e04235ecf6126c1cf86ca`,
Bottom `46dc9f621d33f7fb5a3ea76de34877bb3d840ea9997f80316c30c98a3b418cb2`.
This verifies saved-chain consumption, not the current live CAM settings.

Live Top/Bottom checks matched initialized bytes and the combined native removals
in every column. A five-setup sequence also completed using standard MCP calls,
including side-project rotations and verified readback after every load. These
checks establish simulator data transfer, not fixture strength or machining quality.
No executable files are patched.

Only ordinary rectangular 3-axis stock, the same physical blank and rigid cardinal
rotations are supported. Arbitrary angles, changed blanks, rotary reload and
native coating/cure are outside the contract. An unseeded preview still starts
from its configured blank. The offline legacy predictor remains readable for old
plans; it is retired from MCP and fresh-agent guidance.
