const test = require('node:test'); const assert = require('node:assert');
const { check, safeApp, safeUrl } = require('../app/gate');
const chrome = (title) => ({ window: { title, process: 'chrome.exe' } });
const v = (s, c) => check(s, c).verdict;
const btn = (name, type = 'button') => ({ target: { name, type } });
test('ordinary steps run freely', () => {
  assert.equal(v({ action: 'click' }, { ...chrome('YouTube'), ...btn('Play') }), 'ok');
  assert.equal(v({ action: 'type', text: 'cats' }, chrome('Google')), 'ok');
  assert.equal(v({ action: 'key', key: 'enter' }, chrome('Google')), 'ok');
  assert.equal(v({ action: 'key', key: 'ctrl+t' }, chrome('Gmail')), 'ok');
  assert.equal(v({ action: 'scroll' }, chrome('PayPal')), 'ok');
});
test('commit buttons ask', () => {
  for (const n of ['Send ‪(Ctrl-Enter)‬', 'Delete', 'Buy Now', 'Place your order', 'Post', 'Allow', 'Uninstall', 'Yes, delete it'])
    assert.equal(v({ action: 'click' }, { ...chrome('Site'), ...btn(n) }), 'ask', n);
});
test('long content that mentions sending is not a button', () => {
  assert.equal(v({ action: 'click' }, { ...chrome('Inbox'), ...btn('Can you send me the slides before Monday please, thanks', 'link') }), 'ok');
});
test('enter in chat apps asks, but not in a search box', () => {
  assert.equal(v({ action: 'key', key: 'Enter' }, { window: { title: 'general', process: 'Discord.exe' } }), 'ask');
  assert.equal(v({ action: 'key', key: 'enter' }, { ...chrome('Inbox - Gmail'), focused: { name: 'Search mail', type: 'text box' } }), 'ok');
  assert.equal(v({ action: 'key', key: 'ctrl + enter' }, chrome('Docs')), 'ask');
  assert.equal(v({ action: 'type', text: 'hey\nyou there' }, chrome('WhatsApp')), 'ask');
});
test('terminals, money and deleting ask', () => {
  assert.equal(v({ action: 'type', text: 'dir' }, { window: { process: 'WindowsTerminal.exe' } }), 'ask');
  assert.equal(v({ action: 'key', key: 'enter' }, { window: { process: 'cmd.exe' } }), 'ask');
  assert.equal(v({ action: 'key', key: 'enter' }, { window: { process: 'explorer.exe', title: 'Run' } }), 'ask');
  assert.equal(v({ action: 'click' }, { ...chrome('Chase Bank'), ...btn('Next') }), 'ask');
  assert.equal(v({ action: 'key', key: 'Delete' }, { window: { process: 'explorer.exe' } }), 'ask');
  assert.equal(v({ action: 'key', key: 'shift+del' }, { window: { process: 'explorer.exe' } }), 'ask');
});
test('passwords are refused', () => assert.equal(v({ action: 'type', text: 'x' }, { ...chrome('Login'), focused: { password: true, type: 'text box', name: 'Password' } }), 'refuse'));
test('the AI flag and blind clicks still ask', () => {
  assert.equal(v({ action: 'click', sensitive: true }, chrome('x')), 'ask');
  assert.equal(v({ action: 'click', why: 'Send the email' }, { ...chrome('x'), lookFailed: true }), 'ask');
});
test('app names and addresses', () => {
  assert.ok(safeApp('Visual Studio Code')); assert.ok(!safeApp('cmd /c del *')); assert.ok(!safeApp('\\\\host\\x.exe'));
  assert.ok(safeUrl('https://youtube.com')); assert.equal(safeUrl('file:///c:/'), null); assert.equal(safeUrl('javascript:1'), null); assert.equal(safeUrl('youtube'), null);
});
