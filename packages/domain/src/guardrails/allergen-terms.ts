import type { Allergen } from '@twiggy/contracts';

// The allergen word table (LLD 7), kept apart from the normaliser so it is
// easy to review. Every word maps to the canonical allergens of the dataset
// (dairy, gluten, soy, peanut, tree_nut, egg, shellfish). Each entry only ever
// adds a block, so the table errs on the side of blocking more: an ingredient
// that is usually but not always made with an allergen (mayonnaise, malt)
// is mapped to it.
//
// English, Romanised Hindi and regional words, common misspellings and
// Devanagari. Keys are matched after cleanWord() (lower case, NFKC, single
// spaces), with simple plurals folded and spaces ignored, so "Ground Nuts",
// "groundnuts" and "ground-nut" all meet "groundnut".

const D: readonly Allergen[] = ['dairy'];
const G: readonly Allergen[] = ['gluten'];
const S: readonly Allergen[] = ['soy'];
const P: readonly Allergen[] = ['peanut'];
const T: readonly Allergen[] = ['tree_nut'];
const E: readonly Allergen[] = ['egg'];
const SH: readonly Allergen[] = ['shellfish'];
const NUTS: readonly Allergen[] = ['peanut', 'tree_nut'];

const words = (list: string, to: readonly Allergen[]): Array<[string, readonly Allergen[]]> =>
  list
    .split('|')
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => [w, to]);

export const ALLERGEN_TERMS: ReadonlyArray<readonly [string, readonly Allergen[]]> = [
  // canonical names ("tree_nut" cleans to "tree nut")
  ...words('dairy|gluten|soy|peanut|tree nut|egg|shellfish', []).map(([w]) => [w, [w === 'tree nut' ? 'tree_nut' : w]] as [string, Allergen[]]),

  /* ---------------------------------- dairy --------------------------------- */
  ...words(
    `milk|lactose|cheese|paneer|panir|paneer cheese|cottage cheese|butter|makhan|makkhan|makhkhan|maakhan|white butter|
     ghee|ghi|desi ghee|clarified butter|cream|malai|malaai|fresh cream|sour cream|curd|curds|dahi|dahee|
     yogurt|yoghurt|yoghourt|yogourt|greek yogurt|khoya|khoa|khova|mawa|maawa|chaas|chhaas|chaach|
     chhach|buttermilk|mattha|chhena|chenna|chena|casein|caseinate|whey|whey protein|milk protein|milk solid|
     milk powder|condensed milk|evaporated milk|milkmaid|doodh|dudh|dhoodh|dhudh|doodh|dood|dudhh|doodhh|paal|mozzarella|
     cheddar|parmesan|dairy product|milk product|diary|dairi|dary|dairey|daairy|lactos|lactoze|milkk|mlik|chese|chees|
     cheeze|panner|paner|panneer|buttr|ghe|cream cheese|mascarpone|ricotta`,
    D,
  ),
  ...words('दूध|दुध|दूद|मक्खन|मखन|मलाई|पनीर|दही|घी|खोया|खोआ|मावा|छाछ|क्रीम|चीज़|चीज|डेयरी|डेरी|मट्ठा|छेना', D),

  /* --------------------------------- gluten --------------------------------- */
  ...words(
    `wheat|wheat flour|whole wheat|maida|meda|mayda|refined flour|all purpose flour|plain flour|atta|aata|attaa|gehun|gehu|
     gehoon|gahu|gehoo|gehun ka atta|suji|sooji|soojee|sujee|rava|rawa|ravva|semolina|barley|jau|jow|rye|oats|
     seitan|durum|spelt|couscous|bulgur|dalia|daliya|
     broken wheat|glutten|gluton|gluteen|glutan|
     gluetn|whaet|weat|wheet|malt|brewer yeast`,
    G,
  ),
  ...words('गेहूं|गेहूँ|गेहू|गेंहू|आटा|मैदा|सूजी|सुजी|रवा|जौ|ग्लूटेन', G),

  /* ----------------------------------- soy ---------------------------------- */
  ...words(
    `soya|soyabean|soya bean|soybean|soy bean|soy sauce|soya sauce|soya chunk|soya chunks|soya badi|soya bari|nutrela|
     tofu|edamame|miso|tempeh|shoyu|tamari|soja|soy protein|soy lecithin|soya lecithin|soy milk|soya milk|soi|sooya|
     soyya|soyabeen|soybeen`,
    S,
  ),
  ...words('सोया|सोयाबीन|सोयाबिन|टोफू|सोया सॉस', S),

  /* --------------------------------- peanut --------------------------------- */
  ...words(
    `peanut|groundnut|ground nut|monkey nut|goober|arachis|arachis oil|arachis hypogaea|peanut oil|groundnut oil|
     peanut butter|peanutbutter|moongphali|moongfali|mungfali|mungphali|moongphalli|moongfalli|mungfalli|mungphalli|
     moongphalee|moongfalee|moonfali|moongpali|mumfali|mungfaly|moongfaly|moongphalli|singdana|shengdana|sing dana|
     sing daana|singdaana|shengdane|singh dana|shenga|shengdaana|verkadalai|kadalai|kadala|palli|pallilu|kadalekai|
     kadale kai|nilakadalai|penut|peenut|penaut|peanutt|peanuts|peanust|pnut|pinut|peaunt`,
    P,
  ),
  ...words('मूंगफली|मूँगफली|मुंगफली|मूगफली|मुगफली|मूंगफल्ली|सिंगदाना|शेंगदाणा|शेंगदाना|शेंगदाने|सींगदाना|पीनट', P),

  /* -------------------------------- tree nuts ------------------------------- */
  ...words(
    `tree nuts|treenut|cashew|cashewnut|cashew nut|kaju|kajoo|almond|badam|baadam|badaam|walnut|akhrot|akrot|akroot|
     pistachio|pista|pistah|hazelnut|filbert|pecan|brazil nut|macadamia|pine nut|chilgoza|chilgoze|neoza|chironji|charoli|
     dry fruit|dryfruit|dry fruits|dryfruits|mewa|meva|meve|mewe|sukha mewa|marzipan|praline|nutella|almond milk|
     cashew paste|kaju paste|badam paste|almnd|almod|cashu|cashwe|kashew|pistachios|pistacio|pistachoi|walnot`,
    T,
  ),
  ...words('काजू|बादाम|बदाम|पिस्ता|अखरोट|मेवा|मेवे|सूखे मेवे|सूखा मेवा|ड्राई फ्रूट|ड्राई फ्रूट्स|चिरौंजी|चिलगोजा', T),

  /* ------------------------------ nuts, unknown kind ------------------------ */
  ...words('nuts|nut|any nut|all nuts|nutt|nutts', NUTS),

  /* ----------------------------------- egg ---------------------------------- */
  ...words(
    `eggs|anda|ande|anday|andaa|andey|andda|egg white|egg yolk|egg whites|egg yolks|albumin|albumen|ovalbumin|
     mayonnaise|mayo|meringue|eg|egss|eggg|egs`,
    E,
  ),
  ...words('अंडा|अंडे|अण्डा|अण्डे|अंडो|अंडों', E),

  /* -------------------------------- shellfish ------------------------------- */
  ...words(
    `prawn|shrimp|crab|lobster|crayfish|crawfish|scampi|langoustine|crustacean|crustaceans|shell fish|jhinga|jheenga|
     jhinga|jinga|jhingha|chingri|chemmeen|chemmen|eral|yera|royyalu|kekda|kekada|kekra|njandu|nandu|seafood|sea food|
     mussel|oyster|clam|scallop|squid|calamari|octopus|cuttlefish|mollusc|mollusk|tisrya|tisryo|kalwa|praun|prwan|shrimps|
     schrimp|shirmp|crabb|lobstar`,
    SH,
  ),
  ...words('झींगा|झिंगा|झींगे|केकड़ा|केकडा|सीफूड|सी फूड|लॉबस्टर|प्रॉन', SH),
];

/**
 * Words that are not canonical allergens but are still checked, by dish name,
 * under their English name: "machli" is stored as the custom allergen "fish".
 * The original word is not stored as well, because short Hindi words occur
 * inside unrelated dish names ("til" in "Lentil").
 */
export const CUSTOM_TRANSLATIONS: Readonly<Record<string, readonly string[]>> = {
  seafood: ['fish'],
  'sea food': ['fish'],
  machli: ['fish'],
  machhli: ['fish'],
  machhi: ['fish'],
  macchi: ['fish'],
  machi: ['fish'],
  meen: ['fish'],
  मछली: ['fish'],
  til: ['sesame'],
  gingelly: ['sesame'],
  तिल: ['sesame'],
  sarson: ['mustard'],
  rai: ['mustard'],
  सरसों: ['mustard'],
};

/**
 * Words that do not name an allergen in an allergy phrase: "peanut allergy",
 * "no moongfali", "mujhe doodh se allergy hai", "lactose intolerant".
 */
export const ALLERGEN_FILLER: ReadonlySet<string> = new Set(
  `allergy allergies allergic allergen allergens alergy alergic allergie elarji ellergy aleergy to intolerance intolerant
   free no sensitive sensitivity products product based i im i'm am have has an a my me please avoid avoiding without
   contains containing contain any all kind kinds type types of or anything something with made from in
   mujhe mujhko muje mereko humko se hai hain h nahi nahin nai mat bina ke ki ka wala wali wale bilkul koi bhi kuch
   khana chahiye allergy hai
   से है हैं मुझे मुझको एलर्जी नहीं बिना के की का वाला वाली मत कोई भी`
    .split(/\s+/)
    .filter(Boolean),
);
