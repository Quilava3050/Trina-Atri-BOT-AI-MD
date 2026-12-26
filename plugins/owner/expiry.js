import { loadExpiry, saveExpiry, listExpiry, formatExpiry } from '../../control/expiry.js';

const handler = async (m, { text, command, usedPrefix, reply }) => {
  const input = (text || '').trim();
  const [sub, ...rest] = input.split(/\s+/);
  const arg = rest.join(' ');

  if (!sub || sub === 'list') {
    return reply(formatExpiry(await listExpiry()));
  }

  // Jalan pintas perpanjang: .ppj umaasa 30  (tambah 30 hari dari expired sekarang)
  if (/^\d+$/.test(arg.trim())) {
    const days = Number(arg.trim());
    const data = loadExpiry();
    const item = data.manual.find(i => i.nama.toLowerCase().includes(sub.toLowerCase()));
    if (!item) return reply(`[-] ${sub} tidak ada di daftar manual. Cek dulu pakai ${usedPrefix + command} list`);
    const target = new Date(`${item.expired}T00:00:00`);
    target.setDate(target.getDate() + days);
    const yyyy = target.getFullYear();
    const mm = String(target.getMonth() + 1).padStart(2, '0');
    const dd = String(target.getDate()).padStart(2, '0');
    item.expired = `${yyyy}-${mm}-${dd}`;
    saveExpiry(data);
    return reply(`[~] ${item.nama} +${days} hari, expired baru ${item.expired}.`);
  }

  if (sub === 'add') {
    const [nama, jenis, expired, link] = arg.split('|').map(s => s?.trim());
    if (!nama || !jenis || !/^\d{4}-\d{2}-\d{2}$/.test(expired || '')) {
      return reply(`Contoh: ${usedPrefix + command} add Panel umaasa|panel|2027-01-19|https://panel.zansxart.me`);
    }
    const data = loadExpiry();
    data.manual = data.manual.filter(item => item.nama.toLowerCase() !== nama.toLowerCase());
    data.manual.push({ nama, jenis, expired, link: link || '' });
    saveExpiry(data);
    return reply(`[+] ${nama} dicatat, expired ${expired}. Pengingat otomatis H-7, H-3, H-1, dan hari H.`);
  }

  if (sub === 'renew') {
    const [nama, expired] = arg.split('|').map(s => s?.trim());
    if (!nama || !/^\d{4}-\d{2}-\d{2}$/.test(expired || '')) {
      return reply(`Contoh: ${usedPrefix + command} renew Panel umaasa|2027-02-19`);
    }
    const data = loadExpiry();
    const item = data.manual.find(i => i.nama.toLowerCase() === nama.toLowerCase());
    if (!item) return reply(`[-] ${nama} tidak ada di daftar manual. API tidak perlu di-renew manual, tanggalnya dibaca otomatis.`);
    item.expired = expired;
    saveExpiry(data);
    return reply(`[~] ${item.nama} diperpanjang, expired baru ${expired}.`);
  }

  if (sub === 'del') {
    const nama = arg.trim();
    if (!nama) return reply(`Contoh: ${usedPrefix + command} del Panel umaasa`);
    const data = loadExpiry();
    const before = data.manual.length;
    data.manual = data.manual.filter(item => item.nama.toLowerCase() !== nama.toLowerCase());
    if (data.manual.length === before) return reply(`[-] ${nama} tidak ada di daftar manual.`);
    saveExpiry(data);
    return reply(`[-] ${nama} dihapus dari daftar.`);
  }

  return reply([
    `Contoh:`,
    `${usedPrefix + command} list`,
    `${usedPrefix + command} umaasa 30 (perpanjang 30 hari)`,
    `${usedPrefix + command} add nama|jenis|YYYY-MM-DD|link`,
    `${usedPrefix + command} renew nama|YYYY-MM-DD`,
    `${usedPrefix + command} del nama`
  ].join('\n'));
};

handler.help = ['expiry', 'ppj'];
handler.command = ['expiry', 'ppj', 'perpanjang'];
handler.owner = true;

export default handler;
