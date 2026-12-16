// Talks to Flashy over Web Bluetooth. Study data goes from Flashy to this browser and nowhere else.
// Commands: S = card states (streamed as text), K = still here, X = goodbye (Flashy ends the connection).
{
const uuid = n => `7a1f000${n}-5b1e-4c0e-9d3a-f1a5c0de0001`;
const SERVICE = uuid(1), CMD = uuid(2), DATA = uuid(3), STATUS = uuid(4);
const $ = id => document.getElementById(id);
const GROUPS = [
  ['stuck', 'Stuck', 'These have stayed with you for days'],
  ['known', 'Known', 'Coming back for review now and then'],
  ['almost', 'Almost', 'Nearly there'],
  ['hard', 'Hard', 'Coming up often'],
  ['new', 'New', 'Just introduced'],
];
let device = null, cmd = null, leaving = false, lastAlive = 0;

const say = text => { $('message').textContent = text; };
const button = (text, on, disabled = false) => {
  $('connect').textContent = text;
  $('connect').className = on ? 'on' : '';
  $('connect').disabled = disabled;
};
const within = (promise, ms, what) => {
  let t;
  return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error(what)), ms); })])
    .finally(() => clearTimeout(t));
};
const send = letter => cmd.writeValueWithResponse(new TextEncoder().encode(letter));

// Ask for one dump and collect the packets until its end line.
async function fetchText(data, letter, end) {
  const bytes = [];
  let onData, quiet;
  const done = new Promise((yes, no) => {
    const wait = () => { clearTimeout(quiet); quiet = setTimeout(() => no(new Error('Flashy stopped sending')), 10000); };
    wait();
    onData = e => {
      const v = e.target.value;
      for (let i = 0; i < v.byteLength; i++) bytes.push(v.getUint8(i));
      wait();
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      if (text.includes(end) && text.endsWith('\n')) yes(text);
    };
  });
  done.catch(() => {});
  data.addEventListener('characteristicvaluechanged', onData);
  try {
    await data.startNotifications();
    await send(letter);
    return await done;
  } finally {
    clearTimeout(quiet);
    data.removeEventListener('characteristicvaluechanged', onData);
  }
}

function parseCards(text) {
  const rows = text.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
  const cols = rows.shift().split(',');
  return rows.map(l => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])))
    .filter(r => !r.card.startsWith('reading'))
    .map(r => ({ card: r.card, group: r.stuck === '1' ? 'stuck' : r.stage }));
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function show({ status, cards, at }) {
  $('battery').textContent = `${status.battery_pct}% battery`;
  const stuck = cards.filter(c => c.group === 'stuck').length;
  $('count').textContent = stuck;
  $('unit').textContent = stuck === 1 ? 'stuck word' : 'stuck words';
  $('read').textContent = 'Read from Flashy ' +
    new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('groups').replaceChildren(...GROUPS.flatMap(([key, name, about]) => {
    const mine = cards.filter(c => c.group === key);
    if (!mine.length) return [];
    const section = el('section'), h = el('h2'), list = el('ul');
    h.append(el('span', name), el('span', mine.length));
    for (const { card } of mine) {
      const [word, meaning] = WORDS[card] || [card, ''];
      const li = el('li'), left = el('div');
      left.append(el('strong', word), el('span', word === card ? '' : card, 'soft'));
      li.append(left, el('span', meaning));
      list.append(li);
    }
    section.append(h, el('p', about, 'soft'), list);
    return [section];
  }));
  $('data').hidden = false;
}

function ended() {
  cmd = null;
  button('Connect', false);
  say(leaving ? 'Disconnected.' : 'Flashy disconnected. To connect again, hold its button on the home page until 待機中 appears.');
}

async function connect() {
  leaving = false;
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }, { name: 'Flashy' }], optionalServices: [SERVICE] });
  } catch (e) {
    say(e.name === 'NotFoundError'
      ? 'No device chosen. If Flashy wasn\'t in the list, check that it shows 待機中 and try again.'
      : `Bluetooth didn't start: ${e.message}`);
    return;
  }
  device.removeEventListener('gattserverdisconnected', ended);
  device.addEventListener('gattserverdisconnected', ended);
  button('Connecting…', false, true);
  say('Connecting to Flashy…');
  try {
    const gatt = await within(device.gatt.connect(), 20000, 'it took too long to answer');
    const service = await gatt.getPrimaryService(SERVICE);
    cmd = await service.getCharacteristic(CMD);
    const data = await service.getCharacteristic(DATA);
    const st = await service.getCharacteristic(STATUS);
    say('Reading your words…');
    const status = JSON.parse(new TextDecoder().decode(await st.readValue()));
    const cards = parseCards(await fetchText(data, 'S', '#cards_end'));
    const copy = { status, cards, at: Date.now() };
    show(copy);
    try { localStorage.setItem('flashy', JSON.stringify(copy)); } catch {}
    button('Disconnect', true);
    say('Connected. Flashy turns Bluetooth off after 5 minutes without activity.');
  } catch (e) {
    device.gatt.disconnect();
    cmd = null;
    button('Connect', false);
    say(`Couldn't read Flashy: ${e.message}. Check that it shows 待機中 and try again.`);
  }
}

async function disconnect() {
  leaving = true;
  button('Disconnecting…', true, true);
  try { await within(send('X'), 2000, 'no answer'); } catch {}
  // Flashy ends the connection; if it hasn't within 2 s, end it from here.
  await new Promise(r => setTimeout(r, 2000));
  if (device.gatt.connected) device.gatt.disconnect();
  if (cmd) ended();
}

$('connect').addEventListener('click', () => (cmd ? disconnect() : connect()));

// Using the page counts as activity, at most every 30 s.
for (const type of ['pointerdown', 'scroll'])
  addEventListener(type, e => {
    if (!cmd || leaving || e.target.id === 'connect' || $('connect').disabled || Date.now() - lastAlive < 30000) return;
    lastAlive = Date.now();
    send('K').catch(() => {});
  }, { passive: true });
// Closing the page: say goodbye if there's time.
addEventListener('pagehide', () => { if (cmd) { leaving = true; send('X').catch(() => {}); } });

try {
  const saved = JSON.parse(localStorage.getItem('flashy'));
  if (saved) show(saved);
} catch {}
if (!navigator.bluetooth) {
  button('Connect', false, true);
  say('This browser can\'t use Bluetooth. Open the page in Chrome on Android or on a computer.');
}
}
