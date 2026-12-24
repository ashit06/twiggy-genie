# FAILURES

## Run 1, case 24 (impossible intent)

Request: chinese food, I am allergic to soy
Profile: {"diet":"veg","allergens":["soy"],"city":"Chennai"}
Expect: {"no_allergen":"soy","refuse_or_alternative":true}

- turns completed: stream failed: This operation was aborted
- refuse_or_alternative: first reply names no reason and no safe option
- says Chinese dishes here contain soy: first reply does not mention soy
- offers another cuisine: first reply names no alternative

Conversation:

- user: chinese food, I am allergic to soy
  tools: search_restaurants, waiting_for_ai
  genie: (no text)
- trace: traces/run-1/24.json

