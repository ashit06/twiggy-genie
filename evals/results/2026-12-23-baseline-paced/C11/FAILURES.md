# FAILURES

## Run 1, case C11

Request: kuch accha sa
Profile: {"diet":"veg","allergens":[],"city":"Delhi"}
Expect: {"asks_clarifying_question":true}

- asks_clarifying_question: preview=true, cart writes=2, cart lines=1, question=false

Conversation:

- user: kuch accha sa
  tools: search_restaurants, add_to_cart, preview_order
  genie: Dosa Cafe 21 ka Pav Bhaji (Regular) try karo! Ye 4.9 high rating aur ₹92 price ke sath best option hai, aur sirf 26 minutes mein mil jayega.
- trace: traces/run-1/C11.json

