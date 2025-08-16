const { Telegraf } = require('telegraf');
const axios = require('axios');
const cheerio = require('cheerio');
const cron = require('node-cron');

// === НАСТРОЙКИ ===
const BOT_TOKEN = '8262144173:AAFMw-xRs7-u2MVtA8SRepgqiSPnczK1mUU'; // ← замени
const SUBSCRIBERS = new Set();
SUBSCRIBERS.add(756411743); // ← твой chat_id

const LIVE_URL = 'https://www.sofascore.com';
const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
};

// Храним обработанные голы и статистику
const processedGoals = new Set();
const dailyStats = {
    totalEarlyGoals: 0,
    goalList: [], // [{ home, away, scorer, minute, score, time }]
    lastReset: new Date().toDateString()
};

// === TELEGRAM БОТ ===
const bot = new Telegraf(BOT_TOKEN);

bot.start((ctx) => {
    const id = ctx.from.id;
    SUBSCRIBERS.add(id);
    ctx.reply(
        '✅ Привет! Я отслеживаю голы до 15-й минуты.\n\n' +
        '• Присылаю уведомление при каждом таком голе\n' +
        '• В 23:59 — статистика за день\n\n' +
        '• /status — проверить работу\n' +
        '• /stop — отписаться'
    );
});

bot.command('status', (ctx) => {
    ctx.reply(`✅ Работаю. Сегодня уже ${dailyStats.totalEarlyGoals} голов до 15’.`);
});

bot.command('stop', (ctx) => {
    SUBSCRIBERS.delete(ctx.from.id);
    ctx.reply('❌ Ты отписан.');
});

// === СБОР СТАТИСТИКИ ПО ГОЛАМ ===
function addEarlyGoal(home, away, scorer, minute, score, gameTime) {
    const entry = {
        home,
        away,
        scorer,
        minute,
        score,
        time: gameTime
    };

    dailyStats.goalList.push(entry);
    dailyStats.totalEarlyGoals += 1;

    console.log(`🎯 Гол до 15’: ${scorer} (${minute}’) — ${home} vs ${away}`);
}

// === ОТПРАВКА ОТЧЁТА В 23:59 ===
cron.schedule('59 23 * * *', () => {
    console.log('📊 Отправляю дневной отчёт...');

    if (dailyStats.totalEarlyGoals === 0) {
        sendMessageToAll(
            '📉 <b>Статистика за день</b>\n\n' +
            'Сегодня не было голов до 15-й минуты.\n' +
            'Будем ждать завтра!'
        );
    } else {
        let report = `📊 <b>Статистика за ${new Date().toLocaleDateString()}</b>\n\n`;
        report += `🎯 <b>Голов до 15-й минуты:</b> <code>${dailyStats.totalEarlyGoals}</code>\n\n`;

        dailyStats.goalList.forEach((goal, i) => {
            report += `${i + 1}. ⚽️ <b>${goal.scorer}</b> (${goal.minute}’)\n`;
            report += `   ${goal.home} vs ${goal.away} — ${goal.score} (на ${goal.time})\n\n`;
        });

        report += `🔚 Всего матчей с ранними голами: ${dailyStats.totalEarlyGoals}`;

        sendMessageToAll(report);
    }

    // Сброс статистики на следующий день
    resetDailyStats();
});

function resetDailyStats() {
    dailyStats.totalEarlyGoals = 0;
    dailyStats.goalList = [];
    dailyStats.lastReset = new Date().toDateString();
    console.log('✅ Статистика сброшена');
}

function sendMessageToAll(text, options = {}) {
    for (const chatId of SUBSCRIBERS) {
        bot.telegram.sendMessage(chatId, text, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...options
        }).catch(err => {
            console.error(`Ошибка отправки ${chatId}:`, err.message);
        });
    }
}

// === ПАРСИНГ SOFASCORE ===
async function checkLiveMatches() {
    try {
        const response = await axios.get(LIVE_URL, { headers: HEADERS, timeout: 10000 });
        const $ = cheerio.load(response.data);

        $('div[id^="live-match"]').each((i, matchEl) => {
            const $match = $(matchEl);
            const homeTeam = $match.find('[data-testid="home-team-name"]').text().trim();
            const awayTeam = $match.find('[data-testid="away-team-name"]').text().trim();
            const scoreHome = $match.find('[data-testid="home-team-score"]').text().trim();
            const scoreAway = $match.find('[data-testid="away-team-score"]').text().trim();
            const gameTimeText = $match.find('[data-testid="match-status"]').text().trim();

            if (!gameTimeText || !gameTimeText.includes("'")) return;

            const currentMinuteMatch = gameTimeText.match(/(\d+)/);
            if (!currentMinuteMatch) return;
            const currentMinute = parseInt(currentMinuteMatch[1], 10);
            if (currentMinute > 15) return;

            $match.find('[data-testid="event"]').each((i, eventEl) => {
                const $event = $(eventEl);
                const eventType = $event.find('[data-testid="event-type"]').text().trim();
                const playerName = $event.find('[data-testid="player-name"]').text().trim();
                const eventMinuteText = $event.find('[data-testid="event-minute"]').text().trim();

                if (eventType !== 'G' && eventType !== 'OG') return;

                const goalMinuteMatch = eventMinuteText.match(/(\d+)/);
                if (!goalMinuteMatch) return;
                const goalMinute = parseInt(goalMinuteMatch[1], 10);
                if (goalMinute > 15) return;

                const eventId = `${homeTeam}-vs-${awayTeam}-${goalMinute}-${playerName}`;
                if (processedGoals.has(eventId)) return;
                processedGoals.add(eventId);

                const isOwnGoal = eventType === 'OG';
                const scoringTeam = isOwnGoal
                    ? (playerName.includes(awayTeam) ? homeTeam : awayTeam)
                    : (playerName.includes(homeTeam) ? homeTeam : awayTeam);
                const goalType = isOwnGoal ? ' (автогол)' : '';
                const finalScore = `${scoreHome}:${scoreAway}`;

                // 🚨 Отправляем уведомление
                const alertMsg = `
🚨 <b>ГОЛ ДО 15-Й МИНУТЫ!</b>

⚽️ <b>${scoringTeam}</b> забила на ${goalMinute}’
🎯 Счёт: <code>${finalScore}</code>
👥 ${homeTeam} vs ${awayTeam}
👤 ${playerName}${goalType}

⏱ Время матча: ${gameTimeText}
                `.trim();

                sendMessageToAll(alertMsg);

                // Добавляем в статистику
                addEarlyGoal(homeTeam, awayTeam, playerName, goalMinute, finalScore, gameTimeText);
            });
        });
    } catch (error) {
        console.error('Ошибка парсинга:', error.message);
    }
}

// === ЗАПУСК ===
async function startBot() {
    await bot.launch();
    console.log('✅ Бот запущен. Отслеживаю ранние голы...');

    // Проверяем каждые 90 секунд
    setInterval(checkLiveMatches, 90000);

    // Проверка при старте
    await checkLiveMatches();
}

startBot();

process.on('SIGINT', () => bot.stop('SIGINT'));
process.on('SIGTERM', () => bot.stop('SIGTERM'));