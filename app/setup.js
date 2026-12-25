const $ = (s) => document.querySelector(s);
const note = (t) => { $('#note').textContent = t || ''; };
wing.onNote(note);
wing.setup({ type: 'get' }).then((s) => {
  if (!s) return;
  $('#voice').value = s.voice;
  if (s.hasKey) $('#key').placeholder = 'Saved. Paste a new one to replace it';
});
$('#get').onclick = () => wing.setup({ type: 'getkey' });
$('#f').onsubmit = async (e) => {
  e.preventDefault();
  const r = await wing.setup({ type: 'save', key: $('#key').value, voice: $('#voice').value });
  note(r?.error);
};
