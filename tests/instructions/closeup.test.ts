import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeupView, fromBelow, normalizeView } from '../../src/instructions/closeup.ts';

const direction = ({ yaw, pitch }: { yaw: number; pitch: number }) => {
  const [y, p] = [yaw * Math.PI / 180, pitch * Math.PI / 180];
  return [Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)];
};

test('normalizing a view keeps the camera where it was', () => {
  for (let pitch = -400; pitch <= 400; pitch += 10) {
    const view = { yaw: -35, pitch };
    const same = normalizeView(view);
    assert.ok(Math.abs(same.pitch) <= 90, `pitch ${pitch} gave ${same.pitch}`);
    direction(view).forEach((v, i) => assert.ok(Math.abs(v - direction(same)[i]!) < 1e-9, `pitch ${pitch}`));
  }
});

test('a close-up stays on the side of the model its step is drawn from', () => {
  // ROTSTEP 180 0 0 ABS
  assert.deepEqual(closeupView({ yaw: -35, pitch: 210 }), { yaw: 145, pitch: -58 });
  assert.equal(fromBelow({ yaw: -35, pitch: 210 }), true);
  assert.deepEqual(closeupView({ yaw: -35, pitch: -30 }), { yaw: -35, pitch: -58 });
  assert.deepEqual(closeupView({ yaw: -35, pitch: 30 }), { yaw: -35, pitch: 52 });
  assert.equal(fromBelow({ yaw: -35, pitch: 30 }), false);
});

test('a close-up keeps an angle that is already steeper', () => {
  assert.equal(closeupView({ yaw: 0, pitch: 90 }).pitch, 90);
  assert.equal(closeupView({ yaw: 0, pitch: -80 }).pitch, -80);
});
