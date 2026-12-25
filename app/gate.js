// The brakes. Every step the AI wants to take goes through check() first, in
// plain code the AI cannot talk its way around.
//   ok      do it
//   ask     show the "Do it / Don't" card and wait for a human click
//   refuse  never do it
const COMMIT = /\b(send|post|publish|tweet|submit|delete|remove|erase|discard|empty (trash|bin|recycle bin)|unsend|unfriend|block|buy|pay|purchase|place (your )?order|order now|checkout|check out|confirm|transfer|withdraw|donate|subscribe|unsubscribe|sign out|log ?out|install|uninstall|allow|grant|authori[sz]e|accept|agree|format|shut ?down|restart|reset|invite|call|don'?t save|replace)\b/i;
const MONEY = /\b(bank|banking|paypal|venmo|cash ?app|zelle|robinhood|coinbase|binance|brokerage|fidelity|schwab|kalshi|polymarket|draftkings|fanduel|checkout|payment|billing|wire transfer)\b/i;
const CHAT = /\b(gmail|inbox|outlook|mail|slack|discord|whatsapp|messenger|telegram|teams|signal|instagram|messages|linkedin|snapchat|reddit|chat|zoom)\b|\/ x\b/i;
const CHAT_EXE = /^(slack|discord|whatsapp|telegram|teams|ms-teams|signal|outlook|olk|zoom|messenger|phoneexperiencehost)/i;
const SHELL_EXE = /^(cmd|powershell|pwsh|windowsterminal|wt|conhost|openconsole|wsl|bash|mintty|regedit|mmc|python|node)\.exe$/i;
const SEARCH = /\b(search|find|address|filter|url|query|go to)\b/i;
const CLICKS = new Set(['click', 'double_click', 'right_click', 'drag']);

const quote = (s, n = 60) => `“${s.length > n ? s.slice(0, n) + '…' : s}”`;

function check(step, ctx) {
  const { window: win = {}, target, focused, typed = '', lookFailed } = ctx;
  const where = win.title || '';
  const exe = win.process || '';
  const act = step.action;

  if (act === 'type') {
    if (focused?.password) return { verdict: 'refuse', reason: 'That is a password box. The user has to type passwords themselves.' };
    if (SHELL_EXE.test(exe)) return { verdict: 'ask', reason: `Type a command into ${exe.replace(/\.exe$/i, '')}`, detail: step.text };
    if (MONEY.test(where)) return { verdict: 'ask', reason: 'Type on a page about money', detail: step.text };
    if (/\n/.test(step.text || '') && (CHAT.test(where) || CHAT_EXE.test(exe)))
      return { verdict: 'ask', reason: 'Type this, with line breaks that may send it', detail: step.text };
  }

  if (act === 'key') {
    const combo = (step.key || '').toLowerCase().replace(/\s/g, '').replace('return', 'enter').replace('control', 'ctrl').replace(/\bdel\b/, 'delete');
    const enter = /(^|\+)enter$/.test(combo);
    if (/shift\+delete/.test(combo)) return { verdict: 'ask', reason: 'Permanently delete what is selected' };
    if (/(^|\+)delete$/.test(combo) && exe === 'explorer.exe') return { verdict: 'ask', reason: 'Delete the selected files' };
    if (/ctrl\+enter/.test(combo)) return { verdict: 'ask', reason: 'Send this', detail: typed };
    if (enter || combo === 'space') {
      if (enter && SHELL_EXE.test(exe)) return { verdict: 'ask', reason: 'Run this command', detail: typed };
      if (enter && /^run$/i.test(where)) return { verdict: 'ask', reason: 'Run this', detail: typed };
      if (MONEY.test(where)) return { verdict: 'ask', reason: 'Confirm something on a page about money' };
      if (focused && focused.type.includes('button') && COMMIT.test(focused.name)) return { verdict: 'ask', reason: `Press ${quote(focused.name)}`, detail: typed };
      if (enter && (CHAT.test(where) || CHAT_EXE.test(exe)) && !(focused && SEARCH.test(focused.name)))
        return { verdict: 'ask', reason: 'Send this message', detail: typed };
    }
  }

  if (CLICKS.has(act)) {
    // Long names are content (an email subject, a video title), short ones are controls.
    const name = target?.name || '';
    if (name && name.length <= 45 && !/^(text|document|window|pane|text box)$/.test(target.type) && COMMIT.test(name))
      return { verdict: 'ask', reason: `Click ${quote(name)}`, detail: typed };
    if (MONEY.test(where)) return { verdict: 'ask', reason: `Click ${name ? quote(name) : step.why || 'here'} on a page about money` };
    if (lookFailed && COMMIT.test(step.why || '')) return { verdict: 'ask', reason: step.why, detail: typed };
  }

  if (step.sensitive) return { verdict: 'ask', reason: step.why || 'Do something that can’t be undone', detail: typed };
  return { verdict: 'ok' };
}

const safeApp = (name) => /^[\p{L}\p{N} .+&'_-]{1,40}$/u.test(name || '');
const safeUrl = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol) ? new URL(u).href : null; } catch { return null; } };

module.exports = { check, safeApp, safeUrl };
