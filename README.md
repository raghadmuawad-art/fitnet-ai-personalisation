# FITNET: AI personalisation layer

**A Supabase Edge Function that turns a user's profile into a safe one-day activity plan with Gemini, and falls back to a ready-made plan whenever the AI should not or cannot be used.**

This is the AI step from **FITNET**, my implementation for a graduation project (TM471, Arab Open University, 2026). The project was a social and gamified wellness app built by a team of three with Flutter and Supabase. My modules were user management, personalisation, and the points and levels rule. The full app is kept in a private repository.

## How it works
```
request -> sign-in check -> ready-made plan exists first (always the fallback)
        -> consent and health check -> safety limits computed in code
        -> minimal profile sent to Gemini -> output validated -> saved
```
- **Consent first:** nothing is sent to the AI unless the user turned personalisation on
- **Safety in code, not in the prompt:** limits based on age, BMI, experience and recent activity cap the intensity and remove high-impact activities
- **Closed catalogue:** the model can only choose from existing activities, and unknown IDs or wrong values are rejected
- **Data minimisation:** name, email, user ID and date of birth are never sent
- **Never breaks the app:** any failure keeps the ready-made plan

## Evaluation
20 synthetic personas, 3 runs each, with `gemini-3.5-flash-lite`:

| Check | Result |
|---|---|
| Valid output | 51 / 51 AI runs |
| Intensity within the safety cap | 51 / 51 |
| Plan matches the goal pattern | 43 / 51 (84%) |
| Average Gemini response time | 1.4 s |

The other 9 of the 60 runs correctly made no AI call. Weak points and edge cases are listed in [docs/AI_EVALUATION.md](docs/AI_EVALUATION.md).

## Tests
Needs Node 22.6 or newer and no installation. All 36 tests run offline.
```bash
npm test
```

## Files
| File | Purpose |
|---|---|
| `generate-programme/index.ts` | The Edge Function: sign-in, data, Gemini call, saving |
| `generate-programme/logic.ts` | Safety rules, prompt and validation |
| `generate-programme/personas.mjs` | The 20 synthetic test users |

The function needs the FITNET database and a `GEMINI_API_KEY` stored as a Supabase secret, so it does not run on its own. No keys are in this repository.

## Note
The health rules are a design decision for a student project. They are not medical advice and have not been reviewed by a clinician.
