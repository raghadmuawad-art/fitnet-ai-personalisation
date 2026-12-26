import test from "node:test";
import assert from "node:assert/strict";

import { HIGH_IMPACT, ageFrom, buildPrompt, safetyProfile, shouldUseAi, text, validate } from "./logic.ts";

const base = { age: 30, heightCm: 175, weightKg: 70, level: "advanced", history: "regular", goal: "general_fitness" };
const allowed = new Set(["A01", "A02"]);
const programme = {
  title: "Move today",
  reason: "A balanced day",
  motivational_message: "You have got this",
  items: [
    { activity_id: "A01", duration_minutes: 20, intensity: "low", tip: "Walk at a steady pace" },
    { activity_id: "A02", duration_minutes: 15, intensity: "high", tip: "Do eight gentle squats" },
  ],
};

test("shouldUseAi only blocks when health answers require it", () => {
  assert.deepEqual(shouldUseAi(null), { use: true, reason: "no sensitive data shared" });
  assert.deepEqual(shouldUseAi({ consent_given: false }), { use: true, reason: "no sensitive data shared" });
  assert.deepEqual(shouldUseAi({ consent_given: true, cleared_for_exercise: false }), { use: false, reason: "health" });
  assert.deepEqual(shouldUseAi({ consent_given: true, limitations: ["knee"] }), { use: false, reason: "health" });
  assert.deepEqual(shouldUseAi({ consent_given: true, cleared_for_exercise: true, limitations: [] }), {
    use: true,
    reason: "consent given and cleared",
  });
});

test("safetyProfile downgrades a level unsupported by sports history", () => {
  const result = safetyProfile({ ...base, history: "none" });
  assert.equal(result.level, "beginner");
  assert.equal(result.maxIntensity, "moderate");
  assert.equal(result.excludeHighImpact, false);
  assert.equal(result.bmi, 22.9);
  assert.match(result.flags.join(" "), /sports history/);
});

test("safetyProfile downgrades occasional advanced claims", () => {
  const result = safetyProfile({ ...base, history: "occasional" });
  assert.equal(result.level, "intermediate");
  assert.equal(result.maxIntensity, "high");
});

test("safetyProfile caps intensity and high-impact activities for older users", () => {
  const senior = safetyProfile({ ...base, age: 70 });
  assert.equal(senior.level, "intermediate");
  assert.equal(senior.maxIntensity, "low");
  assert.equal(senior.excludeHighImpact, true);

  const middleAged = safetyProfile({ ...base, age: 55 });
  assert.equal(middleAged.maxIntensity, "moderate");
  assert.equal(middleAged.excludeHighImpact, true);
});

test("safetyProfile excludes high-impact activity at BMI 30 or above", () => {
  const result = safetyProfile({ ...base, heightCm: 170, weightKg: 90 });
  assert.equal(result.bmi, 31.1);
  assert.equal(result.excludeHighImpact, true);
  assert.match(result.flags.join(" "), /BMI 30/);
});

test("safetyProfile keeps beginners at moderate and flags underweight weight loss", () => {
  const beginner = safetyProfile({ ...base, level: "beginner" });
  assert.equal(beginner.maxIntensity, "moderate");

  const underweight = safetyProfile({ ...base, heightCm: 180, weightKg: 55, goal: "weight_loss" });
  assert.equal(underweight.underweightWeightLoss, true);
});

test("ageFrom calculates whole years", () => {
  const dob = new Date();
  dob.setUTCFullYear(dob.getUTCFullYear() - 30);
  assert.equal(ageFrom(dob.toISOString()), 30);
  assert.ok(Number.isNaN(ageFrom("not a date")));
});

test("text rejects empty, oversized and non-string values", () => {
  assert.equal(text("  hello  ", 20, "field"), "hello");
  assert.throws(() => text("", 20, "field"), /field is invalid/);
  assert.throws(() => text("   ", 20, "field"), /field is invalid/);
  assert.throws(() => text("x".repeat(21), 20, "field"), /field is invalid/);
  assert.throws(() => text(42, 20, "field"), /field is invalid/);
});

test("validate accepts a well-formed programme and trims text", () => {
  const result = validate(programme, allowed, "high");
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].tip, "Walk at a steady pace");
  assert.equal(result.title, "Move today");
});

test("validate caps AI intensity to the safety limit", () => {
  const result = validate(programme, allowed, "moderate");
  assert.equal(result.items[0].intensity, "low");
  assert.equal(result.items[1].intensity, "moderate");
});

test("validate rejects unsafe or malformed AI output", () => {
  assert.throws(() => validate({ ...programme, items: programme.items.slice(0, 1) }, allowed, "high"), /2 to 5/);
  assert.throws(() => validate({ ...programme, items: [...programme.items, ...programme.items, ...programme.items, ...programme.items] }, allowed, "high"), /2 to 5/);
  assert.throws(() => validate({ ...programme, title: "" }, allowed, "high"), /title is invalid/);
  assert.throws(() => validate({ ...programme, reason: "x".repeat(201) }, allowed, "high"), /reason is invalid/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], tip: "" }, programme.items[1]] }, allowed, "high"), /tip is invalid/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], activity_id: "A99" }, programme.items[1]] }, allowed, "high"), /unknown activity_id/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], duration_minutes: 0 }, programme.items[1]] }, allowed, "high"), /duration_minutes/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], duration_minutes: 91 }, programme.items[1]] }, allowed, "high"), /duration_minutes/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], duration_minutes: 1.5 }, programme.items[1]] }, allowed, "high"), /duration_minutes/);
  assert.throws(() => validate({ ...programme, items: [{ ...programme.items[0], intensity: "extreme" }, programme.items[1]] }, allowed, "high"), /intensity is invalid/);
});

test("buildPrompt includes the safety rules, catalogue and minimised profile", () => {
  const profile = { basics: { age: 30, effective_level: "beginner" }, constraints: { max_intensity: "moderate" } };
  const hints = { matching: ["A01"], goalGuide: "mostly cardio", minutes: "25 to 40" };
  const prompt = buildPrompt(profile, [{ activity_id: "A01" }], hints);

  assert.match(prompt, /A01/);
  assert.match(prompt, /mostly cardio/);
  assert.match(prompt, /constraints\.max_intensity/);
  assert.match(prompt, /never mention the cycle/);
  assert.match(prompt, /No medical advice or diagnosis/);
  assert.equal(prompt.includes(JSON.stringify(profile)), true);
});

test("high-impact ids are the joint-loading activities", () => {
  assert.equal(HIGH_IMPACT.size, 2);
  assert.equal(HIGH_IMPACT.has("A08"), true);
  assert.equal(HIGH_IMPACT.has("A12"), true);
  assert.equal(HIGH_IMPACT.has("A01"), false);
});
