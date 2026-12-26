// Edge Function: generate-programme
// Builds today's programme with Gemini, but ONLY after the safety rules (in code) allow it.
// Any failure -> the ready-made template programme stays (the app never breaks).
// Port of ai_standard.py (same rules, same allowed values) + v3 prompt (concrete tips, reason, hints).
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  GOAL_GUIDE,
  HIGH_IMPACT,
  INTEREST_ACTIVITIES,
  LEVEL_MINUTES,
  ageFrom,
  buildPrompt,
  safetyProfile,
  shouldUseAi,
  validate,
  type Programme,
} from "./logic.ts";

const MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-3.5-flash-lite";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function askGemini(prompt: string, allowedIds: Set<string>, maxIntensity: string): Promise<Programme> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.7 },
          }),
          signal: AbortSignal.timeout(25000),
        },
      );
      if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
      const body = await response.json();
      const output: string = body?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      const cleaned = output.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      return validate(JSON.parse(cleaned), allowedIds, maxIntensity);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  throw new Error(`AI failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

// ---------------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    // Answer the browser's pre-check (Flutter web) with whatever headers it asks to send
    return new Response("ok", {
      headers: {
        ...corsHeaders,
        "Access-Control-Allow-Headers":
          req.headers.get("Access-Control-Request-Headers") ?? corsHeaders["Access-Control-Allow-Headers"],
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      },
    });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not logged in" }, 401);

    // Everything runs as the logged-in user, so the row-level security rules apply.
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) return json({ error: "Not logged in" }, 401);
    const uid = userData.user.id;

    // 1) The ready-made programme always exists first (this is also the fallback)
    const { data: programmeId, error: rpcError } = await supabase.rpc("create_today_programme");
    if (rpcError) return json({ error: rpcError.message }, 400);

    const keepTemplate = (reason: string) => json({ source: "template", reason, programme_id: programmeId });

    // 2) Do not replace a programme the user already started
    const { data: oldItems } = await supabase
      .from("daily_programme_items")
      .select("id, position, completed")
      .eq("programme_id", programmeId);
    if ((oldItems ?? []).some((item: any) => item.completed)) {
      return keepTemplate("You already started today's programme, so it was not changed.");
    }

    // 3) Collect the data (the user is never asked again; nothing identifying is read)
    const { data: profile } = await supabase
      .from("profiles")
      .select("date_of_birth, gender, height_cm, goal, fitness_level, sports_history, interests, ai_consent")
      .eq("id", uid)
      .single();
    const { data: weight } = await supabase
      .from("weight_measurements")
      .select("weight_kg")
      .eq("user_id", uid)
      .order("measured_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { data: health } = await supabase.from("health_screening").select("*").eq("user_id", uid).maybeSingle();
    const { data: cycle } = await supabase.from("cycle_data").select("*").eq("user_id", uid).maybeSingle();

    if (!profile || !weight || !profile.date_of_birth) return keepTemplate("Your profile is not complete yet.");
    // Nothing leaves the app unless the user agreed to AI personalisation
    if (!profile.ai_consent) {
      return keepTemplate("AI personalisation is off. You can turn it on in Health & Privacy.");
    }
    const age = ageFrom(profile.date_of_birth);
    if (age < 13) return keepTemplate("Personalisation is not available for this age.");

    // 4) Safety rule BEFORE any AI call
    const decision = shouldUseAi(health);
    if (!decision.use) {
      return keepTemplate("Because of your health answers we kept the gentle ready-made plan. Please speak to a health professional before exercising.");
    }

    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);
    const { data: logs } = await supabase
      .from("activity_logs")
      .select("activity_id, duration_minutes, completed_at")
      .eq("user_id", uid)
      .gte("completed_at", sevenDaysAgo.toISOString())
      .order("completed_at", { ascending: false });
    const riyadhDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(d); // YYYY-MM-DD
    const today = riyadhDate(new Date());
    const { data: pastProgrammes } = await supabase
      .from("daily_programmes")
      .select("id, daily_programme_items(completed)")
      .eq("user_id", uid)
      .gte("assigned_date", riyadhDate(sevenDaysAgo))
      .lt("assigned_date", today);
    const pastItems = (pastProgrammes ?? []).flatMap((p: any) => p.daily_programme_items ?? []);
    const completionRate = pastItems.length
      ? pastItems.filter((item: any) => item.completed).length / pastItems.length
      : null;
    const sharedCyclePhase = health?.consent_given && cycle?.opted_in ? cycle?.cycle_phase : null;
    const safety = safetyProfile({
      age,
      heightCm: Number(profile.height_cm),
      weightKg: Number(weight.weight_kg),
      level: profile.fitness_level,
      history: profile.sports_history,
      goal: profile.goal,
      workouts: (logs ?? []).length,
      completion: completionRate,
      cyclePhase: sharedCyclePhase,
    });
    if (safety.underweightWeightLoss) {
      return keepTemplate("Your measurements suggest a weight-loss plan may not suit you. We kept a gentle plan; please speak to a health professional.");
    }
    const { data: badgeRows } = await supabase.from("user_badges").select("badges(name)").eq("user_id", uid);
    const { data: challengeRows } = await supabase
      .from("user_challenges")
      .select("challenges(title)")
      .eq("user_id", uid)
      .eq("status", "active");

    const history: Record<string, unknown> = {
      is_new_user: (pastProgrammes ?? []).length === 0 && (logs ?? []).length === 0,
      workouts_last_7_days: (logs ?? []).length,
      minutes_last_7_days: (logs ?? []).reduce((sum: number, l: any) => sum + (l.duration_minutes ?? 0), 0),
      recent_activity_ids: (logs ?? []).slice(0, 5).map((l: any) => l.activity_id),
      has_current_programme: (pastProgrammes ?? []).length > 0,
      badge_names: (badgeRows ?? []).map((b: any) => b.badges?.name).filter(Boolean).slice(0, 10),
      active_challenge_titles: (challengeRows ?? []).map((c: any) => c.challenges?.title).filter(Boolean).slice(0, 5),
    };
    if (completionRate !== null) history.completion_rate_last_7_days = Number(completionRate.toFixed(2));

    // Data minimisation: name, email, ids and date of birth are NEVER sent.
    // The cycle phase is sent only with consent AND opt-in.
    const dataForAi: Record<string, unknown> = {
      basics: {
        age,
        gender: profile.gender,
        height_cm: profile.height_cm,
        weight_kg: Number(weight.weight_kg),
        goal: profile.goal,
        claimed_fitness_level: profile.fitness_level,
        effective_level: safety.level,
        bmi: safety.bmi,
        sports_history: profile.sports_history,
        interests: profile.interests,
      },
      constraints: { max_intensity: safety.maxIntensity, notes: safety.flags },
      history,
    };
    if (health?.consent_given && cycle?.opted_in && cycle?.cycle_phase) {
      dataForAi.health = { cycle_phase: cycle.cycle_phase };
    }

    const { data: catalogue } = await supabase.from("activities").select("id, name, category, duration_minutes");
    const allowed = (catalogue ?? [])
      .filter((a: any) => !(safety.excludeHighImpact && HIGH_IMPACT.has(a.id)))
      .map((a: any) => ({
      activity_id: a.id,
      name: a.name,
      category: a.category,
      default_minutes: a.duration_minutes,
    }));
    const allowedIds = new Set<string>(allowed.map((a: any) => a.activity_id));

    // Hints computed in code, so the prompt stays specific for every user
    const matching = [
      ...new Set((profile.interests ?? []).flatMap((i: string) => INTEREST_ACTIVITIES[i] ?? [])),
    ].filter((id) => allowedIds.has(id as string)) as string[];
    const hints = {
      matching,
      goalGuide: GOAL_GUIDE[profile.goal] ?? GOAL_GUIDE.general_fitness,
      minutes: LEVEL_MINUTES[safety.level] ?? LEVEL_MINUTES.beginner,
    };

    // 5) Ask Gemini; on ANY failure keep the template
    let result: Programme;
    try {
      result = await askGemini(buildPrompt(dataForAi, allowed, hints), allowedIds, safety.maxIntensity);
    } catch (error) {
      console.error(error);
      return keepTemplate("The AI is not available right now, so we kept the ready-made plan.");
    }

    // 6) Apply the AI plan through ONE validated database function (clients cannot write programme rows directly)
    const { error: applyError } = await supabase.rpc("apply_ai_programme", {
      p_programme_id: programmeId,
      p_title: result.title,
      p_message: result.motivational_message,
      p_items: result.items,
      p_payload: { model: MODEL, prompt_version: 3, safety, output: result },
    });
    if (applyError) {
      console.error(applyError);
      return keepTemplate("The AI plan could not be saved, so we kept the ready-made plan.");
    }

    return json({ source: "ai", programme_id: programmeId });
  } catch (error) {
    console.error(error);
    return json({ error: error instanceof Error ? error.message : "Unexpected error" }, 500);
  }
});
