# brick-art

## Project goal

Generate LEGO-style brick constructions from a text prompt, the way image
models generate pictures from a prompt. The user describes what they want
("a small red lighthouse on a rocky base"), and Claude, using this project as
a plugin, designs a buildable model from real brick parts.

## Required outputs for every build

For each prompt, produce all four of these, in two phases. First design the
model and produce the rendered images (3), then ask the user to approve the
design. Produce the parts list (1), the instruction manual (2), and the LeoCAD
file (4) only after the user approves:

1. **Parts list.** Every brick the model uses, with part type, dimensions,
   color, and quantity.
2. **Step-by-step instruction manual.** An ordered build sequence a person can
   follow, where each step adds a small set of parts to the model built so
   far. Delivered as a LEGO-style PDF booklet (`<name>-instructions.pdf`) with
   one `<name>-step-NN.png` image per step and a colour-coded
   `<name>-step-NN-closeup.png` of where its new parts go, made by
   `render_instructions`.
3. **Rendered images.** Studio-lit PNGs of the fully built model, front and
   three-quarter, made by the `render_model` tool from the official 3D shape of
   every part. Fall back to an SVG drawing only when rendering is unavailable.
4. **LeoCAD file.** `<name>.mpd`, made by the `leocad_file` tool: the model and
   its submodels in one file, with `Front` and `Three-quarter` cameras.

## Guiding principles

- Use real, commonly available brick parts and colors so a person can build
  the model with physical bricks.
- Keep the model physically buildable: every brick connects to the model, and
  each step only adds parts that attach to what already exists.
- Keep the parts list, instructions, and images consistent with each other.
  They describe the same model: the LDraw `.ldr` file is the source of truth,
  and the other outputs derive from it.

## Status

The parts database and lookup tools exist: a local database of real parts,
colors, and connection geometry, exposed to Claude through an MCP server. The
database also holds projects (official sets, OMR positions and build steps,
and optional fan designs), with search and sub-model tools. CI publishes the
database as a GitHub release, and the plugin downloads it.

Models are LDraw `.ldr` files, with `0 STEP` lines marking the build steps. The
`render_model` MCP tool renders them with three.js in a headless Chromium-based
browser, reading parts straight from the LDraw library zip (`src/render/`). The
`build-model` skill (`skills/build-model/SKILL.md`) is the build workflow.

The `render_instructions` MCP tool (`src/instructions/`) checks every step for
floating, overlapping, and off-grid parts, then builds the PDF booklet and step
images. A model with blocking findings is not rendered. It also warns about weak
joints: large groups of parts held to their section by few studs (`strength.ts`).

The `pick_a_brick_list` MCP tool (`src/order/`) writes `<name>-pick-a-brick.csv`,
the model's parts as LEGO element IDs for upload to LEGO Pick a Brick. Element
IDs come from the database's `elements` table (schema 4). The skill has Claude
check the tool's guesses on Pick a Brick in a browser and pass the results back
as overrides. Checks worth keeping go in `curated/pick-a-brick.yaml` (sold
elements, and parts or colors not sold), which the seed loads into the
`pick_a_brick` table; `pick_a_brick_list` starts from them and `get_part` shows them
on each color. `npm run pick-a-brick:apply` writes the file into the current
database without a reseed.

The `leocad_file` MCP tool (`src/leocad/`) writes `<name>.mpd`, one LDraw file
with the model and every submodel, LeoCAD model properties, and cameras that
match the `render_model` views. It refuses to replace an `.mpd` edited since it
was written, unless called with `overwrite`.

The plugin packaging is in `.claude-plugin/`. Opening this repo directly in
Claude Code is for development only; test the plugin with
`claude --plugin-dir .`.
