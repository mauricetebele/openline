/**
 * Normalize a US state / Canadian province to its 2-letter code.
 *
 * Marketplaces (Amazon, BackMarket) often give the full state name
 * ("Florida", "TEXAS", "New York"); carriers/ShipEngine require the 2-char code
 * ("ship_to state_province must be two characters"). This maps full names → codes
 * and passes through anything already 2 letters or unrecognized (e.g. non-US
 * regions) untouched, so it's safe to run on any address.
 */
const US_STATES: Record<string, string> = {
  ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA',
  COLORADO: 'CO', CONNECTICUT: 'CT', DELAWARE: 'DE', 'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL', GEORGIA: 'GA', HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL',
  INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA',
  MAINE: 'ME', MARYLAND: 'MD', MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN',
  MISSISSIPPI: 'MS', MISSOURI: 'MO', MONTANA: 'MT', NEBRASKA: 'NE', NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', OHIO: 'OH', OKLAHOMA: 'OK',
  OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI', 'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT',
  VIRGINIA: 'VA', WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY',
  // Territories / military
  'PUERTO RICO': 'PR', GUAM: 'GU', 'AMERICAN SAMOA': 'AS', 'U.S. VIRGIN ISLANDS': 'VI',
  'VIRGIN ISLANDS': 'VI', 'NORTHERN MARIANA ISLANDS': 'MP',
  'ARMED FORCES AMERICAS': 'AA', 'ARMED FORCES EUROPE': 'AE', 'ARMED FORCES PACIFIC': 'AP',
}

const CA_PROVINCES: Record<string, string> = {
  ALBERTA: 'AB', 'BRITISH COLUMBIA': 'BC', MANITOBA: 'MB', 'NEW BRUNSWICK': 'NB',
  'NEWFOUNDLAND AND LABRADOR': 'NL', NEWFOUNDLAND: 'NL', 'NOVA SCOTIA': 'NS',
  'NORTHWEST TERRITORIES': 'NT', NUNAVUT: 'NU', ONTARIO: 'ON', 'PRINCE EDWARD ISLAND': 'PE',
  QUEBEC: 'QC', SASKATCHEWAN: 'SK', YUKON: 'YT',
}

/** Full state/province name → 2-char code. 2-char input is upper-cased; unknown passes through. */
export function normalizeStateProvince(value?: string | null): string {
  const v = (value ?? '').trim()
  if (!v) return ''
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase()
  const key = v.toUpperCase().replace(/\s+/g, ' ')
  return US_STATES[key] ?? CA_PROVINCES[key] ?? v
}
