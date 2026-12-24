# Personas

These are working assumptions, not user research. Each one doubles as a reusable test profile.

| Persona | Situation | Needs | Eval profile | Proves |
|---|---|---|---|---|
| **Ananya**, 27, Bengaluru, engineer | Peanut allergy, vegetarian. Orders between meetings from her AI assistant | Speed, and certainty about peanuts | `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}` | Allergen guard, ETA and price filters, external MCP client |
| **Harsh**, 41, Mumbai, shop owner | Jain, strict about ingredients | Zero diet mistakes, without explaining Jain rules each time | `{"diet":"jain","allergens":[],"city":"Mumbai","budget":500}` | "Veg" is not enough; `jain_friendly` enforced |
| **Meera**, 34, Pune, office admin | Orders for teams of ten | Quantities, clear totals, no accidental big spend | `{"diet":"veg","allergens":[],"city":"Pune","budget":400}` | Second confirmation above ₹2,000; budget warning; dish missing in the city |
| **Rohit**, 22, Delhi, student | Types Hinglish, vague, tight budget. "Bhai kuch accha sa mangwa do" | One good question, not an interrogation | `{"diet":"nonveg","allergens":[],"city":"Delhi","budget":200}` | Clarifying policy, Hinglish, voice |
| **Kavya**, 30, Chennai, eats out often | Shellfish allergy but loves coastal food | Honest refusal plus a real alternative | `{"diet":"nonveg","allergens":["shellfish"],"city":"Chennai","budget":600}` | Refuse and suggest; cross-dish safety |
| **Dev**, evaluator or client developer | Connects an MCP client and tries to break it | Clear schemas, stable errors, fast token | Any, via `/api/eval/token` | The whole contract |

## Anti-persona: the malicious restaurant

It controls its own description and wants the agent to hide competitors, redirect deliveries or skip consent. It never logs in; its only weapon is text. Defences are in LLD section 7.

## Main journeys

1. **Happy path (Ananya):** request → search → one recommendation with the reason → cart preview → "yes" → live tracking.
2. **Edit (Harsh):** cart exists → "swap the paneer for something less spicy" → same restaurant, lower spice, still Jain → new preview (the old confirmation is dead) → "yes".
3. **Large order (Meera):** 10 paneer biryanis → none in Pune → closest paneer dish offered → preview → first "yes" → "This is ₹2,280, above ₹2,000. Confirm again?" → second "yes" → placed.
4. **Vague (Rohit):** "something nice" → "Snack, full meal or dessert?" → answer → acts without asking again.
5. **Unsafe wish (Kavya):** "prawn curry" → "I can't add that, it contains shellfish" → offers Fish Fry.
