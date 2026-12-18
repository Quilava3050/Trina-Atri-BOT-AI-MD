const handler = async (m, { sock }) => {
  const methods = [
    ["DANA", global.dana],
    ["GoPay", global.gopay]
  ]
    .filter(([, number]) => number && !/^tidak tersedia$/i.test(String(number).trim()))
    .map(([name, number]) => `${name}: ${String(number).trim()}`);

  const caption = ["PEMBAYARAN DAN DONASI", "", ...methods].join("\n");

  if (global.qris) {
    await sock.sendMessage(
      m.chat,
      { image: global.qris, caption },
      { quoted: m }
    );
    return;
  }

  await sock.sendMessage(
    m.chat,
    { text: methods.join("\n") || "Metode pembayaran belum tersedia." },
    { quoted: m }
  );
};

handler.command = ["pay", "bayar", "pembayaran", "donasi", "donate"];
handler.help = ["pay", "donasi"];

export default handler;
