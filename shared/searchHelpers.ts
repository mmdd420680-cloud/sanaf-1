export type QueryLanguage = 'bn' | 'en' | 'mixed';
export type DeviceScope = 'all' | 'desktop' | 'mobile';
export type PlaceholderTransitionBehavior = 'type_and_erase' | 'fade_cycle' | 'instant_cycle';
export type OutOfStockBehavior = 'show' | 'demote' | 'hide';

export interface SearchRelevanceWeights {
  exactTitle: number;
  exactSku: number;
  titleKeyword: number;
  brand: number;
  category: number;
  tags: number;
  attribute: number;
  description: number;
  synonymTranslit: number;
}

export interface SearchEngineConfig {
  smartSearchEnabled: boolean;
  crossLanguageEnabled: boolean;
  synonymMatchingEnabled: boolean;
  transliterationEnabled: boolean;
  minQueryLength: number;
  debounceMs: number;
  maxSuggestions: number;
  dropdownMaxHeightPx: number;
  outOfStockBehavior: OutOfStockBehavior;
  relevanceWeights: SearchRelevanceWeights;
}

export interface SearchPlaceholderAnimationConfig {
  enabled: boolean;
  typingSpeedMs: number;
  erasingSpeedMs: number;
  pauseAfterCompleteMs: number;
  delayBeforeNextMs: number;
  startDelayMs: number;
  loop: boolean;
  showCursor: boolean;
  cursorChar: string;
  cursorBlinkSpeedMs: number;
  transitionBehavior: PlaceholderTransitionBehavior;
  pauseOnFocus: boolean;
  resumeOnBlur: boolean;
  desktopEnabled: boolean;
  mobileEnabled: boolean;
  fallbackStaticText: string;
}

export interface SearchSuggestionsUiConfig {
  showThumbnails: boolean;
  showBrand: boolean;
  showCategory: boolean;
  showPrice: boolean;
  showStockStatus: boolean;
  showPopularWhenEmpty: boolean;
  highlightMatches: boolean;
  showMatchedFieldHint: boolean;
}

export interface SearchPlaceholderMessageItem {
  _id?: string;
  text: string;
  language: QueryLanguage;
  isEnabled: boolean;
  displayOrder: number;
  deviceScope: DeviceScope;
  notes?: string;
}

export interface SearchSynonymEntry {
  _id?: string;
  primaryTerm: string;
  aliases: string[];
  languagePair?: string;
  categoryHint?: string;
  isActive: boolean;
  priority?: number;
}

export interface PublicSearchConfig {
  engine: SearchEngineConfig;
  placeholderAnimation: SearchPlaceholderAnimationConfig;
  suggestionsUi: SearchSuggestionsUiConfig;
  placeholders: SearchPlaceholderMessageItem[];
}

export const DEFAULT_RELEVANCE_WEIGHTS: SearchRelevanceWeights = {
  exactTitle: 1000,
  exactSku: 950,
  titleKeyword: 600,
  brand: 450,
  category: 380,
  tags: 320,
  attribute: 260,
  description: 140,
  synonymTranslit: 220,
};

export const DEFAULT_SEARCH_ENGINE_CONFIG: SearchEngineConfig = {
  smartSearchEnabled: true,
  crossLanguageEnabled: true,
  synonymMatchingEnabled: true,
  transliterationEnabled: true,
  minQueryLength: 1,
  debounceMs: 220,
  maxSuggestions: 8,
  dropdownMaxHeightPx: 420,
  outOfStockBehavior: 'demote',
  relevanceWeights: { ...DEFAULT_RELEVANCE_WEIGHTS },
};

export const DEFAULT_PLACEHOLDER_ANIMATION_CONFIG: SearchPlaceholderAnimationConfig = {
  enabled: true,
  typingSpeedMs: 65,
  erasingSpeedMs: 36,
  pauseAfterCompleteMs: 1800,
  delayBeforeNextMs: 360,
  startDelayMs: 250,
  loop: true,
  showCursor: true,
  cursorChar: '|',
  cursorBlinkSpeedMs: 530,
  transitionBehavior: 'type_and_erase',
  pauseOnFocus: true,
  resumeOnBlur: true,
  desktopEnabled: true,
  mobileEnabled: true,
  fallbackStaticText: 'Search products in English or বাংলা...',
};

export const DEFAULT_SUGGESTIONS_UI_CONFIG: SearchSuggestionsUiConfig = {
  showThumbnails: true,
  showBrand: true,
  showCategory: true,
  showPrice: true,
  showStockStatus: true,
  showPopularWhenEmpty: true,
  highlightMatches: true,
  showMatchedFieldHint: true,
};

export const DEFAULT_SEED_PLACEHOLDERS: SearchPlaceholderMessageItem[] = [
  {
    text: 'Search iPhone, মোবাইল, ল্যাপটপ বা টি-শার্ট...',
    language: 'mixed',
    isEnabled: true,
    displayOrder: 0,
    deviceScope: 'all',
    notes: 'Primary bilingual storefront prompt',
  },
  {
    text: 'মোবাইল, স্মার্টওয়াচ বা হেডফোন খুঁজুন...',
    language: 'bn',
    isEnabled: true,
    displayOrder: 1,
    deviceScope: 'all',
    notes: 'Bengali electronics discovery prompt',
  },
  {
    text: 'Search Laptop, Shoes, Skincare or Books...',
    language: 'en',
    isEnabled: true,
    displayOrder: 2,
    deviceScope: 'all',
    notes: 'English multi-category prompt',
  },
  {
    text: 'আইফোন, স্যামসাং বা জুতা লিখে সার্চ করুন...',
    language: 'bn',
    isEnabled: true,
    displayOrder: 3,
    deviceScope: 'all',
    notes: 'Bengali brand and fashion prompt',
  },
  {
    text: 'Search by product name, brand, or SKU...',
    language: 'en',
    isEnabled: true,
    displayOrder: 4,
    deviceScope: 'desktop',
    notes: 'Desktop power-buyer prompt',
  },
  {
    text: 'সার্চ করুন মোবাইল, ল্যাপটপ, বই...',
    language: 'bn',
    isEnabled: true,
    displayOrder: 5,
    deviceScope: 'mobile',
    notes: 'Concise mobile search prompt',
  },
];

export const DEFAULT_SEED_SYNONYMS: SearchSynonymEntry[] = [
  {
    primaryTerm: 'mobile',
    aliases: ['মোবাইল', 'ফোন', 'স্মার্টফোন', 'smartphone', 'phone', 'cellphone', 'handset', 'mobile phone'],
    languagePair: 'bn-en',
    categoryHint: 'Smartphones',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 'iphone',
    aliases: ['আইফোন', 'আই ফোন', 'apple iphone', 'ios phone', 'apple mobile'],
    languagePair: 'bn-en',
    categoryHint: 'Smartphones',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 'apple',
    aliases: ['অ্যাপল', 'এপল', 'macbook', 'ম্যাকবুক', 'ipad', 'আইপ্যাড'],
    languagePair: 'bn-en',
    categoryHint: 'Electronics',
    isActive: true,
    priority: 95,
  },
  {
    primaryTerm: 'samsung',
    aliases: ['স্যামসাং', 'সামসাং', 'galaxy', 'গ্যালাক্সি'],
    languagePair: 'bn-en',
    categoryHint: 'Smartphones',
    isActive: true,
    priority: 95,
  },
  {
    primaryTerm: 'laptop',
    aliases: ['ল্যাপটপ', 'নোটবুক', 'কম্পিউটার', 'notebook', 'ultrabook', 'computer', 'pc'],
    languagePair: 'bn-en',
    categoryHint: 'Laptops',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 'smartwatch',
    aliases: ['স্মার্টওয়াচ', 'স্মার্ট ওয়াচ', 'স্মার্ট ওয়াচ', 'ঘড়ি', 'smart watch', 'watch', 'ghori', 'fitness watch'],
    languagePair: 'bn-en',
    categoryHint: 'Wearables',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 'shoes',
    aliases: ['জুতা', 'জুতো', 'স্নিকার্স', 'juta', 'shoe', 'sneaker', 'sneakers', 'footwear', 'loafers'],
    languagePair: 'bn-en',
    categoryHint: 'Fashion',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 't-shirt',
    aliases: ['টি শার্ট', 'টি-শার্ট', 'টিশার্ট', 'tshirt', 't shirt', 'tee', 'polo shirt', 'জামা', 'শার্ট', 'shirt'],
    languagePair: 'bn-en',
    categoryHint: 'Fashion',
    isActive: true,
    priority: 100,
  },
  {
    primaryTerm: 'hoodie',
    aliases: ['হুডি', 'সোয়েটশার্ট', 'জ্যাকেট', 'sweatshirt', 'jacket', 'winter wear'],
    languagePair: 'bn-en',
    categoryHint: 'Fashion',
    isActive: true,
    priority: 90,
  },
  {
    primaryTerm: 'headphones',
    aliases: ['হেডফোন', 'ইয়ারবাড', 'ইয়ারবাডস', 'ইয়ারফোন', 'earbuds', 'earphone', 'earphones', 'airpods', 'anc audio'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 95,
  },
  {
    primaryTerm: 'speaker',
    aliases: ['স্পিকার', 'সাউন্ড', 'ব্লুটুথ স্পিকার', 'bluetooth speaker', 'soundbox', 'audio'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 85,
  },
  {
    primaryTerm: 'backpack',
    aliases: ['ব্যাকপ্যাক', 'ব্যাগ', 'স্কুল ব্যাগ', 'bag', 'bags', 'laptop bag', 'travel bag', 'commuter'],
    languagePair: 'bn-en',
    categoryHint: 'Home & Living',
    isActive: true,
    priority: 90,
  },
  {
    primaryTerm: 'book',
    aliases: ['বই', 'পুস্তক', 'কিতাব', 'উপন্যাস', 'গল্প', 'books', 'boi', 'novel', 'fiction', 'story', 'literature'],
    languagePair: 'bn-en',
    categoryHint: 'Books',
    isActive: true,
    priority: 95,
  },
  {
    primaryTerm: 'motivational',
    aliases: ['মোটিভেশনাল', 'অনুপ্রেরণামূলক', 'উন্নয়নমূলক', 'self-help', 'self help', 'inspiration'],
    languagePair: 'bn-en',
    categoryHint: 'Books',
    isActive: true,
    priority: 90,
  },
  {
    primaryTerm: 'skincare',
    aliases: ['স্কিনকেয়ার', 'ত্বক', 'সৌন্দর্য', 'সাবান', 'সিরাম', 'ক্রিম', 'beauty', 'serum', 'cream', 'cleanser', 'facewash'],
    languagePair: 'bn-en',
    categoryHint: 'Beauty & Care',
    isActive: true,
    priority: 90,
  },
  {
    primaryTerm: 'fashion',
    aliases: ['ফ্যাশন', 'পোশাক', 'জামা', 'কাপড়', 'apparel', 'clothing', 'jama', 'garments'],
    languagePair: 'bn-en',
    categoryHint: 'Fashion',
    isActive: true,
    priority: 90,
  },
  {
    primaryTerm: 'electronics',
    aliases: ['ইলেকট্রনিক্স', 'গ্যাজেট', 'টেক', 'gadget', 'gadgets', 'tech', 'devices'],
    languagePair: 'bn-en',
    categoryHint: 'Electronics',
    isActive: true,
    priority: 85,
  },
  {
    primaryTerm: 'charger',
    aliases: ['চার্জার', 'অ্যাডাপ্টার', 'ক্যাবল', 'adapter', 'cable', 'fast charger', 'power adapter'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 85,
  },
  {
    primaryTerm: 'power bank',
    aliases: ['পাওয়ার ব্যাংক', 'পাওয়ার ব্যাংক', 'powerbank', 'portable charger'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 85,
  },
  {
    primaryTerm: 'sports',
    aliases: ['খেলাধুলা', 'ফুটবল', 'ক্রিকেট', 'ব্যাট', 'ফিটনেস', 'football', 'cricket', 'fitness', 'gym'],
    languagePair: 'bn-en',
    categoryHint: 'Sports',
    isActive: true,
    priority: 80,
  },
  {
    primaryTerm: 'home',
    aliases: ['ঘর', 'হোম', 'সোফা', 'আসবাব', 'লাইট', 'living', 'furniture', 'lamp', 'decor'],
    languagePair: 'bn-en',
    categoryHint: 'Home & Living',
    isActive: true,
    priority: 80,
  },
  {
    primaryTerm: 'keyboard',
    aliases: ['কীবোর্ড', 'কিবোর্ড', 'mechanical keyboard'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 80,
  },
  {
    primaryTerm: 'mouse',
    aliases: ['মাউস', 'ওয়্যারলেস মাউস', 'gaming mouse'],
    languagePair: 'bn-en',
    categoryHint: 'Accessories',
    isActive: true,
    priority: 80,
  },
];

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'is',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  'ও',
  'এবং',
  'বা',
  'এর',
  'জন্য',
  'থেকে',
  'দিয়ে',
  'দিয়ে',
]);

export function normalizeSearchText(raw: string): string {
  if (!raw) return '';
  return raw
    .normalize('NFC')
    // Remove zero-width characters
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    // Canonicalize decomposed nukta forms in Bengali
    .replace(/\u09AF\u09BC/g, '\u09DF') // য + ় -> য়
    .replace(/\u09A1\u09BC/g, '\u09DC') // ড + ় -> ড়
    .replace(/\u09A2\u09BC/g, '\u09DD') // ঢ + ় -> ঢ়
    // Normalize common Bangla spelling variants ("ওয়া" vs "ওয়া", "ওয়" vs "ওয়")
    .replace(/ওয়া/g, 'ওয়া')
    .replace(/ওয়/g, 'ওয়')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectQueryLanguage(raw: string): QueryLanguage {
  const text = raw || '';
  const hasBn = /[\u0980-\u09FF]/.test(text);
  const hasEn = /[a-zA-Z]/.test(text);
  if (hasBn && hasEn) return 'mixed';
  if (hasBn) return 'bn';
  return 'en';
}

const BN_INDEPENDENT_VOWELS: Record<string, string> = {
  অ: 'o',
  আ: 'a',
  ই: 'i',
  ঈ: 'i',
  উ: 'u',
  ঊ: 'u',
  ঋ: 'ri',
  এ: 'e',
  ঐ: 'oi',
  ও: 'o',
  ঔ: 'ou',
};

const BN_VOWEL_SIGNS: Record<string, string> = {
  'া': 'a',
  'ি': 'i',
  'ী': 'i',
  'ু': 'u',
  'ূ': 'u',
  'ৃ': 'ri',
  'ে': 'e',
  'ৈ': 'oi',
  'ো': 'o',
  'ৌ': 'ou',
};

const BN_CONSONANTS: Record<string, string> = {
  ক: 'k',
  খ: 'kh',
  গ: 'g',
  ঘ: 'gh',
  ঙ: 'ng',
  চ: 'ch',
  ছ: 'chh',
  জ: 'j',
  ঝ: 'jh',
  ঞ: 'n',
  ট: 't',
  ঠ: 'th',
  ড: 'd',
  ঢ: 'dh',
  ণ: 'n',
  ত: 't',
  থ: 'th',
  দ: 'd',
  ধ: 'dh',
  ন: 'n',
  প: 'p',
  ফ: 'f',
  ব: 'b',
  ভ: 'v',
  ম: 'm',
  য: 'j',
  র: 'r',
  ল: 'l',
  শ: 's',
  ষ: 'sh',
  স: 's',
  হ: 'h',
  ড়: 'r',
  ঢ়: 'rh',
  য়: 'y',
  ৎ: 't',
};

const BN_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

const BN_SPECIAL_WORD_TRANSLIT: Record<string, string[]> = {
  অ্যাপল: ['apple'],
  এপল: ['apple'],
  অ্যান্ড্রয়েড: ['android'],
  আইফোন: ['iphone'],
  স্যামসাং: ['samsung'],
  সামসাং: ['samsung'],
  গ্যালাক্সি: ['galaxy'],
  গেলাক্সি: ['galaxy'],
  শাওমি: ['xiaomi'],
  রেডমি: ['redmi'],
  রিয়েলমি: ['realme'],
  অপ্পো: ['oppo'],
  ওপ্পো: ['oppo'],
  ভিভো: ['vivo'],
  ওয়ানপ্লাস: ['oneplus'],
  ওয়ালটন: ['walton'],
  সিম্ফনি: ['symphony'],
  টেকনো: ['tecno'],
  ইনফিনিক্স: ['infinix'],
  নোকিয়া: ['nokia'],
  মটোরোলা: ['motorola'],
  আসুস: ['asus'],
  লেনোভো: ['lenovo'],
  ডেল: ['dell'],
  এসার: ['acer'],
  সনি: ['sony'],
  ফিলিপস: ['philips'],
  নিকন: ['nikon'],
  ক্যানন: ['canon'],
  নাইকি: ['nike'],
  অ্যাডিডাস: ['adidas'],
  এডিডাস: ['adidas'],
  পুমা: ['puma'],
  বাটা: ['bata'],
  অ্যাপেক্স: ['apex'],
  এপেক্স: ['apex'],
  আড়ং: ['aarong'],
  বেসিয়াস: ['baseus'],
  অ্যাঙ্কার: ['anker'],
  লজিটেক: ['logitech'],
  অ্যামাজফিট: ['amazfit'],
  ম্যাকবুক: ['macbook'],
  আইপ্যাড: ['ipad'],
  ল্যাপটপ: ['laptop'],
  নোটবুক: ['notebook'],
  কম্পিউটার: ['computer'],
  ট্যাবলেট: ['tablet'],
  স্মার্টফোন: ['smartphone'],
  স্মার্টওয়াচ: ['smartwatch'],
  ওয়াচ: ['watch'],
  ঘড়ি: ['watch', 'ghori'],
  মোবাইল: ['mobile'],
  ফোন: ['phone', 'mobile'],
  হেডফোন: ['headphone', 'headphones'],
  ইয়ারবাড: ['earbud', 'earbuds'],
  ইয়ারবাডস: ['earbuds'],
  ইয়ারফোন: ['earphone', 'earphones'],
  স্পিকার: ['speaker'],
  চার্জার: ['charger'],
  অ্যাডাপ্টার: ['adapter'],
  ক্যাবল: ['cable'],
  কেবল: ['cable'],
  পাওয়ারব্যাংক: ['powerbank'],
  ব্যাটারি: ['battery'],
  ক্যামেরা: ['camera'],
  ট্রাইপড: ['tripod'],
  কীবোর্ড: ['keyboard'],
  কিবোর্ড: ['keyboard'],
  মাউস: ['mouse'],
  মনিটর: ['monitor'],
  রাউটার: ['router'],
  টিভি: ['tv', 'television'],
  টেলিভিশন: ['television', 'tv'],
  ফ্রিজ: ['fridge', 'refrigerator'],
  রেফ্রিজারেটর: ['refrigerator', 'fridge'],
  এসি: ['ac'],
  ফ্যান: ['fan'],
  ব্লেন্ডার: ['blender'],
  রাইস: ['rice'],
  কুকার: ['cooker'],
  আয়রন: ['iron'],
  ব্যাকপ্যাক: ['backpack'],
  ব্যাগ: ['bag', 'backpack'],
  ওয়ালেট: ['wallet'],
  টি: ['t'],
  শার্ট: ['shirt'],
  টিশার্ট: ['tshirt', 't-shirt'],
  পোলো: ['polo'],
  পাঞ্জাবি: ['panjabi', 'punjabi'],
  শাড়ি: ['saree', 'sari'],
  কুর্তি: ['kurti'],
  সালোয়ার: ['salwar'],
  কামিজ: ['kameez'],
  জিন্স: ['jeans'],
  প্যান্ট: ['pant', 'pants'],
  ট্রাউজার: ['trouser', 'trousers'],
  জ্যাকেট: ['jacket'],
  হুডি: ['hoodie'],
  সোয়েটার: ['sweater'],
  জুতা: ['shoes', 'shoe', 'juta'],
  জুতো: ['shoes', 'shoe', 'juto'],
  স্নিকার্স: ['sneakers', 'sneaker'],
  স্যান্ডেল: ['sandal', 'sandals'],
  পারফিউম: ['perfume'],
  স্কিনকেয়ার: ['skincare'],
  ক্রিম: ['cream'],
  সিরাম: ['serum'],
  ফেসওয়াশ: ['facewash'],
  সানস্ক্রিন: ['sunscreen'],
  শ্যাম্পু: ['shampoo'],
  সাবান: ['soap'],
  চশমা: ['glasses', 'sunglasses'],
  বোতল: ['bottle'],
  বই: ['book', 'books', 'boi'],
  উপন্যাস: ['novel'],
  প্রো: ['pro'],
  ম্যাক্স: ['max'],
  আল্ট্রা: ['ultra'],
  প্লাস: ['plus'],
  মিনি: ['mini'],
  নোট: ['note'],
  লাইট: ['lite', 'light'],
  ওয়্যারলেস: ['wireless'],
  ব্লুটুথ: ['bluetooth'],
  গেমিং: ['gaming'],
  কটন: ['cotton'],
  সুতি: ['cotton'],
  লেদার: ['leather'],
  অর্গানিক: ['organic'],
  ব্ল্যাক: ['black'],
  হোয়াইট: ['white'],
  ব্লু: ['blue'],
  রেড: ['red'],
  গ্রিন: ['green'],
  গোল্ড: ['gold'],
  টাইটানিয়াম: ['titanium'],
};

/**
 * Bidirectional Bengali <-> English product & e-commerce concept equivalence groups.
 * Automatically supplements DB synonyms so single-title products match across languages
 * even without manually duplicated titles or keywords.
 */
export const BILINGUAL_CONCEPT_GROUPS: ReadonlyArray<readonly string[]> = [
  ['mobile', 'phone', 'smartphone', 'handset', 'মোবাইল', 'ফোন', 'স্মার্টফোন'],
  ['laptop', 'notebook', 'ultrabook', 'computer', 'ল্যাপটপ', 'নোটবুক', 'কম্পিউটার'],
  ['tablet', 'ipad', 'ট্যাব', 'ট্যাবলেট', 'আইপ্যাড'],
  ['watch', 'smartwatch', 'ঘড়ি', 'ওয়াচ', 'স্মার্টওয়াচ', 'স্মার্ট ওয়াচ'],
  ['headphone', 'headphones', 'earphone', 'earphones', 'earbud', 'earbuds', 'airpods', 'হেডফোন', 'ইয়ারফোন', 'ইয়ারবাড', 'ইয়ারবাডস'],
  ['speaker', 'soundbox', 'audio', 'স্পিকার', 'সাউন্ডবক্স'],
  ['charger', 'adapter', 'cable', 'চার্জার', 'অ্যাডাপ্টার', 'ক্যাবল', 'কেবল'],
  ['powerbank', 'power bank', 'পাওয়ার ব্যাংক', 'পাওয়ারব্যাংক'],
  ['battery', 'ব্যাটারি'],
  ['camera', 'dslr', 'ক্যামেরা'],
  ['keyboard', 'কীবোর্ড', 'কিবোর্ড'],
  ['mouse', 'মাউস'],
  ['monitor', 'display', 'screen', 'মনিটর', 'ডিসপ্লে', 'স্ক্রিন'],
  ['router', 'wifi', 'রাউটার', 'ওয়াইফাই'],
  ['tv', 'television', 'টিভি', 'টেলিভিশন'],
  ['fridge', 'refrigerator', 'ফ্রিজ', 'রেফ্রিজারেটর'],
  ['ac', 'air conditioner', 'এসি', 'এয়ার কন্ডিশনার'],
  ['fan', 'ফ্যান', 'পাখা'],
  ['light', 'lamp', 'bulb', 'লাইট', 'বাতি', 'ল্যাম্প'],
  ['shirt', 'tshirt', 't-shirt', 'polo', 'শার্ট', 'টিশার্ট', 'টি-শার্ট', 'টি শার্ট', 'জামা'],
  ['panjabi', 'punjabi', 'পাঞ্জাবি', 'পাঞ্জাবী'],
  ['saree', 'sari', 'শাড়ি', 'শাড়ী'],
  ['hoodie', 'jacket', 'sweater', 'হুডি', 'জ্যাকেট', 'সোয়েটার'],
  ['pant', 'pants', 'jeans', 'trouser', 'trousers', 'প্যান্ট', 'জিন্স', 'ট্রাউজার'],
  ['shoes', 'shoe', 'sneakers', 'sneaker', 'footwear', 'sandal', 'জুতা', 'জুতো', 'স্নিকার্স', 'স্যান্ডেল'],
  ['bag', 'backpack', 'ব্যাগ', 'ব্যাকপ্যাক'],
  ['wallet', 'ওয়ালেট', 'মানিব্যাগ'],
  ['glasses', 'sunglasses', 'চশমা', 'সানগ্লাস'],
  ['book', 'books', 'novel', 'বই', 'পুস্তক', 'উপন্যাস'],
  ['motivational', 'self-help', 'মোটিভেশনাল', 'অনুপ্রেরণামূলক'],
  ['skincare', 'cream', 'serum', 'cleanser', 'facewash', 'soap', 'স্কিনকেয়ার', 'ক্রিম', 'সিরাম', 'ফেসওয়াশ', 'সাবান'],
  ['perfume', 'fragrance', 'attar', 'পারফিউম', 'আতর', 'সুগন্ধি'],
  ['cotton', 'কটন', 'সুতি'],
  ['leather', 'লেদার', 'চামড়া'],
  ['water', 'পানি', 'জল'],
  ['bottle', 'বোতল'],
  ['coffee', 'কফি'],
  ['honey', 'মধু'],
  ['oil', 'তেল'],
  ['black', 'কালো', 'ব্ল্যাক'],
  ['white', 'সাদা', 'হোয়াইট'],
  ['blue', 'নীল', 'ব্লু'],
  ['red', 'লাল', 'রেড'],
  ['green', 'সবুজ', 'গ্রিন'],
  ['gold', 'golden', 'সোনালি', 'গোল্ড'],
  ['samsung', 'স্যামসাং', 'সামসাং'],
  ['galaxy', 'গ্যালাক্সি', 'গেলাক্সি'],
  ['apple', 'অ্যাপল', 'এপল'],
  ['iphone', 'আইফোন', 'আই ফোন'],
  ['xiaomi', 'redmi', 'শাওমি', 'রেডমি'],
  ['realme', 'রিয়েলমি'],
  ['oppo', 'অপ্পো', 'ওপ্পো'],
  ['vivo', 'ভিভো'],
  ['oneplus', 'ওয়ানপ্লাস'],
  ['walton', 'ওয়ালটন'],
  ['nokia', 'নোকিয়া'],
  ['wireless', 'bluetooth', 'ওয়্যারলেস', 'তারহীন', 'ব্লুটুথ'],
  ['gaming', 'গেমিং'],
  ['pro', 'প্রো'],
  ['max', 'ম্যাক্স'],
  ['ultra', 'আল্ট্রা'],
  ['mini', 'মিনি'],
  ['note', 'নোট'],
];

const REVERSE_CONCEPT_LOOKUP: Map<string, string[]> = (() => {
  const map = new Map<string, Set<string>>();
  const linkGroup = (terms: readonly string[]) => {
    const normalizedTerms = terms.map((t) => normalizeSearchText(t)).filter(Boolean);
    for (const src of normalizedTerms) {
      let bucket = map.get(src);
      if (!bucket) {
        bucket = new Set<string>();
        map.set(src, bucket);
      }
      for (const target of normalizedTerms) {
        if (target !== src) bucket.add(target);
      }
    }
  };
  for (const grp of BILINGUAL_CONCEPT_GROUPS) {
    linkGroup(grp);
  }
  for (const [bnWord, latinList] of Object.entries(BN_SPECIAL_WORD_TRANSLIT)) {
    linkGroup([bnWord, ...latinList]);
  }
  const finalized = new Map<string, string[]>();
  for (const [key, set] of map.entries()) {
    finalized.set(key, Array.from(set));
  }
  return finalized;
})();

const BN_CONSONANT_CLUSTERS: Record<string, string> = {
  'ক্ষ': 'ksh',
  'জ্ঞ': 'gg',
  'ঞ্জ': 'nj',
  'ঞ্চ': 'nch',
  'ঙ্ক': 'nk',
  'ঙ্গ': 'ng',
  'ক্স': 'ks',
  'ন্ত': 'nt',
  'ন্দ': 'nd',
  'ন্ধ': 'ndh',
  'ম্প': 'mp',
  'ম্ব': 'mb',
  'ষ্ট': 'sht',
  'স্ত': 'st',
  'স্প': 'sp',
  'স্ক': 'sk',
  'স্ম': 'sm',
  'স্ব': 'sw',
  'ন্ট': 'nt',
  'ন্ড': 'nd',
  'ল্ট': 'lt',
};

function algorithmicBnWordToLatin(word: string, options?: { yaphalaMode?: 'a' | 'ya' }): string {
  const yaphalaMode = options?.yaphalaMode ?? 'a';
  const prep = word
    .replace(/অ্যা/g, 'a')
    .replace(/ওয়া/g, 'wa')
    .replace(/ওয়ে/g, 'we')
    .replace(/ওয়/g, 'w')
    .replace(/য়/g, 'y');

  let out = '';
  const chars = Array.from(prep);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const next = chars[i + 1];
    const next2 = chars[i + 2];
    const tri = ch + (next || '') + (next2 || '');

    if (BN_CONSONANT_CLUSTERS[tri]) {
      out += BN_CONSONANT_CLUSTERS[tri];
      i += 2;
      const afterTri = chars[i + 1];
      const afterTriIsSign =
        afterTri &&
        (Boolean(BN_VOWEL_SIGNS[afterTri]) || afterTri === '্' || afterTri === 'ং');
      if (!afterTriIsSign && afterTri && BN_CONSONANTS[afterTri] && i < chars.length - 1) {
        out += 'a';
      }
      continue;
    }

    if (BN_DIGITS[ch]) {
      out += BN_DIGITS[ch];
      continue;
    }
    if (BN_INDEPENDENT_VOWELS[ch]) {
      out += BN_INDEPENDENT_VOWELS[ch];
      continue;
    }
    if (BN_VOWEL_SIGNS[ch]) {
      out += BN_VOWEL_SIGNS[ch];
      continue;
    }
    if (ch === '্') {
      // Handle য-ফলা (্ + য), র-ফলা (্ + র), ব-ফলা (্ + ব), ম-ফলা (্ + ম)
      if (next === 'য') {
        if (next2 === 'া') {
          out += yaphalaMode === 'ya' ? 'ya' : 'a';
          i += 2;
        } else {
          out += 'y';
          i += 1;
        }
        continue;
      }
      if (next === 'র') {
        out += 'r';
        i += 1;
        const afterR = chars[i + 1];
        if (!afterR || (!BN_VOWEL_SIGNS[afterR] && afterR !== '্' && BN_CONSONANTS[afterR])) {
          // Allow cluster continuation cleanly
        }
        continue;
      }
      if (next === 'ব') {
        out += 'w';
        i += 1;
        continue;
      }
      if (next === 'ম') {
        out += 'm';
        i += 1;
        continue;
      }
      // Bare halant suppresses inherent vowel
      continue;
    }
    if (ch === 'ং') {
      out += 'ng';
      continue;
    }
    if (ch === 'ঃ') {
      out += 'h';
      continue;
    }
    if (ch === 'ঁ') {
      continue;
    }

    if (BN_CONSONANTS[ch]) {
      out += BN_CONSONANTS[ch];
      const nextIsSign =
        next && (Boolean(BN_VOWEL_SIGNS[next]) || next === '্' || next === 'ং');
      if (!nextIsSign && next && BN_CONSONANTS[next] && i < chars.length - 2) {
        out += 'a';
      }
      continue;
    }

    out += ch;
  }
  return out;
}

/**
 * Rule-based Bengali -> Latin transliteration tuned for brand names and product terms.
 */
export function transliterateBnToLatin(raw: string): string {
  const normalized = normalizeSearchText(raw);
  if (!normalized) return '';
  if (!/[\u0980-\u09FF]/.test(normalized)) return normalized;

  const words = normalized.split(' ');
  const outWords = words.map((word) => {
    if (BN_SPECIAL_WORD_TRANSLIT[word]) {
      return BN_SPECIAL_WORD_TRANSLIT[word][0];
    }
    if (/^[\u09E6-\u09EF]+$/.test(word)) {
      return Array.from(word)
        .map((c) => BN_DIGITS[c] || c)
        .join('');
    }
    return algorithmicBnWordToLatin(word, { yaphalaMode: 'a' });
  });

  return outWords.join(' ').trim();
}

const LATIN_TO_BN_DIGRAPH: Array<[RegExp, string]> = [
  [/sh/g, 'শ'],
  [/chh?/g, 'চ'],
  [/th/g, 'থ'],
  [/ph|f/g, 'ফ'],
  [/bh|v/g, 'ভ'],
  [/kh/g, 'খ'],
  [/gh/g, 'ঘ'],
  [/dh/g, 'ধ'],
  [/jh/g, 'ঝ'],
  [/ng/g, 'ং'],
  [/oo|uu/g, 'ু'],
  [/ee|ea/g, 'ী'],
  [/ai/g, 'াই'],
  [/oi/g, 'ৈ'],
  [/ou|ow/g, 'াউ'],
];

const LATIN_CHAR_TO_BN_INITIAL_VOWEL: Record<string, string> = {
  a: 'অ্যা',
  e: 'এ',
  i: 'ই',
  o: 'ও',
  u: 'উ',
};

const LATIN_CHAR_TO_BN_VOWEL_SIGN: Record<string, string> = {
  a: 'া',
  e: 'ে',
  i: 'ি',
  o: 'ো',
  u: 'ু',
};

const LATIN_CHAR_TO_BN_CONSONANT: Record<string, string> = {
  b: 'ব',
  c: 'ক',
  d: 'ড',
  f: 'ফ',
  g: 'গ',
  h: 'হ',
  j: 'জ',
  k: 'ক',
  l: 'ল',
  m: 'ম',
  n: 'ন',
  p: 'প',
  q: 'ক',
  r: 'র',
  s: 'স',
  t: 'ট',
  v: 'ভ',
  w: 'ওয়',
  x: 'ক্স',
  y: 'ইয়',
  z: 'জ',
};

/**
 * Lightweight English/Latin -> Bengali transliteration for index-time & cross-script fallback
 * on unseen product/brand names.
 */
export function transliterateLatinToBn(raw: string): string {
  const normalized = normalizeSearchText(raw);
  if (!normalized) return '';
  if (/[\u0980-\u09FF]/.test(normalized) && !/[a-z]/.test(normalized)) return normalized;

  const words = normalized.split(' ').filter(Boolean);
  const out = words.map((word) => {
    const rev = REVERSE_CONCEPT_LOOKUP.get(word);
    if (rev) {
      const firstBn = rev.find((t) => /[\u0980-\u09FF]/.test(t));
      if (firstBn) return firstBn;
    }
    if (!/^[a-z0-9-]+$/.test(word)) return word;
    if (/^\d+$/.test(word)) {
      const revDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
      return Array.from(word)
        .map((d) => revDigits[Number(d)] || d)
        .join('');
    }

    let w = word.replace(/-/g, '');
    for (const [pattern, bn] of LATIN_TO_BN_DIGRAPH) {
      w = w.replace(pattern, bn);
    }

    let res = '';
    const chars = Array.from(w);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (/[\u0980-\u09FF]/.test(ch)) {
        res += ch;
        continue;
      }
      if (LATIN_CHAR_TO_BN_CONSONANT[ch]) {
        res += LATIN_CHAR_TO_BN_CONSONANT[ch];
        continue;
      }
      if (LATIN_CHAR_TO_BN_VOWEL_SIGN[ch]) {
        const prevIsConsonant = i > 0 && /[\u0995-\u09B9\u09DC-\u09DF]/.test(res.slice(-1));
        res += prevIsConsonant
          ? LATIN_CHAR_TO_BN_VOWEL_SIGN[ch]
          : LATIN_CHAR_TO_BN_INITIAL_VOWEL[ch];
        continue;
      }
      res += ch;
    }
    return res;
  });

  return out.join(' ').trim();
}

export function toPhoneticSkeleton(latin: string): string {
  const clean = latin
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
  if (!clean) return '';

  return clean
    .replace(/x/g, 'ks')
    .replace(/dg/g, 'j')
    .replace(/ph/g, 'f')
    .replace(/bh/g, 'v')
    .replace(/sh/g, 's')
    .replace(/chh?/g, 'c')
    .replace(/th/g, 't')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/dh/g, 'd')
    .replace(/[cqk]/g, 'k')
    .replace(/[wv]/g, 'v')
    .replace(/[jz]/g, 'j')
    .replace(/oo/g, 'u')
    .replace(/ee|ea|ie/g, 'i')
    .replace(/ai|ei|ay/g, 'i')
    .replace(/ou|ow/g, 'o')
    .replace(/(.)\1+/g, '$1') // collapse repeated chars
    .replace(/\b([a-z]{3,})e\b/g, '$1') // drop trailing silent e
    .replace(/\b([a-z]{4,})y\b/g, '$1i'); // normalize trailing y -> i (galaxy/galaksi)
}

/**
 * Consonant-weighted phonetic skeleton for matching transliterated English <-> Bengali loanwords
 * where medial vowels often diverge (e.g. "walton" vs "waltan", "samsung" vs "samsang").
 */
export function toConsonantSkeleton(latin: string): string {
  const skel = toPhoneticSkeleton(latin);
  if (!skel || skel.length < 4) return '';
  const noSpaces = skel.replace(/\s+/g, '');
  if (noSpaces.length < 4) return '';
  const lead = noSpaces[0];
  const rest = noSpaces
    .slice(1)
    .replace(/[aeiouy]/g, '')
    .replace(/(.)\1+/g, '$1');
  const combined = `${lead}${rest}`;
  return combined.length >= 3 ? combined : '';
}

/**
 * Generates an ASCII-safe URL slug from either an English or Bengali Product Title.
 */
export function generateProductSlug(title: string, fallbackSku?: string): string {
  const translit = transliterateBnToLatin(title || '');
  const asciiSlug = translit
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 140);
  if (asciiSlug.length >= 2) return asciiSlug;

  const skuClean = (fallbackSku || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  if (skuClean.length >= 2) return skuClean;
  if (asciiSlug.length === 1) return `${asciiSlug}-item`;
  return 'product-item';
}

function tokenizeNormalized(normalized: string): string[] {
  if (!normalized) return [];
  const rawParts = normalized.split(' ').filter(Boolean);
  const tokens: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (t: string) => {
    if (!t || seen.has(t)) return;
    seen.add(t);
    tokens.push(t);
  };

  for (const part of rawParts) {
    pushUnique(part);
    if (part.includes('-')) {
      const subParts = part.split('-').filter(Boolean);
      for (const sp of subParts) pushUnique(sp);
      const joined = subParts.join('');
      if (joined.length >= 2) pushUnique(joined);
    }
  }
  return tokens;
}

export interface ExpandedSearchQuery {
  raw: string;
  normalized: string;
  language: QueryLanguage;
  tokens: string[];
  meaningfulTokens: string[];
  phraseNoSpaces: string;
  synonymTerms: string[];
  transliteratedTerms: string[];
  phoneticSkeletons: string[];
  consonantSkeletons: string[];
  fuzzyTokens: string[];
  allCandidateTerms: string[];
}

export function damerauLevenshteinDistance(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0;
  const ca = Array.from(a);
  const cb = Array.from(b);
  const la = ca.length;
  const lb = cb.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const dp: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i += 1) dp[i][0] = i;
  for (let j = 0; j <= lb; j += 1) dp[0][j] = j;

  for (let i = 1; i <= la; i += 1) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca[i - 1] === cb[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && ca[i - 1] === cb[j - 2] && ca[i - 2] === cb[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist && i < la - 1 && Math.abs((la - i) - (lb - i)) > maxDist) {
      // Safe continue; final check handles exact cutoff
    }
  }
  return dp[la][lb];
}

export function extractDeletionSignatures(token: string, maxSignatures = 14): string[] {
  const clean = (token || '').trim();
  if (!clean) return [];
  const chars = Array.from(clean);
  if (chars.length < 4) return [];

  const sigs = new Set<string>();
  sigs.add(`~${clean}`);

  const limit = Math.min(chars.length, maxSignatures);
  for (let i = 0; i < limit; i += 1) {
    const del = `${chars.slice(0, i).join('')}${chars.slice(i + 1).join('')}`;
    if (del.length >= 3) {
      sigs.add(`~${del}`);
    }
  }
  return Array.from(sigs);
}

export function generateCrossScriptVariants(raw: string): {
  bnTerms: string[];
  latinTerms: string[];
  phoneticSkeletons: string[];
  consonantSkeletons: string[];
} {
  const normalized = normalizeSearchText(raw);
  if (!normalized) {
    return { bnTerms: [], latinTerms: [], phoneticSkeletons: [], consonantSkeletons: [] };
  }

  const bnSet = new Set<string>();
  const latinSet = new Set<string>();
  const phoneticSet = new Set<string>();
  const consonantSet = new Set<string>();

  const tokens = tokenizeNormalized(normalized);
  for (const tok of tokens) {
    const rev = REVERSE_CONCEPT_LOOKUP.get(tok);
    if (rev) {
      for (const mapped of rev) {
        if (/[\u0980-\u09FF]/.test(mapped)) bnSet.add(mapped);
        else latinSet.add(mapped);
      }
    }

    if (/[\u0980-\u09FF]/.test(tok)) {
      if (BN_SPECIAL_WORD_TRANSLIT[tok]) {
        for (const mapped of BN_SPECIAL_WORD_TRANSLIT[tok]) {
          latinSet.add(mapped);
        }
      }
      const primary = transliterateBnToLatin(tok);
      if (primary && primary.length >= 2) latinSet.add(primary);
      const yaAlt = algorithmicBnWordToLatin(tok, { yaphalaMode: 'ya' });
      if (yaAlt && yaAlt.length >= 2) latinSet.add(yaAlt);
    } else if (/^[a-z0-9-]+$/.test(tok)) {
      latinSet.add(tok);
      const bnApprox = transliterateLatinToBn(tok);
      if (bnApprox && /[\u0980-\u09FF]/.test(bnApprox)) {
        bnSet.add(bnApprox);
      }
    }
  }

  const fullBnToLatin = transliterateBnToLatin(normalized);
  if (fullBnToLatin && fullBnToLatin !== normalized) {
    latinSet.add(fullBnToLatin);
    const compact = fullBnToLatin.replace(/[\s-]+/g, '');
    if (compact.length >= 3) latinSet.add(compact);
  }

  for (const latinSrc of [normalized, ...Array.from(latinSet)]) {
    if (/^[a-z0-9\s-]+$/.test(latinSrc)) {
      const skel = toPhoneticSkeleton(latinSrc);
      if (skel.length >= 3) phoneticSet.add(skel);
      const cSkel = toConsonantSkeleton(latinSrc);
      if (cSkel.length >= 3) consonantSet.add(cSkel);
      for (const p of latinSrc.split(/[\s-]+/)) {
        const ps = toPhoneticSkeleton(p);
        if (ps.length >= 3) phoneticSet.add(ps);
        const pcs = toConsonantSkeleton(p);
        if (pcs.length >= 3) consonantSet.add(pcs);
      }
    }
  }

  return {
    bnTerms: Array.from(bnSet),
    latinTerms: Array.from(latinSet),
    phoneticSkeletons: Array.from(phoneticSet),
    consonantSkeletons: Array.from(consonantSet),
  };
}

export function buildExpandedQuery(
  rawQuery: string,
  synonymEntries: SearchSynonymEntry[] = DEFAULT_SEED_SYNONYMS,
  options?: {
    crossLanguageEnabled?: boolean;
    synonymMatchingEnabled?: boolean;
    transliterationEnabled?: boolean;
  }
): ExpandedSearchQuery {
  const crossLanguageEnabled = options?.crossLanguageEnabled !== false;
  const synonymMatchingEnabled = options?.synonymMatchingEnabled !== false;
  const transliterationEnabled = options?.transliterationEnabled !== false;

  const raw = (rawQuery || '').trim();
  const normalized = normalizeSearchText(raw);
  const language = detectQueryLanguage(raw);
  const tokens = tokenizeNormalized(normalized);
  const meaningfulTokens = tokens.filter((t) => !STOPWORDS.has(t));
  const effectiveTokens = meaningfulTokens.length > 0 ? meaningfulTokens : tokens;
  const phraseNoSpaces = normalized.replace(/[\s-]+/g, '');

  const synonymSet = new Set<string>();
  const translitSet = new Set<string>();
  const phoneticSet = new Set<string>();
  const consonantSet = new Set<string>();

  if (transliterationEnabled && normalized) {
    const cross = generateCrossScriptVariants(normalized);
    for (const lt of cross.latinTerms) {
      if (lt !== normalized && !effectiveTokens.includes(lt)) {
        translitSet.add(lt);
      }
    }
    if (crossLanguageEnabled) {
      for (const bt of cross.bnTerms) {
        if (bt !== normalized && !effectiveTokens.includes(bt)) {
          translitSet.add(bt);
        }
      }
    }
    for (const skel of cross.phoneticSkeletons) phoneticSet.add(skel);
    for (const cSkel of cross.consonantSkeletons) consonantSet.add(cSkel);
  }

  if (synonymMatchingEnabled && effectiveTokens.length > 0) {
    const tokenLookup = new Set<string>([
      normalized,
      phraseNoSpaces,
      ...effectiveTokens,
      ...Array.from(translitSet),
    ]);

    // Check both DB-configured synonyms and built-in bilingual concept groups
    const combinedEntries: SearchSynonymEntry[] = [
      ...synonymEntries,
      ...(crossLanguageEnabled
        ? BILINGUAL_CONCEPT_GROUPS.map((grp) => ({
            primaryTerm: grp[0],
            aliases: grp.slice(1),
            isActive: true,
          }))
        : []),
    ];

    for (const entry of combinedEntries) {
      if (entry.isActive === false) continue;
      const allGroupTerms = [entry.primaryTerm, ...(entry.aliases || [])]
        .map((t) => normalizeSearchText(t))
        .filter(Boolean);

      if (allGroupTerms.length === 0) continue;

      const matched = allGroupTerms.some((term) => {
        if (tokenLookup.has(term)) return true;
        const compactTerm = term.replace(/[\s-]+/g, '');
        if (compactTerm.length >= 3 && tokenLookup.has(compactTerm)) return true;
        return effectiveTokens.some(
          (tok) =>
            tok.length >= 3 &&
            (term === tok ||
              term.split(/\s+/).includes(tok) ||
              (term.length >= 4 && term.includes(tok) && tok.length >= Math.ceil(term.length * 0.6)))
        );
      });

      if (matched) {
        for (const term of allGroupTerms) {
          if (!crossLanguageEnabled) {
            const termLang = detectQueryLanguage(term);
            if (language === 'bn' && termLang === 'en') continue;
            if (language === 'en' && termLang === 'bn') continue;
          }
          if (!tokenLookup.has(term)) {
            synonymSet.add(term);
            const compact = term.replace(/[\s-]+/g, '');
            if (compact.length >= 3 && !tokenLookup.has(compact)) {
              synonymSet.add(compact);
            }
          }
        }
      }
    }
  }

  const allCandidates = new Set<string>();
  if (normalized) allCandidates.add(normalized);
  if (phraseNoSpaces.length >= 2) allCandidates.add(phraseNoSpaces);
  for (const t of effectiveTokens) {
    if (t.length >= 1) allCandidates.add(t);
  }
  for (const t of translitSet) {
    if (t.length >= 2) allCandidates.add(t);
  }
  for (const s of synonymSet) {
    if (s.length >= 2) allCandidates.add(s);
  }
  for (const ps of phoneticSet) {
    if (ps.length >= 3) allCandidates.add(ps);
  }
  for (const cs of consonantSet) {
    if (cs.length >= 3) allCandidates.add(cs);
  }

  const fuzzySet = new Set<string>();
  for (const tok of [...effectiveTokens, ...translitSet]) {
    const cleanTok = tok.trim();
    if (!cleanTok || cleanTok.includes(' ') || Array.from(cleanTok).length < 4) continue;
    for (const sig of extractDeletionSignatures(cleanTok, 12)) {
      fuzzySet.add(sig);
    }
    if (fuzzySet.size >= 48) break;
  }

  return {
    raw,
    normalized,
    language,
    tokens,
    meaningfulTokens: effectiveTokens,
    phraseNoSpaces,
    synonymTerms: Array.from(synonymSet).slice(0, 48),
    transliteratedTerms: Array.from(translitSet).slice(0, 32),
    phoneticSkeletons: Array.from(phoneticSet).slice(0, 20),
    consonantSkeletons: Array.from(consonantSet).slice(0, 20),
    fuzzyTokens: Array.from(fuzzySet).slice(0, 48),
    allCandidateTerms: Array.from(allCandidates).slice(0, 64),
  };
}

export interface SearchableProductInput {
  _id?: unknown;
  name: string;
  nameBn?: string;
  sku: string;
  barcode?: string;
  shortDescription?: string;
  description?: string;
  features?: string[];
  attributes?: Record<string, string> | Map<string, string>;
  specificationGroups?: Array<{
    groupTitle?: string;
    items?: Array<{ label?: string; value?: string }>;
  }>;
  bilingualKeywords?: string[];
  metaKeywords?: string[];
  variants?: Array<{
    sku?: string;
    title?: string;
    options?: Record<string, string> | Map<string, string>;
    stockOnHand?: number;
    reservedStock?: number;
    isActive?: boolean;
  }>;
  brandId?: { name?: string; slug?: string } | string | null;
  categoryId?: { name?: string; nameBn?: string; slug?: string } | string | null;
  subcategoryId?: { name?: string; nameBn?: string; slug?: string } | string | null;
  status?: string;
  isFeatured?: boolean;
  salesCount?: number;
  ratingAverage?: number;
  availableStock?: number;
  allowBackorders?: boolean;
}

export interface ProductMatchEvaluation {
  score: number;
  matchedField:
    | 'exact_title'
    | 'exact_sku'
    | 'title'
    | 'brand'
    | 'category'
    | 'tags'
    | 'attribute'
    | 'description'
    | 'synonym'
    | 'transliteration'
    | 'typo'
    | 'none';
  matchedText: string;
  matchedVia: 'direct' | 'synonym' | 'transliteration' | 'typo' | 'none';
  directTokenHits: number;
  conceptHits: number;
}

function readMapOrRecordValues(obj?: Record<string, string> | Map<string, string>): string[] {
  if (!obj) return [];
  if (obj instanceof Map) {
    const list: string[] = [];
    obj.forEach((val, key) => {
      if (key) list.push(String(key));
      if (val) list.push(String(val));
    });
    return list;
  }
  const list: string[] = [];
  for (const [key, val] of Object.entries(obj)) {
    if (key) list.push(key);
    if (val) list.push(String(val));
  }
  return list;
}

function containsWholeWordOrStrongPrefix(haystackNorm: string, needle: string): 'exact' | 'word' | 'prefix' | 'substring' | null {
  if (!haystackNorm || !needle) return null;
  if (haystackNorm === needle) return 'exact';

  const haystackWords = haystackNorm.split(/[\s-]+/).filter(Boolean);
  if (haystackWords.includes(needle)) return 'word';

  if (needle.length >= 2 && haystackWords.some((w) => w.startsWith(needle))) {
    return 'prefix';
  }
  if (needle.length >= 3 && haystackNorm.includes(needle)) {
    return 'substring';
  }
  return null;
}

function matchStrengthFactor(kind: 'exact' | 'word' | 'prefix' | 'substring' | null): number {
  if (kind === 'exact') return 1.0;
  if (kind === 'word') return 0.92;
  if (kind === 'prefix') return 0.72;
  if (kind === 'substring') return 0.55;
  return 0;
}

function collectCrossScriptCorpus(rawNorm: string): {
  crossCorpus: string;
  phoneticSkeletons: Set<string>;
  consonantSkeletons: Set<string>;
  compactSkeleton: string;
} {
  if (!rawNorm) {
    return {
      crossCorpus: '',
      phoneticSkeletons: new Set<string>(),
      consonantSkeletons: new Set<string>(),
      compactSkeleton: '',
    };
  }
  const cross = generateCrossScriptVariants(rawNorm);
  const crossTerms = Array.from(new Set([...cross.latinTerms, ...cross.bnTerms]));
  const crossCorpus = crossTerms.join(' ').trim();
  const phoneticSkeletons = new Set(cross.phoneticSkeletons);
  const consonantSkeletons = new Set(cross.consonantSkeletons);
  const compactLatin = `${rawNorm} ${cross.latinTerms.join(' ')}`
    .replace(/[^a-z0-9]/g, '')
    .trim();
  const compactSkeleton = compactLatin ? toPhoneticSkeleton(compactLatin) : '';
  return { crossCorpus, phoneticSkeletons, consonantSkeletons, compactSkeleton };
}

function extractCamelAndAlphaDigitSubTokens(raw: string): string[] {
  if (!raw) return [];
  const spaced = raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2');
  const norm = normalizeSearchText(spaced);
  if (!norm) return [];
  return tokenizeNormalized(norm);
}

/**
 * Generates MongoDB-indexable normalized, transliterated, phonetic, and bilingual tokens
 * from a product's single canonical title + metadata.
 */
export function buildProductSearchMetadata(
  product: SearchableProductInput,
  synonymEntries: SearchSynonymEntry[] = DEFAULT_SEED_SYNONYMS
): { searchTokens: string[]; searchNormalizedText: string } {
  const brandName =
    product.brandId && typeof product.brandId === 'object' ? product.brandId.name || '' : '';
  const brandSlug =
    product.brandId && typeof product.brandId === 'object' ? product.brandId.slug || '' : '';
  const catObj =
    product.categoryId && typeof product.categoryId === 'object' ? product.categoryId : null;
  const subCatObj =
    product.subcategoryId && typeof product.subcategoryId === 'object' ? product.subcategoryId : null;

  const specStrings: string[] = [...readMapOrRecordValues(product.attributes)];
  for (const grp of product.specificationGroups || []) {
    if (grp.groupTitle) specStrings.push(grp.groupTitle);
    for (const item of grp.items || []) {
      if (item.label) specStrings.push(item.label);
      if (item.value) specStrings.push(item.value);
    }
  }
  for (const variant of product.variants || []) {
    if (variant.isActive === false) continue;
    if (variant.sku) specStrings.push(variant.sku);
    if (variant.title) specStrings.push(variant.title);
    specStrings.push(...readMapOrRecordValues(variant.options));
  }

  const rawSourceFields = [
    product.name || '',
    // Preserve discoverability for legacy records without surfacing a second title
    product.nameBn || '',
    product.sku || '',
    product.barcode || '',
    brandName,
    brandSlug,
    catObj?.name || '',
    catObj?.nameBn || '',
    subCatObj?.name || '',
    subCatObj?.nameBn || '',
    ...(product.bilingualKeywords || []),
    ...(product.metaKeywords || []),
    ...(product.features || []),
    ...specStrings,
    product.shortDescription || '',
  ];

  const rawChunks = rawSourceFields
    .map((s) => normalizeSearchText(s))
    .filter(Boolean);

  const tokenSet = new Set<string>();
  const pushToken = (val: string) => {
    const clean = val.trim();
    if (!clean || clean.length < 2 || STOPWORDS.has(clean)) return;
    tokenSet.add(clean);
  };

  const indexTokenWithCrossVariants = (tok: string) => {
    pushToken(tok);
    if (tok.length >= 2) {
      const cross = generateCrossScriptVariants(tok);
      for (const t of cross.latinTerms) pushToken(t);
      for (const t of cross.bnTerms) pushToken(t);
      for (const ps of cross.phoneticSkeletons) pushToken(ps);
      for (const cs of cross.consonantSkeletons) pushToken(cs);
    }
  };

  for (const chunk of rawChunks) {
    for (const tok of tokenizeNormalized(chunk)) {
      indexTokenWithCrossVariants(tok);
    }
  }

  // Split camelCase and letter/digit boundaries (e.g., "AeroBook" -> "aero","book"; "iPhone16" -> "iphone","16")
  for (const rawField of rawSourceFields) {
    if (!rawField || typeof rawField !== 'string') continue;
    for (const subTok of extractCamelAndAlphaDigitSubTokens(rawField)) {
      indexTokenWithCrossVariants(subTok);
    }
  }

  // Also add full transliteration of title & category phrases
  const titleNorm = normalizeSearchText(product.name || '');
  if (titleNorm) {
    const titleTranslit = transliterateBnToLatin(titleNorm);
    if (titleTranslit) {
      for (const w of tokenizeNormalized(titleTranslit)) pushToken(w);
      const compact = titleTranslit.replace(/[\s-]+/g, '');
      if (compact.length >= 3) pushToken(compact);
    }
  }

  // Link DB/custom synonym aliases into searchTokens for matching high-signal product terms
  const snapshot = Array.from(tokenSet);
  for (const entry of synonymEntries) {
    if (entry.isActive === false) continue;
    const groupTerms = [entry.primaryTerm, ...(entry.aliases || [])]
      .map((t) => normalizeSearchText(t))
      .filter(Boolean);
    if (groupTerms.some((gt) => snapshot.includes(gt))) {
      for (const gt of groupTerms) {
        pushToken(gt);
        for (const sub of tokenizeNormalized(gt)) pushToken(sub);
      }
    }
  }

  // Index normalized description tokens after high-signal fields so description matches use IXSCAN without COLLSCAN
  const descriptionRaw = typeof product.description === 'string' ? product.description : '';
  const descriptionNorm = normalizeSearchText(descriptionRaw);
  if (descriptionNorm) {
    for (const tok of tokenizeNormalized(descriptionNorm)) {
      pushToken(tok);
      if (tok.length >= 2 && /[\u0980-\u09FF]/.test(tok)) {
        const cross = generateCrossScriptVariants(tok);
        for (const t of cross.latinTerms) pushToken(t);
      }
    }
    for (const subTok of extractCamelAndAlphaDigitSubTokens(descriptionRaw)) {
      pushToken(subTok);
    }
  }

  // Add compact 1-edit deletion fuzzy signatures for high-signal title, brand, category & keyword tokens
  // Stored AFTER primary exact/cross/synonym tokens so primary index tokens are never evicted.
  const fuzzyTokenSet = new Set<string>();
  const highSignalChunks = [
    product.name || '',
    product.nameBn || '',
    brandName,
    catObj?.name || '',
    catObj?.nameBn || '',
    subCatObj?.name || '',
    ...(product.bilingualKeywords || []),
  ]
    .map((s) => normalizeSearchText(s))
    .filter(Boolean);

  for (const chunk of highSignalChunks) {
    for (const tok of tokenizeNormalized(chunk)) {
      if (STOPWORDS.has(tok) || Array.from(tok).length < 4) continue;
      for (const sig of extractDeletionSignatures(tok, 12)) {
        fuzzyTokenSet.add(sig);
      }
      if (/[\u0980-\u09FF]/.test(tok)) {
        const lat = transliterateBnToLatin(tok);
        for (const lTok of tokenizeNormalized(lat)) {
          if (Array.from(lTok).length >= 4) {
            for (const sig of extractDeletionSignatures(lTok, 10)) {
              fuzzyTokenSet.add(sig);
            }
          }
        }
      }
      if (fuzzyTokenSet.size >= 110) break;
    }
    if (fuzzyTokenSet.size >= 110) break;
  }

  const baseTokens = Array.from(tokenSet).slice(0, 340);
  const remainingSlots = Math.max(0, 450 - baseTokens.length);
  const searchTokens = [
    ...baseTokens,
    ...Array.from(fuzzyTokenSet).slice(0, remainingSlots),
  ];

  const searchNormalizedText = Array.from(
    new Set([
      ...rawChunks,
      transliterateBnToLatin(titleNorm),
      descriptionNorm,
    ])
  )
    .filter(Boolean)
    .join(' ')
    .slice(0, 4000);

  return { searchTokens, searchNormalizedText };
}

export function scoreProductMatch(
  product: SearchableProductInput,
  expanded: ExpandedSearchQuery,
  config: SearchEngineConfig = DEFAULT_SEARCH_ENGINE_CONFIG
): ProductMatchEvaluation {
  if (product.status && product.status !== 'published') {
    return {
      score: 0,
      matchedField: 'none',
      matchedText: '',
      matchedVia: 'none',
      directTokenHits: 0,
      conceptHits: 0,
    };
  }

  if (!expanded.normalized) {
    return {
      score: 0,
      matchedField: 'none',
      matchedText: '',
      matchedVia: 'none',
      directTokenHits: 0,
      conceptHits: 0,
    };
  }

  const weights = config.relevanceWeights || DEFAULT_RELEVANCE_WEIGHTS;

  const titleNorm = normalizeSearchText(product.name || '');
  const titleCompact = titleNorm.replace(/[\s-]+/g, '');
  const legacyTitleBn = normalizeSearchText(product.nameBn || '');

  const skuNorm = normalizeSearchText(product.sku || '');
  const barcodeNorm = normalizeSearchText(product.barcode || '');
  const variantSkus = (product.variants || [])
    .filter((v) => v.isActive !== false && v.sku)
    .map((v) => normalizeSearchText(v.sku || ''));

  const brandName =
    product.brandId && typeof product.brandId === 'object'
      ? normalizeSearchText(product.brandId.name || '')
      : '';
  const brandSlug =
    product.brandId && typeof product.brandId === 'object'
      ? normalizeSearchText(product.brandId.slug || '')
      : '';
  const brandJoined = `${brandName} ${brandSlug}`.trim();

  const catObj =
    product.categoryId && typeof product.categoryId === 'object' ? product.categoryId : null;
  const subCatObj =
    product.subcategoryId && typeof product.subcategoryId === 'object' ? product.subcategoryId : null;
  const categoryJoined = normalizeSearchText(
    [catObj?.name, catObj?.nameBn, subCatObj?.name, subCatObj?.nameBn].filter(Boolean).join(' ')
  );

  const tagsJoined = normalizeSearchText(
    [
      ...(product.bilingualKeywords || []),
      ...(product.metaKeywords || []),
      ...(product.features || []),
      // Treat any unmigrated legacy nameBn safely as fallback searchable tag (never as second title)
      legacyTitleBn,
    ]
      .filter(Boolean)
      .join(' ')
  );

  const specStrings: string[] = [...readMapOrRecordValues(product.attributes)];
  for (const grp of product.specificationGroups || []) {
    if (grp.groupTitle) specStrings.push(grp.groupTitle);
    for (const item of grp.items || []) {
      if (item.label) specStrings.push(item.label);
      if (item.value) specStrings.push(item.value);
    }
  }
  for (const variant of product.variants || []) {
    if (variant.isActive === false) continue;
    if (variant.title) specStrings.push(variant.title);
    specStrings.push(...readMapOrRecordValues(variant.options));
  }
  const attributesJoined = normalizeSearchText(specStrings.join(' '));

  const shortDescJoined = normalizeSearchText(product.shortDescription || '');
  const fullDescJoined = normalizeSearchText(product.description || '');
  const descJoined = `${shortDescJoined} ${fullDescJoined}`.trim();

  let bestScore = 0;
  let matchedField: ProductMatchEvaluation['matchedField'] = 'none';
  let matchedText = '';
  let matchedVia: ProductMatchEvaluation['matchedVia'] = 'none';

  const recordTier = (
    tierScore: number,
    field: ProductMatchEvaluation['matchedField'],
    text: string,
    via: ProductMatchEvaluation['matchedVia']
  ) => {
    if (tierScore > bestScore) {
      bestScore = tierScore;
      matchedField = field;
      matchedText = text;
      matchedVia = via;
    }
  };

  let additiveScore = 0;
  const matchedConceptTokens = new Set<string>();

  // 1. Exact product title match (single canonical title)
  if (
    titleNorm === expanded.normalized ||
    (expanded.phraseNoSpaces.length >= 3 && titleCompact === expanded.phraseNoSpaces)
  ) {
    const s = weights.exactTitle + 250;
    additiveScore += s;
    recordTier(s, 'exact_title', product.name, 'direct');
  } else if (
    expanded.tokens.length >= 2 &&
    expanded.normalized.length >= 4 &&
    titleNorm.includes(expanded.normalized)
  ) {
    const s = Math.round(weights.titleKeyword * 0.45);
    additiveScore += s;
    recordTier(s, 'title', product.name, 'direct');
  }

  // 2. Exact SKU / barcode match
  if (
    skuNorm === expanded.normalized ||
    (barcodeNorm && barcodeNorm === expanded.normalized) ||
    variantSkus.some((vs) => vs === expanded.normalized)
  ) {
    const s = weights.exactSku + 200;
    additiveScore += s;
    recordTier(s, 'exact_sku', product.sku, 'direct');
  } else if (
    expanded.normalized.length >= 3 &&
    (skuNorm.includes(expanded.normalized) || variantSkus.some((vs) => vs.includes(expanded.normalized)))
  ) {
    const s = weights.exactSku * 0.85;
    additiveScore += s;
    recordTier(s, 'exact_sku', product.sku, 'direct');
  }

  // Direct query tokens across fields
  const queryTokens = expanded.meaningfulTokens;
  let directTokenHits = 0;
  let titleHits = 0;

  for (const tok of queryTokens) {
    let tokMatched = false;

    const titleHit = containsWholeWordOrStrongPrefix(titleNorm, tok);
    if (titleHit) {
      tokMatched = true;
      titleHits += 1;
      matchedConceptTokens.add(tok);
      const s = weights.titleKeyword * matchStrengthFactor(titleHit);
      additiveScore += s;
      recordTier(s, 'title', product.name, 'direct');
    }

    const brandHit = containsWholeWordOrStrongPrefix(brandJoined, tok);
    if (brandHit) {
      tokMatched = true;
      matchedConceptTokens.add(tok);
      const s = weights.brand * matchStrengthFactor(brandHit);
      additiveScore += s;
      recordTier(s, 'brand', (product.brandId as { name?: string })?.name || brandName, 'direct');
    }

    const catHit = containsWholeWordOrStrongPrefix(categoryJoined, tok);
    if (catHit) {
      tokMatched = true;
      matchedConceptTokens.add(tok);
      const s = weights.category * matchStrengthFactor(catHit);
      additiveScore += s;
      recordTier(s, 'category', catObj?.name || catObj?.nameBn || '', 'direct');
    }

    const tagHit = containsWholeWordOrStrongPrefix(tagsJoined, tok);
    if (tagHit) {
      tokMatched = true;
      matchedConceptTokens.add(tok);
      const s = weights.tags * matchStrengthFactor(tagHit);
      additiveScore += s;
      recordTier(s, 'tags', (product.bilingualKeywords || [])[0] || tok, 'direct');
    }

    const attrHit = containsWholeWordOrStrongPrefix(attributesJoined, tok);
    if (attrHit) {
      tokMatched = true;
      matchedConceptTokens.add(tok);
      const s = weights.attribute * matchStrengthFactor(attrHit);
      additiveScore += s;
      recordTier(s, 'attribute', tok, 'direct');
    }

    const descHit = containsWholeWordOrStrongPrefix(descJoined, tok);
    if (descHit) {
      tokMatched = true;
      matchedConceptTokens.add(tok);
      const s = weights.description * matchStrengthFactor(descHit);
      additiveScore += s;
      recordTier(s, 'description', product.shortDescription || product.name, 'direct');
    }

    if (tokMatched) directTokenHits += 1;
  }

  // All-token title bonus
  if (queryTokens.length > 1 && titleHits === queryTokens.length) {
    additiveScore += Math.round(weights.titleKeyword * 0.5);
  }

  // Joined no-space phrase check (e.g., "smart watch" -> "smartwatch", "t shirt" -> "tshirt")
  if (expanded.phraseNoSpaces.length >= 4 && expanded.tokens.length > 1) {
    if (titleCompact.includes(expanded.phraseNoSpaces)) {
      const s = weights.titleKeyword * 0.9;
      additiveScore += s;
      recordTier(s, 'title', product.name, 'direct');
      for (const t of queryTokens) matchedConceptTokens.add(t);
    }
  }

  // 9a. Synonym matches (cross-language & alias matching)
  const synonymCorpus: Array<{
    corpus: string;
    field: ProductMatchEvaluation['matchedField'];
    multiplier: number;
    label: string;
  }> = [
    { corpus: titleNorm, field: 'title', multiplier: 1.0, label: product.name },
    { corpus: brandJoined, field: 'brand', multiplier: 0.9, label: brandName },
    { corpus: categoryJoined, field: 'category', multiplier: 0.85, label: catObj?.name || '' },
    { corpus: tagsJoined, field: 'tags', multiplier: 0.8, label: (product.bilingualKeywords || [])[0] || '' },
    { corpus: attributesJoined, field: 'attribute', multiplier: 0.65, label: 'Specs & Variants' },
    { corpus: descJoined, field: 'description', multiplier: 0.45, label: product.shortDescription || product.name },
  ];

  let bestSynonymHitForProduct = 0;
  let synonymTitleHits = 0;
  for (const syn of expanded.synonymTerms) {
    if (syn.length < 2) continue;
    for (const target of synonymCorpus) {
      if (!target.corpus) continue;
      const hit = containsWholeWordOrStrongPrefix(target.corpus, syn);
      if (hit && hit !== 'substring') {
        // Elevate title-level cross-language synonym matches cleanly above description matches
        const baseScale = target.field === 'title' ? 1.55 : target.multiplier;
        const synScore = weights.synonymTranslit * baseScale * matchStrengthFactor(hit);
        if (synScore > bestSynonymHitForProduct) {
          bestSynonymHitForProduct = synScore;
        }
        if (target.field === 'title') synonymTitleHits += 1;
        matchedConceptTokens.add(`syn:${syn}`);
        if (bestScore < synScore) {
          recordTier(synScore, 'synonym', target.label || syn, 'synonym');
        }
      }
    }
  }
  additiveScore += bestSynonymHitForProduct;
  if (synonymTitleHits >= 2) {
    additiveScore += Math.round(weights.synonymTranslit * 0.55);
  }

  // 9b. Bidirectional transliteration & phonetic skeleton matches across Bengali <-> English
  if (config.transliterationEnabled) {
    const titleCross = collectCrossScriptCorpus(titleNorm);
    const brandCross = collectCrossScriptCorpus(brandJoined);
    const catCross = collectCrossScriptCorpus(categoryJoined);
    const tagsCross = collectCrossScriptCorpus(tagsJoined);

    const translitTargets = [
      {
        rawCorpus: titleNorm,
        crossCorpus: titleCross.crossCorpus,
        multiplier: 1.45,
        label: product.name,
      },
      {
        rawCorpus: brandJoined,
        crossCorpus: brandCross.crossCorpus,
        multiplier: 1.05,
        label: brandName || product.name,
      },
      {
        rawCorpus: categoryJoined,
        crossCorpus: catCross.crossCorpus,
        multiplier: 0.95,
        label: catObj?.name || catObj?.nameBn || product.name,
      },
      {
        rawCorpus: tagsJoined,
        crossCorpus: tagsCross.crossCorpus,
        multiplier: 0.85,
        label: product.name,
      },
    ];

    let bestTranslitScore = 0;
    const trTermsToCheck = Array.from(
      new Set([...expanded.meaningfulTokens, ...expanded.transliteratedTerms])
    );

    for (const tr of trTermsToCheck) {
      if (tr.length < 2) continue;
      for (const target of translitTargets) {
        if (!target.crossCorpus && !target.rawCorpus) continue;
        // Match direct query tokens against cross-script representation of Bengali/English title
        const crossHit = target.crossCorpus
          ? containsWholeWordOrStrongPrefix(target.crossCorpus, tr)
          : null;
        // Match transliterated query tokens against raw title/brand/category
        const rawHit =
          expanded.transliteratedTerms.includes(tr) && target.rawCorpus
            ? containsWholeWordOrStrongPrefix(target.rawCorpus, tr)
            : null;
        const hit = rawHit || crossHit;
        if (hit && hit !== 'substring') {
          const sc = weights.synonymTranslit * target.multiplier * matchStrengthFactor(hit);
          if (sc > bestTranslitScore) bestTranslitScore = sc;
          matchedConceptTokens.add(`tr:${tr}`);
          recordTier(sc, 'transliteration', target.label || product.name, 'transliteration');
        }
      }
    }

    const titleAndMetaPhonetic = new Set<string>([
      ...titleCross.phoneticSkeletons,
      ...brandCross.phoneticSkeletons,
      ...catCross.phoneticSkeletons,
      ...tagsCross.phoneticSkeletons,
    ]);
    const titleAndMetaConsonant = new Set<string>([
      ...titleCross.consonantSkeletons,
      ...brandCross.consonantSkeletons,
      ...catCross.consonantSkeletons,
    ]);

    for (const skel of expanded.phoneticSkeletons) {
      if (skel.length < 3) continue;
      const hitTitle =
        titleCross.phoneticSkeletons.has(skel) ||
        (titleCross.compactSkeleton && skel.length >= 5 && titleCross.compactSkeleton.includes(skel));
      const hitMeta = titleAndMetaPhonetic.has(skel);
      if (hitTitle || hitMeta) {
        const sc = weights.synonymTranslit * (hitTitle ? 1.15 : 0.82);
        if (sc > bestTranslitScore) bestTranslitScore = sc;
        matchedConceptTokens.add(`ph:${skel}`);
        recordTier(sc, 'transliteration', product.name, 'transliteration');
      }
    }

    for (const cSkel of expanded.consonantSkeletons) {
      if (cSkel.length < 3) continue;
      const hitTitle = titleCross.consonantSkeletons.has(cSkel);
      const hitMeta = titleAndMetaConsonant.has(cSkel);
      if (hitTitle || hitMeta) {
        const sc = weights.synonymTranslit * (hitTitle ? 0.92 : 0.72);
        if (sc > bestTranslitScore) bestTranslitScore = sc;
        matchedConceptTokens.add(`cs:${cSkel}`);
        recordTier(sc, 'transliteration', product.name, 'transliteration');
      }
    }

    additiveScore += bestTranslitScore;
  }

  // 9c. Bounded Damerau-Levenshtein typo tolerance on high-signal fields when direct/synonym hit is weak/absent
  if (bestScore < weights.synonymTranslit * 0.8) {
    const candidateWords = Array.from(
      new Set([
        ...tokenizeNormalized(titleNorm),
        ...tokenizeNormalized(brandJoined),
        ...tokenizeNormalized(categoryJoined),
        ...tokenizeNormalized(tagsJoined),
        ...(legacyTitleBn ? tokenizeNormalized(legacyTitleBn) : []),
      ])
    ).filter((w) => Array.from(w).length >= 4);

    let bestTypoScore = 0;
    for (const qTok of queryTokens) {
      const qLen = Array.from(qTok).length;
      if (qLen < 4) continue;
      const maxEditDist = qLen >= 7 ? 2 : 1;
      for (const word of candidateWords) {
        const wLen = Array.from(word).length;
        if (Math.abs(qLen - wLen) > maxEditDist) continue;
        const dist = damerauLevenshteinDistance(qTok, word, maxEditDist);
        if (dist > 0 && dist <= maxEditDist) {
          const factor = dist === 1 ? 0.68 : 0.45;
          const sc = weights.synonymTranslit * factor;
          if (sc > bestTypoScore) {
            bestTypoScore = sc;
          }
          matchedConceptTokens.add(`typo:${qTok}`);
          recordTier(sc, 'typo', product.name, 'typo');
        }
      }
    }
    additiveScore += bestTypoScore;
  }

  // Multi-concept coverage bonus (e.g., "Apple Mobile" matches both brand/title "Apple" AND category/synonym "Mobile")
  const conceptHits = matchedConceptTokens.size;
  if (queryTokens.length > 1 && conceptHits >= 2) {
    additiveScore += Math.min(340, conceptHits * 90);
  }

  // Noise gate: single weak substring match on very short query or low confidence
  const minThreshold = expanded.normalized.length === 1 ? 180 : 85;
  if (additiveScore < minThreshold) {
    return {
      score: 0,
      matchedField: 'none',
      matchedText: '',
      matchedVia: 'none',
      directTokenHits,
      conceptHits,
    };
  }

  // Minor tie-breakers for sales & featured status without overriding relevance tiers
  const tieBreaker =
    (product.isFeatured ? 6 : 0) +
    Math.min(12, Number(product.salesCount || 0) * 0.2) +
    Math.min(5, Number(product.ratingAverage || 0));

  return {
    score: Math.round(additiveScore + tieBreaker),
    matchedField,
    matchedText,
    matchedVia,
    directTokenHits,
    conceptHits,
  };
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

/**
 * Safely splits text into highlighted and non-highlighted segments for React rendering.
 * Never outputs raw HTML strings.
 */
export function buildHighlightSegments(
  text: string,
  query: string,
  extraTerms: string[] = []
): HighlightSegment[] {
  if (!text) return [];
  const queryNorm = normalizeSearchText(query);
  const cross = queryNorm ? generateCrossScriptVariants(queryNorm) : { bnTerms: [], latinTerms: [], phoneticSkeletons: [], consonantSkeletons: [] };

  const rawTerms = [
    ...queryNorm.split(/\s+/).filter(Boolean),
    ...cross.bnTerms,
    ...cross.latinTerms,
    ...extraTerms.map((t) => normalizeSearchText(t)).filter(Boolean),
  ];

  const terms = Array.from(new Set(rawTerms))
    .filter((t) => t.length >= 2 || (queryNorm.length === 1 && t.length === 1))
    .sort((a, b) => b.length - a.length)
    .slice(0, 18);

  if (terms.length === 0) {
    return [{ text, highlight: false }];
  }

  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(regex);
  if (parts.length <= 1) {
    return [{ text, highlight: false }];
  }

  const termSet = new Set(terms.map((t) => t.toLowerCase()));
  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({
      text: part,
      highlight: termSet.has(part.toLowerCase()),
    }));
}

export function resolveActivePlaceholders(
  messages: SearchPlaceholderMessageItem[],
  device: 'desktop' | 'mobile'
): SearchPlaceholderMessageItem[] {
  return (messages || [])
    .filter(
      (m) =>
        m &&
        m.isEnabled !== false &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0 &&
        (m.deviceScope === 'all' || !m.deviceScope || m.deviceScope === device)
    )
    .slice()
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function sanitizeEngineConfig(
  input?: Partial<SearchEngineConfig> | null
): SearchEngineConfig {
  const src = input || {};
  const rw = (src.relevanceWeights || {}) as Partial<SearchRelevanceWeights>;
  return {
    smartSearchEnabled: src.smartSearchEnabled ?? DEFAULT_SEARCH_ENGINE_CONFIG.smartSearchEnabled,
    crossLanguageEnabled: src.crossLanguageEnabled ?? DEFAULT_SEARCH_ENGINE_CONFIG.crossLanguageEnabled,
    synonymMatchingEnabled: src.synonymMatchingEnabled ?? DEFAULT_SEARCH_ENGINE_CONFIG.synonymMatchingEnabled,
    transliterationEnabled: src.transliterationEnabled ?? DEFAULT_SEARCH_ENGINE_CONFIG.transliterationEnabled,
    minQueryLength: clampNumber(src.minQueryLength, 1, 5, DEFAULT_SEARCH_ENGINE_CONFIG.minQueryLength),
    debounceMs: clampNumber(src.debounceMs, 80, 1000, DEFAULT_SEARCH_ENGINE_CONFIG.debounceMs),
    maxSuggestions: clampNumber(src.maxSuggestions, 1, 15, DEFAULT_SEARCH_ENGINE_CONFIG.maxSuggestions),
    dropdownMaxHeightPx: clampNumber(
      src.dropdownMaxHeightPx,
      200,
      720,
      DEFAULT_SEARCH_ENGINE_CONFIG.dropdownMaxHeightPx
    ),
    outOfStockBehavior:
      src.outOfStockBehavior === 'show' ||
      src.outOfStockBehavior === 'demote' ||
      src.outOfStockBehavior === 'hide'
        ? src.outOfStockBehavior
        : DEFAULT_SEARCH_ENGINE_CONFIG.outOfStockBehavior,
    relevanceWeights: {
      exactTitle: clampNumber(rw.exactTitle, 100, 3000, DEFAULT_RELEVANCE_WEIGHTS.exactTitle),
      exactSku: clampNumber(rw.exactSku, 100, 3000, DEFAULT_RELEVANCE_WEIGHTS.exactSku),
      titleKeyword: clampNumber(rw.titleKeyword, 50, 2000, DEFAULT_RELEVANCE_WEIGHTS.titleKeyword),
      brand: clampNumber(rw.brand, 50, 1500, DEFAULT_RELEVANCE_WEIGHTS.brand),
      category: clampNumber(rw.category, 50, 1500, DEFAULT_RELEVANCE_WEIGHTS.category),
      tags: clampNumber(rw.tags, 20, 1200, DEFAULT_RELEVANCE_WEIGHTS.tags),
      attribute: clampNumber(rw.attribute, 20, 1000, DEFAULT_RELEVANCE_WEIGHTS.attribute),
      description: clampNumber(rw.description, 10, 800, DEFAULT_RELEVANCE_WEIGHTS.description),
      synonymTranslit: clampNumber(rw.synonymTranslit, 20, 1000, DEFAULT_RELEVANCE_WEIGHTS.synonymTranslit),
    },
  };
}

export function sanitizePlaceholderAnimationConfig(
  input?: Partial<SearchPlaceholderAnimationConfig> | null
): SearchPlaceholderAnimationConfig {
  const src = input || {};
  return {
    enabled: src.enabled ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.enabled,
    typingSpeedMs: clampNumber(src.typingSpeedMs, 15, 300, DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.typingSpeedMs),
    erasingSpeedMs: clampNumber(src.erasingSpeedMs, 10, 250, DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.erasingSpeedMs),
    pauseAfterCompleteMs: clampNumber(
      src.pauseAfterCompleteMs,
      300,
      8000,
      DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.pauseAfterCompleteMs
    ),
    delayBeforeNextMs: clampNumber(
      src.delayBeforeNextMs,
      100,
      4000,
      DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.delayBeforeNextMs
    ),
    startDelayMs: clampNumber(src.startDelayMs, 0, 3000, DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.startDelayMs),
    loop: src.loop ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.loop,
    showCursor: src.showCursor ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.showCursor,
    cursorChar:
      typeof src.cursorChar === 'string' && src.cursorChar.trim().length > 0
        ? src.cursorChar.trim().slice(0, 2)
        : DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.cursorChar,
    cursorBlinkSpeedMs: clampNumber(
      src.cursorBlinkSpeedMs,
      200,
      1500,
      DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.cursorBlinkSpeedMs
    ),
    transitionBehavior:
      src.transitionBehavior === 'type_and_erase' ||
      src.transitionBehavior === 'fade_cycle' ||
      src.transitionBehavior === 'instant_cycle'
        ? src.transitionBehavior
        : DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.transitionBehavior,
    pauseOnFocus: src.pauseOnFocus ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.pauseOnFocus,
    resumeOnBlur: src.resumeOnBlur ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.resumeOnBlur,
    desktopEnabled: src.desktopEnabled ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.desktopEnabled,
    mobileEnabled: src.mobileEnabled ?? DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.mobileEnabled,
    fallbackStaticText:
      typeof src.fallbackStaticText === 'string' && src.fallbackStaticText.trim().length > 0
        ? src.fallbackStaticText.trim().slice(0, 140)
        : DEFAULT_PLACEHOLDER_ANIMATION_CONFIG.fallbackStaticText,
  };
}
