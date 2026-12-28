# Rotary controls

Native rotary carving uses a fixed X axis. Configure a rotary project and cylindrical stock explicitly.

- new_project with machining_mode set to rotary and stock shape set to cylindrical initializes continuous carving.
- configure_stock uses length along X and diameter in Y/Z.
- create_toolpath with kind rotary_relief creates continuous carving using an explicit flat or ball cutter, material profile and rough/finish parameters.
- enable_rotary_indexed_setups preserves a backup and enables cardinal indexed coordinates.
- select_rotary_indexed_setup selects A0, A90, A180 or A270. These expose source +Z, +Y, -Z and -Y respectively.
- list_indexed_hole_candidates and create_indexed_hole handle supported radial drilling and circular pocketing selections.

list_setups distinguishes indexed coordinates from continuous-rotation operations. A fixed coordinate matrix describes an indexed pose; the continuous operation varies its angle along the path.

Generated output, saved order, tool numbers and simulation selection require the same checks as ordinary milling. A physical transfer between a rotary fixture and a vise additionally requires a locating and holding plan.

The exposed subset does not provide arbitrary-angle positioning or general simultaneous multi-axis machining. Cutter reach, chuck/tailstock space, holder clearance and physical angular registration require verification for the actual setup.

See [the rotary skill reference](../skills/makera-cam/references/rotary.md) for agent procedure and MCP tools/list for parameter definitions.
