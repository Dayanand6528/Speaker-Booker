const SHORTLIST_KEY = 'sb_shortlist_v1';
const COMPARE_KEY = 'sb_compare_v1';
const MAX_COMPARE = 3;

function readIds(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIds(key, ids) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

const listeners = new Set();
let cachedSpeakers = [];

export const store = {
  getShortlist: () => readIds(SHORTLIST_KEY),
  getCompare: () => readIds(COMPARE_KEY),
  getCachedSpeakers: () => cachedSpeakers,
  setCachedSpeakers(speakers) {
    if (Array.isArray(speakers)) cachedSpeakers = speakers;
  },
  isSaved(id) {
    return readIds(SHORTLIST_KEY).includes(id);
  },
  isCompared(id) {
    return readIds(COMPARE_KEY).includes(id);
  },
  toggleShortlist(id) {
    const list = readIds(SHORTLIST_KEY);
    const exists = list.includes(id);
    const next = exists ? list.filter((x) => x !== id) : [...list, id];
    writeIds(SHORTLIST_KEY, next);
    this.emit('shortlist', next);
    return !exists;
  },
  toggleCompare(id) {
    const list = readIds(COMPARE_KEY);
    if (list.includes(id)) {
      const next = list.filter((x) => x !== id);
      writeIds(COMPARE_KEY, next);
      this.emit('compare', next);
      return { added: false, list: next };
    }
    if (list.length >= MAX_COMPARE) {
      return { added: false, limitReached: true, list };
    }
    const next = [...list, id];
    writeIds(COMPARE_KEY, next);
    this.emit('compare', next);
    return { added: true, list: next };
  },
  clearCompare() {
    writeIds(COMPARE_KEY, []);
    this.emit('compare', []);
  },
  clearShortlist() {
    writeIds(SHORTLIST_KEY, []);
    this.emit('shortlist', []);
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  emit(event, payload) {
    listeners.forEach((fn) => fn(event, payload));
  },
};
