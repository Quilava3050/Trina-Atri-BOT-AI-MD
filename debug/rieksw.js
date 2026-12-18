/* ================= 2. AUTO READ & REACT SW ================= */
        if (fromJid === 'status@broadcast') {
          const rawBotId = sock.user?.id || sock.user?.jid || ''
          const botJid = rawBotId.split(':')[0] + '@s.whatsapp.net'
          const senderJid = m.key.participant || m.participant

          // Abaikan jika status dari bot sendiri atau jika dari pesan reaksi
          if (!senderJid || senderJid === botJid) continue

          // Read and react have independent switches and deduplication.
          const swId = m.key.id

          if (global.readsw && typeof sock.readMessages === 'function' && (!swId || !readSwIds.has(swId))) {
            if (swId) {
              readSwIds.add(swId)
              setTimeout(() => readSwIds.delete(swId), 3600000)
            }
            await sock.readMessages([m.key]).catch(() => null)
          }

          if (global.reactsw && typeof sock.sendMessage === 'function' && (!swId || !reactedSwIds.has(swId))) {
            if (swId) {
              reactedSwIds.add(swId)
              setTimeout(() => reactedSwIds.delete(swId), 3600000)
            }
            const likeEmoji = swEmojis[Math.floor(Math.random() * swEmojis.length)]
            await sock.sendMessage(
              'status@broadcast',
              { react: { text: likeEmoji, key: m.key } },
              { statusJidList: [senderJid] }
            ).catch(() => null)

            const senderNumber = senderJid.split('@')[0]
            console.log(`[AUTO SW] React ${likeEmoji} ke SW: ${senderNumber}`)
          }
        }

      }
    } catch (err) {
      console.error('Error Auto Event (CH/SW):', err)
    }
  })
}