---
name: build-model
description: Design a buildable LEGO-style brick model from a text description, render it, and ask for approval; after approval, deliver its parts list, step-by-step instructions, LeoCAD file, and a LEGO Pick a Brick order file. Use when the user asks to build, design, or make a model, MOC, or brick version of something, such as "build a small red lighthouse".
---

# Build a brick model

Turn the user's description into a model built from real parts. The work runs in two
phases with an approval stop between them, because the full set of outputs takes a
long time to produce:

- **Phase 1, design.** Design the model and render images of the finished build.
  Then stop and ask the user to approve the design.
- **Phase 2, build outputs.** After the user approves, produce the parts list, the
  Pick a Brick order file, the LeoCAD file, and the instruction booklet.

The LDraw model file is the source of truth. Write it first, render it with
`render_model`, and derive every phase 2 output from it.

## Phase 1: Design

1. **Study a reference.** Before you design, call `search_projects` for an official
   set or fan model of the same subject (or a close one), and read one with
   `get_project` or `get_submodel`. Note the part count, footprint, and the parts and
   techniques it uses for shape and detail. Aim to match that level of detail.
2. **Plan.** Decide the scale, footprint, silhouette, and color scheme, then list the
   features that make the subject recognizable and the technique for each. Follow
   "Detail baseline". Choose a size that is large enough to show those features.
3. **Choose parts.** Use the brick-art lookup tools: `find_by_use` for parts that can
   represent something (a leaf, a window), `search_parts` by size and category,
   `get_part` for dimensions and connections, `find_compatible_parts` for what
   attaches to what, and `list_colors` with `partNum` to confirm a part comes in a
   color. `search_projects` and `get_submodel` show how official sets build similar
   things, with exact positions. A color in `get_part` with `pickABrick.elementId: null`
   is not sold on Pick a Brick: pick another color or part.
4. **Write the model.** Create a folder named after the model in the current working
   directory (for example `./lighthouse/`), and write `<name>.ldr` there. See
   "LDraw model format". Write the `0 STEP` lines and step text now, so phase 2 can
   use the file as it is. Build it strong: stagger the seams from layer to layer, and join
   each large section to the next with plates at more than one height, never one plate.
5. **Render.** Call `render_model` with the absolute path of the `.ldr` file. It
   writes `<name>-front.png` and `<name>-angle.png` next to the model and returns
   their paths, plus a tally of every part and color the file places.
6. **Check.** Look at both images. Fix and re-render when a part floats, overlaps
   another part, faces the wrong way, or does not connect. Compare the returned
   tally with your intended parts list; the tally is what the file actually contains.
7. **Refine.** Review the images against "Detail baseline" as a critic would. If the
   model looks blocky, flat, or pixelated, or if it misses a feature from your plan,
   add detail and render again. Do at least one refinement pass before you ask for
   approval.
8. **Ask for approval.** Show the user both images, and give a short summary: the
   total part count and number of distinct parts from the tally, the footprint and
   height in studs, the colors, and the features you modeled. Give the path of the
   `.ldr` file. Then ask the user to approve the design or to say what to change, and
   end your turn. Don't start phase 2 until the user approves.

When the user asks for changes, edit the `.ldr` file, repeat steps 5 to 7, and ask
for approval again. Skip the approval stop only when the user says to produce
everything without stopping, for example "build it all" or "no need to check
with me".

## Phase 2: Build outputs

Start phase 2 when the user approves the design. If the approval arrives in a later
conversation, start from the existing `<name>.ldr` file; you don't need to render it
again unless it changed.

1. **Instruction booklet.** Call `render_instructions` with the absolute path of the
   `.ldr` file. It checks every step for floating, overlapping, and off-grid parts,
   then writes `<name>-instructions.pdf` and `<name>-step-NN.png` next to the model
   (or in `outDir`). See "Instruction booklet" below for how to act on the result.
   Any change to the `.ldr` file after this, including a fix for a finding, makes the
   booklet stale: run `render_model` and `render_instructions` again before you
   deliver. If a fix changes how the model looks, show the user the new images when
   you deliver. If `render_instructions` fails (no browser, or an error), deliver the
   rest without the PDF and tell the user why.
2. **LeoCAD file.** Call `leocad_file` with the absolute path of the `.ldr` file. It
   writes `<name>.mpd` next to the model: one file holding the model and every
   submodel, with `Front` and `Three-quarter` cameras that match the `render_model`
   views. Run it again after any change to the `.ldr` file. See "Editing in LeoCAD"
   below.
3. **Pick a Brick list.** Call `pick_a_brick_list` with the absolute path of the
   `.ldr` file, check its guesses on Pick a Brick, and call it again with the
   results. See "Pick a Brick list" below. Run it again after any change to the
   `.ldr` file.
4. **Deliver.** Write `<name>.md` with the parts list, a "Buying the parts" section,
   and the instructions. Give the paths of the `.ldr`, `.mpd`, `.md`,
   `-instructions.pdf`, `-pick-a-brick.csv`, and PNG files.

## Detail baseline

The first version must look like a finished set, not a stack of plain bricks. A
model built only from rectangular bricks and plates reads as pixel art. Meet these
minimums unless the user asks for something simpler, such as a microscale model:

- **Size.** Aim for 80 to 250 parts for a typical subject. Small subjects, such as
  a mailbox or a mushroom, can use 40 or more parts. Buildings, vehicles, and
  scenes often need 300 or more parts.
- **Part variety.** Use at least 20 distinct part types. No single plain brick or
  plate type makes up more than about a third of the parts.
- **Shaped silhouette.** Shape every edge and roofline that is not square in the
  real subject. Use slopes, curved slopes, inverted slopes, wedges, arches, round
  bricks, cones, and dishes instead of stair-stepped bricks.
- **Finished surfaces.** Cover visible top surfaces with tiles where the real subject
  is smooth. Leave studs only where they add texture, such as on grass or rock.
- **Sideways building.** Use bricks with studs on the side (SNOT bricks), brackets,
  and headlight bricks to mount details on vertical faces, such as windows, signs,
  trim, and panels.
- **Small details.** Add at least 5 kinds of detail that make the subject
  recognizable. Examples include windows with frames, doors, lamps, railings,
  fences, plants, rocks, signs, eyes, buttons, handles, and grilles. Use
  `find_by_use` to find parts that can represent each one.
- **Color.** Use 3 to 6 colors with intent: a main color, a secondary color, an
  accent color, and darker or lighter shades for depth. Break up large single-color
  walls with a texture, a trim line, or a variation in shade.
- **Base or context.** Give a standing subject a base, terrain, or ground plate with
  its own detail, unless the subject is a vehicle or a free-standing object.

Use submodels for repeated or complex assemblies, such as a window, a wheel set, or
a roof section. This keeps a larger model manageable.

## LDraw model format

A part placement is one line:

```
1 <color> <x> <y> <z> <a> <b> <c> <d> <e> <f> <g> <h> <i> <part>.dat
```

- **Units:** a stud pitch is 20 LDU, a plate is 8 LDU tall, and a brick is 24 LDU
  tall. Studs are not included in those heights.
- **Axes:** y points down, so higher parts have more negative y. The model's front
  faces -z.
- **Origin:** most parts have their origin at the top center of the body, below the
  studs. A brick placed at y = 0 sits on top of a brick placed at y = 24.
- **Rotation:** `a b c / d e f / g h i` is a 3x3 rotation matrix by rows. The identity
  is `1 0 0 0 1 0 0 0 1`.
- **Part:** the LDraw file name of the part, which is usually the Rebrickable part
  number, such as `3001.dat`. `get_part` returns it as `ldrawFile`.
- **Color:** an LDraw color code. For common colors the code equals the Rebrickable
  color id. The `render_model` tally names each code from LDraw's own color table, so
  check that the names match the colors you chose.
- **Steps:** put `0 STEP` after each group of parts that makes one build step.
  Each step adds parts that attach to what is already built. Keep a step to 8 added
  parts or fewer.
- **Every part a step adds must show in its picture.** The booklet draws each step from
  one camera, so a step must not hide its own parts:
  - Build from the bottom up. Give a step parts from one layer, plus parts from the
    layer directly above only where they are needed to join the pieces below, and
    only if they cover at most half of each part beneath them. Never stack three
    layers in one step: the top layer hides the bottom one.
  - A step that slides a part under parts placed earlier, or that adds parts on the
    side facing away from the camera, needs its own view (see **View**).
  - Smooth undersides, such as inverted tiles under a hull, go last in their
    section, in steps drawn from below.
  - When a generator writes the steps, it must apply these rules itself: grouping
    parts only by "touches what is built" stacks several layers into one step.
- **Every part must go on by hand.** A part goes on from above or from below, so when its
  step comes, one of those two directions must be free. Never leave a gap that is closed
  above and below for a later part: `render_instructions` does not check this. When a
  generator writes the steps, have it check every part for this too.
- **View:** `0 ROTSTEP <x> <y> <z> ABS` turns the camera for the steps after it, and
  `0 ROTSTEP END` returns to the default view. A `ROTSTEP` line also ends the current
  step, like `0 STEP`, so put it in place of the `0 STEP` that ends the step before the
  one you want turned. `x` tilts the camera and `y` turns it around the model, both in
  degrees from the default front-left view from above: `0 ROTSTEP -60 0 0 ABS` looks
  from below, and `0 ROTSTEP 0 180 0 ABS` looks from the far side.
- **Step text:** put one `0 // <sentence>` line inside each step. It becomes that step's
  text in the booklet and the `.md` file, so write what the builder does in that step: turn
  the model over, where the new parts go, and which way hinges or side studs face. Name
  only parts this step adds. Keep it under about 200 characters.
- **Header:** start the file with `0 <Model title>`, `0 Name: <name>.ldr`, and
  `0 Author: brick-art`.

Large models can split into submodels: write each one as its own `.ldr` file in the
same folder and place it with a type 1 line like a part. `render_model` reads them
from the model's folder. A submodel of 8 parts or fewer appears in the booklet as a
callout box beside the step that uses it. A larger submodel gets its own numbered
section, and each color it is placed in gets its own section.

## Parts list

One row per part and color: quantity, part number, part name, color name, and
size. The totals must match the `render_model` tally.

## Instruction booklet

`render_instructions` returns `status`, `checked`, `pdf`, `steps`, `findings`,
`accepted`, and `totalParts`.

- **Blocked.** Findings of kind `floating`, `overlap`, and `off-grid` block the build.
  The status is `blocked`, no PDF is written, and any PDF from an earlier run is
  removed. Fix each one in the `.ldr` file and run the tool again.
- **Hinge knuckles.** The knuckle of a locking (click) hinge stands about half a plate above
  its plate, past the plate's end. Leave the space over and around it open, or let it stick
  out past the bricks above. A part in the way is an `overlap` finding that names the
  knuckle, even when the two parts share a stud or the sub-assembly is accepted. Some hinge
  parts have no hinge data and are not checked, so look at those yourself.
- **Floating clusters.** A `floating` (or `off-grid`) finding covers one cluster: the
  parts of one step that connect to each other but not to the model. Its message gives
  the part count, up to 5 parts with color and position, and either "first joins the
  model in step N via <part> at <position>" or "never joins the finished model". Inside
  a section or callout the message names it instead: "sub-assembly <id>" or "callout
  <file>". A
  cluster that joins in a later step is still blocking: move the joining part into
  the cluster's step or earlier, or reorder the steps. A cluster that never joins
  needs its position or a connecting part fixed. The finding's `part`, `pos`, and
  `source` name the cluster's first part.
- **Accepting a part.** Put `0 !BRICKART CONNECTED` on the line before a part to accept
  it. Put it before a submodel reference to accept that whole group. Accepting parts
  inside a submodel does not accept the submodel's attachment; only the line before its
  reference does. Use it only after
  you check in the render that the part really attaches, and tell the user which parts
  you accepted (the `accepted` list names them).
- **Weak joints.** Connected is not the same as strong. A `weak-joint` finding names a large
  group of parts that only a few studs hold to the rest of its section, often all on one
  plate. It does not block, but treat it as a defect in the design: add plates that cross
  the joint, then run the tool again. Leave one only where the section is meant to lift off,
  such as a roof, and tell the user. The usual cause is a stack of layers with their seams in
  the same place, so stagger the seams from layer to layer as in a brick wall. The check
  counts studs only. It cannot judge hinges, pins, clips, or clutch, so say so when a large
  section hangs on a hinge.
- **Hidden parts.** An `unverified` finding whose message ends "new part is hidden from
  the camera" is a defect, not a note: that step's picture lists a part it does not
  show, and a builder cannot follow it. Don't dismiss these as harmless, even when the
  hidden parts are underside parts. Fix each one by regrouping the steps or giving the
  step its own view (see "LDraw model format"), and run the tool again until there are
  none.
- **Close-ups.** Each step also has a close-up, `<name>-step-NN-closeup.png` (`closeup` in the
  step), with earlier parts grey and each kind of new part in its own colour. A finding that
  ends "new part is hard to see in the close-up" is a defect too: fix it the same way.
- **Look at the pictures.** The findings are not enough on their own. Before you
  deliver, open at least the first three step images and a sample from each section,
  and compare each picture with its `parts` list. Every listed part must be visible in
  the picture.
- **Non-blocking findings.** `unverified` also means a connection could not be checked:
  no connection data but touching the model, a possible overlap, or contact with a
  part that has no data. A part with no connection data that touches nothing is
  `floating`, not `unverified`. `large-step` means a step adds more than 8 parts
  (a warning) or is too crowded for one page (blocking: the page would clip it, so split the
  step). Report both kinds to the user, and split large steps when you can.
- **Unchecked.** When `checked` is `false`, the parts database was not available and
  no connections were checked. Tell the user.

## Instructions

Generate the instruction section of `<name>.md` from the `steps` the tool returns. For
each step, write its number, its `text`, the embedded images `<name>-step-NN.png` and
`<name>-step-NN-closeup.png`, its
`parts`, and its `inserts`. `parts` are the parts the step adds by hand: loose parts
and callout parts, counted over every callout instance. Each entry in `inserts` is a
sub-assembly added whole: write "add sub-assembly <section>" (with "Nx" when
`quantity` is more than 1), and don't list its parts again, since its own section's
steps list them. Group steps by `section`; when a step's `sectionQuantity` is more
than 1, say that the section is built that many times. Summed over all steps, each
step's parts times its `sectionQuantity` equal `totalParts`. The deliverables include
`<name>-instructions.pdf`.

## Pick a Brick list

`pick_a_brick_list` writes `<name>-pick-a-brick.csv`: one `elementId,quantity` line per
LEGO element, the upload format of LEGO Pick a Brick. An element ID names one part in
one color. Most parts have several element IDs per color, and Pick a Brick sells only
some of them, so the tool starts each row on a guess (`source: "guess"`) and returns
every row's `candidates`, plus `searchUrls` that cover all candidates. A row the database
already has a Pick a Brick check for starts from it instead: `known-sold` with the element,
or `known-not-sold`, with the check's date in `checkedOn`. Those rows don't count as
`unchecked`.

Check the guesses in a browser when one is available:

1. **Search.** Open each URL in `searchUrls`. On the first visit, choose
   **Continue** on the age screen and **Reject All** on the cookie banner. Each
   result card is an element that Pick a Brick sells: read the element ID from the
   card image's alt text, `Element <id>` (for example, run
   `[...document.querySelectorAll('[data-test=pab-item] img')].map((i) => i.alt)`).
   A row whose candidates include a shown ID is sold as that element. A search by
   element ID can miss an element that Pick a Brick does sell, so look up every row
   without a card in step 2 before calling it not sold.
2. **Look up the rest.** For a row with no card, search Pick a Brick for its part
   number. LEGO sometimes sells a part under a newer design number, and the search
   finds it. Open the card of the matching part. Its color list holds each color
   Pick a Brick sells, and each option's value is that color's element ID. LEGO's
   color names differ from LDraw's: Dark Stone Grey is Dark Bluish Grey, Medium
   Stone Grey is Light Bluish Grey, Brick Yellow is Tan, New Dark Red is Dark Red,
   Warm Gold is Pearl Gold, and Transparent Black is Trans Brown. When the
   color is listed, use its element ID; otherwise the row is not sold.
3. **Record.** Call `pick_a_brick_list` again with `overrides`: one entry per row,
   with the row's `part` and `color` and the element ID you found, or `null` when
   Pick a Brick does not sell it. The result's `unchecked` count should be 0, and
   `unusedOverrides` should be empty.

When a `known-not-sold` row matters to the model, change the part or color to one that
is sold, as you would for any row that is not sold.

Only read Pick a Brick: don't add pieces to the bag, sign in, or upload files.
Without a browser, deliver the CSV with its guesses, and tell the user that some
lines may fail to upload.

In `<name>.md`, add a "Buying the parts" section after the parts list. Give the CSV's
part count and line count, and list the rows the CSV leaves out (`not-sold` and
`no-element`) with quantity, part, name, and color. Also list each part bought as a
different design number than the model uses. Pick a Brick takes at most 200 lines
per upload: when `lineCount` is over 200, say how to split the CSV.

## If rendering fails

`render_model` needs Chrome, Edge, Chromium, or Brave. Without a GPU it falls back to
software rendering, which takes longer. The first render downloads the LDraw parts
library, about 145 MB, unless it is already cached.

When `render_model` reports that no browser is installed, tell the user, and offer an
SVG drawing of the model as a fallback. When it reports a missing part, fix the part
name in the `.ldr` file and render again.

## Editing in LeoCAD

`leocad_file` writes `<name>.mpd`, which the user can open in LeoCAD to edit, view,
render, and share. The `.ldr` and its submodel files are never changed.

- The `.mpd` carries a hash line. If the user edits and saves it in LeoCAD, the tool
  refuses to replace it. Don't pass `overwrite: true` unless the user asks.
- After the user edits the `.mpd`, it is the input for any re-render. Pass the `.mpd`
  to `render_model`, `render_instructions`, and `pick_a_brick_list`; each accepts it.
  The `.ldr` no longer matches the model.
- When LeoCAD saves, it rewrites the header and camera lines and uses CRLF line
  endings. It keeps the `0 STEP` lines and other `0` comment lines. The rewrite drops
  or changes the hash line, so `leocad_file` then refuses to overwrite the file. That
  is intended: the file holds the user's edits.
