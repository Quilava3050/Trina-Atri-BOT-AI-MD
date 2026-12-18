import fetch from 'node-fetch';

const handler = async (m, { sock, reply }) => {
    try {
        await m.reply('Memeriksa sisa limit dan status API key...');

        let linksData = [];
        let summaryText = [];

        /* ================= ZANSXART API ================= */
        try {
            const zansKey = global.zansxart || 'umaasa';
            const res = await fetch('https://api.zansxart.me/api/tools/checkkey', {
                headers: { 'X-API-Key': zansKey }
            });
            const json = await res.json();

            if (json?.status && json?.result) {
                const r = json.result;
                summaryText.push(`1. ZansXart API\nEmail: ${r.email}\nPlan: ${r.plan.toUpperCase()} (${r.role})\nLimit sisa: ${r.remaining} / ${r.limit} (Terpakai: ${r.used})\nExpired: ${r.expiry.split('T')[0]}`);
                linksData.push({
                    text: 'ZansXart API Dashboard',
                    url: 'https://api.zansxart.me'
                });
            }
        } catch (e) {
            console.error('Error ZansXart:', e);
        }

        /* ================= BOTCAHX API ================= */
        try {
            if (global.btc) {
                const res = await fetch(`https://api.botcahx.eu.org/api/checkkey?apikey=${global.btc}`);
                const json = await res.json();

                if (json?.status && json?.result) {
                    const r = json.result;
                    summaryText.push(`2. Botcahx API\nUser: ${r.username || '-'}\nStatus: ${r.premium ? 'Premium' : 'Free'}\nLimit sisa: ${r.limit ?? '-'}\nExpired: ${r.expired || '-'}`);
                    linksData.push({
                        text: 'Botcahx API Dashboard',
                        url: 'https://api.botcahx.eu.org'
                    });
                }
            }
        } catch (e) {
            console.error('Error Botcahx:', e);
        }

        if (!summaryText.length) {
            return m.reply('Gagal mengambil data dari semua API key. Pastikan API key di config.js sudah benar.');
        }

        const botName = global.namaBot || 'Trina';
        const linksText = linksData
            .map(link => `${link.text}: ${link.url}`)
            .join('\n');
        const message = [
            `${botName.toUpperCase()} API KEY STATUS`,
            '',
            ...summaryText,
            '',
            'Dashboard:',
            linksText
        ].join('\n');
        await m.reply(message);

    } catch (e) {
        console.error(e);
        return m.reply('Terjadi kesalahan sistem saat mengecek API key: ' + e.message);
    }
};

handler.help = ['checkapi', 'api'];
handler.command = ['checkapi', 'checkkey', 'api', 'chk'];
handler.owner = true;

export default handler;