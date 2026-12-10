// Noai's release notes, newest first. Shown from the version under the logo.
export const VERSION = await fetch('/version.json')
  .then(response => response.ok ? response.json() : {})
  .then(({ version }) => version || 'dev')
  .catch(() => 'dev');
export const CHANGELOG = [
  { version: '0.0.0', date: '2026-11-21', title: 'Initial build', notes: ['The first build of Noai.'] },
];
