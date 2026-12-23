// Words for reading food requests in English, Hinglish and Devanagari. Pure
// data and tiny helpers, no imports, so intent.ts and ground.ts can share it.
// Nothing here is a safety rule: allergens and diets are decided in
// packages/domain/src/guardrails. These lists only help the agent understand
// what the user named.

/** Fold Devanagari spelling variants (chandrabindu, nukta) so one key covers them. */
export function foldDevanagari(word: string): string {
  return word.normalize('NFC').replace(/\u0901/g, '\u0902').replace(/\u093C/g, '');
}

/** Common Devanagari words, spelled as the Latin lists in intent.ts spell them. */
const DEVANAGARI_RAW: Record<string, string> = {
  // food
  'पनीर': 'paneer', 'बिरयानी': 'biryani', 'बिरियानी': 'biryani', 'डोसा': 'dosa', 'दोसा': 'dosa', 'इडली': 'idli', 'वड़ा': 'vada',
  'वडा': 'vada', 'उपमा': 'upma', 'पोहा': 'poha', 'चिकन': 'chicken', 'मुर्ग': 'murgh', 'मुर्गा': 'murgh', 'मटन': 'mutton',
  'गोश्त': 'gosht', 'अंडा': 'anda', 'अंडे': 'ande', 'मछली': 'machli', 'झींगा': 'jhinga', 'चावल': 'chawal', 'दाल': 'dal',
  'रोटी': 'roti', 'नान': 'naan', 'पराठा': 'paratha', 'परांठा': 'paratha', 'मिठाई': 'mithai', 'मीठा': 'meetha', 'चाय': 'chai',
  'कॉफी': 'coffee', 'कॉफ़ी': 'coffee', 'काफी': 'coffee', 'समोसा': 'samosa', 'नूडल्स': 'noodles', 'पिज़्ज़ा': 'pizza',
  'पिज्जा': 'pizza', 'बर्गर': 'burger', 'खीर': 'kheer', 'गुलाब': 'gulab', 'जामुन': 'jamun', 'छोले': 'chole', 'चना': 'chana',
  'राजमा': 'rajma', 'आलू': 'aloo', 'गोभी': 'gobi', 'पालक': 'palak', 'मसाला': 'masala', 'पाव': 'pav', 'भाजी': 'bhaji',
  'चाट': 'chaat', 'लस्सी': 'lassi', 'कबाब': 'kabab', 'टिक्का': 'tikka', 'थाली': 'thali', 'हलवा': 'halwa', 'जलेबी': 'jalebi',
  'रसमलाई': 'rasmalai', 'कुल्फी': 'kulfi', 'आइसक्रीम': 'icecream', 'केक': 'cake', 'मोमो': 'momo', 'मोमोज': 'momos',
  'फ्राइड': 'fried', 'राइस': 'rice', 'सलाद': 'salad', 'सूप': 'soup', 'चाउमीन': 'chowmein', 'सब्जी': 'sabzi', 'सब्ज़ी': 'sabzi',
  'दही': 'dahi', 'रायता': 'raita', 'खिचड़ी': 'khichdi', 'खिचडी': 'khichdi', 'मिठा': 'meetha', 'नाश्ता': 'nashta',
  'खाना': 'khana', 'मिर्च': 'mirch', 'मिर्ची': 'mirchi', 'तीखा': 'teekha', 'तीखी': 'teekhi', 'मसालेदार': 'masaledar',
  'चटपटा': 'chatpata', 'हल्का': 'halka', 'सस्ता': 'sasta', 'जल्दी': 'jaldi', 'मिनट': 'minute', 'रुपये': 'rupaye', 'रुपए': 'rupaye',
  'चाइनीज': 'chinese', 'चाइनीज़': 'chinese', 'पंजाबी': 'punjabi', 'साउथ': 'south', 'इंडियन': 'indian',
  // allergens
  'मूंगफली': 'moongfali', 'मूँगफली': 'moongfali', 'दूध': 'doodh', 'मक्खन': 'makhan', 'मलाई': 'malai', 'गेहूं': 'gehun',
  'गेहूँ': 'gehun', 'काजू': 'kaju', 'बादाम': 'badam', 'घी': 'ghee', 'एलर्जी': 'allergy', 'ऐलर्जी': 'allergy',
  // small words that carry meaning in a request
  'कुछ': 'kuch', 'अच्छा': 'accha', 'अच्छी': 'acchi', 'सा': 'sa', 'भी': 'bhi', 'भेजो': 'bhejo', 'भेज': 'bhej', 'दो': 'do',
  'चाहिए': 'chahiye', 'मुझे': 'mujhe', 'से': 'se', 'है': 'hai', 'नहीं': 'nahi', 'नही': 'nahi', 'मत': 'mat', 'बिना': 'bina',
  'और': 'aur', 'के': 'ke', 'की': 'ki', 'का': 'ka', 'अंदर': 'andar', 'तक': 'tak', 'कम': 'kam', 'ज़्यादा': 'zyada', 'ज्यादा': 'zyada',
  'थोड़ा': 'thoda', 'थोडा': 'thoda', 'वाला': 'wala', 'वाली': 'wali', 'दिखाओ': 'dikhao', 'ऑर्डर': 'order', 'आर्डर': 'order',
  'कर': 'kar', 'करो': 'karo', 'मेरा': 'mera', 'वही': 'wahi', 'पुराना': 'purana', 'एक': 'ek', 'तीन': 'teen', 'चार': 'char',
  'पांच': 'paanch', 'पाँच': 'paanch', 'सौ': 'sau',
};

const DEVANAGARI = new Map(Object.entries(DEVANAGARI_RAW).map(([k, v]) => [foldDevanagari(k), v]));

/** Spell known Devanagari words in Latin letters; unknown Devanagari words are left as they are. */
export function latinise(text: string): string {
  if (!/[\u0900-\u097F]/.test(text)) return text;
  return text.replace(/[\u0900-\u097F]+/g, (w) => DEVANAGARI.get(foldDevanagari(w)) ?? w);
}

/**
 * Groups of words that name the same food, across English and Hinglish
 * spellings. A word the user typed supports every word in its group.
 */
export const FOOD_GROUPS: readonly (readonly string[])[] = [
  ['egg', 'eggs', 'anda', 'ande', 'anday', 'omelette', 'omelet'],
  ['chicken', 'murgh', 'murg', 'murga', 'murgi', 'chikan'],
  ['fish', 'machli', 'machhi', 'macchi', 'meen'],
  ['prawn', 'prawns', 'shrimp', 'shrimps', 'jhinga', 'jheenga'],
  ['mutton', 'gosht', 'lamb', 'goat', 'meat'],
  ['rice', 'chawal', 'chaawal', 'bhaat', 'bhat'],
  ['potato', 'potatoes', 'aloo', 'alu'],
  ['cauliflower', 'gobi', 'gobhi'],
  ['spinach', 'palak'],
  ['peas', 'matar', 'mutter'],
  ['chickpea', 'chickpeas', 'chole', 'chhole', 'chana', 'channa'],
  ['lentil', 'lentils', 'dal', 'daal', 'dhal'],
  ['bread', 'roti', 'chapati', 'chapatti', 'phulka'],
  ['milk', 'doodh', 'dudh'],
  ['curd', 'yogurt', 'yoghurt', 'dahi', 'raita'],
  ['tea', 'chai'],
  ['coffee', 'kaafi', 'kofi'],
  ['lemon', 'nimbu', 'lime'],
  ['vegetable', 'vegetables', 'sabzi', 'sabji', 'subzi', 'subji'],
  ['sweet', 'sweets', 'dessert', 'desserts', 'meetha', 'mitha', 'mithai', 'methai'],
  ['onion', 'pyaz', 'pyaaz', 'kanda'],
  ['brinjal', 'eggplant', 'baingan'],
  ['okra', 'bhindi'],
  ['rajma', 'kidney'],
  ['paneer', 'panir', 'cottage'],
  ['noodles', 'noodle', 'chowmein', 'chowmin', 'maggi'],
  ['momo', 'momos', 'dumpling', 'dumplings'],
  ['icecream', 'ice', 'cream'],
  ['biryani', 'biriyani', 'briyani', 'biriani', 'biryanee'],
  ['soup', 'shorba'],
  ['kebab', 'kabab', 'kabob'],
  ['fried', 'fry'],
  ['curry', 'gravy'],
  ['pav', 'pao', 'bun'],
  ['sandwich', 'sandwiches', 'sandwhich'],
];

/** Generic words that never name a food on their own ("something nice", "kuch accha sa"). */
export const GENERIC_WORDS = new Set([
  'something', 'anything', 'nice', 'good', 'tasty', 'yummy', 'delicious', 'best', 'great', 'special', 'popular', 'accha',
  'acha', 'achha', 'acchi', 'achhi', 'badhiya', 'badiya', 'mast', 'kuch', 'bhi', 'food', 'foods', 'khana', 'khaana', 'dish',
  'dishes', 'item', 'items', 'order', 'option', 'options', 'recommended', 'recommendation', 'chef', 'signature', 'house',
  'combo', 'regular', 'large', 'small', 'medium', 'plate', 'plates', 'portion', 'veg', 'nonveg', 'non', 'fresh', 'top',
  'rated', 'famous', 'favourite', 'favorite', 'comfort', 'filling', 'simple', 'the', 'a', 'an', 'with', 'and', 'of', 'some',
  'any', 'me', 'my', 'one', 'today', 'tonight', 'choice', 'surprise', 'sa', 'si', 'se', 'wala', 'wali', 'wale', 'for', 'in',
  'from', 'to', 'please', 'pls', 'get', 'send', 'want', 'need', 'like', 'i', 'you', 'your', 'thing', 'stuff',
  'cheez', 'chiz', 'happy', 'mood', 'treat', 'yum', 'awesome', 'amazing', 'cool', 'fancy', 'classic', 'style',
  'pick', 'bhej', 'bhejo', 'do', 'de', 'dena', 'chahiye', 'mujhe', 'kar', 'karo', 'hai', 'ho', 'koi', 'ek', 'aur',
]);

/** Words that support each dataset cuisine. Fuzzy matched, so simple typos still count. */
export const CUISINE_SUPPORT: Readonly<Record<string, readonly string[]>> = {
  'South Indian': ['south', 'dosa', 'idli', 'vada', 'uttapam', 'sambar', 'rasam', 'appam', 'upma', 'pongal', 'madrasi', 'kerala', 'tamil', 'chettinad', 'andhra', 'udupi', 'tiffin'],
  'North Indian': ['north', 'punjabi', 'mughlai', 'butter', 'makhani', 'naan', 'roti', 'paratha', 'dal', 'tandoori', 'kadai', 'kadhai', 'thali', 'chole', 'rajma', 'dhaba', 'korma', 'paneer'],
  Chinese: ['chinese', 'chindian', 'noodles', 'momos', 'momo', 'manchurian', 'hakka', 'schezwan', 'szechuan', 'chowmein', 'chilli', 'dimsum', 'wonton'],
  Biryani: ['biryani', 'pulao', 'dum'],
  Desserts: ['dessert', 'sweet', 'meetha', 'mithai', 'icecream', 'cake', 'kheer', 'halwa', 'jamun', 'jalebi', 'rasmalai', 'kulfi', 'brownie', 'pastry', 'payasam', 'chocolate', 'sugar'],
  Healthy: ['healthy', 'salad', 'light', 'diet', 'protein', 'oats', 'quinoa', 'sprouts', 'fit', 'fitness', 'calorie', 'calories', 'detox', 'bowl', 'grilled'],
  Seafood: ['seafood', 'fish', 'prawn', 'crab', 'shrimp', 'machli', 'jhinga', 'lobster', 'squid', 'meen'],
  'Street Food': ['street', 'chaat', 'pav', 'bhaji', 'golgappa', 'panipuri', 'puri', 'bhel', 'sev', 'kathi', 'roll', 'frankie', 'samosa', 'tikki', 'vada'],
};

/** Words that support each course. */
export const COURSE_SUPPORT: Readonly<Record<string, readonly string[]>> = {
  breakfast: ['breakfast', 'nashta', 'naashta', 'morning', 'subah', 'brunch', 'tiffin'],
  dessert: ['dessert', 'sweet', 'meetha', 'mithai', 'icecream', 'cake', 'kheer', 'halwa', 'jamun', 'jalebi', 'kulfi', 'pastry', 'chocolate'],
  snack: ['snack', 'snacks', 'starter', 'starters', 'appetizer', 'appetiser', 'munch', 'munchies', 'evening', 'chakna', 'nibble', 'bite'],
  drink: ['drink', 'drinks', 'beverage', 'beverages', 'juice', 'shake', 'lassi', 'chai', 'coffee', 'tea', 'thanda', 'soda', 'smoothie', 'sharbat', 'pyaas'],
  main: ['lunch', 'dinner', 'meal', 'main', 'raat', 'dopahar', 'thali', 'supper'],
};

/** Stems that show the user said something about spice. */
export const SPICE_STEMS = /\b(spic|teekh|tikh|mirch|hot\b|mild|bland|chatpat|masaled|fier|jhal|halk|less spice|zyada spice)/;
/** Words that show the user said something about price. */
export const PRICE_WORDS = /(₹|\brs\b|\brs\.|\binr\b|\brupees?\b|\brupaye\b|\bcheap|\bsasta|\bsasti|\bbudget|\baffordable|\beconomical|\bpocket|\bunder\b|\bbelow\b|\bwithin\b|\bless than\b|\bkam (daam|paise|price)|\bpaise\b|\bprice\b|\bcost)/;
/** Words that show the user said something about delivery time. */
export const SPEED_WORDS = /\b(quick|quickly|fast|jaldi|asap|hurry|urgent|turant|fatafat|minutes?|mins?|ghanta|hour|hours|soon)\b/;
