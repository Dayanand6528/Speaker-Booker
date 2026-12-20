// Official list of all 28 States and 8 Union Territories of India (36 total).
// Nothing outside India is accepted.
export const INDIA_STATES = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
];

export const INDIA_UNION_TERRITORIES = [
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
];

export const ALL_INDIA_STATES_AND_UTS = [...INDIA_STATES, ...INDIA_UNION_TERRITORIES];

const STATE_LOOKUP = new Map(ALL_INDIA_STATES_AND_UTS.map((s) => [s.toLowerCase(), s]));

export function normalizeIndianState(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  return STATE_LOOKUP.get(trimmed.toLowerCase()) || null;
}

export function isValidIndianState(raw) {
  return Boolean(normalizeIndianState(raw));
}

export const CITY_TO_STATE = {
  bengaluru: 'Karnataka',
  bangalore: 'Karnataka',
  mumbai: 'Maharashtra',
  pune: 'Maharashtra',
  hyderabad: 'Telangana',
  'new delhi': 'Delhi',
  delhi: 'Delhi',
  kolkata: 'West Bengal',
  chennai: 'Tamil Nadu',
  kochi: 'Kerala',
  jaipur: 'Rajasthan',
  gurugram: 'Haryana',
  gurgaon: 'Haryana',
  noida: 'Uttar Pradesh',
  lucknow: 'Uttar Pradesh',
  ahmedabad: 'Gujarat',
  surat: 'Gujarat',
  chandigarh: 'Chandigarh',
  bhopal: 'Madhya Pradesh',
  indore: 'Madhya Pradesh',
  patna: 'Bihar',
  bhubaneswar: 'Odisha',
  guwahati: 'Assam',
  dehradun: 'Uttarakhand',
  panaji: 'Goa',
  srinagar: 'Jammu and Kashmir',
  shimla: 'Himachal Pradesh',
  ranchi: 'Jharkhand',
  raipur: 'Chhattisgarh',
  visakhapatnam: 'Andhra Pradesh',
  puducherry: 'Puducherry',
  leh: 'Ladakh',
};
