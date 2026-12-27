// What the Run button on a chat's code block may run, and when to ask first.

const SHELLS = { sh: 'sh', bash: 'bash', shell: 'bash', shellscript: 'bash', console: 'bash', terminal: 'bash', ksh: 'bash', 'shell-session': 'bash', zsh: 'zsh', fish: 'fish' };
const PROMPT = /^\s*[$❯]\s+/;

/**
 * The script in a code block and the shell for it, or null when it isn't shell.
 * `language` is the block's own label, `guessed` what the highlighter took an
 * unlabelled block for. In a pasted session ("$ npm test" and what it printed)
 * only the lines typed at the prompt are commands.
 */
export function shellCommand(language, code, guessed = '') {
  const label = String(language || '').toLowerCase();
  const shell = SHELLS[label] || (!label && guessed === 'bash' ? 'bash' : '');
  const lines = String(code || '').split('\n');
  const first = lines.find(line => line.trim() && !line.trim().startsWith('#'));
  if (!shell || !first) return null;
  if (!PROMPT.test(first)) return { shell, script: lines.join('\n').trim() };
  const typed = [];
  let more = false;
  for (const line of lines) {
    if (more) typed.push(line.replace(/^\s*>\s/, ''));
    else if (PROMPT.test(line)) typed.push(line.replace(PROMPT, ''));
    else continue;
    more = /\\\s*$/.test(line);
  }
  return { shell, script: typed.join('\n').trim() };
}

// Characters that don't show, or reorder what does: the command you read might not be the one that runs.
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/u;
/** Why a command can't be run at all, or ''. */
export function commandProblem(script) {
  if (INVISIBLE.test(script)) return 'This command contains invisible characters, so it may not do what it seems to. Copy it and check it first.';
  if (/<(?!<)[a-z][\w-]*(?:[ _-][\w-]+)*>/i.test(script.replace(/(['"]).*?\1/g, match => /^.<[^>]*>.$/.test(match) ? match : ''))) return 'This command has a blank to fill in, like <name>. Copy it and complete it first.';
  return '';
}

const RISKS = [
  [/(^|[\s;&|(])(sudo|doas|su|pkexec)\s/m, 'runs as administrator'],
  [/(^|[\s;&|(/])(rm|rmdir|shred|unlink|truncate)\s|\s-delete\b|\bgit\s+clean\b/m, 'deletes files'],
  [/(^|[\s;&|(/])(dd|mkfs[\w.]*|fdisk|parted|wipefs|diskutil)\s|>\s*\/dev\/(sd|nvme|disk|mmc)/m, 'writes to a disk directly'],
  [/\b(curl|wget)\b[\s\S]*?(\|\s*(sudo\s+)?(ba|z|da|fi)?sh\b|<\()|\b(ba|z)?sh\s+(-c\s+)?["']?(<|\$)\((curl|wget)/, 'downloads a script and runs it'],
  [/\bgit\s+(push\b.*(--force|-f\b|--delete)|reset\s+--hard|checkout\s+(--\s|\.)|restore\s|branch\s+-D)/, 'discards or overwrites work in Git'],
  [/(^|[\s;&|(])(chmod|chown)\s+(-\w*R|--recursive)/m, 'changes who can open many files'],
  [/(^|[\s;&|(])(shutdown|reboot|poweroff|halt|killall|pkill)\b/m, 'stops programs or this computer'],
  [/\bbase64\s+(-d|-D|--decode)\b|(^|[\s;&|(])eval\s/m, 'runs text that isn’t shown as a command'],
];
/** What to point out before running, e.g. ['runs as administrator']. A guide, not a guarantee. */
export function commandRisks(script) { return RISKS.filter(([pattern]) => pattern.test(script)).map(([, text]) => text); }

const MAX_SHARED = 12000;
const fenced = (text, label) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${label}\n${text}\n${fence}`;
};
/**
 * A command, how it ended and its output, written for the agent and added after
 * `draft`. Long output keeps its end, where errors usually are, and says so.
 */
export function shareOutput({ script, shell, state, code = null, output }, draft = '') {
  const ended = { running: 'It’s still running.', done: 'It succeeded.', stopped: 'I stopped it.' }[state] || (code == null ? 'It ended unexpectedly.' : `It failed with exit code ${code}.`);
  let text = String(output || '').trim(), label = state === 'running' ? 'Output so far' : 'Output';
  if (text.length > MAX_SHARED) { text = text.slice(-MAX_SHARED).replace(/^[^\n]*\n/, ''); label += ' (only the end, it was long)'; }
  const report = `I ran this command:\n${fenced(script, shell)}\n${ended} ${text ? `${label}:\n${fenced(text, 'text')}` : 'It printed nothing.'}`;
  return `${draft.trim() ? `${draft.trimEnd()}\n\n` : ''}${report}\n\n`;
}
