# All-visible face IDs (human debug prototype)

From the repository root, with one supported Studio open in its CAD/CAM view:

```powershell
npm run studio:face-labels -- on
npm run studio:face-labels -- off
```

Compare a neutral overview with a colored close-up:

```powershell
npm run studio:face-labels -- on --ids-only --limit 30
npm run studio:face-labels -- on --colors --all
```

These options update a running label session without restarting it. `--limit N` selects the largest visible screen areas; `--all` restores all visible IDs. A plain `on` preserves the current style, or starts IDs-only/all faces in a new session. Filtered faces and labels that failed placement are counted separately and recorded in `labels.json`.

Colored mode uses a light transparent face tint with a matching opaque label background and leader line, black label borders and contrast-selected black/white text. Colors stay fixed while that session runs, including rotation and switching modes. New assignments try to distinguish faces sharing screen boundaries; this is a display heuristic, not CAD adjacency. A finite palette is reused, so IDs remain authoritative. With a label limit, only selected faces are tinted; other geometry stays neutral. Existing shading/edges remain visible through the tint. Color recognition benefits for agents remain unmeasured.

`on` starts a background inspector and returns. Activate Studio to see the labels; rotate/zoom normally. `off` requests a clean overlay shutdown and bridge detach. Repeating either command is harmless. Disconnect Claude or quit the hover inspector first: this tool uses the same exclusive, hash-checked Studio bridge. Turn labels off before reconnecting an agent. No force-killing a native session is used.

This mode shows face IDs only, without naming floors, walls, fillets or machining features. With one mesh the label is its native face number; with multiple meshes labels are qualified (for example M1:25), with the mapping in the session's `labels.json`. IDs are local to their mesh/document and are not source STEP BRep indices.

## Layout

- The existing CAD depth buffer determines visible faces and visible screen area, including occlusion by other CAD faces.
- Every face with visible raster pixels is attempted by default. Larger visible faces get placement priority. An explicit `--limit` filters to the largest visible screen areas and reports what was filtered.
- Anchors are actual visible pixels rather than potentially empty centroids. A label can move away from its face with a leader line.
- Label boxes have a small separation and stay inside the viewport. Leaders can cross; no perfect packing or aesthetic layout is promised.
- If a box cannot fit within 240 logical pixels of its anchor, that face is listed in `omitted`; the overlay reports placed/visible/not-placed counts. No omission is hidden.
- Visibility is sampled at up to 2400 pixels along the viewport's longest logical dimension. A subpixel face may require zooming before it appears. Visible screen area is not physical CAD surface area.
- Camera changes clear stale labels. The layout refreshes after the camera settles and is cached while unchanged. Moving the window uses the existing physical-pixel/DPI placement correction.

The overlay is click-through, hides outside Studio focus, and does not modify geometry, camera, stock, CAM selections or calculations. It ignores vectors/toolpath/stock occlusion; Preview/simulated stock is unsupported. Turn labels off/on after manually changing geometry or transforms. New imports and machining-side changes trigger a geometry refresh.

## Debug artifacts

The command prints its ignored `~/.toolpath-copilot/logs/face-labels/<timestamp>/` directory:

- `status.json`: startup, readiness, counts or failure.
- `labels.json`: native IDs, mesh mapping, visible-pixel counts, anchors, label boxes and explicitly unplaced IDs for the current layout.
- `worker.log`: connection or helper diagnostics.
- `control.json`: local on/off request; normally use the CLI rather than editing it.
- `overlay.json` and its status/error sidecars: UI placement and rendering diagnostics.

The shared `active.json` only locates this tool's process/session. An unclean process kill still falls under the existing bridge restart guard. The external overlay is visible on the desktop. Native `capture_viewport` captures Studio's framebuffer and omits that overlay.
