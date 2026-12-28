# Local hover inspector (debug only)

Human exploration of imported STEP faces in the pinned Studio build. This is a terminal utility, not an agent MCP tool. It does not modify model geometry, stock, camera, operation selections, calculations or project files.

## Start

Open the model in the ordinary CAM view and exit Preview. Disconnect any other MCP agent cleanly. From the repository root:

```powershell
npm run studio:hover
```

The PowerShell launcher uses MAKERA_STUDIO_EXE if supplied, otherwise finds the single running Studio executable. The existing hash check and exclusive bridge lock apply. It never launches Studio or opens/replaces a document.

Move the pointer over the model in Studio. The terminal prints a compact record when the hovered face changes. A temporary transparent debug window over the viewport colors that face and shows its native face ID, surface type and mesh prefix. Each face gets a randomly chosen color that stays stable during the session. Activate Studio to see the overlay; it hides when Studio loses focus or the pointer leaves the viewport. Geometry is cached once; cursor/camera state is sampled serially about every 200 ms. Orbit/zoom normally; no clicking is needed for face picking.

The overlay does not recolor saved meshes or change native selections. It is click-through and uses a software depth buffer to avoid painting a face through other CAD faces. It is separate from Studio's framebuffer: `capture_viewport` does not include this external debug overlay. Agent-labeled captures remain a separate future capability. To use terminal-only debugging, run `npm run studio:hover -- --no-overlay`.

Placement uses the viewport's Qt coordinates relative to its top-level window, then the actual Win32 physical client rectangle. The overlay helper handles its own DPI context and WPF layout scale separately; it does not change Studio or system display scaling. This avoids shrinking/shifting the highlight when Qt uses logical pixels (for example, 2220 logical pixels covering 2960 screen pixels). Local `overlay.json.status.json` records target, actual window and image screen bounds for alignment debugging.

| Key in inspector terminal | Action |
|---|---|
| Space | Pause/resume output (overlay hides while paused) |
| R | Reload after model, setup or operation edits |
| Enter | Repeat the latest sample |
| F | Print the latest full metadata record |
| Q / Ctrl+C | Stop and detach cleanly |

Use Q/Ctrl+C rather than forcibly killing/closing the terminal. Unclean exits can require a Studio restart under the existing bridge guard. Quit this inspector before reconnecting Claude.

## Output

- Project, machining side, model name/ID, mesh ID and native face ID.
- Approximate intersection in native-world millimetres.
- Available face metadata: source/world bounds, vertex count, fitted surface normal/radius/axis/orientation/error where recognized.
- Matching inferred feature records, including member/cap/support faces, dimensions/depths, access/termination, operation associations and warnings where available.

Missing inference stays missing. Surface fits are source-space; hit/face bounds are native-world; feature bounds/depths follow the setup active at refresh. Source BRep indices are not native face IDs.

The printed output folder under ignored `~/.toolpath-copilot/logs/hover-debug/<timestamp>/` contains full `current.json` (latest emitted record) and `events.jsonl` (history), even though terminal output is compact. Overlay state and two reused bitmap buffers are also local to that folder. Only face/status changes are saved, so a saved hit point belongs to that emitted sample. Enter repeats the latest polled sample; F prints full details. Import/setup changes request a refresh; press R after other edits too.

## Limits

This is software ray picking against Studio's indexed STEP triangles using the existing orthographic CAM camera fields. It is not native hover state, exact BRep picking or screenshot analysis. The nearest triangle of a visible registered model wins; curved edges depend on tessellation and adjoining faces can alternate at boundaries.

It ignores stock, vectors, generated paths and other non-model occluders. Hide blue paths manually if they obscure CAD. Preview/simulated stock, per-face visibility/transparency and perspective rendering are unsupported. This is a cached inspection session, not full live document tracking.

## Bounded checks

```powershell
node native/hover-picking-test.mjs
npm run studio:hover -- --once
npm run studio:hover -- --check
```

The first is offline. `--once` samples the pointer and detaches. `--check` picks a 3 x 3 viewport grid without moving the pointer or changing the view; it does not establish human agreement with every on-screen pixel.
