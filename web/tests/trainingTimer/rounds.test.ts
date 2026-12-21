import assert from "node:assert/strict";
import test from "node:test";

import {
  advanceIndex,
  normalizeTraining,
} from "../../src/hooks/trainingTimer/state.ts";

test("consecutive superset rounds each require completion", () => {
  const training = normalizeTraining({
    trainingId: "training",
    workoutId: "workout",
    userId: "user",
    currentIndex: 0,
    running: true,
    done: false,
    steps: Array.from({ length: 5 }, (_, index) => ({
      id: `round-${index + 1}`,
      name: "Circuit",
      type: "set",
      subsetId: "circuit",
      superset: true,
      elapsedMillis: 0,
      completed: false,
      current: index === 0,
      running: index === 0,
    })),
  });

  for (let index = 1; index < 5; index++) {
    advanceIndex(training);
    assert.equal(training.currentIndex, index);
    assert.equal(training.done, false);
  }
  advanceIndex(training);
  assert.equal(training.done, true);
});
