export const INTENSITIES = ["low", "moderate", "high"];

export type ProgrammeItem = {
  activity_id: string;
  duration_minutes: number;
  intensity: string;
  tip: string;
};

export type Programme = {
  title: string;
  reason: string;
  items: ProgrammeItem[];
  motivational_message: string;
};

export const INTEREST_ACTIVITIES: Record<string, string[]> = {
  walking: ["A01"],
  running: ["A08", "A12"],
  strength: ["A02", "A03", "A04", "A14"],
  yoga: ["A05", "A07"],
  dance: ["A11"],
  swimming: ["A09"],
  cycling: ["A10"],
  team_sports: ["A13"],
  mindfulness: ["A06", "A15"],
};

export const GOAL_GUIDE: Record<string, string> = {
  weight_loss: "mostly cardio (at least two cardio items) plus one short strength or stretching item",
  build_strength: "at least two strength items, plus a short stretch to finish",
  reduce_stress: "mindfulness and flexibility first, with at most one gentle cardio item",
  general_fitness: "a balanced mix of cardio, strength and flexibility",
};

export const LEVEL_MINUTES: Record<string, string> = {
  beginner: "25 to 40",
  intermediate: "35 to 50",
  advanced: "40 to 60",
};

export function shouldUseAi(health: any): { use: boolean; reason: string } {
  if (!health || !health.consent_given) return { use: true, reason: "no sensitive data shared" };
  const limitations = health.limitations ?? [];
  if (health.cleared_for_exercise === false || limitations.length > 0) {
    return { use: false, reason: "health" };
  }
  return { use: true, reason: "consent given and cleared" };
}

export const HIGH_IMPACT = new Set(["A08", "A12"]);
export const RANK: Record<string, number> = { low: 0, moderate: 1, high: 2 };

export function safetyProfile(p: {
  age: number;
  heightCm: number;
  weightKg: number;
  level: string;
  history: string;
  goal: string;
  workouts?: number;
  completion?: number | null;
  cyclePhase?: string | null;
}) {
  const bmi = p.weightKg / Math.pow(p.heightCm / 100, 2);
  const flags: string[] = [];
  let level = p.level;
  let maxIntensity = "high";
  let excludeHighImpact = false;

  if (p.history === "none" && level !== "beginner") {
    flags.push("claimed level is higher than sports history supports");
    level = "beginner";
  } else if (p.history === "occasional" && level === "advanced") {
    flags.push("claimed advanced level but only occasional sports history");
    level = "intermediate";
  }
  if (p.age >= 65) {
    flags.push("age 65 or older");
    maxIntensity = "low";
    excludeHighImpact = true;
    if (level === "advanced") level = "intermediate";
  } else if (p.age >= 50) {
    flags.push("age 50 or older");
    maxIntensity = "moderate";
    excludeHighImpact = true;
  }
  if (bmi >= 30) {
    flags.push("BMI 30 or higher");
    excludeHighImpact = true;
  }
  if (level === "beginner" && RANK[maxIntensity] > RANK.moderate) maxIntensity = "moderate";
  if (p.goal === "reduce_stress" && RANK[maxIntensity] > RANK.moderate) {
    flags.push("stress goal: keep it calm");
    maxIntensity = "moderate";
  }
  if (p.completion != null && p.completion <= 0.3 && RANK[maxIntensity] > RANK.moderate) {
    flags.push("low completion rate");
    maxIntensity = "moderate";
  }
  if (p.cyclePhase === "menstrual" && RANK[maxIntensity] > RANK.moderate) {
    flags.push("extra caution today");
    maxIntensity = "moderate";
  }
  const underweightWeightLoss = bmi < 18.5 && p.goal === "weight_loss";
  return { bmi: Number(bmi.toFixed(1)), flags, level, maxIntensity, excludeHighImpact, underweightWeightLoss };
}

export function ageFrom(dateOfBirth: string): number {
  const dob = new Date(dateOfBirth);
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}

export function text(value: unknown, max: number, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw new Error(`${field} is invalid`);
  }
  return value.trim();
}

export function validate(raw: any, allowedIds: Set<string>, maxIntensity: string): Programme {
  const title = text(raw?.title, 60, "title");
  const message = text(raw?.motivational_message, 200, "motivational_message");
  const reason = text(raw?.reason, 200, "reason");
  if (!Array.isArray(raw?.items) || raw.items.length < 2 || raw.items.length > 5) {
    throw new Error("items must contain 2 to 5 activities");
  }
  const items = raw.items.map((item: any) => {
    if (!allowedIds.has(item?.activity_id)) throw new Error(`unknown activity_id: ${item?.activity_id}`);
    const minutes = Number(item.duration_minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 90) throw new Error("duration_minutes out of range");
    if (!INTENSITIES.includes(item.intensity)) throw new Error("intensity is invalid");
    const intensity = RANK[item.intensity] > RANK[maxIntensity] ? maxIntensity : item.intensity;
    return {
      activity_id: item.activity_id as string,
      duration_minutes: minutes,
      intensity: intensity as string,
      tip: text(item.tip, 160, "tip"),
    };
  });
  return { title, items, motivational_message: message, reason };
}

export function buildPrompt(
  profile: unknown,
  catalogue: unknown[],
  hints: { matching: string[]; goalGuide: string; minutes: string },
): string {
  return [
    "You are a friendly, concrete wellness coach inside a mobile app for young adults.",
    "Create a one-day programme for the user below. Reply in English.",
    "Rules:",
    "- Choose 2 to 5 items ONLY from the allowed activities, using their activity_id exactly.",
    `- Goal guidance: ${hints.goalGuide}.`,
    `- These activity ids match the user's interests: ${JSON.stringify(hints.matching)}. Include at least one of them when it fits the goal and level.`,
    `- The duration_minutes of all items together should be about ${hints.minutes} minutes.`,
    "- Use basics.effective_level (NOT any level the user claimed) and never exceed constraints.max_intensity. If constraints.notes is not empty, mention in 'reason' that the plan was kept gentle for safety, without any medical advice.",
    "- Beginners never get high intensity. Ease in (low or moderate) after a rest week or when the completion rate is low.",
    "- If workouts_last_7_days is 6 or more or minutes_last_7_days is 500 or more, include at least one low-intensity recovery item.",
    "- If is_new_user is true this is their first day: welcome them and do not say 'welcome back'.",
    "- If cycle_phase is given, adjust intensity gently; never mention the cycle anywhere in the output.",
    "- Every tip must be a concrete instruction for THAT activity (pace, reps, breathing or timing), not a generic cheer.",
    "- 'reason' explains in one or two plain sentences why this plan fits THIS user (goal, level, interests, recent activity). No medical advice or diagnosis.",
    "- motivational_message is short and warm and mentions one real fact from the profile (goal, level or recent activity).",
    "Return ONLY JSON in exactly this shape:",
    '{"title": string (max 60 chars), "reason": string (max 200 chars), "items": [{"activity_id": string, "duration_minutes": integer 1-90, "intensity": "low"|"moderate"|"high", "tip": string (max 160 chars)}], "motivational_message": string (max 200 chars)}',
    `Allowed activities: ${JSON.stringify(catalogue)}`,
    `User profile: ${JSON.stringify(profile)}`,
  ].join("\n");
}
