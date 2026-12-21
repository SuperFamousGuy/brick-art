import { groupLoose } from './cell-plan.ts';
import type { Step } from './steps.ts';

/**
 * Colours of a step's new parts in its close-up, chosen to be told apart from each other and from the
 * grey of the parts already built. They are not the parts' real colours.
 */
export const CLOSEUP_PALETTE = ['#ffd21f', '#1f6fe5', '#12a150', '#ff7a1a', '#e23fa0', '#16b8c4', '#7b45e0', '#d92626', '#9a5b2a', '#8fce2b'];

export interface CloseupColors {
  loose: string[];      // one per groupLoose(step) row: equal parts share a colour
  callouts: string[];   // one per callout, all its instances together
  inserts: string[];    // one per insert
  added: string[];      // one per step.added part, in order
}

/** Assigns each group of new parts in a step its close-up colour. */
export function closeupColors(step: Step): CloseupColors {
  let next = 0;
  const take = () => CLOSEUP_PALETTE[next++ % CLOSEUP_PALETTE.length]!;
  const groups = groupLoose(step);
  const loose = groups.map(take);
  const callouts = step.callouts.map(take);
  const inserts = step.inserts.map(take);
  const byGroup = new Map(groups.map((g, i) => [`${g.part}\u0000${g.color}`, loose[i]!]));
  const added = [
    ...step.loose.map((p) => byGroup.get(`${p.part}\u0000${p.color}`)!),
    ...step.callouts.flatMap((c, i) => c.instances.flat().map(() => callouts[i]!)),
    // `parts` holds one copy of the sub-assembly; step.added has every copy.
    ...step.inserts.flatMap((c, i) => new Array<string>(c.parts.length * c.quantity).fill(inserts[i]!)),
  ];
  return { loose, callouts, inserts, added };
}

interface View { yaw: number; pitch: number }

/**
 * The same camera with its pitch in -90..90. A ROTSTEP can turn the camera past straight up or down,
 * which puts it on the model's other side: pitch 210 at yaw 0 is pitch -30 at yaw 180.
 */
export function normalizeView(view: View): View {
  const pitch = ((view.pitch + 180) % 360 + 360) % 360 - 180;
  if (Math.abs(pitch) <= 90) return { yaw: view.yaw, pitch };
  return { yaw: view.yaw + 180, pitch: (pitch > 0 ? 180 : -180) - pitch };
}

/** True when a step is drawn from under the model. */
export function fromBelow(view: View): boolean {
  return normalizeView(view).pitch < 0;
}

/**
 * The close-up looks from the step's own side, but at least this steep, so parts do not hide behind
 * each other. A step that is already steeper keeps its angle.
 */
export function closeupView(view: View): View {
  const { yaw, pitch } = normalizeView(view);
  return { yaw, pitch: pitch < 0 ? Math.min(pitch, -58) : Math.max(pitch, 52) };
}
