const test = require('node:test'); const assert = require('node:assert'); const { Music } = require('../app/music');
function rig({ title = 'Spotify Premium', deaf = false, others = [], ps = true } = {}) {
  const w = { hwnd: 7, title }; let song = title.includes(' - ') ? title : 'Asake - Lonely At The Top'; const sent = [];
  const m = new Music({ spotify: async () => ({ ...w }), command: async (h, c) => { sent.push(c); if (deaf) return; if (c === 14) w.title = w.title.includes(' - ') ? 'Spotify Premium' : song; if (c === 11) w.title = song = 'Rema - Calm Down'; },
    windows: async (a) => { if (!ps) return null; if (a === 'pause') others.forEach((o) => (o.status = 'Paused')); return [{ app: 'Spotify.exe', status: w.title.includes(' - ') ? 'Playing' : 'Paused', title: '', artist: '' }, ...others]; } });
  return { m, w, sent };
}
test('pause really pauses and says so', async () => { const { m, w } = rig({ title: 'Asake - Lonely At The Top' }); const r = await m.do('pause'); assert.equal(r.done, true); assert.equal(r.playing_now, 'nothing'); assert.equal(w.title, 'Spotify Premium'); });
test('a pause that fails is reported as failed, never as done', async () => { const { m } = rig({ title: 'Asake - Lonely At The Top', deaf: true }); const r = await m.do('pause'); assert.equal(r.done, false); assert.match(r.note, /did NOT work/); assert.equal(r.playing_now[0].artist, 'Asake'); });
test('pausing when already paused does not start it again', async () => { const { m, w, sent } = rig(); const r = await m.do('pause'); assert.equal(r.done, true); assert.deepEqual(sent, []); assert.equal(w.title, 'Spotify Premium'); });
test('names the song', async () => { const { m } = rig({ title: 'Burna Boy - Last Last' }); assert.deepEqual((await m.do('status')).playing_now, [{ app: 'Spotify', artist: 'Burna Boy', song: 'Last Last' }]); });
test('play and next', async () => { const { m } = rig(); assert.equal((await m.do('play')).playing_now[0].artist, 'Asake'); assert.equal((await m.do('next')).playing_now[0].song, 'Calm Down'); });
test('pauses a browser video too', async () => { const o = [{ app: 'Chrome', status: 'Playing', title: 'lofi', artist: '' }]; const { m } = rig({ others: o }); const r = await m.do('pause'); assert.equal(r.done, true); assert.equal(o[0].status, 'Paused'); });
test('admits when it cannot tell', async () => { const m = new Music({ spotify: async () => null, command: async () => {}, windows: async () => null }); const r = await m.do('pause'); assert.equal(r.done, false); assert.ok(r.unknown); });
