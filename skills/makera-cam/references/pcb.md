# PCB CAM from Gerber and Excellon

Use for supplied Gerber/Excellon inputs. The manufacturing files are the geometry; a KiCad board/schematic is not required to plan CAM. Read the current brief and any supplied setup constraints for dimensions, stock, backing, fixture inventory and permitted penetration. Choose unspecified process and workholding details within the task's scope. Human acceptance remains pending.

## Interpret and preserve the artwork

Identify copper, solder-mask openings, board outline and drill files by Gerber attributes and Excellon headers, then import explicitly and inspect native layers, IDs, units and XY bounds using list_objects. Keep their relative placement: a separate auto-centre, mirror or rotation for each file breaks registration. Compare several distinct pads and drill centres after import. Do not rely on file extensions alone or silently ignore an unsupported layer/polarity. Missing import/geometry capability is a blocker.

For stock placement and side orientation, follow the shared [2D artwork placement](machining.md#2d-artwork-placement) procedure. Use native `move_layers` and, where required by the source/setup frames, `mirror_layers` on each complete related layer set. Verify Top/Bottom registration before creating any CAM; keep original manufacturing files unchanged.

Copper artwork describes material to preserve. Generate isolation around its tracks/pads, not pockets through them. Solder-mask artwork identifies pad exposure apertures, not copper islands; inspect its polarity and imported geometry before selecting removal regions. Keep exposure local to intended openings, preserving tracks and mask elsewhere. Profile follows the closed Edge.Cuts centreline with cutter compensation; do not machine both edges of a plotted outline stroke as separate board outlines. Preserve straight edges, arcs and concave notches.

Imported basic-region and separate pad layers can overlap. Inspect their geometry before selecting cuts; duplicated records are not additional apertures or copper features. Keep all related layers registered during placement while selecting the appropriate nonduplicated boundaries for CAM.

Group drilling by actual diameter and role: component leads, mounting holes, vias and agent-added fixture holes. Drill diameter differs from pad diameter. Imported PTH labels do not create plating on a milled board; via conductivity requires a separately declared plating/wire/rivet process. That process is outside a drilling-only evaluation unless requested.

Via drilling and via-pad mask exposure are separate features. Follow the current job's via policy: supplied masks can intentionally tent vias. When exposed vias are requested, include an aperture around every required via pad on each coated face, even when absent from the source mask; record the explicit override and derive additional CAM geometry without modifying original files. Use the dedicated solder-mask-removal cutter where its effective width fits. Verify pad diameter, mask clearance and track spacing; complete these apertures before drilling. Show exposed via annuli in the guide, not only drill holes.

## Manufacturing stages and dependencies

Plan named stages, with toolpaths assigned to their actual side, physical setup and material state. Copper isolation, coating/cure, mask removal, drilling, flipping and release are not one uninterrupted job. Explain the chosen order and dependencies. At minimum: establish any registration before relying on a flip; mask removal requires applied/cured mask; keep registration and retention effective until both sides are complete; release is last. Preserve the coordinate reference across manual interventions, and say when re-probing is needed.

For the approved coated-PCB workflow: make waste registration bores, isolate top
copper, manually coat/cure top, remove cured mask over top pads, flip, isolate bottom
copper, coat/cure bottom, remove mask over bottom pads, drill all board vias/leads/
mounts, then cut the retained outline. Finish by manually cutting/dressing tabs
and releasing adhesive. **Do not combine board drilling with copper isolation.**
Coating would fill the holes. Early registration bores are an off-board exception;
keep them and datum lands uncoated. For a single coated face, finish that face's
mask work before drilling. A different process needs an explicit reason.

Use the plain label **Remove cured mask over pads** and name the actual cutter.
It means CNC removal of cured solder mask inside supplied mask openings. A
dedicated solder-mask-removal tool is suitable only if its effective tip fits;
an engraving substitute needs its own depth/width/corner check. Do not imply that
the label alone selects a catalog tool. Exact small SMT corner fit remains
unresolved when available tips are too large; a successful preview is not a fit
certificate. Isolation removes narrow grooves, leaving background copper rather
than clearing the entire non-track area as in an etching image.

Compare a dedicated mask cutter with suitable installed engraving alternatives
using their effective width at the assumed mask thickness. A smaller compatible
tip may improve access and reuse an isolation cutter. State any remaining corner
mismatch and material/profile assumptions; a calculated path does not accept a
tolerance change.

Select cutters and material profiles from the installed catalog. Use an external recipe only when supplied for the current job, and verify its cutter geometry, depth, effective engraving width and corner fit against the actual artwork.

Full-diameter breakthrough requires actual board thickness, permitted backing penetration and drill-point geometry. Compute entry and tip depths for the current blank. A larger mounting or registration hole can use a matched drill or a supported milling operation with adequate reach.

## Workholding and agent-designed registration

Also follow [retention and tabs](workholding.md); those rules apply to PCB profiles as well as 3D parts.

Choose tab width and surviving thickness from the actual board, material, cutter, holding method and release plan. Check the native tab shape and remaining connection after all cuts. Derive dimensions for the current job.

Propose a concrete holding and release method using the fixture inventory and stock waste. Keep fasteners, pins and adhesive clear of cutters, outline overtravel and required through-holes. Leave tabs, a declared skin or another supported retention method until the release stage. Do not invent unexposed tab controls or claim a fully released board while a skin remains. A retention decision must be stated even when no extra toolpath is needed. Unsupported required fixture/release operations stay unresolved.

Registration holes are fixture geometry added by the agent in unused stock, not additions to supplied board artwork. Choose positions from actual stock/board bounds, pin diameter, cutter envelope and usable waste; check edge distance and conflicts with mounting holes and retention. Do not reuse component holes as alignment holes by assumption. For double-sided work, choose and record the flip axis, pivot/origin and ordered coordinates of the pin pair. The physical pin pattern must map onto itself under that flip; verify hole and asymmetric outline locations numerically. State whether pins, tool or workpiece are removed/reinserted and how registration is retained.

Gerber bottom copper is commonly exported in the same coordinate frame as top copper, not already mirrored for milling. Establish this from the files. Apply the physical flip transform exactly once, consistently to bottom copper, bottom mask, drills and inspection views. Compare asymmetric features and multiple pad/hole pairs; a visually plausible bottom screenshot is insufficient.

For a manual planar flip, prefer one native project with real Top and Bottom setups. Complete both sides' native layer placement before creating any CAM. Readback layer transforms use world XY; imported Bottom artwork is interpreted in Bottom-local XY. Reconcile those frames before reflecting/translating, then verify shared hole centers in world XY and the physical flip exactly once. Use `validate_cam_plan` with the ordered `setup_sequence`, save one project, and inspect each side's ordered operations separately. The PCB guide carries illustrated copper/coating stages across the flip. Native stock export/reload requires a common source STEP frame and does not simulate coating/cure.

If separate projects are needed for a particular workflow, keep `result.mks` as the final physical setup and save the other projects alongside it. Save each native `validate_cam_plan` response separately. `validation.json` can be a manifest with `validation_scope:"separate_projects"` and physical-order `projects:[{side,project_file,validation_file}]`, using paths inside output. The eval checker derives the combined sequence and configuration result from those reports; it rejects missing/failed projects and duplicate operation IDs. `plan.json` still covers the whole job in physical order. `inspection.json.setups` contains one final critique per matching physical `side`, with exactly that project's final operation IDs. Put additional stage captures in separate inspection files for guide evidence. This verifies submitted reports and coverage, not physical registration or cumulative simulation between projects.

If MCP cannot apply the required bottom setup/geometry transform or maintain a verified coordinate frame, deliver the supported work and mark bottom-side machining/registration unresolved. A written flip plan alone is not a calculated bottom-side job. Separate stage projects may be saved when supported, with project paths, side/transform, operation IDs and per-project validation recorded in plan.json. The current validate_cam_plan checks only the active project; it does not certify registration or cross-project completeness. Do not manufacture an aggregate validation pass.

## Evidence and handoff

After finalizing the inspection records, build one PCB material-stage guide with
[the shared PCB contract](pcb-guide.md).
Use distinct top/bottom artwork in one source frame. Show bare copper, visible
isolated tracks, green cured mask, exposed copper at supplied openings, then real
holes and the tabbed profile. Do not import white/black drill marks from a copper
preview or show final holes early. Keep actual read-back tab positions and their
setup-to-source transform. Describe manual tab removal/edge dressing before the
released view. Keep the same physical part through the flip, without mirroring
the bottom artwork a second time.

Supply operation-specific unaltered Makera stock/path captures beside those
illustrations via `native_evidence`; never recolor gray native stock green. Missing
captures and failed/empty/stalled previews remain explicit. Coating/cure is not simulated; native geometric carry-over is available only
through the supported stock snapshot workflow. A
finished engine state is separate from acceptable copper continuity, aperture
fit, hole geometry, or safe retention. Record discrepancies rather than fixing
the drawing to make native evidence appear correct.

Record layer roles/placement, stage order, hole groups and selected cutters, fixture/alignment coordinates, flip transform and retention/release decisions in plan.json. Account for every expected feature; explicitly unresolved process/tooling/transform gaps make the affected work incomplete.

In checkpoint mode, compare isolated cutting paths with preserved copper and pads, then inspect simulated removal where meaningful. Inspect minimum clearances and annuli, mask apertures, distinct hole sizes, profile/notch and registration positions. Stock simulation may not represent a 35 micrometre copper layer or mask accurately: use layer overlays and numeric checks alongside it, and record that limitation. Never treat top copper paths as proof of correct bottom placement or simulate coating/cure/physical flipping as if they were cutting moves. Finish by exiting preview, showing the toolpath list and saving the review project(s). No machine job export or physical execution.
