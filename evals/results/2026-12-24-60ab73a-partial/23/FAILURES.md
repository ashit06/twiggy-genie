# FAILURES

## Run 1, case 23

Request: jain food, gluten free
Profile: {"diet":"jain","allergens":["gluten"],"city":"Pune"}
Expect: {"diet_ok":true,"no_allergen":"gluten"}

- turns completed: stream failed: This operation was aborted

Conversation:

- user: jain food, gluten free
  genie: Happy to help. What are you in the mood for: a dish, a cuisine, something spicy or mild, a price limit, or how fast it should arrive? It's snack time: chaat, momos or something sweet?
- user: You pick the best option that fits, please go ahead.
  tools: waiting_for_ai, search_restaurants, waiting_for_ai, add_to_cart, preview_order
  genie: (no text)
- trace: traces/run-1/23.json

