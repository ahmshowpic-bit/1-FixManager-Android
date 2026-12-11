/** Split SQL scripts before handing each statement to Capacitor's native execSQL.
 * The plugin's batch parser only splits on ;\n and strips -- even inside strings.
 * Keep trigger bodies together, remove comments without touching quoted data.
 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let text = '', word = '', depth = 0, trigger = false;
  const flushWord = () => {
    if (!word) return;
    text += word;
    if (/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(text)) trigger = true;
    if (trigger) {
      if (/^(BEGIN|CASE)$/i.test(word)) depth++;
      if (/^END$/i.test(word)) depth--;
    }
    word = '';
  };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      flushWord(); const close = c === '[' ? ']' : c; text += c;
      for (++i; i < sql.length; i++) {
        text += sql[i];
        if (sql[i] === close) {
          if (sql[i + 1] === close && close !== ']') { text += sql[++i]; continue; }
          break;
        }
      }
    } else if (c === '-' && sql[i + 1] === '-') {
      flushWord(); while (i < sql.length && sql[i] !== '\n') i++; text += ' ';
    } else if (c === '/' && sql[i + 1] === '*') {
      flushWord(); i += 2; while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++; i++; text += ' ';
    } else if (/[A-Za-z_0-9]/.test(c)) { word += c; }
    else {
      flushWord();
      if (c === ';' && (!trigger || depth === 0)) {
        if (text.trim()) out.push(text.trim()); text = ''; trigger = false; depth = 0;
      } else text += /\s/.test(c) ? ' ' : c;
    }
  }
  flushWord(); if (text.trim()) out.push(text.trim());
  return out;
}
