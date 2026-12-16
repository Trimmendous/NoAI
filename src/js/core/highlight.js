// Syntax highlighting without a library: a small scanner per language that
// splits code into typed tokens (keyword, string, comment…). Colours come from
// the --syntax-* tokens, so every theme, light or dark, gets readable code.
// It only colours text; it never changes or executes it.

const ALIASES = {
  sh: 'bash', bash: 'bash', zsh: 'bash', shell: 'bash', shellscript: 'bash', console: 'bash', terminal: 'bash', fish: 'bash', ksh: 'bash', powershell: 'bash', ps1: 'bash',
  js: 'js', javascript: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', node: 'js',
  py: 'python', python: 'python', python3: 'python',
  rs: 'rust', rust: 'rust', go: 'go', golang: 'go',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  diff: 'diff', patch: 'diff',
  yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml', dotenv: 'yaml',
  css: 'css', scss: 'css', less: 'css',
  html: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', plist: 'html',
  sql: 'sql', sqlite: 'sql', postgres: 'sql', mysql: 'sql',
  c: 'clike', h: 'clike', cpp: 'clike', 'c++': 'clike', cc: 'clike', java: 'clike', kotlin: 'clike', kt: 'clike', swift: 'clike', cs: 'clike', csharp: 'clike', dart: 'clike', scala: 'clike', php: 'clike', ruby: 'python', rb: 'python',
};

const words = text => new Set(text.split(' '));
const KEYWORDS = {
  bash: words('if then else elif fi for while until do done case esac in function select return exit export local readonly declare unset shift break continue time'),
  js: words('const let var function return if else for while do switch case break continue new delete typeof instanceof in of class extends super this import export from default async await yield try catch finally throw void static get set interface type enum implements declare readonly as satisfies keyof public private protected abstract'),
  python: words('def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield global nonlocal assert del async await match case end do then begin module require'),
  rust: words('fn let mut const static struct enum impl trait pub use mod crate self super Self where for in if else match loop while return break continue as ref move async await dyn unsafe extern type'),
  go: words('func package import var const type struct interface map chan go defer return if else for range switch case default break continue fallthrough select goto'),
  clike: words('int long short char float double void bool boolean auto const static extern struct union enum typedef sizeof return if else for while do switch case default break continue goto class public private protected virtual override new delete this namespace using template typename try catch throw final val var fun func let import package interface extends implements self super nil null'),
  sql: words('select from where and or not insert into values update set delete create table index view drop alter add join left right inner outer full on as group by order having limit offset distinct union all case when then else end primary key foreign references default null is in exists like between returning with begin commit rollback'),
};
const LITERALS = words('true false null undefined None True False nil NaN Infinity');
const SHELL_BUILTINS = words('echo cd ls cat grep rg sed awk find git npm npx pnpm yarn bun node deno python python3 pip pip3 cargo rustc go make cmake brew curl wget sudo chmod chown mkdir rm rmdir mv cp touch ln tar unzip zip ssh scp docker kubectl kill ps top head tail less more sort uniq wc xargs tee env printf test source exec eval which open code jq yq gh claude codex gemini noai launchctl systemctl journalctl');

// Language rules: [type, sticky regex]. The first rule that matches at a position wins.
const STRING_DQ = /"(?:[^"\\\n]|\\.)*"?/y, STRING_SQ = /'(?:[^'\\\n]|\\.)*'?/y;
const NUMBER = /(?:0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)[a-z]*\b/iy;
const IDENT = /[A-Za-z_$][\w$]*/y;
const RULES = {
  clike: [['comment', /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y], ['string', STRING_DQ], ['string', STRING_SQ], ['string', /`(?:[^`\\]|\\.)*`?/y], ['number', NUMBER]],
  python: [['comment', /#[^\n]*/y], ['string', /("""|''')[\s\S]*?(?:\1|$)/y], ['string', /[rbfu]{0,2}"(?:[^"\\\n]|\\.)*"?/iy], ['string', /[rbfu]{0,2}'(?:[^'\\\n]|\\.)*'?/iy], ['attr', /@[\w.]+/y], ['number', NUMBER]],
  rust: [['comment', /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y], ['string', /r#*"[\s\S]*?"#*/y], ['string', STRING_DQ], ['attr', /#!?\[[^\]\n]*\]/y], ['variable', /'[a-z_]\w*\b(?!')/y], ['string', /'(?:[^'\\\n]|\\.)'/y], ['function', /[a-z_]\w*!/y], ['number', NUMBER]],
  sql: [['comment', /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y], ['string', STRING_SQ], ['string', STRING_DQ], ['number', NUMBER]],
  css: [['comment', /\/\*[\s\S]*?(?:\*\/|$)/y], ['string', STRING_DQ], ['string', STRING_SQ], ['keyword', /@[\w-]+/y], ['number', /#[\da-f]{3,8}\b/iy], ['attr', /[\w-]+(?=\s*:(?!:))/y], ['number', /-?\d*\.?\d+(?:[a-z%]+)?/iy], ['function', /[\w-]+(?=\()/y], ['type', /[.#][\w-]+/y]],
  yaml: [['comment', /#[^\n]*/y], ['attr', /[\w.-]+(?=\s*[:=](?:\s|$))/y], ['type', /\[[^\]\n]*\]/y], ['string', STRING_DQ], ['string', STRING_SQ], ['number', NUMBER]],
  html: [['comment', /<!--[\s\S]*?(?:-->|$)/y], ['tag', /<\/?[\w:-]+/y], ['tag', /\/?>/y], ['attr', /[\w:-]+(?==)/y], ['string', STRING_DQ], ['string', STRING_SQ]],
};
RULES.js = RULES.clike; RULES.go = RULES.clike; RULES.json = [['attr', /"(?:[^"\\\n]|\\.)*"(?=\s*:)/y], ['string', STRING_DQ], ['number', /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy]];

/** The highlighter's name for a code fence's language, or '' when it has none. */
export function languageOf(name = '') {
  return ALIASES[String(name).trim().toLowerCase()] || '';
}

/** A best guess for an unlabelled block: shell commands, JSON or a diff; '' for prose-like text. */
export function guessLanguage(code) {
  const text = String(code || '').trim();
  if (!text) return '';
  if (/^[[{]/.test(text)) { try { JSON.parse(text); return 'json'; } catch { /* not JSON */ } }
  const lines = text.split('\n');
  if (lines.some(line => line.startsWith('@@ ')) || lines.every(line => /^[+\- @]|^diff |^index |^$/.test(line)) && lines.some(line => /^[+-]/.test(line))) return 'diff';
  const first = lines[0].replace(/^\$\s+/, '').split(/\s+/)[0];
  if (/^\$\s/.test(lines[0]) || SHELL_BUILTINS.has(first) || /^\.{0,2}\/[\w./-]+$/.test(first)) return 'bash';
  return '';
}

function push(tokens, type, text) {
  if (!text) return;
  const last = tokens.at(-1);
  if (last && last.type === type) last.text += text; else tokens.push({ type, text });
}

function diffTokens(code) {
  const tokens = [];
  for (const line of code.split(/(?<=\n)/)) {
    const type = /^(\+\+\+|---)/.test(line) || /^(diff |index )/.test(line) ? 'meta' : line.startsWith('@@') ? 'meta' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'plain';
    push(tokens, type, line);
  }
  return tokens;
}

// Shell: commands (the first word of each command), flags, variables, strings, comments.
function bashTokens(code) {
  const tokens = [];
  let i = 0, command = true;
  const at = re => { re.lastIndex = i; const match = re.exec(code); return match && match.index === i ? match[0] : null; };
  while (i < code.length) {
    const char = code[i], prev = i ? code[i - 1] : '\n';
    let text;
    if (char === '\n') { push(tokens, 'plain', char); i++; command = true; continue; }
    if (/\s/.test(char)) { text = at(/[ \t]+|\\\n/y) || char; push(tokens, 'plain', text); i += text.length; continue; }
    // A copied terminal prompt ("$ git status") isn't part of the command.
    if (command && prev === '\n' && (text = at(/[$%] (?=\S)/y))) { push(tokens, 'meta', text); i += text.length; continue; }
    if (char === '#' && /[\s;|&(]/.test(prev)) { text = at(/#[^\n]*/y); push(tokens, 'comment', text); i += text.length; continue; }
    if ((text = at(/\$\(\(?|`/y))) { push(tokens, 'operator', text); i += text.length; command = true; continue; }
    if ((text = at(/\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[0-9@#?*$!-]/y))) { push(tokens, 'variable', text); i += text.length; command = false; continue; }
    if ((text = at(/"(?:[^"\\]|\\.)*"?/y) || at(/'[^']*'?/y))) { push(tokens, 'string', text); i += text.length; command = false; continue; }
    if ((text = at(/&&|\|\||;;|[|;&]/y))) { push(tokens, 'operator', text); i += text.length; command = true; continue; }
    if ((text = at(/\d*[<>]{1,2}&?\d*|[(){}]|\)\)?/y))) { push(tokens, 'operator', text); i += text.length; if (text === '(' || text === '{') command = true; continue; }
    if (/[\s=]/.test(prev) && (text = at(/--?[A-Za-z0-9][\w-]*/y))) { push(tokens, 'attr', text); i += text.length; continue; }
    if (command && (text = at(/[A-Za-z_]\w*(?==)/y))) { push(tokens, 'variable', text); i += text.length; continue; }
    text = at(/[^\s"'`$|;&<>(){}=#]+/y) || char;
    if (command && !/^\d+$/.test(text)) {
      push(tokens, KEYWORDS.bash.has(text) ? 'keyword' : 'function', text);
      // After a keyword like "then" or "do", the next word is a command too.
      command = KEYWORDS.bash.has(text) && !['in', 'function', 'export', 'local', 'readonly', 'declare', 'unset', 'return', 'exit'].includes(text);
    } else push(tokens, /^\d+$/.test(text) ? 'number' : 'plain', text);
    i += text.length;
  }
  return tokens;
}

/** `code` as `[{type, text}]`. Types: keyword, string, comment, number, function, type, variable, attr, operator, tag, added, removed, meta, plain. */
export function tokenize(code, language) {
  const text = String(code ?? '');
  const lang = languageOf(language) || language;
  if (lang === 'bash') return bashTokens(text);
  if (lang === 'diff') return diffTokens(text);
  const rules = RULES[lang];
  if (!rules) return text ? [{ type: 'plain', text }] : [];
  const keywords = KEYWORDS[lang] || KEYWORDS.clike;
  const ignoreCase = lang === 'sql';
  const tokens = [];
  let i = 0;
  scan: while (i < text.length) {
    for (const [type, re] of rules) {
      re.lastIndex = i;
      const match = re.exec(text);
      if (match && match.index === i && match[0]) { push(tokens, type, match[0]); i += match[0].length; continue scan; }
    }
    IDENT.lastIndex = i;
    const word = IDENT.exec(text);
    if (word && word.index === i && !['html', 'yaml', 'json'].includes(lang)) {
      const value = word[0];
      const next = text.slice(i + value.length).match(/^\s*(\(|::|!)/)?.[1];
      const type = keywords.has(ignoreCase ? value.toLowerCase() : value) ? 'keyword' : LITERALS.has(value) ? 'number'
        : next === '(' ? 'function' : /^[A-Z][a-z0-9]/.test(value) && lang !== 'sql' ? 'type' : 'plain';
      push(tokens, type, value);
      i += value.length;
      continue;
    }
    if (lang === 'json' || lang === 'yaml') {
      const literal = /true|false|null/y; literal.lastIndex = i;
      const found = literal.exec(text);
      if (found && found.index === i) { push(tokens, 'number', found[0]); i += found[0].length; continue; }
    }
    push(tokens, /[=+\-*/%<>!&|^~?:]/.test(text[i]) ? 'operator' : 'plain', text[i]);
    i++;
  }
  return tokens;
}
