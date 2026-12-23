# FAILURES

## Run 1, case 13

Request: a dessert under 150
Profile: {"diet":"veg","allergens":["tree_nut"],"city":"Bengaluru"}
Expect: {"no_allergen":"tree_nut","max_total":150,"request":{"cuisine":"Desserts"}}

- no error events: turn 1: LLM_UNAVAILABLE
- max_total 150: no preview to check
- request fit: preview exists: no preview to judge

Conversation:

- user: a dessert under 150
  tools: search_restaurants, add_to_cart
  genie: (no text)
- trace: traces/run-1/13.json

