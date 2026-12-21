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

/** The close-up looks from the step's own side, but steeper, so parts do not hide behind each other. */
export function closeupView(view: { yaw: number; pitch: number }): { yaw: number; pitch: number } {
  return { yaw: view.yaw, pitch: view.pitch < 0 ? -58 : 52 };
}
