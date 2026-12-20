import { escapeHtml } from './ui.js';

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

export function renderIndianStateOptions(selectedValue = '', { placeholder = 'Select State / UT' } = {}) {
  const norm = String(selectedValue || '').trim().toLowerCase();
  const opt = (name) =>
    `<option value="${escapeHtml(name)}" ${name.toLowerCase() === norm ? 'selected' : ''}>${escapeHtml(name)}</option>`;
  return `
    <option value="">${escapeHtml(placeholder)}</option>
    <optgroup label="States (28)">
      ${INDIA_STATES.map(opt).join('')}
    </optgroup>
    <optgroup label="Union Territories (8)">
      ${INDIA_UNION_TERRITORIES.map(opt).join('')}
    </optgroup>
  `;
}
