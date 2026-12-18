const { proto: baileysProto } = await import('@whiskeysockets/baileys');
const jid = m.chat;
const label = "Hi I'm zinco!".slice(0, 30);

if (!/@g\.us$/.test(jid)) {
  throw new Error('Member label hanya untuk grup (@g.us).');
}

await sock.relayMessage(
  jid,
  baileysProto.Message.create({
    protocolMessage: baileysProto.Message.ProtocolMessage.create({
      type: baileysProto.Message.ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE,
      memberLabel: baileysProto.MemberLabel.create({
        label,
        labelTimestamp: Math.floor(Date.now() / 1000),
        showAdminBadge: true
      })
    })
  }),
  {
    additionalNodes: [{
      tag: 'meta',
      attrs: {
        tag_reason: 'user_update',
        appdata: 'member_tag'
      },
      content: undefined
    }]
  }
);

await reply(`✅ Member label terkirim: ${label}`);
