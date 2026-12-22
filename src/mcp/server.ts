import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CurrentDb } from '../db/open.ts';
import { isLockHeld, readState } from '../seed/lock.ts';
import { dataPaths } from '../paths.ts';
import { searchParts } from '../lookup/search-parts.ts';
import { getPart } from '../lookup/get-part.ts';
import { listColors } from '../lookup/list-colors.ts';
import { databaseStatus } from '../lookup/status.ts';
import { findByUse } from '../lookup/find-by-use.ts';
import { findCompatible } from '../lookup/find-compatible.ts';
import { searchProjects } from '../lookup/search-projects.ts';
import { getProject } from '../lookup/get-project.ts';
import { getSubmodel } from '../lookup/get-submodel.ts';
import { readUpdateState } from '../release/download.ts';
import { findSubstitutes } from '../lookup/find-substitutes.ts';
import { TRAITS } from '../derive/traits.ts';
import { findBrowser } from '../render/browser.ts';
import { openLDrawLibrary } from '../render/library.ts';
import { buildInstructions } from '../instructions/build.ts';
import { dbGeometry } from '../instructions/geometry.ts';
import { renderModel, type RenderView } from '../render/render.ts';
import type { ConnectionType } from '../types.ts';
import { writeLeoCadFile } from '../leocad/write.ts';
import { PICK_A_BRICK_URL, UPLOAD_LIMIT, writePickABrickList, type Override } from '../order/pick-a-brick.ts';

const CONNECTION_TYPES = [
  'stud', 'stud_receptor', 'bar', 'bar_holder', 'clip', 'pin', 'pin_hole',
  'axle', 'axle_hole', 'ball', 'socket', 'hinge_m', 'hinge_f', 'other',
] as const satisfies readonly ConnectionType[];

/** Family names in curated/color-families.yaml; tests/mcp/server.test.ts checks they match. */
export const COLOR_FAMILIES = [
  'black', 'white', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink',
  'brown', 'tan', 'transparent', 'metallic', 'other',
] as const;

const int = z.number().int();
const range = z.union([int, z.tuple([int, int])]);
const limit = int.min(1).max(200).optional().describe('Maximum number of results, 1 to 200 (default 25).');

const SIZE_FRAME =
  "Measured on the part's bounding box in its own frame: studs on top are excluded, protrusions such as handles are included.";
const familyText = `Color family, case-insensitive: one of ${COLOR_FAMILIES.join(', ')}.`;
const partNumText = 'Rebrickable part number, such as "3001".';
const colorText = 'Rebrickable color id (look ids up with list_colors); keeps parts known in that color.';

/** Part filter fields shared by search_parts, find_by_use, and find_compatible_parts. */
const filterFields = {
  category: z.string().optional()
    .describe('Exact Rebrickable part category name, case-insensitive, such as "Bricks", "Plates", or "Bricks Sloped".'),
  width: range.optional()
    .describe(`Width in studs: one integer or an inclusive [min, max] range. ${SIZE_FRAME} Width and depth match in either orientation.`),
  depth: range.optional()
    .describe(`Depth in studs: one integer or an inclusive [min, max] range. ${SIZE_FRAME}`),
  height: range.optional()
    .describe('Height in plates (a brick is 3 plates, studs excluded): one integer or an inclusive [min, max] range.'),
  color: int.optional().describe(colorText),
  colorFamily: z.string().optional().describe(`${familyText} Keeps parts known in a color of that family.`),
  traits: z.array(z.enum(TRAITS)).optional()
    .describe('Traits the part must all have, from a closed vocabulary derived from part names, categories, and connections.'),
  slopeAngle: z.number().optional().describe('Slope angle in degrees, such as 45 or 33, read from the part name.'),
  minSetCount: int.optional().describe('Minimum number of distinct sets the part appears in.'),
  nameContains: z.string().optional().describe('Case-insensitive substring of the part name.'),
  includeIncomplete: z.boolean().optional()
    .describe('Include parts without complete geometry or connection data (default false).'),
  includePrints: z.boolean().optional().describe('Include printed and patterned variants (default false).'),
  includeNonSystem: z.boolean().optional()
    .describe('Include parts from non-System lines such as Duplo, Modulex, and Fabuland (default false).'),
};

const DEFAULTS =
  'Incomplete parts, printed variants, and non-System parts (such as Duplo) are excluded by default, and common parts come first.';

const version = (
  JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }
).version;

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true };

const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const fail = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** Builds the MCP server exposing the parts lookups over the database in dataDir. */
export function createServer(dataDir: string): McpServer {
  const current = new CurrentDb(dataDir);
  const { state: statePath, lock: lockPath } = dataPaths(dataDir);
  const server = new McpServer({ name: 'brick-art-parts', version });
  server.server.onclose = () => current.close();

  const notReady = (): ToolResult => {
    const state = readState(statePath);
    return fail(
      `Parts database is not ready (${state.status}). ${state.lastError ?? 'Seeding runs in the background; try again in a few minutes.'}`,
    );
  };

  /** Wraps a lookup: not-ready and thrown errors become isError results. */
  const withDb =
    <A>(run: (db: NonNullable<ReturnType<CurrentDb['get']>>, args: A) => unknown) =>
    (args: A): ToolResult => {
      try {
        const db = current.get();
        if (db === null) return notReady();
        return ok(run(db, args));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    };

  server.registerTool(
    'search_parts',
    {
      description: `Returns parts matching size, category, color, trait, and name filters. ${DEFAULTS}`,
      inputSchema: { ...filterFields, limit },
    },
    withDb((db, args) => searchParts(db, args)),
  );

  server.registerTool(
    'get_part',
    {
      description: 'Returns full detail for one part: size, geometry, connections, traits, and colors. A color with pickABrick carries a recorded Pick a Brick check: the element sold, or elementId null when it is not sold.',
      inputSchema: { partNum: z.string().describe(partNumText) },
    },
    withDb((db, args: { partNum: string }) => getPart(db, args.partNum)),
  );

  server.registerTool(
    'find_by_use',
    {
      description: `Returns parts that can represent a thing, such as a tree or a window; unreviewed uses are labeled "suggestion". ${DEFAULTS}`,
      inputSchema: {
        represents: z.string()
          .describe('The thing to represent, matched as a case-insensitive substring, such as "tree" or "window".'),
        ...filterFields,
        limit,
      },
    },
    withDb((db, args) => findByUse(db, args)),
  );

  server.registerTool(
    'find_compatible_parts',
    {
      description: `Returns parts with a connection that mates with a connection type or with a given part's connections; give connectionType or partNum. ${DEFAULTS}`,
      inputSchema: {
        connectionType: z.enum(CONNECTION_TYPES).optional()
          .describe('Connection type to mate with, such as "stud" or "bar"; give this or partNum.'),
        partNum: z.string().optional()
          .describe(`${partNumText} Finds parts that mate with its connections; give this or connectionType.`),
        connectionIndex: int.min(0).optional()
          .describe("Zero-based index into the part's connections as get_part lists them; omit to use all of them."),
        ...filterFields,
        limit,
      },
    },
    withDb((db, args) => findCompatible(db, args)),
  );

  server.registerTool(
    'find_substitutes',
    {
      description: `Returns alternates or shorter-part combinations for a part in a color it does not come in; returns nothing when the part exists in that color. ${DEFAULTS}`,
      inputSchema: {
        partNum: z.string().describe(partNumText),
        color: int.describe('Rebrickable color id wanted (look ids up with list_colors).'),
        limit,
      },
    },
    withDb((db, args) => findSubstitutes(db, args)),
  );

  server.registerTool(
    'list_colors',
    {
      description: 'Returns real colors (placeholders excluded), optionally for one color family or the colors one part comes in.',
      inputSchema: {
        family: z.string().optional().describe(familyText),
        partNum: z.string().optional().describe(`${partNumText} Lists only the colors this part comes in.`),
      },
    },
    withDb((db, args) => listColors(db, args)),
  );

  const CREDIT = 'Every result carries its author, license, and URL; credit them when you use the model.';

  server.registerTool(
    'search_projects',
    {
      description: `Returns existing projects (official LEGO sets and fan models) matching name, theme, year, kind, part count, and part filters; projects with build positions come first. ${CREDIT}`,
      inputSchema: {
        nameContains: z.string().optional()
          .describe('Case-insensitive substring of the project name; an exact name match ranks first.'),
        theme: z.string().optional().describe('Theme or parent theme name, case-insensitive, such as "Town".'),
        year: range.optional().describe('Release year: one integer or an inclusive [min, max] range.'),
        kind: z.enum(['official', 'fan']).optional().describe('"official" for LEGO sets, "fan" for fan models.'),
        partCount: range.optional().describe('Total part count: one integer or an inclusive [min, max] range.'),
        usesPart: z.string().optional().describe(`${partNumText} Keeps projects that contain this part.`),
        usesColor: int.optional()
          .describe('Rebrickable color id; keeps projects containing the part in that color, or any part in it when usesPart is omitted.'),
        hasPositions: z.boolean().optional()
          .describe('true keeps only projects with build positions; false keeps only those without.'),
        limit,
      },
    },
    withDb((db, args) => searchProjects(db, args)),
  );

  server.registerTool(
    'get_project',
    {
      description: `Returns full detail for one project: every model author, parts with colors and quantities, and its submodels. ${CREDIT}`,
      inputSchema: { id: int.describe('Project id from search_projects.') },
    },
    (args: { id: number }): ToolResult => {
      try {
        const db = current.get();
        if (db === null) return notReady();
        const project = getProject(db, args.id);
        return project === null ? fail(`No project with id ${args.id}.`) : ok(project);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'get_submodel',
    {
      description: `Returns the placed parts of one sub-assembly step by step (part, color, position, and rotation matrix); each placement's kind is part, submodel, primitive, segment, or unmatched. Transforms are in LDraw units (stud 20, plate 8, y axis down) and relative to the requested sub-assembly's origin. Steps come back whole, up to maxPlacements; continue from nextStep. Results may be truncated when expansion is very large or deeply nested; check "truncated". ${CREDIT}`,
      inputSchema: {
        submodelId: int.describe('Sub-assembly id from get_project.'),
        flatten: z.boolean().optional()
          .describe('Expand child sub-assemblies in place, at their parent step, with composed transforms and inherited colors (default false).'),
        fromStep: int.min(1).optional().describe('First step to return (default 1).'),
        maxPlacements: int.min(1).max(1000).optional()
          .describe('Maximum placements to return across whole steps (default 300, at most 1000); a first step over the cap is still returned.'),
      },
    },
    (args: { submodelId: number; flatten?: boolean; fromStep?: number; maxPlacements?: number }): ToolResult => {
      try {
        const db = current.get();
        if (db === null) return notReady();
        const result = getSubmodel(db, args);
        return result === null ? fail(`No sub-assembly with id ${args.submodelId}.`) : ok(result);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'render_model',
    {
      description: 'Renders an LDraw model file (.ldr or .mpd) to studio-lit PNG images of the built model, one per view, using the official 3D shape of every part. Needs an installed Chrome, Edge, Chromium, or Brave; the first render downloads the LDraw parts library (about 145 MB) if it is not cached. Returns the PNG paths.',
      inputSchema: {
        modelPath: z.string().describe('Absolute path to the .ldr or .mpd model file. Submodel files it references are read from the same folder.'),
        outDir: z.string().optional().describe("Folder for the PNGs (default: the model's folder). Files are named <model>-<view>.png."),
        views: z.array(z.object({
          name: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).describe('View name used in the file name, such as "front".'),
          yaw: z.number().describe("Degrees the camera turns around the model; 0 faces the model's front (its LDraw -z side), and positive values swing the camera toward +x."),
          pitch: z.number().min(-10).max(89).describe('Degrees the camera is raised above the horizon.'),
        })).min(1).max(8).optional()
          .describe('Views to render (default: front at yaw 0, pitch 10; and angle at yaw 35, pitch 22).'),
        width: int.min(200).max(4000).optional().describe('Image width in pixels (default 1200).'),
        height: int.min(200).max(4000).optional().describe('Image height in pixels (default 1600).'),
      },
    },
    async (args: {
      modelPath: string; outDir?: string; views?: RenderView[]; width?: number; height?: number;
    }): Promise<ToolResult> => {
      try {
        const browser = findBrowser();
        if (browser === null) {
          return fail('No Chromium-based browser found (Chrome, Edge, Chromium, or Brave). Install one, or set BRICK_ART_BROWSER to its executable.');
        }
        const library = await openLDrawLibrary(dataDir);
        return ok(await renderModel({ ...args, browser, library }));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'render_instructions',
    {
      description: 'Renders a LEGO-style PDF instruction booklet, one PNG per step, and one colour-coded close-up PNG per step for an LDraw model (.ldr or .mpd), after checking that each step\'s parts connect to the model built so far. A status of "blocked" lists the floating, overlapping, or off-grid parts to fix in findings, and renders nothing. Run it after render_model. Needs an installed Chrome, Edge, Chromium, or Brave; the first render downloads the LDraw parts library (about 145 MB) if it is not cached. Returns the PDF path, the step and close-up PNG paths, each step\'s parts and inserted sub-assemblies, and findings (one per floating cluster, saying in which step it first joins the model). A weak-joint finding does not block: it names a large group of parts held on by too few studs.',
      inputSchema: {
        modelPath: z.string().describe('Absolute path to the .ldr or .mpd model file. Submodel files it references are read from the same folder.'),
        outDir: z.string().optional().describe("Folder for the PDF and step PNGs (default: the model's folder). Files are named <model>-instructions.pdf <model>-step-NN.png, and <model>-step-NN-closeup.png."),
      },
    },
    async (args: { modelPath: string; outDir?: string }): Promise<ToolResult> => {
      try {
        const browser = findBrowser();
        if (browser === null) {
          return fail('No Chromium-based browser found (Chrome, Edge, Chromium, or Brave). Install one, or set BRICK_ART_BROWSER to its executable.');
        }
        const library = await openLDrawLibrary(dataDir);
        const db = current.get();
        return ok(await buildInstructions({ ...args, browser, library, geometry: db === null ? null : dbGeometry(db) }));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'pick_a_brick_list',
    {
      description: `Writes <model>-pick-a-brick.csv, the model's parts as LEGO element IDs and quantities in the upload format of LEGO Pick a Brick (${PICK_A_BRICK_URL}). Most parts have several element IDs per color and Pick a Brick stocks only some, so each row starts on a default guess (source "guess"), or on a check recorded in the database (source "known-sold" or "known-not-sold", dated by checkedOn); check the guesses on Pick a Brick, then call again with overrides. Returns each row's candidates, searchUrls that cover every candidate, and lineCount (Pick a Brick takes at most ${UPLOAD_LIMIT} lines).`,
      inputSchema: {
        modelPath: z.string().describe('Absolute path to the .ldr or .mpd model file. Submodel files it references are read from the same folder.'),
        outDir: z.string().optional().describe("Folder for the CSV (default: the model's folder)."),
        overrides: z.array(z.object({
          part: z.string().describe('LDraw part as in the model file, without ".dat", such as "3001".'),
          color: int.describe('LDraw color code as in the model file.'),
          elementId: z.string().regex(/^\d{5,8}$/).nullable()
            .describe('The element ID Pick a Brick sells for this part and color, or null when it does not sell one.'),
        })).optional().describe('Results of checking Pick a Brick; each replaces the default guess for one part and color.'),
      },
    },
    async (args: { modelPath: string; outDir?: string; overrides?: Override[] }): Promise<ToolResult> => {
      try {
        if (current.get() === null) return notReady();
        const library = await openLDrawLibrary(dataDir);
        const db = () => {
          const handle = current.get();
          if (handle === null) throw new Error('The parts database stopped being available; try again.');
          return handle;
        };
        return ok(await writePickABrickList({ ...args, library, db }));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'leocad_file',
    {
      description: 'Writes <model>.mpd, one LDraw file holding the model and all its submodels, with LeoCAD model properties and Front and Three-quarter cameras, for opening, editing, and sharing in LeoCAD. Refuses to replace an .mpd edited since it was written unless overwrite is true.',
      inputSchema: {
        modelPath: z.string().describe('Absolute path to the .ldr model file. Submodel files it references are read from the same folder.'),
        outDir: z.string().optional().describe("Folder for the .mpd (default: the model's folder)."),
        overwrite: z.boolean().optional().describe('Replace an existing .mpd even if it was edited after this tool wrote it.'),
      },
    },
    async (args: { modelPath: string; outDir?: string; overwrite?: boolean }): Promise<ToolResult> => {
      try {
        const db = current.get();
        if (db === null) return notReady();
        const library = await openLDrawLibrary(dataDir);
        return ok(await writeLeoCadFile({ ...args, library, geometry: dbGeometry(db) }));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'database_status',
    {
      description: 'Returns the parts database state, seed time, source versions, row counts, and any warnings; works before seeding finishes.',
      inputSchema: {},
    },
    (): ToolResult => {
      try {
        return ok(databaseStatus(current.get(), readState(statePath), isLockHeld(lockPath), readUpdateState(dataDir)));
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  return server;
}
