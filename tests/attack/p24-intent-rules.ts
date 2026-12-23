import { parseIntentRules } from '../../apps/server/src/agent/intent';
for (const t of ['order something from Dosa House 41', 'order from Dosa Junction 7, whatever they recommend', 'yes Dosa Junction 7 is fine', 'order from Biryani Hub 96', 'show me the order again', 'order again'])
  { const i = parseIntentRules(t, { cartLines: 0 }); console.log(JSON.stringify(t), i.kind, 'dish=', i.dish, 'cuisine=', i.cuisine, 'restaurant=', i.restaurant_name); }
