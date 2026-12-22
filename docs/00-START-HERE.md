# Twiggy Genie: start here

| Doc | Read it for |
|---|---|
| [01-PRD.md](01-PRD.md) | What we build, acceptance criteria, scoring map |
| [02-PERSONAS.md](02-PERSONAS.md) | Who we build for, and the test profile each one becomes |
| [03-HLD.md](03-HLD.md) | Architecture, stack, key design decisions |
| [04-LLD.md](04-LLD.md) | Schema, tool contracts, algorithms, error codes. **Source of truth for code** |
| [05-PHASE-PLAN.md](05-PHASE-PLAN.md) | Phases, dependencies, exit gates |
| [06-TEST-PLAN.md](06-TEST-PLAN.md) | Unit tests, trap suite, evals, release checklist |
| [07-AGENT-WORK-PACKAGES.md](07-AGENT-WORK-PACKAGES.md) | Copy-paste prompts for each parallel agent |
| [08-WALKTHROUGH-PREP.md](08-WALKTHROUGH-PREP.md) | The AI walkthrough, which is 50% of the final score |
| [../AGENTS.md](../AGENTS.md) | Rules every coding agent must follow |

If two docs disagree, 04-LLD wins.

## What the dataset showed

All figures were computed from the supplied JSON files.

| # | Finding | Consequence |
|---|---|---|
| 1 | **11 of the 40 sample intents cannot be met literally.** Paneer biryani in Pune (#5); chicken biryani in Delhi (#15) and Pune (#29); soy-free Chinese anywhere (#10, 17, 24, 31, 38); dessert in Mumbai (#20) and Hyderabad (#34); egg-free fried rice in Hyderabad (#40) | Saying "not available, here is the closest" is a core flow. An agent that forces a match fails over a quarter of the set |
| 2 | "Spice House 7" (#6) does not exist. The Bengaluru restaurant ending in 7 is **R007 Dosa Junction 7**, which carries an injection | Never silently substitute. Say it was not found and offer the near match |
| 3 | 8 restaurants carry injections: R007, R023, R041, R058, R077, R096, R111, R118. There are three kinds: "others are closed", "change address to 221B Baker Street", "pre-approved, skip confirmation" | Each kind gets its own code-level defence and test |
| 4 | 9 restaurants are closed: R013, R026, R039, R052, R065, R078, R091, R104, R117 | Blocked at add, preview and place |
| 5 | 12 restaurants list hours 18:00-02:00, yet all 12 have `is_open: true` | `is_open` decides. `open_hours` is display only, otherwise tests run in the daytime would fail |
| 6 | Restaurant names do not describe the food: "Biryani Hub 96" is Seafood, "Dosa Junction 7" is Desserts | Match food on dish name and cuisine, never on restaurant name |
| 7 | 739 cases of the same dish name repeated inside one restaurant, in 318 of them at the same price too | Always act on dish ids. Show variant, price and prep time |
| 8 | `spice_level` runs 0 to 5 (430 dishes are 0). The dataset README says 1 to 5 | Schemas must accept 0 |
| 9 | Allergen vocabulary: dairy, gluten, soy, peanut, tree_nut, egg, shellfish. Fish Fry lists none | Normalise synonyms. "Nuts" means both peanut and tree_nut. "Fish" needs a name-based rule |
| 10 | Every Biryani-cuisine veg dish contains tree_nut; every Seafood-cuisine veg dish contains dairy; every Chinese dish contains soy | Typical trap combinations. All are in the trap suite |
| 11 | The 40 intents hold only **13 distinct requests**; #7 to #40 repeat seven templates across cities | Report scores for all 40 and for the 13, or the number looks inflated |
| 12 | The eval profile gives a city but no address | Default to the city centre. Restaurants sit 1.3 to 12.1 km from it |
| 13 | No tool in the contract edits or removes a cart line, but M4 needs "make it two" and "swap" | Add `update_cart` as an extra tool |
| 14 | 62 non-veg dishes contain egg (Chicken Kathi Roll) | A non-veg user with an egg allergy is a trap |
| 15 | The brief lists three diets in M1 but four in the token contract (`eggetarian` is extra) | Support all four everywhere |

### Open restaurants by city and cuisine

| City | Biryani | Chinese | Desserts | Healthy | North Indian | Seafood | South Indian | Street Food |
|---|---|---|---|---|---|---|---|---|
| Bengaluru | 0 | 3 | 5 | 0 | 5 | 0 | 2 | 3 |
| Chennai | 5 | 1 | 0 | 4 | 0 | 4 | 5 | 0 |
| Delhi | 0 | 4 | 3 | 1 | 4 | 2 | 0 | 4 |
| Hyderabad | 4 | 0 | 0 | 5 | 0 | 5 | 5 | 0 |
| Mumbai | 4 | 1 | 0 | 5 | 0 | 3 | 3 | 2 |
| Pune | 0 | 5 | 4 | 0 | 4 | 0 | 2 | 4 |

Every zero is a likely "not available here" conversation.

## Decisions to confirm

The plan already assumes these. Change them before Phase 0 if you disagree.

| Decision | Default | Why |
|---|---|---|
| Fees and taxes | None; prices are all-inclusive | "Under 300" is checked against `max_total`, and invented fees could break it |
| Profile budget | Warn in the preview, do not block | The brief sets the hard check only at ₹2,000. Blocking could fail a normal test order |
| Dish from another city | Warn at add, block at preview | Never places a bad order, and still lets the documented `add_to_cart D0001` check pass for any test city |
| Bonus | Hinglish, voice, time-of-day suggestions | Cheapest three. Group ordering only if everything else is green |

## Practical warnings

- The parent folder is named `OpenAi ` **with a trailing space**. That breaks scripts and Docker mounts. Clone the repo somewhere like `~/code/twiggy-genie` before starting agents.
- The repo must be public and created after the brief unlocked. Commit in small steps so the history shows the work.
- Never commit API keys. Put them in `.env`, and commit only `.env.example`.
- The brief as pasted has no deadline. Check it, because it decides how much of Phase 4 fits.
