// POSIX shells and PowerShell escape embedded apostrophes differently.
const posixQuote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
export function practiceCommand({title, prompt, project}, windows = false) {
  const quote = windows ? value => "'" + value.replaceAll("'", "''") + "'" : posixQuote;
  if (windows && [title, prompt, project].some(value => /[\u2018-\u201b]/.test(value))) {
    throw new Error('Use straight apostrophes in this PowerShell example.');
  }
  if (!title.trim() || !prompt.trim()) throw new Error('Enter a practice title and prompt.');
  if ([title, prompt, project].some(value => /[\x00-\x1f\x7f]/.test(value))) throw new Error('Use single-line text without control characters for this shell example.');
  if ([title, prompt, project].some(value => value.startsWith('--'))) throw new Error('Practice values cannot start with -- (the CLI treats that as an option).');
  return `node ./bin/noai jobs create --title ${quote(title)} --prompt ${quote(prompt)}${project.trim() ? ` --project ${quote(project)}` : ''} --permissions read-only --dry-run true --format text`;
}
