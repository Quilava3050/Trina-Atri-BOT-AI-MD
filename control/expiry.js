import fs from 'fs';
import path from 'path';

// Pengingat kedaluwarsa: panel/server dicatat manual, API dicek otomatis.
// Nilai API key tidak pernah ditulis ke file ini, log, atau pesan.
const DATA_FILE = path.join(process.cwd(), 'data', 'expiry.json');
const REMIND_DAYS = [7, 3, 1, 0];

const seed = () => ({
  manual: [
    { nama: 'Panel umaasa', jenis: 'panel', expired: '2027-01-19', link: 'https://panel.zansxart.me' },
    { nama: 'Panel almas (teman)', jenis: 'panel', expired: '2026-12-29', link: 'https://panel.zansxart.me' }
  ],
  reminded: {}
});

export function loadExpiry() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
    if (!Array.isArray(data.manual)) data.manual = [];
    if (!data.reminded) data.reminded = {};
    return data;
  } catch {
    const data = seed();
    saveExpiry(data);
    return data;
  }
}

export function saveExpiry(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

const todayJakarta = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));

export function daysLeft(expired) {
  const now = todayJakarta();
  now.setHours(0, 0, 0, 0);
  const target = new Date(`${expired}T00:00:00`);
  return Math.round((target - now) / 86400000);
}

async function fetchApiExpiry() {
  const items = [];
  try {
    const res = await fetch('https://api.zansxart.me/api/tools/checkkey', {
      headers: { 'X-API-Key': global.zansxart || '' }
    });
    const json = await res.json();
    if (json?.status && json?.result?.expiry) {
      items.push({
        nama: 'ZansXart API',
        jenis: 'apikey',
        expired: String(json.result.expiry).split('T')[0],
        link: 'https://api.zansxart.me'
      });
    }
  } catch (e) {
    console.error('Expiry check ZansXart gagal:', e.message);
  }
  try {
    if (global.btc) {
      const res = await fetch(`https://api.botcahx.eu.org/api/checkkey?apikey=${global.btc}`);
      const json = await res.json();
      const raw = String(json?.result?.expired || '');
      const match = raw.match(/(\d+)\s*Days?/i);
      if (json?.status && match) {
        const target = todayJakarta();
        target.setDate(target.getDate() + Number(match[1]));
        const yyyy = target.getFullYear();
        const mm = String(target.getMonth() + 1).padStart(2, '0');
        const dd = String(target.getDate()).padStart(2, '0');
        items.push({
          nama: 'Botcahx API',
          jenis: 'apikey',
          expired: `${yyyy}-${mm}-${dd}`,
          link: 'https://api.botcahx.eu.org'
        });
      }
    }
  } catch (e) {
    console.error('Expiry check Botcahx gagal:', e.message);
  }
  return items;
}

export async function listExpiry() {
  const data = loadExpiry();
  const api = await fetchApiExpiry();
  return [...data.manual, ...api]
    .map(item => ({ ...item, sisa: daysLeft(item.expired) }))
    .sort((a, b) => a.sisa - b.sisa);
}

export function formatExpiry(items) {
  if (!items.length) return 'Belum ada data kedaluwarsa.';
  const lines = items.map((item, i) => {
    const status = item.sisa < 0
      ? `sudah lewat ${Math.abs(item.sisa)} hari`
      : item.sisa === 0
        ? 'hari ini'
        : `${item.sisa} hari lagi`;
    return `${i + 1}. ${item.nama} (${item.jenis})\n   Expired: ${item.expired} (${status})${item.link ? `\n   ${item.link}` : ''}`;
  });
  return ['JADWAL PERPANJANGAN', '', ...lines].join('\n');
}

async function checkAndRemind(sock) {
  if (!sock?.user) return;
  const ownerRaw = Array.isArray(global.owner) ? global.owner[0] : global.owner;
  const ownerNum = String(ownerRaw || '').replace(/[^0-9]/g, '');
  if (!ownerNum) return;

  const data = loadExpiry();
  const items = await listExpiry();
  const due = items.filter(item => REMIND_DAYS.includes(item.sisa) || item.sisa < 0);
  const fresh = due.filter(item => {
    const key = `${item.nama}|${item.expired}|${item.sisa}`;
    if (data.reminded[key]) return false;
    data.reminded[key] = new Date().toISOString();
    return true;
  });
  if (!fresh.length) return;
  saveExpiry(data);

  const text = [
    'Pengingat perpanjangan',
    '',
    ...fresh.map(item => item.sisa < 0
      ? `- ${item.nama} sudah expired ${item.expired}, segera perpanjang${item.link ? `\n  ${item.link}` : ''}`
      : `- ${item.nama} expired ${item.expired} (${item.sisa === 0 ? 'hari ini' : `${item.sisa} hari lagi`})${item.link ? `\n  ${item.link}` : ''}`)
  ].join('\n');
  await sock.sendMessage(`${ownerNum}@s.whatsapp.net`, { text });
}

export function startExpiryReminder(sock) {
  checkAndRemind(sock).catch(e => console.error('Expiry reminder gagal:', e.message));
  setInterval(() => {
    checkAndRemind(sock).catch(e => console.error('Expiry reminder gagal:', e.message));
  }, 6 * 60 * 60 * 1000);
}
