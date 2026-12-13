const KEY = 'noai.seenCliReleases';
const releaseKey = ({ id, version }) => `${id}@${version}`;

export function createCliUpdateAlerts(storage = globalThis.localStorage) {
  let seen = new Set();
  try {
    const saved = JSON.parse(storage.getItem(KEY));
    if (Array.isArray(saved)) seen = new Set(saved.filter(item => typeof item === 'string'));
  } catch { /* keep acknowledgements for this window */ }
  return {
    count(releases) {
      return [...releases.values()].filter(release => !seen.has(releaseKey(release))).length;
    },
    acknowledge(releases) {
      for (const release of releases.values()) seen.add(releaseKey(release));
      try { storage.setItem(KEY, JSON.stringify([...seen])); } catch { /* keep in memory */ }
    },
  };
}
