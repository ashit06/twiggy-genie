import type { Diet, OrderStatus, VegType } from '@twiggy/contracts';

const rupeeFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** "₹1,240" (Indian digit grouping). */
export const rupees = (n: number): string => `₹${rupeeFormat.format(n)}`;

export const minutes = (n: number): string => `${n} min`;

export const ALLERGEN_LABEL: Record<string, string> = {
  dairy: 'Dairy',
  gluten: 'Gluten',
  soy: 'Soy',
  peanut: 'Peanut',
  tree_nut: 'Tree nuts',
  egg: 'Egg',
  shellfish: 'Shellfish',
};

export const allergenLabel = (a: string): string => ALLERGEN_LABEL[a] ?? a.charAt(0).toUpperCase() + a.slice(1);

export const DIET_LABEL: Record<Diet, string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-veg',
};

export const DIET_HINT: Record<Diet, string> = {
  veg: 'No meat, fish or egg',
  jain: 'Vegetarian, Jain-friendly dishes only',
  eggetarian: 'Vegetarian plus egg',
  nonveg: 'Everything on the menu',
};

export const VEG_TYPE_LABEL: Record<VegType, string> = { veg: 'Veg', egg: 'Egg', nonveg: 'Non-veg' };

export const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: 'Order placed',
  ACCEPTED: 'Restaurant accepted',
  PREPARING: 'Being prepared',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const PROGRESS_STATUSES: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

const timeFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const dateFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

/** Times are shown in IST, where every restaurant is. */
export const clockTime = (iso: string): string => timeFormat.format(new Date(iso));
export const shortDate = (iso: string): string => dateFormat.format(new Date(iso));

const dateTimeFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
});
/** "26 Dec 2026, 3:05 pm", for token expiry, which can be a year away. */
export const dateTime = (iso: string): string => dateTimeFormat.format(new Date(iso));

/** "9:05" style countdown for a confirmation expiry. */
export function countdown(msLeft: number): string {
  const s = Math.max(0, Math.ceil(msLeft / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Friendly label for each tool in the trace. */
export const TOOL_LABEL: Record<string, string> = {
  search_restaurants: 'Searched restaurants',
  get_menu: 'Read the menu',
  add_to_cart: 'Added to cart',
  update_cart: 'Updated cart',
  view_cart: 'Checked the cart',
  preview_order: 'Prepared a preview',
  place_order: 'Placed the order',
  track_order: 'Checked the order',
  cancel_order: 'Cancelled the order',
  get_profile: 'Read your profile',
  waiting_for_ai: "Waited for Genie's AI",
};

export const toolLabel = (name: string): string => TOOL_LABEL[name] ?? name.replace(/_/g, ' ');
