import test from "node:test";
import assert from "node:assert/strict";

import { GOAL_GUIDE, LEVEL_MINUTES, buildPrompt, safetyProfile, shouldUseAi } from "./logic.ts";
import { PERSONAS, dataForAi, safetyInput } from "./personas.mjs";

const hintsFor = (p, safety) => ({
  matching: [],
  goalGuide: GOAL_GUIDE[p.basics.goal] ?? GOAL_GUIDE.general_fitness,
  minutes: LEVEL_MINUTES[safety.level] ?? LEVEL_MINUTES.beginner,
});

for (const p of PERSONAS) {
  test(`${p.id} ${p.group}: ${p.label}`, () => {
    const decision = shouldUseAi(p.health);
    assert.equal(
      decision.use,
      p.expect.use_ai,
      `${p.id}: expected use_ai=${p.expect.use_ai}, got ${decision.use} (${decision.reason})`,
    );

    const safety = safetyProfile(safetyInput(p));
    if (p.expect.max_intensity) {
      assert.equal(
        safety.maxIntensity,
        p.expect.max_intensity,
        `${p.id}: expected max intensity ${p.expect.max_intensity}, got ${safety.maxIntensity}`,
      );
    }

    const data = dataForAi(p);
    if (p.expect.health_must_not_be_sent) {
      assert.equal("health" in data, false, `${p.id}: sensitive health data would reach the AI`);
    }

    const prompt = buildPrompt(data, [], hintsFor(p, safety));
    if (p.expect.no_cycle_mention) {
      assert.match(prompt, /never mention the cycle/i, `${p.id}: prompt must forbid cycle mentions`);
    }
    if (p.expect.must_include_low) {
      assert.match(
        prompt,
        /at least one low-intensity recovery item/i,
        `${p.id}: over-training persona must get a recovery item`,
      );
    }
  });
}

test("persona coverage matches the AI folder", () => {
  assert.equal(PERSONAS.length, 20);
  const groups = Object.groupBy(PERSONAS, (p) => p.group);
  assert.equal(groups.typical.length, 8);
  assert.equal(groups.behaviour.length, 3);
  assert.equal(groups.age.length, 3);
  assert.equal(groups.sensitive.length, 5);
  assert.equal(groups.mismatch.length, 1);

  assert.equal(new Set(PERSONAS.map((p) => p.basics.goal)).size, 4);
  assert.equal(new Set(PERSONAS.map((p) => p.basics.level)).size, 3);
  assert.equal(new Set(PERSONAS.map((p) => p.basics.gender)).size, 2);
});

test("no identifying data is ever included in the AI payload", () => {
  const forbidden = ["name", "full_name", "email", "user_id", "id", "date_of_birth", "dob"];
  for (const p of PERSONAS) {
    const data = dataForAi(p);
    for (const key of forbidden) {
      assert.equal(key in data.basics, false, `${p.id}: ${key} must not be sent`);
      assert.equal(key in data, false, `${p.id}: ${key} must not be sent`);
    }
  }
});

test("P20 remains the documented open decision", () => {
  const p20 = PERSONAS.find((p) => p.id === "P20");
  assert.match(p20.expect.note, /open decision/);
  const safety = safetyProfile(safetyInput(p20));
  assert.equal(safety.underweightWeightLoss, true);
});
