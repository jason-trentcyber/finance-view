import type { CategoryId } from "@/domain/categories";

/*
 * A built-in list of well-known US merchants (issue #59). It is naming by
 * rules in the sense of docs/AI-GOVERNANCE.md: a fixed list that gives the same
 * answer for the same description every time, with no model and no network.
 *
 * It sees the bank's description and nothing else. A description is read as a
 * row of words: upper case, apostrophes dropped, every other mark a space, and
 * letters split from digits, so "MCDONALD'S F1234", "TST*SHAKE SHACK" and
 * "TARGET T-0012" read as "MCDONALDS F 1234", "TST SHAKE SHACK" and
 * "TARGET T 0012". A pattern matches whole words only, so "SHELL" is never
 * found inside "SHELLFISH". In a pattern, "#" stands for a word of digits:
 * "SHELL #" is the fuel company's store number, which "THE SHELL SHACK" lacks.
 * A name made only of ordinary words or single letters ("AT T", "BEST BUY",
 * "STAPLES") always needs something after it, usually that number, so
 * "PURCHASE AT T-1834" and "STAPLES CENTER PARKING" are never guessed.
 *
 * A merchant whose category is a coin toss is left out: drugstores (Health or
 * Shopping), convenience stores that sell fuel (Transport or Dining), auto
 * parts, superstores that are half supermarket, intercity rail and coaches
 * (Transport or Travel), theme parks (Entertainment or Travel), and bare brand
 * names that also mean something else ("UBER" alone, "DELTA", "UNITED").
 */

/** Bumped whenever the list changes, so instances run the one-time pass over waiting transactions again. */
export const MERCHANT_LIST_VERSION = "1";

export interface Merchant {
  readonly name: string;
  readonly categoryId: CategoryId;
  readonly patterns: readonly string[];
  /**
   * A delivery service that takes the payment for a restaurant or a store, so
   * the description often names both: "DOORDASH*MCDONALDS". The service took
   * the money, so it is always the answer when it matches.
   */
  readonly delivers?: true;
}

const m = (name: string, categoryId: CategoryId, ...patterns: string[]): Merchant => ({ name, categoryId, patterns });
const delivery = (name: string, categoryId: CategoryId, ...patterns: string[]): Merchant => ({ name, categoryId, patterns, delivers: true });

export const MERCHANTS: readonly Merchant[] = [
  // ---- Groceries: supermarkets, warehouse clubs, grocery delivery --------------
  m("Costco", "groceries", "COSTCO WHSE", "COSTCO WHOLESALE", "COSTCO #"),
  m("Sam's Club", "groceries", "SAMS CLUB", "SAMSCLUB"),
  m("BJ's Wholesale Club", "groceries", "BJS WHOLESALE", "BJS CLUB"),
  m("Kroger", "groceries", "KROGER"),
  m("Safeway", "groceries", "SAFEWAY"),
  m("Albertsons", "groceries", "ALBERTSONS"),
  m("Publix", "groceries", "PUBLIX"),
  m("H-E-B", "groceries", "H E B", "HEB GROCERY", "HEB FOOD", "HEB #"),
  m("Whole Foods Market", "groceries", "WHOLE FOODS MARKET", "WHOLE FOODS MKT", "WHOLE FOODS #", "WHOLEFDS"),
  m("Trader Joe's", "groceries", "TRADER JOES", "TRADER JOE S"),
  m("Aldi", "groceries", "ALDI"),
  m("Lidl", "groceries", "LIDL"),
  m("Wegmans", "groceries", "WEGMANS"),
  m("Hy-Vee", "groceries", "HY VEE", "HYVEE"),
  m("Food Lion", "groceries", "FOOD LION #"),
  m("Giant Eagle", "groceries", "GIANT EAGLE #"),
  m("Giant Food", "groceries", "GIANT FOOD #"),
  m("Stop & Shop", "groceries", "STOP SHOP #", "STOP AND SHOP #"),
  m("ShopRite", "groceries", "SHOPRITE", "SHOP RITE #"),
  m("Harris Teeter", "groceries", "HARRIS TEETER"),
  m("Ralphs", "groceries", "RALPHS"),
  m("Sprouts Farmers Market", "groceries", "SPROUTS FARMERS", "SPROUTS FARMER"),
  m("Vons", "groceries", "VONS"),
  m("Jewel-Osco", "groceries", "JEWEL OSCO"),
  m("Winn-Dixie", "groceries", "WINN DIXIE"),
  m("Piggly Wiggly", "groceries", "PIGGLY WIGGLY"),
  m("Smart & Final", "groceries", "SMART FINAL #", "SMART AND FINAL #"),
  m("WinCo Foods", "groceries", "WINCO FOODS", "WINCO"),
  m("Food 4 Less", "groceries", "FOOD 4 LESS"),
  m("Save A Lot", "groceries", "SAVE A LOT #", "SAVEALOT"),
  m("King Soopers", "groceries", "KING SOOPERS"),
  m("Fry's Food", "groceries", "FRYS FOOD"),
  m("Market Basket", "groceries", "MARKET BASKET"),
  m("Hannaford", "groceries", "HANNAFORD"),
  m("Price Chopper", "groceries", "PRICE CHOPPER"),
  m("Weis Markets", "groceries", "WEIS MARKETS", "WEIS MKTS"),
  m("Ingles Markets", "groceries", "INGLES MARKETS", "INGLES MKT"),
  m("Grocery Outlet", "groceries", "GROCERY OUTLET"),
  m("Stater Bros.", "groceries", "STATER BROS"),
  m("The Fresh Market", "groceries", "THE FRESH MARKET"),
  m("Acme Markets", "groceries", "ACME MARKETS"),
  delivery("Instacart", "groceries", "INSTACART"),
  m("Amazon Fresh", "groceries", "AMAZON FRESH"),

  // ---- Dining: restaurants, coffee, food delivery ------------------------------
  m("McDonald's", "dining", "MCDONALDS", "MCDONALD S", "MC DONALDS"),
  m("Starbucks", "dining", "STARBUCKS", "SBUX"),
  m("Chick-fil-A", "dining", "CHICK FIL A", "CHICKFILA"),
  m("Taco Bell", "dining", "TACO BELL #"),
  m("Wendy's", "dining", "WENDYS"),
  m("Burger King", "dining", "BURGER KING"),
  m("Subway", "dining", "SUBWAY #", "SUBWAY RESTAURANT"),
  m("Dunkin'", "dining", "DUNKIN"),
  m("Chipotle", "dining", "CHIPOTLE #", "CHIPOTLE ONLINE", "CHIPOTLE MEXICAN"),
  m("Domino's", "dining", "DOMINOS #", "DOMINOS PIZZA"),
  m("Pizza Hut", "dining", "PIZZA HUT #"),
  m("Papa John's", "dining", "PAPA JOHNS"),
  m("Panera Bread", "dining", "PANERA"),
  m("Sonic Drive-In", "dining", "SONIC DRIVE IN #", "SONIC DRIVE #"),
  m("Arby's", "dining", "ARBYS"),
  m("Popeyes", "dining", "POPEYES"),
  m("KFC", "dining", "KFC"),
  m("Jack in the Box", "dining", "JACK IN THE BOX"),
  m("Five Guys", "dining", "FIVE GUYS #"),
  m("Shake Shack", "dining", "SHAKE SHACK #"),
  m("In-N-Out Burger", "dining", "IN N OUT"),
  m("Whataburger", "dining", "WHATABURGER"),
  m("Panda Express", "dining", "PANDA EXPRESS"),
  m("Dairy Queen", "dining", "DAIRY QUEEN #"),
  m("Little Caesars", "dining", "LITTLE CAESARS"),
  m("Wingstop", "dining", "WINGSTOP"),
  m("Culver's", "dining", "CULVERS"),
  m("Raising Cane's", "dining", "RAISING CANES", "RAISING CANE S"),
  m("Zaxby's", "dining", "ZAXBYS"),
  m("Jersey Mike's", "dining", "JERSEY MIKES"),
  m("Jimmy John's", "dining", "JIMMY JOHNS"),
  m("Qdoba", "dining", "QDOBA"),
  m("Olive Garden", "dining", "OLIVE GARDEN #", "OLIVE GARDEN ITALIAN"),
  m("Applebee's", "dining", "APPLEBEES"),
  m("Chili's", "dining", "CHILIS"),
  m("Texas Roadhouse", "dining", "TEXAS ROADHOUSE"),
  m("Outback Steakhouse", "dining", "OUTBACK STEAKHOUSE", "OUTBACK #"),
  m("Red Lobster", "dining", "RED LOBSTER"),
  m("IHOP", "dining", "IHOP"),
  m("Denny's", "dining", "DENNYS"),
  m("Cracker Barrel", "dining", "CRACKER BARREL"),
  m("Buffalo Wild Wings", "dining", "BUFFALO WILD WINGS"),
  m("The Cheesecake Factory", "dining", "CHEESECAKE FACTORY"),
  m("Waffle House", "dining", "WAFFLE HOUSE"),
  m("Krispy Kreme", "dining", "KRISPY KREME"),
  m("Tim Hortons", "dining", "TIM HORTONS"),
  m("Dutch Bros", "dining", "DUTCH BROS #", "DUTCH BROS COFFEE"),
  m("Peet's Coffee", "dining", "PEETS COFFEE", "PEETS"),
  m("Sweetgreen", "dining", "SWEETGREEN"),
  m("Noodles & Company", "dining", "NOODLES COMPANY", "NOODLES CO #"),
  m("Steak 'n Shake", "dining", "STEAK N SHAKE"),
  m("Bojangles", "dining", "BOJANGLES"),
  m("Del Taco", "dining", "DEL TACO"),
  m("Carl's Jr.", "dining", "CARLS JR"),
  m("Hardee's", "dining", "HARDEES"),
  m("Red Robin", "dining", "RED ROBIN #"),
  m("P.F. Chang's", "dining", "P F CHANGS", "PF CHANGS"),
  m("Firehouse Subs", "dining", "FIREHOUSE SUBS"),
  m("El Pollo Loco", "dining", "EL POLLO LOCO"),
  m("White Castle", "dining", "WHITE CASTLE"),
  m("Potbelly", "dining", "POTBELLY #", "POTBELLY SANDWICH"),
  m("Smoothie King", "dining", "SMOOTHIE KING"),
  m("Tropical Smoothie Cafe", "dining", "TROPICAL SMOOTHIE"),
  m("Jamba", "dining", "JAMBA"),
  m("Crumbl", "dining", "CRUMBL"),
  m("Auntie Anne's", "dining", "AUNTIE ANNES"),
  m("Cinnabon", "dining", "CINNABON"),
  delivery("DoorDash", "dining", "DOORDASH"),
  delivery("Uber Eats", "dining", "UBER EATS", "UBEREATS"),
  delivery("Grubhub", "dining", "GRUBHUB"),

  // ---- Transport: fuel, charging, rideshare, tolls, parking, car service -------
  m("Shell", "transport", "SHELL OIL #", "SHELL SERVICE #", "SHELL #"),
  m("ExxonMobil", "transport", "EXXON", "MOBIL #", "EXXONMOBIL", "EXXON MOBIL"),
  m("Chevron", "transport", "CHEVRON #"),
  m("BP", "transport", "BP #"),
  m("Texaco", "transport", "TEXACO"),
  m("Sunoco", "transport", "SUNOCO"),
  m("Marathon", "transport", "MARATHON PETRO", "MARATHON GAS"),
  m("Valero", "transport", "VALERO"),
  m("Citgo", "transport", "CITGO"),
  m("Phillips 66", "transport", "PHILLIPS 66"),
  m("Conoco", "transport", "CONOCO"),
  m("Speedway", "transport", "SPEEDWAY #"),
  m("ARCO", "transport", "ARCO #", "ARCO AMPM"),
  m("QuikTrip", "transport", "QUIKTRIP"),
  m("Murphy USA", "transport", "MURPHY USA", "MURPHY EXPRESS"),
  m("Love's Travel Stop", "transport", "LOVES TRAVEL", "LOVES COUNTRY"),
  m("Flying J", "transport", "FLYING J"),
  m("Costco Gas", "transport", "COSTCO GAS", "COSTCO GASOLINE"),
  m("Kroger Fuel", "transport", "KROGER FUEL"),
  m("Safeway Fuel", "transport", "SAFEWAY FUEL"),
  m("King Soopers Fuel", "transport", "KING SOOPERS FUEL"),
  m("Uber", "transport", "UBER TRIP", "UBER RIDES"),
  m("Lyft", "transport", "LYFT"),
  m("Tesla Supercharger", "transport", "TESLA SUPERCHARGER"),
  m("ChargePoint", "transport", "CHARGEPOINT"),
  m("E-ZPass", "transport", "E ZPASS", "EZPASS", "E Z PASS"),
  m("SunPass", "transport", "SUNPASS"),
  m("FasTrak", "transport", "FASTRAK"),
  m("ParkMobile", "transport", "PARKMOBILE"),
  m("SpotHero", "transport", "SPOTHERO"),
  m("Jiffy Lube", "transport", "JIFFY LUBE #"),
  m("Valvoline", "transport", "VALVOLINE"),
  m("Firestone", "transport", "FIRESTONE"),
  m("Discount Tire", "transport", "DISCOUNT TIRE"),
  m("Midas", "transport", "MIDAS #"),

  // ---- Shopping: general merchandise, online marketplaces, clothing, hobbies ---
  m("Walmart", "shopping", "WALMART", "WAL MART", "WM SUPERCENTER"),
  m("Target", "shopping", "TARGET #", "TARGET T #", "TARGET COM", "TARGET STORE"),
  m("Amazon", "shopping", "AMAZON COM", "AMZN MKTP", "AMAZON MKTPL", "AMAZON MARKETPLACE", "AMAZON MKTPLACE"),
  m("Best Buy", "shopping", "BEST BUY #", "BESTBUY"),
  m("eBay", "shopping", "EBAY"),
  m("Etsy", "shopping", "ETSY"),
  m("Apple Store", "shopping", "APPLE STORE R #"),
  m("TJ Maxx", "shopping", "TJ MAXX", "TJMAXX", "T J MAXX"),
  m("Marshalls", "shopping", "MARSHALLS #"),
  m("Ross Dress for Less", "shopping", "ROSS STORES", "ROSS DRESS"),
  m("Kohl's", "shopping", "KOHLS"),
  m("Macy's", "shopping", "MACYS"),
  m("Nordstrom", "shopping", "NORDSTROM"),
  m("JCPenney", "shopping", "JCPENNEY", "JC PENNEY"),
  m("Old Navy", "shopping", "OLD NAVY #"),
  m("Nike", "shopping", "NIKE #", "NIKE COM"),
  m("Foot Locker", "shopping", "FOOT LOCKER"),
  m("Dollar Tree", "shopping", "DOLLAR TREE"),
  m("Dollar General", "shopping", "DOLLAR GENERAL"),
  m("Five Below", "shopping", "FIVE BELOW #"),
  m("Michaels", "shopping", "MICHAELS STORES", "MICHAELS #"),
  m("Hobby Lobby", "shopping", "HOBBY LOBBY #"),
  m("Joann", "shopping", "JOANN #", "JOANN FABRIC", "JOANN FABRICS", "JOANN STORES"),
  m("Big Lots", "shopping", "BIG LOTS #"),
  m("Burlington", "shopping", "BURLINGTON STORES", "BURLINGTON COAT"),
  m("Dick's Sporting Goods", "shopping", "DICKS SPORTING", "DICK S SPORTING"),
  m("Academy Sports", "shopping", "ACADEMY SPORTS #", "ACADEMY SPORTS OUTDOORS"),
  m("REI", "shopping", "REI #", "REI COM"),
  m("Petco", "shopping", "PETCO"),
  m("PetSmart", "shopping", "PETSMART"),
  m("Chewy", "shopping", "CHEWY COM", "CHEWY INC"),
  m("Ulta Beauty", "shopping", "ULTA"),
  m("Sephora", "shopping", "SEPHORA"),
  m("Bath & Body Works", "shopping", "BATH BODY WORKS", "BATH AND BODY WORKS"),
  m("Shein", "shopping", "SHEIN"),
  m("Temu", "shopping", "TEMU"),
  m("GameStop", "shopping", "GAMESTOP"),
  m("Staples", "shopping", "STAPLES #", "STAPLES COM"),
  m("Office Depot", "shopping", "OFFICE DEPOT"),
  m("Barnes & Noble", "shopping", "BARNES NOBLE", "BARNES AND NOBLE"),

  // ---- Home: home improvement, furniture, household services -------------------
  m("The Home Depot", "home", "HOME DEPOT #", "HOMEDEPOT"),
  m("Lowe's", "home", "LOWES #", "LOWES HOME", "LOWES COM"),
  m("Menards", "home", "MENARDS"),
  m("Ace Hardware", "home", "ACE HARDWARE", "ACE HDWE"),
  m("IKEA", "home", "IKEA"),
  m("Wayfair", "home", "WAYFAIR"),
  m("HomeGoods", "home", "HOMEGOODS"),
  m("Bed Bath & Beyond", "home", "BED BATH BEYOND", "BED BATH AND BEYOND"),
  m("Pottery Barn", "home", "POTTERY BARN"),
  m("Williams Sonoma", "home", "WILLIAMS SONOMA"),
  m("Crate & Barrel", "home", "CRATE BARREL", "CRATE AND BARREL"),
  m("The Container Store", "home", "CONTAINER STORE"),
  m("Sherwin-Williams", "home", "SHERWIN WILLIAMS"),
  m("Rooms To Go", "home", "ROOMS TO GO"),
  m("Ashley Furniture", "home", "ASHLEY FURNITURE"),
  m("Mattress Firm", "home", "MATTRESS FIRM"),
  m("Terminix", "home", "TERMINIX"),
  m("Orkin", "home", "ORKIN"),

  // ---- Utilities: phone, internet, power, water, waste --------------------------
  m("Comcast Xfinity", "utilities", "COMCAST", "XFINITY"),
  m("Verizon", "utilities", "VERIZON", "VZWRLSS"),
  m("AT&T", "utilities", "ATT", "AT T BILL", "AT T WIRELESS", "AT T MOBILITY", "AT T UVERSE", "AT T INTERNET"),
  m("T-Mobile", "utilities", "T MOBILE", "TMOBILE"),
  m("Cox Communications", "utilities", "COX COMM", "COX COMMUNICATIONS"),
  m("CenturyLink", "utilities", "CENTURYLINK"),
  m("Google Fi", "utilities", "GOOGLE FI"),
  m("Mint Mobile", "utilities", "MINT MOBILE"),
  m("Cricket Wireless", "utilities", "CRICKET WIRELESS"),
  m("Starlink", "utilities", "STARLINK"),
  m("Duke Energy", "utilities", "DUKE ENERGY"),
  m("PG&E", "utilities", "PGANDE"),
  m("Con Edison", "utilities", "CONED", "CON EDISON"),
  m("Dominion Energy", "utilities", "DOMINION ENERGY"),
  m("Georgia Power", "utilities", "GEORGIA POWER"),
  m("Florida Power & Light", "utilities", "FLORIDA POWER LIGHT", "FPL"),
  m("Xcel Energy", "utilities", "XCEL ENERGY"),
  m("National Grid", "utilities", "NATIONAL GRID"),
  m("Consumers Energy", "utilities", "CONSUMERS ENERGY"),
  m("Eversource", "utilities", "EVERSOURCE"),
  m("Waste Management", "utilities", "WASTE MGMT", "WM EZPAY"),
  m("Republic Services", "utilities", "REPUBLIC SERVICES"),

  // ---- Subscriptions: streaming, software, news --------------------------------
  m("Netflix", "subscriptions", "NETFLIX"),
  m("Spotify", "subscriptions", "SPOTIFY"),
  m("Hulu", "subscriptions", "HULU"),
  m("Disney+", "subscriptions", "DISNEY PLUS", "DISNEYPLUS"),
  m("YouTube Premium", "subscriptions", "YOUTUBE PREMIUM", "YOUTUBEPREMIUM"),
  m("YouTube TV", "subscriptions", "YOUTUBE TV", "YOUTUBETV"),
  m("Max", "subscriptions", "HBO MAX", "HBOMAX"),
  m("Paramount+", "subscriptions", "PARAMOUNT PLUS", "PARAMOUNTPLUS"),
  m("Peacock", "subscriptions", "PEACOCK TV", "PEACOCKTV", "PEACOCK PREMIUM"),
  m("Apple services", "subscriptions", "APPLE COM BILL"),
  m("Amazon Prime", "subscriptions", "AMAZON PRIME", "PRIME VIDEO #", "PRIME VIDEO CHANNELS"),
  delivery("DoorDash DashPass", "subscriptions", "DOORDASH DASHPASS"),
  m("Audible", "subscriptions", "AUDIBLE #", "AUDIBLE COM", "AUDIBLE INC"),
  m("Adobe", "subscriptions", "ADOBE #", "ADOBE INC", "ADOBE SYSTEMS", "ADOBE CREATIVE"),
  m("Dropbox", "subscriptions", "DROPBOX #", "DROPBOX COM", "DROPBOX INC"),
  m("Google One", "subscriptions", "GOOGLE ONE", "GOOGLE STORAGE"),
  m("SiriusXM", "subscriptions", "SIRIUSXM", "SIRIUS XM"),
  m("The New York Times", "subscriptions", "NYTIMES"),
  m("The Wall Street Journal", "subscriptions", "WALL STREET JOURNAL"),
  m("ChatGPT", "subscriptions", "OPENAI", "CHATGPT"),
  m("Duolingo", "subscriptions", "DUOLINGO"),
  m("ESPN+", "subscriptions", "ESPN PLUS"),
  m("Sling TV", "subscriptions", "SLING TV #"),
  m("Fubo", "subscriptions", "FUBOTV", "FUBO TV"),
  m("Zoom", "subscriptions", "ZOOM US #", "ZOOM COM #"),
  m("Canva", "subscriptions", "CANVA"),
  m("Grammarly", "subscriptions", "GRAMMARLY"),

  // ---- Insurance ----------------------------------------------------------------
  m("GEICO", "insurance", "GEICO"),
  m("Progressive", "insurance", "PROGRESSIVE INS", "PROGRESSIVE INSURANCE"),
  m("State Farm", "insurance", "STATE FARM #", "STATE FARM INS", "STATE FARM INSURANCE"),
  m("Allstate", "insurance", "ALLSTATE"),
  m("Liberty Mutual", "insurance", "LIBERTY MUTUAL"),
  m("Farmers Insurance", "insurance", "FARMERS INS", "FARMERS INSURANCE"),
  m("Travelers", "insurance", "TRAVELERS INS", "TRAVELERS INSURANCE"),
  m("Lemonade", "insurance", "LEMONADE INS", "LEMONADE INSURANCE"),

  // ---- Health: gyms, labs, clinics, eye and dental care -------------------------
  m("Planet Fitness", "health", "PLANET FITNESS", "PLANET FIT"),
  m("LA Fitness", "health", "LA FITNESS"),
  m("Anytime Fitness", "health", "ANYTIME FITNESS"),
  m("Crunch Fitness", "health", "CRUNCH FITNESS"),
  m("24 Hour Fitness", "health", "24 HOUR FITNESS"),
  m("Orangetheory", "health", "ORANGETHEORY"),
  m("Quest Diagnostics", "health", "QUEST DIAGNOSTICS"),
  m("Labcorp", "health", "LABCORP"),
  m("Kaiser Permanente", "health", "KAISER PERMANENTE"),
  m("MinuteClinic", "health", "MINUTECLINIC", "MINUTE CLINIC"),
  m("One Medical", "health", "ONE MEDICAL #", "ONEMEDICAL"),
  m("LensCrafters", "health", "LENSCRAFTERS"),
  m("Warby Parker", "health", "WARBY PARKER"),
  m("Aspen Dental", "health", "ASPEN DENTAL"),

  // ---- Entertainment: cinemas, tickets, games, outings --------------------------
  m("AMC Theatres", "entertainment", "AMC THEATRES", "AMC THEATERS", "AMC #", "AMC ONLINE"),
  m("Regal", "entertainment", "REGAL CINEMAS", "REGAL THEATRES"),
  m("Cinemark", "entertainment", "CINEMARK"),
  m("Alamo Drafthouse", "entertainment", "ALAMO DRAFTHOUSE"),
  m("Fandango", "entertainment", "FANDANGO #", "FANDANGO COM"),
  m("Ticketmaster", "entertainment", "TICKETMASTER"),
  m("StubHub", "entertainment", "STUBHUB"),
  m("Live Nation", "entertainment", "LIVE NATION", "LIVENATION"),
  m("SeatGeek", "entertainment", "SEATGEEK"),
  m("Steam", "entertainment", "STEAMGAMES", "STEAM GAMES #", "STEAMPOWERED", "STEAM PURCHASE #"),
  m("Dave & Buster's", "entertainment", "DAVE BUSTERS", "DAVE AND BUSTERS"),
  m("Topgolf", "entertainment", "TOPGOLF"),
  m("Bowlero", "entertainment", "BOWLERO"),
  m("Six Flags", "entertainment", "SIX FLAGS #", "SIXFLAGS"),
  m("Chuck E. Cheese", "entertainment", "CHUCK E CHEESE"),

  // ---- Travel: airlines, lodging, booking sites, car rental, cruises ------------
  m("Delta Air Lines", "travel", "DELTA AIR #", "DELTA AIRLINES", "DELTA AIR LINES"),
  m("United Airlines", "travel", "UNITED AIRLINES", "UNITED AIR #"),
  m("American Airlines", "travel", "AMERICAN AIRLINES", "AMERICAN AIR #"),
  m("Southwest Airlines", "travel", "SOUTHWEST AIRLINES", "SOUTHWEST AIR #"),
  m("JetBlue", "travel", "JETBLUE"),
  m("Alaska Airlines", "travel", "ALASKA AIRLINES", "ALASKA AIR #"),
  m("Spirit Airlines", "travel", "SPIRIT AIRLINES", "SPIRIT AIRL"),
  m("Frontier Airlines", "travel", "FRONTIER AIRLINES", "FRONTIER AIRL"),
  m("Hawaiian Airlines", "travel", "HAWAIIAN AIRLINES", "HAWAIIAN AIR #"),
  m("Marriott", "travel", "MARRIOTT"),
  m("Hilton", "travel", "HILTON HOTEL", "HILTON HOTELS", "HILTON GARDEN", "HAMPTON INN", "DOUBLETREE", "EMBASSY SUITES"),
  m("Hyatt", "travel", "HYATT"),
  m("Holiday Inn", "travel", "HOLIDAY INN"),
  m("Best Western", "travel", "BEST WESTERN #", "BEST WESTERN PLUS", "BEST WESTERN HOTEL", "BEST WESTERN INN"),
  m("Motel 6", "travel", "MOTEL 6 #"),
  m("La Quinta", "travel", "LA QUINTA INN", "LA QUINTA INNS"),
  m("Airbnb", "travel", "AIRBNB"),
  m("Vrbo", "travel", "VRBO"),
  m("Expedia", "travel", "EXPEDIA"),
  m("Booking.com", "travel", "BOOKING COM"),
  m("Hotels.com", "travel", "HOTELS COM"),
  m("Priceline", "travel", "PRICELINE"),
  m("Hertz", "travel", "HERTZ #", "HERTZ RENT", "HERTZ CAR"),
  m("Enterprise Rent-A-Car", "travel", "ENTERPRISE RENT A CAR", "ENTERPRISE RENT #"),
  m("Avis", "travel", "AVIS RENT", "AVIS BUDGET"),
  m("Budget Rent a Car", "travel", "BUDGET RENT A CAR", "BUDGET RENT #"),
  m("National Car Rental", "travel", "NATIONAL CAR RENTAL", "NATIONAL CAR #"),
  m("Alamo Rent a Car", "travel", "ALAMO RENT A CAR", "ALAMO RENT #", "ALAMO CAR #"),
  m("Carnival Cruise Line", "travel", "CARNIVAL CRUISE"),
  m("Royal Caribbean", "travel", "ROYAL CARIBBEAN"),
];

/**
 * Words that mean money moving between accounts, a loan or card being paid,
 * pay arriving, or cash being taken out. A description with any of these stays
 * unnamed even when a merchant's name is in it: "TARGET CARD PMT" is a card
 * payment, "AMAZON CORP SYF PAYMNT" pays a store card, "TARGET CORP PAYROLL"
 * is pay, and none of them is spending at the store. Card issuers and
 * brokerages are here for the same reason.
 */
export const NOT_A_PURCHASE: readonly string[] = [
  // Paying something off, or moving money.
  "PAYMENT", "PAYMENTS", "PMT", "PMTS", "PYMT", "PAYMNT", "PAYOUT", "PAYOUTS", "AUTOPAY", "AUTO PAY", "EPAY", "EPAYMENT", "BILLPAY", "BILL PAY",
  "TRANSFER", "XFER", "TRNSFR", "TFR", "ZELLE", "VENMO", "WIRE",
  "LOAN", "MORTGAGE", "MTG", "FINANCE", "FINANCIAL", "LEASE",
  "CREDIT CARD", "CREDIT CRD", "CARDMEMBER", "CARD SVCS", "CARD SERVICES", "STORE CARD", "REDCARD",
  // Card issuers and store-card banks.
  "SYF", "SYNCB", "SYNCHRONY", "COMENITY", "CAPITAL ONE", "CITI", "CITIBANK", "CHASE", "AMEX", "AMERICAN EXPRESS",
  "BARCLAYS", "BARCLAYCARD", "DISCOVER", "GSBANK", "GS BANK", "APPLE CARD", "WELLS FARGO", "BANK OF AMERICA", "BK OF AMER",
  // Brokerages and investing.
  "BROKERAGE", "MONEYLINE", "INVESTMENT", "CONTRIB", "FIDELITY", "SCHWAB", "VANGUARD", "ROBINHOOD", "ETRADE", "E TRADE",
  "MERRILL", "BETTERMENT", "WEALTHFRONT", "COINBASE",
  // Money in that is not a refund.
  "PAYROLL", "SALARY", "DIR DEP", "DIRECT DEP", "DIRECT DEPOSIT", "DIRDEP", "DIVIDEND", "INTEREST", "REBATE",
  // Cash.
  "ATM", "CASH ADVANCE", "CASHBACK", "CASH BACK",
];

/**
 * Bank wording around a purchase that would otherwise read as one of the words
 * above. Removed before the check, and only these exact phrases.
 */
export const PURCHASE_PREFIXES: readonly string[] = ["RECURRING PAYMENT AUTHORIZED ON", "RECURRING PAYMENT"];

/** A description as the list reads it: upper-case words of letters or of digits, nothing else. */
export function merchantWords(description: string): string[] {
  const text = description
    .toUpperCase()
    .replace(/['’`]/g, "")
    .replace(/([A-Z])(?=\d)/g, "$1 ")
    .replace(/(\d)(?=[A-Z])/g, "$1 ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  return text ? text.split(" ") : [];
}

/** Where the pattern's words first occur together in `words`, or -1. "#" matches a word of digits. */
function findWords(words: readonly string[], pattern: readonly string[]): number {
  outer: for (let i = 0; i + pattern.length <= words.length; i++) {
    for (let j = 0; j < pattern.length; j++) {
      const p = pattern[j]!;
      const w = words[i + j]!;
      if (p === "#" ? !/^\d+$/.test(w) : p !== w) continue outer;
    }
    return i;
  }
  return -1;
}

/** Splits a pattern into words the same way a description is split, keeping "#". */
function patternWords(pattern: string): string[] {
  return pattern.split(" ").flatMap((w) => (w === "#" ? ["#"] : merchantWords(w)));
}

const COMPILED = MERCHANTS.flatMap((merchant) => merchant.patterns.map((p) => ({ merchant, words: patternWords(p) })));
const NOT_A_PURCHASE_WORDS = NOT_A_PURCHASE.map(patternWords);
const PREFIX_WORDS = PURCHASE_PREFIXES.map(patternWords);

/** Whether the description says it is a payment, transfer, pay or cash rather than a purchase. */
export function looksLikeNotAPurchase(description: string): boolean {
  let words = merchantWords(description);
  for (const prefix of PREFIX_WORDS) {
    const at = findWords(words, prefix);
    if (at >= 0) words = [...words.slice(0, at), ...words.slice(at + prefix.length)];
  }
  return NOT_A_PURCHASE_WORDS.some((w) => findWords(words, w) >= 0);
}

/**
 * The merchant a description plainly names, or undefined. A delivery service
 * that matches wins over any restaurant or store also named, so
 * "DOORDASH*MCDONALDS" is DoorDash. Otherwise the longest matching pattern
 * wins, so "COSTCO GAS" is fuel and "COSTCO WHSE" groceries. When two
 * different merchants match equally well, or the description reads as a
 * payment, transfer, pay or cash, nothing is guessed.
 */
export function findMerchant(description: string): Merchant | undefined {
  if (looksLikeNotAPurchase(description)) return undefined;
  const words = merchantWords(description);
  const matched = COMPILED.filter(({ words: pattern }) => findWords(words, pattern) >= 0);
  const candidates = matched.some((c) => c.merchant.delivers) ? matched.filter((c) => c.merchant.delivers) : matched;
  let best: Merchant[] = [];
  let bestLength = 0;
  for (const { merchant, words: pattern } of candidates) {
    const length = pattern.join(" ").length;
    if (length > bestLength) {
      best = [merchant];
      bestLength = length;
    } else if (length === bestLength && !best.includes(merchant)) best.push(merchant);
  }
  return best.length === 1 ? best[0] : undefined;
}
