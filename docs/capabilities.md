# Supported interfaces

### Interactive STEP workspace

The [interactive launcher](../scripts/new-cam-project.mjs) sets MAKERA_INTERACTIVE_ROOT and MAKERA_PROJECT_ROOT for one job. Its MCP tools cover initialization, status, profile opt-in, structured updates, Studio comparison and adoption, checkpoint, disk restore, revision comparison and native viewport recording. Existing Studio saves and completed simulations feed the dashboard automatically.

The Simulation timeline spans setups and distinguishes Studio snapshots from estimated intermediate stock. Playback analysis uses complete display line pairs, saved cutter settings and matching native stock intervals. It caps the sweep at material still present at the recorded endpoint. Input stock must match the blank, a compatible earlier prefix or a verified reoriented seed. The estimated removal chart uses 1 mm of displayed travel per bin with a partial final bin. The position marker points to the largest contributing sample in the bin. End stock stays fixed during scrubbing. A drill is approximated by a flat tip. Sampled paths cannot support local estimates. This display does not measure cutting force or validate machine motion. Derived assets stay outside Git and are cached per simulation and motion inputs.

Playback analysis automatically marks entries and estimates axial depth and effective radial width per interval. Effective width is informational only. Stepover contributes to the reference removal rate. Consecutive red intervals become cutting events. Findings group similar events across depth layers with links to their peaks and suggested alternatives. Gray indicates no significant estimated removal, green is within the screened recipe, red flags a comparison above the recipe and purple indicates insufficient evidence. The reference is an exact installed Makera cutter and material profile. The dashboard and `inspect_cam_playback` share the same assessments. See [playback checks](../skills/makera-interactive-cam/tools.md#playback-analysis) for interpretation and limitations.

Clusters are sorted by volume. Marking a finding is independent of inspecting it. Exported JSON includes the STEP and analysis identities, revision, findings and their focus points. The operator can attach this file in chat. The dashboard never sends commands to Studio.

The viewer uses the STEP frame. The internal display path reader retains GL_LINES pairs, transforms endpoints into world coordinates with the same matrix used for travel and samples dense outputs. The browser uses the inverse source placement for display. Editor capture and display use separate geometry budgets. Toolpath viewing does not classify cutting moves. A recorded clip may finish early. Use simulation_finish and a verified native stock export for measurement. Snapshots are sampled for display only. For missing artifacts and invalidation see the [interactive tools](../skills/makera-interactive-cam/tools.md).

[Offline evidence](../tests/interactive-cam-test.mjs) covers setup comparison, stale prefixes, step changes, Git restore and segment transforms. On a preserved mixed-feature project the local Studio readback included all nine operations and 56,582.182 mm. Unchanged readback matched. The browser opened recorded Preview frames and separate completed native stock and cluster artifacts without Studio.

This is a human reference for the pinned Windows Studio build. Use tools/list for the exact current schemas and [the CAM skill](../skills/makera-cam/SKILL.md) for agent procedures. A supported call can still produce an incomplete machining proposal.

For mixed-feature jobs, the bridge checks 3D milling reach including breakthrough and reports the minimum flute length for a new search. Camera restore accepts numeric values and finite JSON decimal strings for its vectors only. An unscaled, single-setup stock comparison can derive missing STEP identity and millimetre units while verifying the native chain. Oversized planar overviews use a reported coarser spacing only when pitch was omitted. Explicit inspection pitch and the native simulation grid stay fixed. See `native/cam-contracts-test.mjs`, `native/stock-accuracy-test.mjs` and `tests/stock-inspections-test.py`.

### Inspection and recovery

- `list_features` supports a compact table and an explicit, connection-local scan for consecutive pages and full-detail requests. The existing summary and full pages remain available. Exact selection still checks each positive, unique face ID against its own mesh.
- `capture_viewport` can apply one saved camera, preset view or orbit before capture. `inspect_stock_clusters` checks up to six same-report section images in request order. The setup guide validates evidence IDs before loading placement geometry.
- [Recovery](generation-recovery.md) explains interactive checkpoint restoration.

### Travel optimization

`review_toolpath_travel` and numbering with motion metrics rank generated operations, compare exact catalog material profiles and flag repeated roughing windows. Shared boundary IDs are distinguished from approximate XY box overlap in the active coordinate. Above-stock air is a geometric lower estimate. `compare_simulation_stock` adds column statistics and optional 2,048 equal-travel samples against consecutive native snapshots for a matching single top-frame mill. These are display-path estimates.

`trial_toolpath` tests bounded spacing or depth changes for a calculated flat-end layered Relief. It saves a new backup, regenerates, protects unrelated output and restores an unsuccessful trial with a second verified backup. A shorter candidate remains pending stock review. `revert_toolpath_trial` rejects that candidate in the same connection. `compare_stock_snapshots` verifies linked registration and native endpoints, separates new and recovered material, checks passages and release, and attributes new loss to saved intervals. Exact operation attribution requires single-operation checkpoints. `check_toolpath_trial` combines this comparison with automatic rollback for stock regressions in an active trial.

Evidence on the pinned build included a native 133.162 m → 89.620 m test on a copied setup, automatic rejection at a deliberately high savings threshold, pending review and restoration to 133.162 m. A paired 0.1 mm replay reproduced 0.640 mm³ newly lost below the 0.2 mm screen across three intervals. See native/travel-review-test.mjs and tests/stock-trials-test.py.

### Combined CAM workflows

| Interface | Evidence and limits |
|---|---|
| prepare_setup | Preserves an existing document, creates a rectangular three-axis setup, imports one target and an optional same-frame helper, then verifies rigid placement with a second backup. Select original and helper independently. A compatible source basis is a caller prerequisite. |
| create_and_import_boundary | One new DXF, import and native object bounds. Caller checks setup coordinates. |
| create_toolpath with calculate, generate_toolpath | Report motion_review from setup bounds. Rectangular setup depth beyond the effective request fails validation. Flute exceedance or unknown reach needs review. This screen does not compute actual engagement, shank or holder clearance. settings_edit distinguishes replacement from supported edit paths. |
| assign_tool_numbers with include_motion_metrics, save_project with show_toolpath_list | Return measured motion and preserve the toolpath list view using existing lifecycle guards. |
| simulate_setup | Load an incoming result or automatically check a same-setup blank-rooted cache, simulate remaining operations, verify completion, save stock and optionally capture the matched view. Offline all-hit results do not open Preview. |
| inspect_stock_passages | Sample an explicit cylinder in the source STEP frame against completed native material before relying on an opening. Summaries distinguish fully blocked planes, partial material, sampled clearance and intersection with the target. Near-axis picture is a single slice. |
| analyze_stock_clusters, list_stock_clusters | Save up to 64 ranked regions with oriented spread, risk flags, repeated families and a suggested first image batch. Default actionable view, full ranking via view=all. Optional representative IDs. Factual report counts, distributions and verified section history via include_telemetry_ids. See [review semantics](../skills/makera-cam/references/stock-clusters.md). Reuse an unchanged report by path and inspect by ID. Both IoUs and virtual release remain separate. |
| export_cam_records | New draft JSON from this connection’s selected saves, ordered validation evidence, placement, travel, simulation states and image paths. Observations, retention, feature decisions and verdicts belong to the author. |

Offline evidence includes native/cam-workflow-test.mjs, native/validate-cam-plan-test.mjs, native/model-transforms-test.mjs and tests/stock-inspections-test.py. A pinned-build local trial paired two STEP imports and a −90° world Y rotation, verified registration, calculated a bounded pass, restored incoming material and captured the completed view. A separate cache trial simulated one cut, reused it for the second cut, then verified both from disk. A completed-stock passage test found two plugs with 1.9 mm combined blocked length before a correction, then zero fully blocked planes with residual edge material. These are software checks only.

| Area | Interface | Scope and limits |
|---|---|---|
| Project lifecycle | new_project, open_project, import_file, save_project | Native projects and supported STEP, STL, DXF, Gerber and Excellon inputs. Replacing an active document requires preservation through the backup workflow. |
| Stock | configure_stock, get_studio_state | Rectangular stock and X-axis cylindrical stock. Mode, shape and dimensions must agree. |
| Geometry | list_models, list_model_faces, list_features, list_objects, list_layers | Document-local IDs, paginated inspection and inferred features. Reinspect IDs after imports or transforms. |
| Offline model snapshot | export_model_snapshot | New JSON file containing one imported STEP model's indexed tessellation transformed to native-world millimetres, with document-local face IDs and source matrices. No exact BRep or in-process stock. |
| Model placement | get_model_transform, move_model, rotate_model, scale_model | Pre-CAM placement with backups. Uniform scaling changes every part dimension. See [model transforms](model-transforms.md). |
| Drawing visibility | set_layer_visibility, set_layers_visibility | Show or hide one layer or 1–100 distinct active-setup layer IDs. The batch validates all IDs first and skips unchanged layers. A native failure stops the batch without rollback. Check list_layers before retrying. Uses the existing single-layer setter in one UI dispatch. [Offline tests](../native/layers-visibility-test.mjs) cover selection and failure behavior. Live batch verification is pending. |
| 2D layer placement | get_layer_transforms, move_layers, mirror_layers | Common world-XY translation and stock-centre X/Y reflection of whole DXF/Gerber/Excellon layer groups in active 3-axis Top/Bottom, before CAM in any setup. Backed up and verified; source files stay unchanged. No layer rotation/scale or automatic centring. See [geometry positioning](model-transforms.md). |
| Cutter catalog | list_tools, get_tool_details | Read-only cutter and material-profile discovery. Unknown dimensions remain unknown. |
| External PCB settings | get_pcb_profile and named profiles | Reads a user-supplied JSON profile configured through MAKERA_PCB_PROFILE. Review its settings against the current job. |
| Proposed drill geometry | create_toolpath planned_drill | Creates explicitly labeled project-local drill proposals from a catalog prototype. Physical availability, point geometry and suitability require confirmation. |
| Proposed milling geometry | create_toolpath planned_mill | Labelled project-local flat/ball tools for pocket, contour, Relief, 3D pocket and ball surface finishing proposals, with explicit diameter, flute, shoulder, stickout and shank dimensions. Clones a matching catalog family/material profile; requires procurement and independent contact/load/clearance checks. |
| Operation creation | create_toolpath, create_indexed_hole | Supported 2D pocket/contour/drill, Relief, selected 3D pocket/finishing/drilling, model-derived outer 3D Contour, continuous rotary Relief and cardinal indexed holes. Selection and cutter constraints depend on operation kind. |
| Path lifecycle | update_toolpath, generate_toolpath, delete_toolpaths, reorder_toolpaths, assign_tool_numbers, rename_toolpath | Settings-only 3D pocket/relief edits retain current depths on eligible operations. A name-only edit uses a new backup and checks the stored operation list and generated geometry metadata. |
| Milling breakthrough | create_toolpath, generate_toolpath, list_toolpaths, validate_cam_plan | For explicit below-stock milling only, use a selected through-hole wall and a smaller flat cutter in Pocket3D. Ordinary pockets do not require a cylinder. Noncircular breakthrough remains unsupported. Generated depth uses the deepest owned setup-frame motion point. Verify the full exit in completed stock. |
| Input conventions | create_machining_boundary, isolate_toolpaths | DXF coordinates are arrays of exactly two numbers. Toolpath visibility accepts either path_ids or visible_path_ids. An empty list hides lines. |
| Contract evidence | [Offline behavior tests](../native/cam-contracts-test.mjs), [plan checks](../native/validate-cam-plan-test.mjs) | Regression cases include a 22 mm blank with 21.375, 21.6, 22.000015 and 22.200016 mm generated depth. A depth failure can leave owned motion present. These tests use recorded measurements and simulated Studio calls. Live edit and rename verification is pending. |
| Setups | list_setups, select_setup, enable_bottom_setup and rotary-indexed selectors | Native Top/Bottom or supported rotary coordinates. Bottom enablement accepts rectangular three-axis projects with scheme 0 or 30 and top-centre origin, with a verified new backup. Camera movement changes only the view. |
| Local boundaries | create_machining_boundary, extract_planar_boundaries | Closed DXF regions for supported bounded operations. Cutter-centre containment permits cutter edges to extend beyond the boundary. |
| Stock regions | analyze_stock_clusters, inspect_stock_cluster, inspect_stock_clusters, trace_stock_cluster | Offline STEP comparison, virtual tab release and grid-axis exit checks, blocked passage tests, ranked excess and missing regions, source face candidates, section images and sample traces across validated endpoints. [Input and limits](../skills/makera-cam/references/stock-clusters.md). Evidence in `tests/stock-clusters-test.py` and `native/stock-accuracy-test.mjs`. |
| Planning | propose_workholding | Six-direction tab proposals with explicit extension, CAD roots, keepouts, flat-cutter accessibility and group selection. Reuse accepted tabbed models unchanged; no generated walls, frames or carrier fingers. |
| Guides | build_setup_guide | Shared interactive fixture placement, exported native stock and bound PNG evidence; optional stock_accuracy embeds the verified Accuracy view. PCB material illustrations use pcb_stock. Agents supply data and assets. |
| Offline stock accuracy | compare_stock_to_model | Original STEP versus completed cumulative native stock on the captured lattice. Scoped IoU, excess/overcut volumes and sampled surface distances, with explicit holding-stock/tab exclusions and a self-contained interactive overlay. No Studio attachment or machine action. |
| Local stock inspections | inspect_planar_stock, inspect_stock_connection, inspect_stock_sections | Completed native snapshots, immutable STEP identity and rigid source frames. CAD-masked signed first-hit maps, corridor-restricted 3D connectivity and arbitrary-plane CAD/native sections. PNGs, full numeric NPZ grids, JSON measurements, censoring and hashes. Offline; no CAM or machine action. See [contracts and sampling limits](../skills/makera-cam/references/stock-inspections.md). |

Tab-only retention is enforced by the offline exporter. `tests/planning-library-test.py`
checks that exported additions are exactly the selected tab boxes, their outward
extension does not grow to the blank edge, and the part/source are preserved.
It also rejects legacy carrier rail constraints and full-height support boxes.
There is no automatic carrier/frame fallback. This is a geometry policy, not a
physical holding or tab-strength certificate.
| Visual inspection | camera tools, capture_viewport, inspect_region, suggest_inspection_regions | Native viewport capture and optional labeled CAD regions. Visibility and image evidence have documented limits in the inspection skill reference. |
| Finish Preview | simulation_finish | After startup, check ordered toolpath IDs, play, wait for running, seek, verify native completion and optionally export stock. Bounded waits can be continued in the same Preview. Offline tests in `native/simulation-finish-test.mjs` and `native/simulation-stock-test.mjs` cover changed IDs, missing completion, timeouts, continuation and export failures. Live validation pending. |
| Simulation | simulation_start/play/seek/status/recover/set_display/repair_display/exit | Ordered generated operations, native Qt queued dispatch, bounded startup responses, cached progress and saved-checkpoint recovery. Preview program correction runs at the native handoff before renderer consumption (64 MiB limit). Completion evidence and display controls remain separate. See [stock carryover](stock-carryover.md). |
| Simulation stock | simulation_export_stock, simulation_load_stock | Completed native dexel snapshots and verified reload into the same blank in rigid cardinal poses, with a 4 GiB uncompressed column ceiling. Source STEP/frame hashes, endpoint evidence and initial-byte readback are checked. Large snapshots require additional RAM for copies. |
| Optional simulation cache | simulation_cache | Explicit prepare/checkpoint around existing simulation tools. Rolling settings/geometry/output hashes, longest valid prefix, full stock snapshots and verified seed lineage. Rectangular Top/Bottom within one setup; no external root seed or automatic CAM regeneration. See [scope and evidence](stock-carryover.md#optional-simulation-cache). |
| Validation | validate_cam_plan, get_toolpath_geometry, get_contour_tabs | Configuration, output ownership, ordering, declared coverage and tab readback. Visual or physical acceptance requires further evidence. |
| Connection diagnostics | get_studio_events, disconnect_studio | Timing, pending calls, known dialog observations and safe release at the outer Qt event-return boundary. Continuous repainting does not require an idle polling gap. Native connection ownership is serial. |

## Scope

The three local stock-inspection tools passed real MCP stdio discovery/calls on
2026-12-13 with Studio attachment disabled. `native/stock-inspections-test.mjs`
also checks registration/routing while the native queue is busy, source
preservation, exclusive outputs and failure cleanup. Analytic Python tests cover
known ledges/gouges, CAD hole masks, oblique frames, censored searches, sections
with known excess/missing areas, and an isolated severed bridge that a broader
ROI incorrectly connects through another bridge.

Connection results depend on the caller's corridor and sampled anchor material;
ray hits can belong to a deeper wall. Neither is an exhaustive geometry or
workholding certificate. See the skill's interpretation guidance before changing CAM.

`export_model_snapshot` was exercised on 2026-12-10 against a live 43-face STEP
model (380 indexed triangles). The exported world bounds matched native model
inspection. The offline level planner generated four sets of pocket loops from
that snapshot; native import, calculation and completed stock simulation were
exercised. This establishes that workflow on the tested geometry, not automatic
feature recognition, exact CAD reconstruction or general rest-stock awareness.
`native/model-snapshot-test.mjs` covers transforms, index/face ownership,
unknown-model rejection and overwrite refusal. `tests/mesh-levels-test.py`
covers level clipping, overlapping projected triangles and degenerate projections.
The level planner can also preserve explicit XY stock columns at every level.
This changes boundary geometry only; native calculation and completed stock
inspection remain necessary. On 2026-12-10 a 683-face model exposed native Relief
erosion around narrow protected columns despite reference geometry; explicit
cutter-centre keepouts repaired the observed stock. Relief endDepth alone is
not established as a hard world-Z clipping limit.

`planned_mill` was exercised on 2026-12-08 with CTC05 Top cleanup: a
0.5 mm flat and 0.79375 mm ball retained their declared geometry and procurement
labels through native calculation and project save. The catalog stayed read-only.
`native/planned-mill-test.mjs` checks immutable prototypes, matching cutter
families, cutting intervals and reach dimensions. This is proposal support;
physical availability, loads and shank/holder access remain separate checks.
On 2026-12-10 a planned long-reach 1 mm ball was also calculated and simulated
through native Relief. The same conservative cutting-interval and native reach
checks apply to the added 3D kinds; this does not certify physical long-tool use.
A planned 2.5 mm flat Relief rougher also calculated. A single-depth flat Relief
surface-preparation attempt stalled the native UI on that test model and required
restoring the saved baseline; this combination is not established as reliable.
The general native UI queue wait is bounded at 15 seconds: the startup welcome
screen can lack a dispatchable top-level timer event within the former 5 seconds.
No executable identity, native event-boundary detach or machining guard changed.

Bottom enablement was exercised on 2026-12-08 with a Top-only scheme-30 project:
all 21 Top operation records remained unchanged, Bottom was added, and a native
project saved both those operations and seven calculated Bottom operations.
The transferred Bottom displayed lengths matched the separate-project originals.
`native/setups-test.mjs` covers schemes 0/30 and rejection of other schemes,
rotary mode, cylindrical stock and unsupported origins. This establishes software
setup support, not physical registration or workholding.

Ordinary 2D pocket and contour paths accept `entry_ramp` on creation or while
uncalculated. Fixed-angle and automatically calculated angle entries follow
the path and use a traversal distance and start-height offset. The pinned
build stores the records under different keys for the two strategies. Live
controls on the same rectangle produced 4.98° descending segments for a
requested fixed 5°, and 3.07°/4.09° with automatic angle and the same 7 mm
distance. Both modes persisted through save/reopen. The contour control with
ramping disabled had no sloped descents. These checks cover path generation
and serialization. Cutter-specific permissible entry angles remain external.

Makera's [Studio overview](https://www.youtube.com/watch?v=GyTJSP_rBTw)
demonstrates setup, pockets, contours, tabs, preview and guided rotary work.
Its [illustrated relief project](https://www.makera.com/blogs/cnc-beginner-guide/photo-to-3d-cnc-relief-ai)
demonstrates an STL-based workflow. A pinned-build live check imported an
8 × 6 × 3 mm STL block and generated one owned 8,178-vertex three-axis Relief
path from its model group. STL coordinates have no intrinsic unit label.
Face-selected operations, STEP wire extraction and cumulative stock frame
binding require the corresponding STEP geometry. The STL import result exposes
mesh bounds in millimetres when Studio identifies the imported triangle mesh.

The [Studio release notes](https://github.com/MakeraInc/MakeraCAM/releases/tag/Studio_v0.1.4.0)
and [legacy Makera CAM guide](https://wiki.makera.com/en/software/MakeraCAM_userguide)
also describe workflows outside the verified creation surface. Dedicated V-carve
and thread milling need separate geometry and tool semantics. Multi-loop model
contours, click-placed tabs and general holder/fixture collision reporting
remain separate from the supported outer-contour subset and stock comparison.
The [software catalog](https://www.makera.com/pages/software) distinguishes
Studio from its predecessor. Features listed only in the predecessor's guide
require confirmation on the pinned Studio build.

`compare_simulation_stock` reads two completed native snapshot manifests and
their payloads offline. It checks matching frames, source identity and seed
readback, measures interval volume change, and locates the deepest sampled
removed material relative to incoming air. The 3D sampling grid may be coarser
than the native columns; the response includes its spacing. This comparison
supports a local finish-load investigation and does not model cutting force.

`compare_stock_to_model` instead measures a completed cumulative stock chain
against the immutable original STEP on the native lattice. Its new output
directory contains quantitative metrics and an offline error overlay. The optional
`stock_accuracy` guide attachment verifies the same source, scale, ordered
checkpoints, physical setup poses, masks and overlay bytes before embedding an
Accuracy view. Tests cover a real STEP with synthetic known stock, independent
excess/overcut volumes, internal voids, wrong frames, changed evidence, exclusive
outputs, portable embedding and lazy view switching. The native tool is tested
without Studio, including while a Preview call owns the native queue. Surface
distances and overlap are sampled estimates, not physical tolerance certificates.

Guide simulation completion is independent of capture availability. Bound stock
images come from the matching inspection record's `stock_images`, relative to
that record. Missing captures are labelled explicitly without discarding valid
completion evidence or mislabelling a machining result as handling. Guide tests
cover capture binding, recovery after adding links and per-step image display.

`list_features` summary pages include an all-page concave-cylinder axis summary
for the selected model(s), with diameter/span ranges and nonvertical record counts.
It highlights additional approach planning; it neither groups exact physical holes
nor establishes visibility, open entries, fixture access or machine fit. Offline
tests cover opposite signs, off-page records, model filters and unknown axes.

The final ordinary multi-setup guide consumes whole-setup native snapshots or
ordered cached/exported checkpoint chains without replay. It validates
ordered operation IDs, witnessed completion, payload hashes and the preceding
snapshot’s verified load, including the Top-to-Bottom boundary. Offline tests
cover missing/reordered operations, broken seed/readback, changed frames/source,
payload corruption and binding inspection to the actual final suffix witness.
Predicted directional removal is retired from MCP/skill;
the legacy offline kernel remains for compatibility and internal meshing.

Native 2D positioning was exercised with grouped Gerber/Excellon layers and DXF rectangle/circle layers. Live checks covered unchanged unselected layers, Top/Bottom isolation, save/reopen persistence and generated CAM following moved geometry. Offline checks cover stale state, unsupported states and unexpected geometry changes. These establish software placement behavior, not physical registration or fixture accuracy.

The pinned build supports native export/reload for rectangular ordinary 3-axis
stock, including Top/Bottom and cardinal side-project transfers. Same-axis transfers
retain continuous native interval endpoints; vertical-axis changes conservatively
resample captured material at its native pitch. Native columns hold at most 20
intervals; bounded small-air-gap filling adds stock only and records added volume
and maximum gap. Larger conversions require an explicit tolerance or fail.
Live multi-setup checks verified initialized bytes against prepared snapshot hashes
and completed every setup. A Top/Bottom control also matched the expected combined
native removals in every column. See [stock carryover](stock-carryover.md).
Rotary projects with cylindrical stock export through the same `DexelMillingSession`
hook; reload stays 3-axis only. The export checks that the grid dimensions match the cylinder.
Mixed rotary/3-axis accuracy uses independent stage results intersected in the
source frame (`independent_stage_intersection`) in both `compare_stock_to_model`
and `build_setup_guide`. Offline tests cover rotated resampling, the intersection
volumes, the cylindrical blank, guide stock states and the enclosing-blank check.
Display meshes are sampled separately. Arbitrary angles, changed blanks, rotary
reload, native 3-axis/rotary carryover and `.mks` stock persistence are unsupported. No executable files are patched.

Preview preparation includes a viewport-thumbnail event loop in the pinned build. A Close event can dismiss its progress window without ending the native wait. The preview method's `QList<Paths*>` argument is unregistered in Qt, so directly queuing that method is rejected. Startup queues a zero-argument widget update and intercepts its actual Qt static metacall; hooking the exported `QWidget::update()` missed that dispatch. A native dispatcher invokes Preview with a retained, correctly copied list after the bridge callback unwinds. Native dispatch flags establish completion even when nested JavaScript observers are suppressed. The dispatcher and list remain owned until completion. Requests return within 0–30 seconds while retaining the pending native operation and its ownership. `simulation_status` and `get_studio_events` expose that job without joining the native queue. Native progress, selected-path complexity and elapsed times are logged separately.

`simulation_recover` is available after 120 seconds without changed native progress or 10 minutes total. It can queue one recognized progress-dialog close, or restart only its owned Studio from an unchanged, clean saved checkpoint. It refuses unsaved projects and changed files; it never equates timeout with cancellation or detaches a live native callback. Guarded restart/restoration passed live, including restoration of five generated operations. After the dispatch repair, a small pocket and a full five-operation 2D sequence completed with native endpoint evidence. Those checks establish Preview lifecycle behavior, not physical machining quality.

File-only guide rendering, boundary export and STEP-outline extraction bypass the native busy queue. Live guide and boundary generation succeeded during pending Preview startup; offline tests cover the same routing and error handling. These operations still enforce new output paths and their normal input checks.

For ordinary 3-axis Top previews, the adapter removes redundant `G92.4 A0 R0`
commands from the in-memory simulation program. A controlled live comparison
showed point-stamped shallow grooves with those identity rotary commands and
continuous grooves without them. XYZ positions, feeds, arcs, source artwork and
saved CAM stay unchanged. `preview_options` records the correction. Nonidentity
rotations are rejected by this normalization; genuine rotary projects retain
their existing workflow. Bottom uses the same identity-only correction with its original native origin.

Native 3D Contour (type 8) supports one visible single-face-mesh STEP model, its
single traced outer perimeter, Outside compensation and a flat cutter. Studio's
own trace creates the setup-local outline. Supply the desired effective depth in
`parameters.endDepth`. The bridge reads the trace plane, sets native `endOffset`
and checks the deepest generated vertex. Count-placed tabs can be created or
edited. Existing hand-placed records can be inspected. Creating manual positions,
tracing selected STEP faces/inner contours, pocket strategy and special last
layers are outside this authoring scope.

A fresh STEP produced separate Top and Bottom outline IDs with four tabs each
and 8.00 mm generated depth from a 28.5 mm trace plane. Changing Bottom to
three tabs and 9.25 mm preserved Top's generated output. Save/reopen retained
both outputs and regeneration reproduced the requested depth and tab count.
A failure injected immediately after a successful trace removed the new path
and its outline and preserved both preceding generated operations.
The completed Bottom stock showed about 0.49–0.54 mm of material above the
groove floor at three sampled tab centers with a 3.175 mm cutter and 2 mm wide,
1.5 mm high nominal tabs. Placement counts and nominal dimensions alone can
overstate the surviving bridge. A separate six-operation manual Top/Bottom
project completed with verified preceding-stock reload. Type 8 participates in
ordinary Bottom preview normalization and displayed-length/feed accounting.

Fixed-axis 2D Bottom Preview is supported in the same project as Top. A controlled
live shallow-pocket comparison preserved the Bottom origin and XYZ, removed only
identity rotary commands, and produced a continuous underside pocket with the
opposite face intact. Extra A180/XY inversion had applied the frame twice and is
removed. Saved CAM and source artwork are unchanged. This establishes the planar
Bottom correction. A saved/reopened two-sided PCB retained both native setups;
all seven prefix-stage previews completed, including shallow via-pad mask
apertures, drilling and the four-tab outline. Original artwork hashes and eleven
shared world-XY hole centers were checked. Those planar checks used independent blanks; native stock continuation is a
separate export/load workflow and does not simulate coating/cure.

User-brief eval handoffs can list separate native projects/reports in
`validation.json` with `validation_scope:"separate_projects"`. The checker reads
each report and derives the physical-order sequence; missing files, failed
reports and repeated operation IDs fail. This is report reconciliation, not
cross-project native validation or physical registration certification.

The interactive launcher sets `MAKERA_PROJECT_ROOT` to the job folder. Native `open_project`
resolves real paths and refuses outside projects, including link escapes, before
attaching or replacing a document. Ordinary user sessions remain unrestricted
when this optional root is unset.

Inspection procedure, correction budgets and feature accounting belong in [the maintained skill](../skills/makera-cam/SKILL.md). They follow the current job's requirements and iteration policy.

## Windows calculation recovery

`enable_generation_recovery` protects immediate creation, generation and travel
trials with separate native checkpoints. Evaluation launchers enable it by
default. Interactive recovery waits for approval via `resume_generation_recovery`.
When a project root is configured, checkpoint directories must be beneath it.
Windows short paths and project junctions are supported. A link leading outside
the project is rejected before creating subdirectories under that link.
Unattended runs permit one verified restore and one changed alternative.
Neither retries the interrupted calculation. Recovery checks executable identity, native
autosave integrity, placement, stock, setup order and generated vertex counts.
Unknown prompts are left open. A native exit remains a failed calculation.
See [failure evidence and limits](generation-recovery.md).

Cluster telemetry appends analysis, verified section and trace events under
`cluster-telemetry/` beside MAKERA_EVENT_LOG (fallback ~/.toolpath-copilot/logs). Keys bind
the report path and file digest. Paging is read-only. Missing storage is
nonfatal. Evidence in `native/stock-accuracy-test.mjs` and
`native/cluster-telemetry-test.mjs`.
