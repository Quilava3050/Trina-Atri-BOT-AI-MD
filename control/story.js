// Auto view/react story (status WhatsApp).
// Toggle dari .setbot: global.readsw (view) dan global.reactsw (react),
// dimuat di index.js dari database. Keduanya default mati.
const EMOJIS = ['❤️', '🔥', '😂', '👍', '✨'];

// Cegah story yang sama diproses dua kali kalau upsert terkirim ulang.
const handled = new Set();
const HANDLED_LIMIT = 500;

export async function handleStory(sock, msg) {
  if (!global.readsw && !global.reactsw) return;

  const key = msg?.key;
  if (!key || key.remoteJid !== 'status@broadcast' || key.fromMe) return;
  if (!msg.message || msg.messageStubType) return;

  const type = Object.keys(msg.message).find(
    (k) => k !== 'senderKeyDistributionMessage' && k !== 'messageContextInfo'
  );
  if (!type || /^(protocolMessage|reactionMessage)$/i.test(type)) return;

  // Participant bisa berupa @lid; statusJidList butuh JID nomor asli.
  let participant = key.participant || msg.participant;
  if (participant?.endsWith('@lid')) {
    participant = key.participantAlt || key.senderPn || participant;
  }
  if (!participant) return;

  const dedupeKey = `${participant}:${key.id || ''}`;
  if (key.id) {
    if (handled.has(dedupeKey)) return;
    handled.add(dedupeKey);
    if (handled.size > HANDLED_LIMIT) {
      handled.delete(handled.values().next().value);
    }
  }

  if (global.readsw) {
    await sock.readMessages([key]).catch(() => {});
  }

  if (global.reactsw) {
    const emoji = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
    const me = sock.user?.id?.split(':')[0] + '@s.whatsapp.net';
    await sock.sendMessage(
      'status@broadcast',
      { react: { text: emoji, key } },
      { statusJidList: [participant, me] }
    ).catch(() => {});
  }
}
