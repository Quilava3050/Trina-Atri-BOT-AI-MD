
const handler = async (m, { reply, args, usedPrefix, command, db }) => {

  if (args[0]?.toLowerCase() === 'mode') {
    const mode = args[1]?.toLowerCase();
    if (!mode) {
      return reply(
        `*MODE BOT*\n\n` +
        `› Mode saat ini: *${global.public ? 'PUBLIC' : 'PRIVATE'}*\n\n` +
        `› ${usedPrefix + command} mode public\n` +
        `› ${usedPrefix + command} mode private`
      );
    }

    if (!['public', 'private'].includes(mode)) {
      return reply(`Gunakan: ${usedPrefix + command} mode public/private`);
    }

    const isPublic = mode === 'public';
    if (global.public === isPublic) {
      return reply(`Bot sudah dalam mode *${mode.toUpperCase()}*.`);
    }

    try {
      await db('settings', 'bot', 'public', isPublic ? 1 : 0);
      global.public = isPublic;
      return reply(`Mode bot berhasil diubah ke *${mode.toUpperCase()}*.`);
    } catch (error) {
      console.error('[STATUSBOT] Gagal mengubah mode bot:', error);
      return reply('❌ Gagal menyimpan mode bot ke database.');
    }
  }

  if (args[0]?.toLowerCase() === 'prefix') {
    const prefixValue = args[1]?.trim()

    if (!prefixValue) {
      const mode = global.multiprefix ? 'ON' : 'OFF'
      return reply(
        `*PREFIX SETTINGS*\n\n` +
        `› Mode: *${mode}*\n` +
        `› Prefix: *${global.prefix || '.'}*\n\n` +
        `*Penggunaan:*\n` +
        `› ${usedPrefix + command} prefix on\n` +
        `› ${usedPrefix + command} prefix off\n` +
        `› ${usedPrefix + command} prefix #`
      )
    }

    if (prefixValue.toLowerCase() === 'on' || prefixValue.toLowerCase() === 'off') {
      const isEnable = prefixValue.toLowerCase() === 'on'
      if (global.multiprefix === isEnable) {
        return reply(`Mode prefix sudah *${isEnable ? 'ON' : 'OFF'}*.`)
      }

      global.multiprefix = isEnable
      await db('settings', 'bot', 'multiprefix', isEnable ? 1 : 0)
      return reply(
        `[✓] Mode prefix: *${isEnable ? 'ON' : 'OFF'}*\n\n` +
        `Gunakan command ${isEnable ? `dengan awalan *${global.prefix || '.'}*` : '*tanpa prefix*'}.`
      )
    }

    if (prefixValue.length > 3 || /^[a-zA-Z0-9]+$/.test(prefixValue)) {
      return reply('Prefix harus berupa 1-3 simbol, contohnya: `.setbot prefix #`')
    }

    global.prefix = prefixValue
    await db('settings', 'bot', 'prefix', prefixValue)
    return reply(`[✓] Prefix berhasil diganti menjadi: *${prefixValue}*`)
  }

  if (['wrongprefix', 'prefixhint'].includes(args[0]?.toLowerCase())) {
    const action = args[1]?.toLowerCase()
    if (!action) {
      return reply(
        `*WRONG PREFIX REMINDER*\n\n` +
        `› Status: *${global.wrongPrefixNotify ? 'ON' : 'OFF'}*\n` +
        `› ${usedPrefix + command} wrongprefix on\n` +
        `› ${usedPrefix + command} wrongprefix off`
      )
    }

    if (!['on', 'off'].includes(action)) {
      return reply(`Gunakan: ${usedPrefix + command} wrongprefix on/off`)
    }

    const enabled = action === 'on'
    if (global.wrongPrefixNotify === enabled) {
      return reply(`Pengingat prefix salah sudah *${action.toUpperCase()}*.`)
    }

    try {
      await db('settings', 'bot', 'wrongPrefixNotify', enabled ? 1 : 0)
      global.wrongPrefixNotify = enabled
    } catch (error) {
      console.error('[STATUSBOT] Gagal mengubah pengingat prefix salah:', error)
      return reply('❌ Gagal menyimpan pengaturan pengingat prefix salah.')
    }

    return reply(`Pengingat prefix salah berhasil di-*${action.toUpperCase()}*.`)
  }

  const fiturList = [
    "autotyping", // 1
    "autoread",   // 2
    "readsw",     // 3
    "reactsw",    // 4
    "grupreact",  // 5
    "pconly",     // 6
    "gconly",     // 7
    "anticall",   // 8
    "grupstickerreact", // 9
    "wrongPrefixNotify" // 10
  ];

  const action = args[0] ? args[0].toLowerCase() : '';
  
  if (action !== 'on' && action !== 'off') {
    let teks = `*SETTINGS BOT*\n\n`;
    
    fiturList.forEach((key, index) => {
      const status = global[key] ? "ON" : "OFF";
      teks += `[${index + 1}] ${key} : *${status}*\n`;
    });

    teks += `\n*Used:*`;
    teks += `\n› ${usedPrefix + command} on <nomor fitur>`;
    teks += `\n› ${usedPrefix + command} off <nomor fitur>`;
    teks += `\n\n*Example:*`;
    teks += `\n› ${usedPrefix + command} off 10`;
    teks += `\n\n*Mode bot:* ${global.public ? 'PUBLIC' : 'PRIVATE'}`;
    teks += `\n› ${usedPrefix + command} mode public/private`;
    teks += `\n\nPengingat prefix salah: nomor *10*`;
    
    return reply(teks);
  }

  const indexes = args.slice(1);
  if (indexes.length === 0) {
    return reply(`Masukkan nomor fitur!\nContoh: *${usedPrefix + command} ${action} 1*`);
  }

  const isEnable = action === 'on'; 
  const dbValue = isEnable ? 1 : 0; 
  
  const success = [];
  const failed = [];

  for (const strIndex of indexes) {
    const i = /^\d+$/.test(strIndex) ? Number(strIndex) - 1 : -1;
    const key = fiturList[i];

    if (!key) {
      failed.push(strIndex); 
      continue;
    }

    global[key] = isEnable;

    try {
      await db('settings', 'bot', key, dbValue);
      success.push(key);
    } catch (e) {
      console.error(`Gagal update ${key}:`, e);
      failed.push(`${key}(DB Error)`);
    }
  }

  let msg = `*STATUS UPDATE*\n\n`;
  if (success.length > 0) {
    msg += `Berhasil di *${action.toUpperCase()}*:\n- ${success.join('\n- ')}\n`;
  }
  if (failed.length > 0) {
    msg += `\nGagal/Tidak Valid:\n- ${failed.join(', ')}`;
  }

  reply(msg);
};

handler.command = ["statusbot", "setbot", "settings"];
handler.owner = true

export default handler;