import type { CategoryId } from "@/domain/categories";

/**
 * Invented bank descriptions in the formats banks use, with what the built-in
 * merchant list must answer for each (issue #59, check 8). None is a real
 * transaction. `name: null` means the description must stay unnamed.
 */
export interface FixtureRow {
  description: string;
  name: string | null;
  categoryId: CategoryId | null;
}

const named = (description: string, name: string, categoryId: CategoryId): FixtureRow => ({ description, name, categoryId });
const unnamed = (description: string): FixtureRow => ({ description, name: null, categoryId: null });

export const MERCHANT_FIXTURE: readonly FixtureRow[] = [
  // ---- Prefixes banks put in front ----------------------------------------------
  named("Withdrawal Debit Card MCDONALD'S F12345 SPRINGFIELD IL", "McDonald's", "dining"),
  named("POS #000000000001 STARBUCKS STORE 08812 SEATTLE WA", "Starbucks", "dining"),
  named("PURCHASE AUTHORIZED ON 11/02 KROGER #0412 COLUMBUS OH S386306512345678 CARD 1234", "Kroger", "groceries"),
  named("RECURRING PAYMENT AUTHORIZED ON 11/14 NETFLIX.COM LOS GATOS CA S466318001234567 CARD 1234", "Netflix", "subscriptions"),
  named("DEBIT CARD PURCHASE XXXXX1234 WHOLEFDS MKT 10234 AUSTIN TX", "Whole Foods Market", "groceries"),
  named("CHECKCARD 1104 CHEVRON 0091234 PORTLAND OR 24431064308", "Chevron", "transport"),
  named("POS PURCHASE TRADER JOE S #552 QPS BOSTON MA", "Trader Joe's", "groceries"),
  named("DBT CRD 0412 COSTCO WHSE #0113 RENTON WA", "Costco", "groceries"),
  // ---- Processor tags --------------------------------------------------------------
  named("TST* SHAKE SHACK 1123 BROOKLYN NY", "Shake Shack", "dining"),
  named("UBER *TRIP HELP.UBER.COM CA", "Uber", "transport"),
  named("UBER *EATS PENDING SAN FRANCISCO CA", "Uber Eats", "dining"),
  named("LYFT *RIDE SUN 4PM 855-280-0278 CA", "Lyft", "transport"),
  named("PAYPAL *EBAY INC 402-935-7733 CA", "eBay", "shopping"),
  named("SP * ETSY.COM BROOKLYN NY", "Etsy", "shopping"),
  named("AMZN Mktp US*2K3L45M12 Amzn.com/bill WA", "Amazon", "shopping"),
  named("Amazon.com*RT4Y67UI0 Amzn.com/bill WA", "Amazon", "shopping"),
  named("Amazon Prime*1A2B3C4D5 Amzn.com/bill WA", "Amazon Prime", "subscriptions"),
  named("APPLE.COM/BILL 866-712-7753 CA", "Apple services", "subscriptions"),
  named("GOOGLE *YouTubePremium g.co/helppay# CA", "YouTube Premium", "subscriptions"),
  // ---- Store numbers, cities and states ---------------------------------------------
  named("TARGET 00012345 MINNEAPOLIS MN", "Target", "shopping"),
  named("TARGET T-1834 AUSTIN TX", "Target", "shopping"),
  named("WAL-MART #1234 BENTONVILLE AR", "Walmart", "shopping"),
  named("WM SUPERCENTER #5260 DALLAS TX", "Walmart", "shopping"),
  named("SHELL OIL 57444812210 SPRINGFIELD IL", "Shell", "transport"),
  named("SHELL 57444212 HOUSTON TX", "Shell", "transport"),
  named("EXXONMOBIL 47361234 TULSA OK", "ExxonMobil", "transport"),
  named("BP#9534781CIRCLE K DENVER CO", "BP", "transport"),
  named("COSTCO GAS #0113 RENTON WA", "Costco Gas", "transport"),
  named("KROGER FUEL CTR 0412 COLUMBUS OH", "Kroger Fuel", "transport"),
  named("THE HOME DEPOT #6512 ATLANTA GA", "The Home Depot", "home"),
  named("LOWES #01234* RALEIGH NC", "Lowe's", "home"),
  named("CHICK-FIL-A #01234 ATLANTA GA", "Chick-fil-A", "dining"),
  named("DUNKIN #345612 Q35 BOSTON MA", "Dunkin'", "dining"),
  named("SUBWAY 00123456 FARGO ND", "Subway", "dining"),
  named("H-E-B #592 SAN ANTONIO TX", "H-E-B", "groceries"),
  named("PUBLIX #1432 TAMPA FL", "Publix", "groceries"),
  named("AMC 4120 ONLINE KANSAS CITY MO", "AMC Theatres", "entertainment"),
  named("DELTA AIR 0062312345678 ATLANTA GA", "Delta Air Lines", "travel"),
  named("MARRIOTT DOWNTOWN CHICAGO IL", "Marriott", "travel"),
  named("AIRBNB * HMQ2X4Y5Z SAN FRANCISCO CA", "Airbnb", "travel"),
  named("PLANET FITNESS #1234 HAMPTON NH", "Planet Fitness", "health"),
  named("GEICO *AUTO 800-841-3000 DC", "GEICO", "insurance"),
  named("COMCAST CABLE COMM 800-COMCAST PA", "Comcast Xfinity", "utilities"),
  named("VZWRLSS*APOCC VISB 800-922-0204 FL", "Verizon", "utilities"),
  named("SPOTIFY USA 877-778-1161 NY", "Spotify", "subscriptions"),
  // ---- Apostrophes present or missing ------------------------------------------------
  named("MCDONALDS F1234 PHOENIX AZ", "McDonald's", "dining"),
  named("WENDY'S #4421 DUBLIN OH", "Wendy's", "dining"),
  named("WENDYS 4421 DUBLIN OH", "Wendy's", "dining"),
  named("TRADER JOE'S #552 BOSTON MA", "Trader Joe's", "groceries"),
  named("KOHL'S #0123 MILWAUKEE WI", "Kohl's", "shopping"),
  named("MACYS .COM 800-289-6229 OH", "Macy's", "shopping"),
  named("DICK'S SPORTING GOODS 0456 PITTSBURGH PA", "Dick's Sporting Goods", "shopping"),
  named("RAISING CANE'S 0123 BATON ROUGE LA", "Raising Cane's", "dining"),

  // ---- Must stay unnamed: a merchant's name inside another word ----------------------
  unnamed("SHELLFISH MARKET PORTLAND ME"),
  unnamed("TARGETED MEDIA LLC NEW YORK NY"),
  unnamed("THE SHELL SHACK RESTAURANT"),
  unnamed("SUBWAYSIDE DELI QUEENS NY"),
  unnamed("ALDINGER BAKERY HOUSTON TX"),
  // ---- Must stay unnamed: card payments, loans, transfers, pay ------------------------
  unnamed("TARGET CARD SRVC PAYMENT 1234"),
  unnamed("AMAZON CORP SYF PAYMNT 4567"),
  unnamed("APPLECARD GSBANK PAYMENT 1234567"),
  unnamed("COSTCO CITI CARD AUTOPAY 260101"),
  unnamed("WALMART CAPITAL ONE ONLINE PMT"),
  unnamed("MACYS CREDIT CARD EPAY 99012"),
  unnamed("FIDELITY BROKERAGE TRANSFER TO STARBUCKS STOCK"),
  unnamed("SCHWAB MONEYLINK XFER HOME DEPOT"),
  unnamed("TOYOTA FINANCIAL SVCS LOAN PMT"),
  unnamed("TARGET CORP PAYROLL DIR DEP 0091"),
  unnamed("ZELLE TO CHIPOTLE CATERING JANE"),
  unnamed("ATM WITHDRAWAL 7-ELEVEN SHELL STATION 0412"),
  // ---- Must stay unnamed: a coin toss, a brand that means two things, or nobody known --
  unnamed("CVS/PHARMACY #01234 BOSTON MA"),
  unnamed("WALGREENS #4521 PORTLAND OR"),
  unnamed("7-ELEVEN 34211 DALLAS TX"),
  unnamed("UBER *ONE MEMBERSHIP"),
  unnamed("AMAZON WEB SERVICES AWS.AMAZON.CO WA"),
  unnamed("UNITED WAY DONATION"),
  unnamed("CHECKCARD 0917 KLMNO LLC 4471"),
  unnamed("SQ *MRKT STALL 7"),
  unnamed("SQ *BLUE BOTTLE COFFEE OAKLAND CA"),

  // ---- Review of #75: a pattern of ordinary words or single letters needs something after it ----
  // AT&T: "AT T" is also the word "at" before a single letter.
  unnamed("PURCHASE AT T-1834 TARGET"),
  unnamed("CHECK AT T ROWE PRICE"),
  // Each of these was a pattern made only of ordinary words, or one common word, and now needs more.
  unnamed("WHOLE FOODS CO-OP DULUTH MN"),
  unnamed("ONE STOP SHOP LLC TOLEDO OH"),
  unnamed("GIANT FOOD TRUCK FESTIVAL"),
  unnamed("SMART FINAL ROUND TUTORING"),
  unnamed("FIVE GUYS MOVING CO"),
  unnamed("DUTCH BROS MOVING AND STORAGE"),
  unnamed("SONIC DRIVE SYSTEMS INC"),
  unnamed("BEST BUY AUTO SALES"),
  unnamed("BIG APPLE STORE NEW YORK NY"),
  unnamed("OLD NAVY YARD BREWING"),
  unnamed("BIG LOTS REALTY GROUP"),
  unnamed("STATE FARM ARENA PARKING ATLANTA GA"),
  unnamed("DELTA AIR CONDITIONING SVC"),
  unnamed("50 HERTZ ELECTRIC SUPPLY"),
  unnamed("STAPLES CENTER PARKING LOS ANGELES CA"),
  unnamed("MIDAS TOUCH NAILS"),
  unnamed("CHEVRON PATTERN RUGS"),
  unnamed("ADOBE GRILL SANTA FE NM"),
  unnamed("CHEWY TREATS BAKERY"),
  unnamed("AUDIBLE SOUND STUDIO"),
  unnamed("NY TIMES SQ PARKING"),
  unnamed("PRIME VIDEO PRODUCTIONS LLC"),
  unnamed("FANDANGO DANCE STUDIO"),
  unnamed("CHIPOTLE PEPPER CO"),
  unnamed("DOMINOS CLUB HALL RENTAL"),
  unnamed("POTBELLY STOVE SUPPLY"),
  unnamed("CITY MARSHALLS OFFICE"),
  unnamed("SHELL OIL PAINTING CLASS"),
  // Review agent on #75: money paid out to a seller, and a person's name that is also a store's.
  unnamed("AMAZON MKTPLACE PMTS 8YT2K AMZN.COM"),
  unnamed("AMAZON MARKETPLACE PAYOUT 4471"),
  unnamed("JOANN SMITH CHECK 1042"),
  // Review agent on #75, second round: longer names of ordinary words, followed by a word that starts something else.
  unnamed("AMERICAN AIR CONDITIONING SVC"),
  unnamed("UNITED AIR CONDITIONING"),
  unnamed("SOUTHWEST AIR CONDITIONING HEATING"),
  unnamed("ALASKA AIR FILTERS SUPPLY"),
  unnamed("HAWAIIAN AIR PLANTS NURSERY"),
  unnamed("NATIONAL CAR WASH"),
  unnamed("ALAMO CAR WASH SAN ANTONIO TX"),
  unnamed("ENTERPRISE RENT ROLL SOFTWARE"),
  unnamed("BUDGET RENT ASSISTANCE FUND"),
  unnamed("ASIAN NOODLES CO"),
  unnamed("ONE MEDICAL SUPPLY CO"),
  unnamed("BEST WESTERN WEAR"),
  unnamed("SAVE A LOT FURNITURE"),
  unnamed("OLIVE GARDEN CENTER"),
  unnamed("ACADEMY SPORTS CAMP"),
  // ...and the same merchants with the store number, phone number or word banks put after them.
  named("TACO BELL #031234 MESA AZ", "Taco Bell", "dining"),
  named("BEST BUY 00012345 RICHFIELD MN", "Best Buy", "shopping"),
  named("STAPLES 00123 BOSTON MA", "Staples", "shopping"),
  named("NIKE.COM 800-806-6453 OR", "Nike", "shopping"),
  named("HERTZ RENT-A-CAR 0412 DENVER CO", "Hertz", "travel"),
  named("WHOLE FOODS MARKET 10234 AUSTIN TX", "Whole Foods Market", "groceries"),
  named("AT&T WIRELESS STORE 4471 DALLAS TX", "AT&T", "utilities"),
  named("CHIPOTLE 1234 DENVER CO", "Chipotle", "dining"),
  named("JOANN STORES #2134 HUDSON OH", "Joann", "shopping"),
  named("AMERICAN AIR0012345678901 FORT WORTH TX", "American Airlines", "travel"),
  named("NATIONAL CAR RENTAL 0412 DENVER CO", "National Car Rental", "travel"),
  named("ENTERPRISE RENT-A-CAR 0412 ST LOUIS MO", "Enterprise Rent-A-Car", "travel"),
  named("OLIVE GARDEN 1234 ORLANDO FL", "Olive Garden", "dining"),

  // ---- A delivery service and a restaurant or store in one description: always the service ----
  named("DD *DOORDASH CHIPOTLE 855-973-1040 CA", "DoorDash", "dining"),
  named("DOORDASH*MCDONALDS SAN FRANCISCO CA", "DoorDash", "dining"),
  named("UBER *EATS MCDONALDS SAN FRANCISCO CA", "Uber Eats", "dining"),
  named("INSTACART*COSTCO SAN FRANCISCO CA", "Instacart", "groceries"),
];
