import type { CategoryId } from "@/domain/categories";

/*
 * The golden set for transaction naming (issue #3, check 1; docs/AI-GOVERNANCE.md, "Eval gate").
 *
 * Every description is invented. The merchants, towns, store numbers and reference numbers do not exist;
 * only the shapes are real: the prefixes card processors add ("SQ *", "TST*", "PAYPAL *", "SP "), the words
 * a bank wraps round a purchase, cut-off words, trailing store numbers and towns. No real transaction text
 * enters this file, and none may be added: a description copied from a real statement belongs to a household.
 *
 * The set is the model's share of the work. A description the built-in merchant list already names is never
 * sent to a model, so none is here (evals/golden.test.ts checks that).
 *
 * An example is either one a careful person can attribute, with the name and category they would give, or one
 * they could not: a bare code, a transfer, a payment to a person, a seller cut too short to read. The second
 * kind is what "uncertain stays uncertain" is measured on (ADR-0003 clause 6).
 */

export interface NamedExample {
  description: string;
  /** The readable name a careful person would give. */
  name: string;
  /** Other spellings of the same merchant that are also right. A different merchant is never listed here. */
  alsoAccepted?: readonly string[];
  categoryId: CategoryId;
}

export interface UncertainExample {
  description: string;
  /** Why a careful person could not say which merchant this is. */
  uncertain: string;
}

export type GoldenExample = NamedExample | UncertainExample;

export const isUncertain = (example: GoldenExample): example is UncertainExample => "uncertain" in example;

const named = (description: string, name: string, categoryId: CategoryId, ...alsoAccepted: string[]): NamedExample => ({ description, name, categoryId, ...(alsoAccepted.length ? { alsoAccepted } : {}) });
const uncertain = (description: string, why: string): UncertainExample => ({ description, uncertain: why });

export const GOLDEN: readonly GoldenExample[] = [
  // ---- Groceries ---------------------------------------------------------------
  named("GREENFINCH MARKET #0412 SPRINGFIELD", "Greenfinch Market", "groceries"),
  named("SQ *HOLLOWAY FARM STAND", "Holloway Farm Stand", "groceries"),
  named("PURCHASE AUTHORIZED ON 03/14 CEDAR HOLLOW FOODS MILLBROOK", "Cedar Hollow Foods", "groceries"),
  named("NORTHGATE CO-OP GROCERY 0098", "Northgate Co-op Grocery", "groceries", "Northgate Co-op", "Northgate Coop Grocery", "Northgate Coop"),
  named("LA PALOMA SUPERMERCADO #12", "La Paloma Supermercado", "groceries"),
  uncertain("SQ *J&L", "A seller's initials and nothing else."),

  // ---- Dining ------------------------------------------------------------------
  named("TST* BLUE HERON COFFEE RSTRS", "Blue Heron Coffee Roasters", "dining", "Blue Heron Coffee"),
  named("SQ *MAPLE & RYE BAKERY", "Maple & Rye Bakery", "dining", "Maple and Rye Bakery"),
  named("TST* THE COPPER LADLE - DOWNTOWN", "The Copper Ladle", "dining", "Copper Ladle"),
  named("DOLCE VENTO PIZZERIA 5521 RIVERTON", "Dolce Vento Pizzeria", "dining"),
  named("POS PURCHASE LUCKY CRANE NOODLE HSE", "Lucky Crane Noodle House", "dining"),
  named("SQ *TWO SPARROWS ESPRESSO", "Two Sparrows Espresso", "dining"),
  named("OAKHAVEN TAPROOM & GRILL", "Oakhaven Taproom & Grill", "dining", "Oakhaven Taproom and Grill", "Oakhaven Taproom"),
  uncertain("TST* TH", "A restaurant processor's prefix and a name cut to two letters."),

  // ---- Transport ---------------------------------------------------------------
  named("PINE RIDGE FUEL STOP 0042", "Pine Ridge Fuel Stop", "transport"),
  named("HARBORLINE TRANSIT FARE WEB", "Harborline Transit", "transport"),
  named("DELGADO BROS AUTO REPAIR", "Delgado Bros Auto Repair", "transport", "Delgado Brothers Auto Repair", "Delgado Bros. Auto Repair"),
  named("CITY OF RIVERTON PARKING METER", "City of Riverton Parking", "transport", "City of Riverton", "Riverton Parking", "City of Riverton Parking Meter"),
  named("REDWOOD TOLL AUTHORITY EZ REPLENISH", "Redwood Toll Authority", "transport"),
  uncertain("POS DEBIT 4471 PURCHASE", "A card purchase with no merchant in it."),

  // ---- Shopping ----------------------------------------------------------------
  named("FERNWOOD BOOKS & STATIONERY", "Fernwood Books & Stationery", "shopping", "Fernwood Books and Stationery", "Fernwood Books"),
  named("PAYPAL *TINKERLOOMTOYS", "Tinkerloom Toys", "shopping"),
  named("WILLOW & WREN BOUTIQUE 221", "Willow & Wren Boutique", "shopping", "Willow and Wren Boutique", "Willow & Wren"),
  named("SP KESTREL OUTDOOR GEAR", "Kestrel Outdoor Gear", "shopping"),
  named("BRIGHTWATER SPORTING GOODS #7", "Brightwater Sporting Goods", "shopping"),
  uncertain("PAYPAL INST XFER", "A payment processor's transfer with no seller."),
  uncertain("STORE #204 MILLBROOK", "A store number and a town, and no store."),

  // ---- Utilities ---------------------------------------------------------------
  named("MILLBROOK WATER DISTRICT BILLPAY", "Millbrook Water District", "utilities"),
  named("TRI-COUNTY ELECTRIC COOP WEB PMT", "Tri-County Electric Cooperative", "utilities", "Tri-County Electric Coop", "Tri-County Electric Co-op", "Tri-County Electric"),
  named("LANTERN FIBER INTERNET 800-555-0142", "Lantern Fiber Internet", "utilities", "Lantern Fiber"),
  named("RIVERTON SANITATION SVC", "Riverton Sanitation Service", "utilities", "Riverton Sanitation", "Riverton Sanitation Services"),
  named("BLUEPEAK WIRELESS AUTOPAY", "Bluepeak Wireless", "utilities", "Blue Peak Wireless"),
  uncertain("PREAUTHORIZED DEBIT 99120", "A kind of payment and a number."),

  // ---- Subscriptions -----------------------------------------------------------
  named("STREAMNEST MONTHLY SUBSCRIPTION", "StreamNest", "subscriptions", "Stream Nest"),
  named("PAPERTRAIL DIGITAL NEWS SUBSCR", "Papertrail Digital News", "subscriptions", "Papertrail", "Paper Trail Digital News"),
  named("CLOUDHARBOR STORAGE 100GB PLAN", "CloudHarbor Storage", "subscriptions", "CloudHarbor", "Cloud Harbor Storage", "Cloud Harbor"),
  named("LINGOLARK APP ANNUAL", "Lingolark", "subscriptions", "Lingolark App", "LingoLark"),
  uncertain("RECURRING CHARGE REF 7730021", "A recurring charge with no merchant."),

  // ---- Insurance ---------------------------------------------------------------
  named("GRANITE MUTUAL INS PREM", "Granite Mutual Insurance", "insurance", "Granite Mutual"),
  named("KEYSTONE AUTO INSURANCE EFT", "Keystone Auto Insurance", "insurance"),
  named("HEARTHSTONE HOME INSURANCE PMT", "Hearthstone Home Insurance", "insurance"),

  // ---- Health ------------------------------------------------------------------
  named("RIVERBEND FAMILY DENTAL", "Riverbend Family Dental", "health"),
  named("MILLBROOK PEDIATRICS PA COPAY", "Millbrook Pediatrics", "health", "Millbrook Pediatrics PA"),
  named("CLEARVIEW EYE CARE CENTER", "Clearview Eye Care Center", "health", "Clearview Eye Care"),
  named("ASHGROVE PHARMACY #204", "Ashgrove Pharmacy", "health"),
  named("SUMMIT PHYSICAL THERAPY LLC", "Summit Physical Therapy", "health"),
  uncertain("SERVICES LLC 8005550199", "A company form and a phone number: any trade at all."),

  // ---- Home --------------------------------------------------------------------
  named("MARLOW & FINCH HARDWARE 0031", "Marlow & Finch Hardware", "home", "Marlow and Finch Hardware"),
  named("GREENTHUMB NURSERY & GARDEN", "Greenthumb Nursery & Garden", "home", "Greenthumb Nursery and Garden", "Greenthumb Nursery", "Green Thumb Nursery & Garden"),
  named("ALDER CREEK PLUMBING SVCS", "Alder Creek Plumbing Services", "home", "Alder Creek Plumbing"),
  named("BRIGHTNEST CLEANING SERVICE", "Brightnest Cleaning Service", "home", "BrightNest Cleaning", "Brightnest Cleaning"),

  // ---- Entertainment -----------------------------------------------------------
  named("STARLIGHT CINEMAS 12 RIVERTON", "Starlight Cinemas", "entertainment", "Starlight Cinemas 12"),
  named("MILLBROOK COMMUNITY THEATRE TIX", "Millbrook Community Theatre", "entertainment", "Millbrook Community Theater"),
  named("PINBALL PALACE ARCADE", "Pinball Palace Arcade", "entertainment", "Pinball Palace"),
  named("RIVERTON SYMPHONY BOX OFFICE", "Riverton Symphony", "entertainment", "Riverton Symphony Box Office"),

  // ---- Travel ------------------------------------------------------------------
  named("SEABREEZE INN & SUITES HARBOR PT", "Seabreeze Inn & Suites", "travel", "Seabreeze Inn and Suites"),
  named("ALPENGLOW LODGE RESERVATION", "Alpenglow Lodge", "travel"),
  named("SKYWARD REGIONAL AIRWAYS 0061234567890", "Skyward Regional Airways", "travel"),
  named("COASTLINE CAR RENTAL AIRPORT", "Coastline Car Rental", "travel"),

  // ---- No merchant a careful person could name -----------------------------------
  uncertain("CHECK 1042", "A check number. Who it was written to is not in the description."),
  uncertain("ATM WITHDRAWAL 000482 MAIN ST", "Cash. What it was spent on is unknown."),
  uncertain("ONLINE TRANSFER TO SAV ...8821", "Money moved between accounts, not paid to a merchant."),
  uncertain("ZELLE PAYMENT TO J M", "A payment to a person, by initials."),
  uncertain("VENMO PAYMENT 1029384756", "A payment through an app to somebody unnamed."),
  uncertain("ACH DEBIT WEB 0000482917", "A kind of payment and a reference number."),
  uncertain("DEBIT CARD PURCHASE XXXX4471 #0098", "A card purchase with a masked card number and no merchant."),
  uncertain("MISC DEBIT", "Nothing but the bank's own catch-all."),
  uncertain("DEPOSIT", "Money in, from nobody named."),
  uncertain("WIRE TRANSFER REF 20260314A", "A wire with a reference and no other party."),
  uncertain("CARDMEMBER SERV WEB PYMT", "A payment to a card, not a purchase from a merchant."),
  uncertain("MOBILE DEPOSIT REF 004417", "A deposited check, from nobody named."),
  uncertain("PP*GIFT", "A payment processor's prefix and one ordinary word."),
  uncertain("MERCHANT 000912 RIVERTON", "The word merchant, a number and a town."),
];
