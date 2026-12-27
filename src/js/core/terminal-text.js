// The text a simple terminal would show: progress lines overwrite themselves,
// colours and cursor codes are dropped, and only the latest lines are kept.

const MAX_LINES = 3000, MAX_COLUMNS = 4000;

export function createTerminalText() {
  let lines = [''], column = 0, held = '', dropped = false;
  function put(text) {
    const line = lines[lines.length - 1];
    if (column >= MAX_COLUMNS) return;
    lines[lines.length - 1] = line.slice(0, column).padEnd(column) + text + line.slice(column + text.length);
    column += text.length;
  }
  return {
    write(chunk) {
      let text = held + chunk;
      held = '';
      // An escape code cut off at the end waits for the rest of it.
      const cut = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[()#]?)?$/.exec(text);
      if (cut && cut[0].length < 400) { held = cut[0]; text = text.slice(0, cut.index); }
      for (const [part] of text.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()#].|\x1b.|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/gs)) {
        if (part === '\n') { lines.push(''); column = 0; }
        else if (part === '\r') column = 0;
        else if (part === '\b') column = Math.max(0, column - 1);
        else if (part === '\t') put(' '.repeat(8 - column % 8));
        else if (/^\x1b\[0?K$/.test(part)) lines[lines.length - 1] = lines[lines.length - 1].slice(0, column);
        else if (part === '\x1b[2K') lines[lines.length - 1] = '';
        else if (/^[^\x00-\x1f\x7f]/.test(part)) put(part);
      }
      if (lines.length > MAX_LINES) { lines = lines.slice(-MAX_LINES); dropped = true; }
    },
    get text() { return (dropped ? '… earlier output not kept\n' : '') + lines.join('\n'); },
  };
}
