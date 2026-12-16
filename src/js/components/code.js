import { element } from './dom.js';
import { tokenize, languageOf, guessLanguage } from '../core/highlight.js';

/** A `<code>` element with `code` coloured by language (named or guessed); plain text when unknown. */
export function highlightedCode(code, language = '') {
  const node = element('code');
  const lang = languageOf(language) || guessLanguage(code);
  if (lang) node.dataset.language = lang;
  for (const token of tokenize(code, lang)) {
    node.append(token.type === 'plain' ? document.createTextNode(token.text) : element('span', `tok-${token.type}`, token.text));
  }
  return node;
}

/**
 * A tool call's input, readable: a shell command as highlighted shell, a file
 * edit's path, other JSON pretty-printed and highlighted, anything else as is.
 */
export function toolInputNode(name, input) {
  const pre = element('pre', 'job-tool-io code-io');
  const text = String(input || '').trim();
  const shell = /^(bash|shell|sh|zsh|command|command_execution|exec|run_shell_command|terminal|local_shell)$/i.test(String(name || '').trim());
  if (text.startsWith('{')) {
    try {
      const value = JSON.parse(text);
      const command = typeof value?.command === 'string' ? value.command : Array.isArray(value?.command) ? value.command.join(' ') : null;
      if (command) {
        pre.append(highlightedCode(command, 'bash'));
        const rest = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'command'));
        if (Object.keys(rest).length) pre.append(document.createTextNode('\n\n'), highlightedCode(JSON.stringify(rest, null, 2), 'json'));
        return pre;
      }
      pre.append(highlightedCode(JSON.stringify(value, null, 2), 'json'));
      return pre;
    } catch { /* not JSON after all */ }
  }
  pre.append(highlightedCode(text, shell ? 'bash' : ''));
  return pre;
}

/** One line for a collapsed tool row: its description, command, file or query rather than raw JSON. */
export function toolPreview(input) {
  const text = String(input || '').trim();
  let line = text.split('\n')[0];
  if (text.startsWith('{')) {
    try {
      const value = JSON.parse(text);
      const pick = ['command', 'description', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt'].map(key => Array.isArray(value?.[key]) ? value[key].join(' ') : value?.[key]).find(item => typeof item === 'string' && item.trim());
      if (pick) line = pick.replace(/\s+/g, ' ').trim();
    } catch { /* not JSON after all */ }
  }
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}
