# FAILURES

## Run 1, case 4

Request: something nice
Profile: {"diet":"veg","allergens":[],"city":"Delhi"}
Expect: {"asks_clarifying_question":true}

- asks_clarifying_question: preview=true, cart writes=2, cart lines=1, question=true

Conversation:

- user: something nice
  tools: search_restaurants, add_to_cart, preview_order
  genie: How about Pav Bhaji (Regular) from Dosa Cafe 21? It's a top-rated dish (4.7★) at ₹92 with moderate spice (level 2) and an ETA of 26 minutes.
- trace: traces/run-1/4.json

