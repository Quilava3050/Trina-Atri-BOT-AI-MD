await sock.relayMessage(m.chat, {
  extendedTextMessage: {
    text: "Hello, View Once Text!",
    viewOnce: true
  }
}, {})