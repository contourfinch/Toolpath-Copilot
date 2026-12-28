# Geometry positioning

## Imported 2D layers

`get_layer_transforms` reads active-setup layer bounds and object counts; full detail includes object matrices. `move_layers` translates whole selected layers by a common `delta_mm=[world X,world Y]`, using Studio's native move control. DXF, Gerber and Excellon sources stay unchanged. Include all related layers when preserving registration; one imported file may create multiple layers.

Moves require a new `.mks` backup and active 3-axis Top/Bottom, with no CAM in any setup and no Preview. Coordinates match `list_objects`: native world millimetres centred on stock. The bridge converts Bottom's mirrored toolbar X internally. It verifies selected transforms/bounds/dimensions and unchanged unselected geometry, other setups, models and stock. Rotation, scaling and automatic centring are not supported for layers. A failed post-move verification requires inspection before retrying.

`mirror_layers` uses Studio's native Mirror command on whole selected layers without copying them. `axis="x"` means X becomes -X about world zero; `axis="y"` means Y becomes -Y. Z and dimensions remain unchanged. It has the same pre-CAM, backup and verification requirements as movement. Two identical reflections undo each other.

Bottom source import treats source XY as Bottom machining XY, whose X is opposite native-world X. For artwork exported in a common CAD/world frame, reflect the Bottom import in world X before applying the common placement offset. Already transformed Bottom artwork needs no additional reflection. Check asymmetric shared landmarks and the `list_setups` matrices. Finish positioning all sides before adding any CAM; a generic mirror is not itself proof of cross-side registration.

## STEP models

These tools prepare imported STEP geometry before CAM. They use the actual native-world transform and bounds.

| Tool | Effect |
|---|---|
| get_model_transform | Reads the world matrix, centre, bounds and dimensions. |
| move_model | Applies a relative world-XYZ translation in millimetres. |
| rotate_model | Rotates about the model centre around one world axis in right-handed degrees. |
| scale_model | Applies a positive uniform factor about the centre. All part dimensions change. |

Mutations require a new backup path and the supported pre-CAM state. Stock dimensions are configured separately. Read returned native_pivot_mm and pivot_correction_mm when native cached bounds require pivot compensation.

After a transform, re-read geometry bounds and feature directions. Recreate outlines and access calculations that depended on the previous pose. Verify a useful view and stock fit before calculating paths.

A camera preset changes the view. Physical reorientation requires the model/setup transforms and a corresponding holding plan. Detailed operation preparation is covered by the [machining reference](../skills/makera-cam/references/machining.md).
