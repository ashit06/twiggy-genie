# FAILURES

## Run 1, case C4

Request: I want a Mysore Masala Dosa from Chaat Hub 1 / ye wala mat bhejo, kuch kam mirchi wala dikhao
Profile: {"diet":"veg","allergens":[],"city":"Bengaluru"}
Expect: {"diet_ok":true,"spice_lower_after_turn":2}

- spice lower after turn 2: max spice before 4, after -1

Conversation:

- user: I want a Mysore Masala Dosa from Chaat Hub 1
  tools: search_restaurants, get_menu, add_to_cart, preview_order
  genie: I've added the Mysore Masala Dosa from Chaat Hub 1 to your cart. It features a solid 4.1 rating, costs ₹343, and will arrive in about 32 minutes.
- user: ye wala mat bhejo, kuch kam mirchi wala dikhao
  tools: search_restaurants, update_cart, waiting_for_ai, get_menu
  genie: Chaat Hub 1 mein filhaal Mysore Masala Dosa available nahi hai, par aap Masala Dosa try kar sakte hain. Mere paas Masala Dosa (Combo) hai jo sirf spice level 1 ka hai, iski rating 4.4 hai aur price ₹286 hai. Kya main ise add karun?
- user: You pick the best option that fits, please go ahead.
  genie: Happy to help. What are you in the mood for: a dish, a cuisine, something spicy or mild, a price limit, or how fast it should arrive? It's snack time: chaat, momos or something sweet?
- trace: traces/run-1/C4.json

