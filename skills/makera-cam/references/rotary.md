# Native rotary carving

Use this reference only for rotary tasks or cylindrical-stock preparation.

## Transfers between ordinary 3-axis and rotary fixtures

For a mixed-process job, plan the physical order and what the earlier stage makes
available: a centre seat/keyed reference before rotary, or flat grip pads before
end-face milling. A fixed-X rotary setup/cardinal radial index does not establish
an axial drill approach. Use separate saved projects when changing native mode;
verify actual mode, stock shape/dimensions and each import's source transform.
Keep chuck/live-centre contacts and the next fixture's grip lands through earlier
cuts, and re-establish axis, centre and angular datum after transfer. Unknown
soft-jaw fabrication/hardware fit remains an explicit fixture requirement, not a
supplied accessory or proven physical holding solution.
Opposed grip flats can leave a 180-degree roll ambiguity. Preserve a surviving
angular mark or asymmetric reference that distinguishes the intended orientation
before releasing the rotary fixture; the two flats alone do not establish it.

An outer-only helper can keep continuous carving out of axial cavities and held
journals; verify its independent placement and axial cutter envelope. Hide it in
final CAD comparisons. Record both native modes/frames, assigned features, saved
projects and local validation in the setup sequence. Independent rectangular or
cylindrical preview envelopes do not prove prior-stock carry-over; label exactly
which stage geometry is being checked. After each stage's completed simulation,
call `simulation_export_stock` (rotary stock is export-only). In the final guide
plan, combine the stage snapshots with `independent_stage_intersection` (see
[stock accuracy](stock-accuracy.md)); the guide then shows cumulative stock and
`compare_stock_to_model` measures the combined result. Every 3-axis preview blank
must enclose the physical cylinder. No one-project or rotary-fixture validator
flag proves completeness across a fixture/mode change. Include both stages and
the physical transfer in the HTML, with actual captures when available.

## Native rotary controls

- `new_project` accepts `machining_mode:"rotary"` and `stock:{shape:"cylindrical",length:80,diameter:36}` (millimetres; replace dimensions for the task). Preserve the current document with a new absolute backup_path. `configure_stock` accepts the same stock object before CAM; changing stock shape alone does not enable rotary mode. Re-read get_studio_state: machining_mode=rotary, scheme_code=40, stock_shape=cylindrical, diameter and length must match.
- Studio's native rotary axis is X. Place the intended axis through native Y=Z=0, preserving specified dimensions. Inspect get_model_transform and one useful CAD view; the model importer can translate each imported object differently. Use backed-up move_model/rotate_model before any CAM when needed. The native 4-axis work origin is mode 11; do not substitute a Z-top origin or reinterpret the camera as an A-axis command.
- list_features intentionally refuses Top/Bottom access inference here; use source geometry/inventory and selective list_model_faces instead. A symmetric part cannot independently prove physical A zero or sign. Use the indexed workflow below for cardinal radial holes; arbitrary axes/angles and fixture changes remain unsupported.
- Create `rotary_relief` with whole-model mesh/group object_ids and a real flat/ball catalog cutter plus explicit material profile. The operation is native type 11; ordinary relief3d is not a substitute. Supported settings are model bounding=0, bound_offset, reliefdirection, haveTailTop, finishing:[bool], machining_allowance:[mm] and lstSideAllowance:[mm]. Defaults preserve native tailstock support. Continuous face-local/vector boundaries and square rotary blanks remain unsupported. Do not assume rotation alone makes undercuts reachable.
- Depth is radial from the cylindrical stock surface: endDepth must be within its radius and the cutter's declared reach. Choose it from the actual target radial envelope. Use a coherent roughing allowance and a ball finish for curved forms when useful; respect actual flute/holder clearance. Keep normal practical stepovers (often 0.1–0.3 mm for a finish), not microscopic passes to disguise simulation marks. Tailstock settings alone do not establish protected clamp zones: inspect axial path bounds, end-stock remnants and cutter radius against the retention plan. Do not machine end faces or release work unless requested and supported.
- Calculate missing outputs only. Optional travel metrics stream dense display meshes in bounded chunks; output beyond the read ceiling may still lack metrics. Missing metrics are not a missing path or zero travel, and displayed length is not an A-axis cycle-time measurement.
- Assign distinct tool numbers before simulation. Run the complete ordered rotary plan using default grid_pitch_mm=0.1. Follow the standard playback/finished-state workflow: the initial play request can remain paused briefly, so wait for running before seeking. Inspect stock alone against matching CAD views, including all angular sectors, seam and retained ends. The ordinary missing-stock display repair is only a display diagnostic; it does not prove correct stock. Report unsupported fixture clearance, uncertain residual geometry and unverified simulation honestly.

## Cardinal indexed holes after outer shaping

Shape the outer surface first, then machine radial bores from fixed poses. If the task supplies a separate outer-envelope model without cavities, it can drive continuous rough/finish without repeatedly trying to carve deep bores to the axis. Verify each model's placement separately, preserve the final target, and hide the envelope for final CAD comparison. Choose radial carving depth from the exterior envelope, not through-hole bottoms.

1. Call enable_rotary_indexed_setups with a new backup. It preserves operations and enables four coordinates. select_rotary_indexed_setup selects a software pose: A0 exposes source +Z, A90 +Y, A180 -Z, A270 -Y. list_setups reports the actual matrix and ownership. These controls never move a physical axis.
2. Page list_indexed_hole_candidates in the needed poses. Use grouped coaxial wall_face_ids, including split fragments at intersections. Candidate fits do not establish blind/through termination, actual material entry or drill-point geometry; reconcile those with source CAD/inventory. A wrong-side blind cap is not an accessible entry.
3. Use create_indexed_hole with an explicit verified entry_z_mm, catalog tool/profile and termination. Values are signed setup-axis Z, with rotary axis Z=0; they are not distances from the cylinder top or imported drawing plane. The tool checks reach from the stated cleared entry. Include all material over the cutter footprint, allow sensible clearance, and make outer clearing a prerequisite.
4. Choose method="drill" for a matched drill, "plunge_mill" for a matched flat end, or "pocket_mill" for a smaller flat end. Flat plunging requires a centre-cutting tool and a suitable material/entry strategy; document unknown physical suitability. Ball/V tools are not substitutes for cylindrical full-diameter blind bottoms. For modeled drill cones, check the actual point angle. If the catalog lacks it, point_angle_deg creates a clearly labelled project-local assumption; it does not verify or alter the catalog cutter. Retain that warning in the handoff.
5. A deep through-bore may use opposed partial cuts if each has adequate reach. Set target_end_z_mm for each half and prove their full-diameter intervals overlap; account for drill-point length rather than overlapping tips alone. A small end mill can remove an inaccessible central web if its diameter, reach and plunge capability suit the bore. Do not simply run a short drill deeper.
6. pocket_mill requires a new absolute boundary_path ending in .dxf. The tool creates and verifies an analytic circular boundary in the selected coordinate, handling native drawing offsets internally. It uses explicit-depth 2D pocketing; generic indexed Pocket3D is not a supported substitute. Calculate via generate_toolpath and check owned output. Known native mixed-depth sentinels on split drill selections are normalized from geometry without discarding generated output; do not copy sentinel values into a plan or repeatedly recreate an otherwise valid path.
7. Assign tool numbers, validate with setup_sequence in the chosen rotary_0/rotary_90/rotary_180/rotary_270 order, then simulate all required carving and indexed operations together in explicit order. The returned path_frames must match the intended angles. This is one rotary fixture's cumulative stock preview; ordinary independent Top/Bottom preview limitations do not apply. Record inspection.json scope="combined_rotary_fixture" with one setups record side="rotary", the entire ordered path_ids and unabridged simulation_state including path_frames and exact completion evidence. Compare stock-only views against the final target at relevant entries/exits and retained ends. If a hidden helper still appears with Preview Display Model, capture CAD outside Preview with the helper hidden and paths isolated; an envelope covering hole interiors is not target evidence. Keep the default pitch and practical finish spacing.

Reorder operations within each selected coordinate separately; reorder_toolpaths does not accept a cross-coordinate sequence. The global setup_sequence and simulation path_ids establish the order between poses. Hide boundary layers in their owning poses before the final preview. Rotary isolate_toolpaths hides generated paths across all enabled poses, including while viewing completed stock; changing visibility does not require recalculation.

For a deep bore or pocket, use a directly axial camera preset when an oblique view hides the floor or makes a through exit appear closed. Verify the open aperture versus the closed floor in that view before adding cuts. Native circle/wire marks can remain after path/layer hiding; report them if they obstruct the conclusion instead of repeatedly restarting preview. Do not equate every fine preview texture with an essential geometry failure: assess the task's required surface quality and keep unmeasured texture explicitly questionable. Diagnose suspected stock defects using the [inspection guidance](inspection.md). Only use a finer grid on explicit user request.

Software coordinate mapping and visual stock review do not certify physical registration, holder/chuck clearance, cutter point angle or machine readiness. Arbitrary indexed angles/pivots, multi-fixture planning and physical machine execution remain outside this subset.
