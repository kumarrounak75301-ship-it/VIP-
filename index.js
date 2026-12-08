import 'dotenv/config';
import { Telegraf, Markup } from 'telegraf';
import fetch from 'node-fetch';
import {
  connectDb, upsertNumber, findNumber, listNumbers,
  distinctIso, deleteByIso, trafficByService, upsertUser, listUsers, countAll,
  setNumberOwner, getLastMessage, setLastMessage,
} from './db.js';
import { tg, btn, appEmoji, countryName } from './emoji.js';
import { mainKeyboard, adminKeyboard, deleteCountriesKeyboard } from './keyboard.js';
import {
  sendRich, sendRichNoDelete, welcomeHtml, otpReceivedHtml, numbersTableHtml,
  serviceSelectHtml, countrySelectHtml, noNumbersHtml, helpHtml,
} from './rich.js';
import { allJoined, joinKeyboard } from './force.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
const API_KEY   = process.env.OTP_API_KEY;
const API_URL   = process.env.OTP_API_URL || 'https://numberpanel.tech/api/otp';
const GROUP_ID  = process.env.OTP_GROUP_ID;
const ADMINS    = (process.env.ADMIN_IDS || '').split(',').map(s => Number(s.trim())).filter(Boolean);

console.log('===== CONFIG CHECK =====');
console.log('BOT_TOKEN set:', !!BOT_TOKEN);
console.log('OTP_API_KEY set:', !!API_KEY, API_KEY ? `(starts: ${API_KEY.slice(0, 12)}...)` : '');
console.log('OTP_API_URL:', API_URL);
console.log('OTP_GROUP_ID:', GROUP_ID);
console.log('ADMIN_IDS:', ADMINS);
console.log('========================');

if (!BOT_TOKEN) { console.error('BOT_TOKEN missing'); process.exit(1); }
if (!API_KEY)   { console.error('OTP_API_KEY missing'); process.exit(1); }

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT]', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED]', String(reason).slice(0, 200));
});

const bot = new Telegraf(BOT_TOKEN, { handlerTimeout: 90_000 });
bot.catch((err, ctx) => {
  console.error('[BOT ERROR]', ctx.updateType, '|', err.message);
});

const session = new Map();
let _botUsername = '';

function safe(handler) {
  return async (ctx, next) => {
    try {
      return await handler(ctx, next);
    } catch (e) {
      console.error('[HANDLER ERROR]', e.message);
      try { await ctx.reply('⚠️ Error. Try again.'); } catch {}
    }
  };
}

async function gate(ctx) {
  if (await allJoined(ctx)) return true;
  await ctx.replyWithHTML(
    `${tg('shield')} <b>Join required</b>\n\nJoin all 4 channels, then press Verify.`,
    { reply_markup: joinKeyboard() }
  );
  return false;
}

/* -------- COMMANDS -------- */

bot.start(safe(async (ctx) => {
  if (!(await gate(ctx))) return;
  await upsertUser(ctx.from.id, true);
  const stats = await countAll();
  await sendRich(BOT_TOKEN, ctx.chat.id, welcomeHtml(stats), { reply_markup: mainKeyboard() });
}));

bot.action('verify', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!(await allJoined(ctx))) return ctx.reply('❌ Not joined yet.');
  await upsertUser(ctx.from.id, true);
  await ctx.reply('✅ Verified successfully!\n/start now');
}));

bot.hears('❓ HELP', safe(async (ctx) => {
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

bot.command('help', safe(async (ctx) => {
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

bot.action('help', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await sendRich(BOT_TOKEN, ctx.chat.id, helpHtml(), { reply_markup: mainKeyboard() });
}));

/* -------- GET NUMBER flow -------- */

bot.action('get_num', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const db = await listNumbers({ received: false });
  if (!db.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml('any', ''));

  const svcMap = {};
  for (const n of db) {
    const s = n.service || 'any';
    svcMap[s] = (svcMap[s] || 0) + 1;
  }

  const services = Object.entries(svcMap).map(([service, count]) => ({
    service,
    count,
    emojiKey: pickServiceEmoji(service),
    style: pickServiceStyle(service),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, serviceSelectHtml(services));
}));

bot.action(/^svc:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service);

  if (!rows.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, ''));

  const isoMap = {};
  for (const n of rows) {
    const c = (n.iso || '??').toUpperCase();
    isoMap[c] = (isoMap[c] || 0) + 1;
  }

  const countries = Object.entries(isoMap).map(([iso, count]) => ({
    iso, count, name: countryName(iso),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, countrySelectHtml(service, countries));
}));

bot.action(/^ctry:([^:]+):(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const iso = ctx.match[2];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso);

  if (!rows.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, iso));
  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(rows, service, iso));
}));

/* -------- PICK -------- */
bot.action(/^pick:([^:]+):([^:]+):(.+)$/, safe(async (ctx) => {
  const service = ctx.match[1];
  const iso = ctx.match[2];
  const num = ctx.match[3];
  const userId = ctx.from.id;

  await setNumberOwner(num, userId);
  await upsertNumber({ number: num, picked: true });
  console.log('[pick]', num, '→ user', userId);

  await ctx.answerCbQuery(
    `✅ ${num} selected!\nWait for OTP in your DM.`,
    { show_alert: true }
  ).catch(() => {});

  // Show NEW numbers — exclude picked one
  const all = (await listNumbers({ received: false }))
    .filter(n =>
      (n.service || 'any') === service &&
      (n.iso || '??').toUpperCase() === iso &&
      n.number !== num
    );

  const shuffled = all.sort(() => Math.random() - 0.5);
  const newFour = shuffled.slice(0, 4);

  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(newFour, service, iso, num));
}));

/* -------- ADD COUNTRY -------- */
bot.action(/^add_cc:([^:]+):([^:]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service);

  const isoMap = {};
  for (const n of rows) {
    const c = (n.iso || '??').toUpperCase();
    isoMap[c] = (isoMap[c] || 0) + 1;
  }

  const countries = Object.entries(isoMap).map(([i, count]) => ({
    iso: i, count, name: countryName(i),
  }));

  await sendRich(BOT_TOKEN, ctx.chat.id, countrySelectHtml(service, countries));
}));

/* -------- CHANGE NUMBER -------- */
bot.action(/^change:([^:]+):([^:]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const service = ctx.match[1];
  const iso = ctx.match[2];

  const all = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso);

  if (!all.length) return sendRich(BOT_TOKEN, ctx.chat.id, noNumbersHtml(service, iso));

  const shuffled = all.sort(() => Math.random() - 0.5);
  const newFour = shuffled.slice(0, 4);

  console.log('[change] New 4:', newFour.map(x => x.number).join(', '));
  await sendRich(BOT_TOKEN, ctx.chat.id, numbersTableHtml(newFour, service, iso));
}));

/* -------- COPY ALL -------- */
bot.action(/^copy_all:([^:]+):([^:]+)$/, safe(async (ctx) => {
  const service = ctx.match[1];
  const iso = ctx.match[2];

  const rows = (await listNumbers({ received: false }))
    .filter(n => (n.service || 'any') === service && (n.iso || '??').toUpperCase() === iso)
    .slice(0, 4);

  if (!rows.length) {
    return ctx.answerCbQuery('No numbers to copy', { show_alert: true }).catch(() => {});
  }

  const text = rows.map(r => r.number).join('\n');
  await ctx.answerCbQuery(`📋 Numbers:\n${text}`, { show_alert: true }).catch(() => {});
}));

bot.action('back_main', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const stats = await countAll();
  await sendRich(BOT_TOKEN, ctx.chat.id, welcomeHtml(stats), { reply_markup: mainKeyboard() });
}));

bot.action(/^copy_otp:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery(`OTP: ${ctx.match[1]}`, { show_alert: true }).catch(() => {});
}));

bot.action('dev', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('crown')} Credit · Owner</h1><p>Credit: <b>VIP OTP</b></p><p>Owner: <b>@VIP_Pannel_channel</b></p>`);
}));

bot.action('traffic', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  const agg = await trafficByService();
  const rows = agg.map(a =>
    `<tr><td>${appEmoji(a._id)} ${a._id || 'any'}</td><td>${a.count}</td></tr>`).join('');
  await sendRich(BOT_TOKEN, ctx.chat.id,
    `<h1>${tg('fire')} Traffic Overview</h1><table bordered striped><tr><th>App</th><th>OTPs</th></tr>${rows}</table>`);
}));

/* -------- ADMIN -------- */

bot.action('admin', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return ctx.reply('❌ Not admin.');
  await ctx.reply('⚙️ Admin Panel', adminKeyboard());
}));

bot.action('adm_broadcast', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  session.set(ctx.from.id, { awaiting: 'broadcast' });
  await ctx.reply('📢 Send the broadcast text.');
}));

bot.action('adm_add', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  session.set(ctx.from.id, { awaiting: 'add' });
  await ctx.reply(
    '➕ *ADD PHONE NUMBERS*\n\n' +
    'Send one number per line or upload a .txt file.\n' +
    'I will detect each number’s country automatically, show you the detected countries, then ask you to choose the service for this batch.\n\n' +
    'Use international format with country code, e.g. +2348012345678.\n' +
    'No service or country code needs to be entered separately.',
    { parse_mode: 'Markdown' }
  );
}));

bot.action('adm_del', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const isos = await distinctIso();
  if (!isos.length) return ctx.reply('No countries to delete.');
  await ctx.reply('🗑 Select country:', deleteCountriesKeyboard(isos));
}));

bot.action(/^del_c:(.+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const iso = ctx.match[1];
  const n = await deleteByIso(iso);
  await ctx.reply(`🗑 Deleted ${n} numbers for ${iso}.`);
}));

bot.action('adm_back', safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.editMessageReplyMarkup(adminKeyboard().reply_markup);
}));

/* -------- TEXT INPUT -------- */
bot.on('text', safe(async (ctx) => {
  const s = session.get(ctx.from.id);
  if (!s || !ADMINS.includes(ctx.from.id)) return;

  if (s.awaiting === 'broadcast') {
    const users = (await listUsers()).filter(u => u.joined);
    let sent = 0;
    for (const u of users) {
      try { await ctx.telegram.sendMessage(u.tgId, ctx.message.text); sent++; } catch {}
    }
    session.delete(ctx.from.id);
    return ctx.reply(`📢 Sent to ${sent}/${users.length}.`);
  }

  if (s.awaiting === 'add') {
    const parsed = parsePendingNumbers(ctx.message.text);
    if (!parsed.numbers.length) {
      return ctx.reply('❌ I could not detect valid international phone numbers. Send numbers with country codes, one per line.');
    }
    session.set(ctx.from.id, { awaiting: 'choose_service', pendingNumbers: parsed.numbers });
    return ctx.reply(
      formatDetectedCountries(parsed),
      { parse_mode: 'Markdown', ...serviceChoiceKeyboard() }
    );
  }
}));

/* -------- FILE INPUT -------- */
bot.on('document', safe(async (ctx) => {
  if (!ADMINS.includes(ctx.from.id)) return;
  const s = session.get(ctx.from.id);
  if (!s || s.awaiting !== 'add') return;

  try {
    const link = await ctx.telegram.getFileLink(ctx.message.document.file_id);
    const res = await fetch(link.href);
    const text = await res.text();

    console.log('[document] size:', text.length);
    console.log('[document] sample:', text.slice(0, 200).replace(/\n/g, ' | '));

    const parsed = parsePendingNumbers(text);
    if (!parsed.numbers.length) {
      session.delete(ctx.from.id);
      return ctx.reply('❌ No valid international phone numbers were found in that file. Include country codes, e.g. +2348012345678.');
    }
    session.set(ctx.from.id, { awaiting: 'choose_service', pendingNumbers: parsed.numbers });
    return ctx.reply(
      formatDetectedCountries(parsed),
      { parse_mode: 'Markdown', ...serviceChoiceKeyboard() }
    );
  } catch (e) {
    console.error('[document]', e.message);
    session.delete(ctx.from.id);
    return ctx.reply('❌ File error: ' + e.message);
  }
}));

/* -------- PARSE UPLOAD, DETECT COUNTRY, THEN ASK SERVICE -------- */
function parsePendingNumbers(text) {
  const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const numbers = [];
  let skipped = 0;

  for (const line of lines) {
    // Accept plain numbers and common CSV/space-separated rows; only the first
    // field is treated as the phone number.
    const candidate = (line.split(/[,;|\t\s]+/)[0] || '').trim();
    const number = candidate.replace(/[^\d]/g, '');
    if (number.length < 7 || number.length > 15) { skipped++; continue; }

    const iso = detectIso(number).toUpperCase();
    if (iso === '??') { skipped++; continue; }
    numbers.push({ number, iso });
  }

  // Remove duplicates within the uploaded batch.
  const unique = [...new Map(numbers.map(x => [x.number, x])).values()];
  return { numbers: unique, skipped: skipped + (numbers.length - unique.length) };
}

function formatDetectedCountries(parsed) {
  const counts = {};
  for (const item of parsed.numbers) counts[item.iso] = (counts[item.iso] || 0) + 1;
  const countryLines = Object.entries(counts).map(([iso, count]) =>
    `• ${countryName(iso)} (${iso}): ${count}`
  );
  return [
    '🌍 *COUNTRY DETECTION COMPLETE*',
    '',
    `📱 Valid numbers: *${parsed.numbers.length}*`,
    `⚠️ Skipped lines: *${parsed.skipped}*`,
    '',
    '*Detected countries:*',
    ...countryLines,
    '',
    '👇 *Owner: choose the service for these numbers.*'
  ].join('\n');
}

function serviceChoiceKeyboard() {
  const services = [
    ['WhatsApp', 'whatsapp'], ['Telegram', 'telegram'],
    ['Instagram', 'instagram'], ['Facebook', 'facebook'],
    ['Google', 'google'], ['TikTok', 'tiktok'],
    ['Other', 'other'], ['Cancel', 'cancel']
  ];
  const rows = [];
  for (let i = 0; i < services.length; i += 2) {
    rows.push(services.slice(i, i + 2).map(([label, key]) =>
      Markup.button.callback(label === 'Cancel' ? '❌ Cancel' : label, `adm_service:${key}`)
    ));
  }
  return { reply_markup: Markup.inlineKeyboard(rows).reply_markup };
}

bot.action(/^adm_service:([a-z0-9_]+)$/, safe(async (ctx) => {
  await ctx.answerCbQuery().catch(() => {});
  if (!ADMINS.includes(ctx.from.id)) return;
  const pending = session.get(ctx.from.id);
  if (!pending || pending.awaiting !== 'choose_service') {
    return ctx.reply('⚠️ No pending number upload. Please upload the numbers again.');
  }
  const service = ctx.match[1];
  if (service === 'cancel') {
    session.delete(ctx.from.id);
    return ctx.reply('❌ Number upload cancelled. Nothing was added.');
  }

  let added = 0;
  let skipped = 0;
  for (const item of pending.pendingNumbers) {
    try {
      await upsertNumber({ number: item.number, iso: item.iso.toLowerCase(), service });
      added++;
    } catch (e) {
      console.error('[add number]', e.message);
      skipped++;
    }
  }
  session.delete(ctx.from.id);
  return ctx.reply(
    `✅ *NUMBERS ADDED*\n\n` +
    `📱 Added: *${added}*\n` +
    `⚠️ Failed: *${skipped}*\n` +
    `🌐 Service: *${service.toUpperCase()}*`,
    { parse_mode: 'Markdown' }
  );
}));

/* -------- AUTO ISO DETECT -------- */
function detectIso(number) {
  const n = String(number).replace(/\D/g, '');
  const map = {
    '1': 'us', '7': 'ru', '20': 'eg', '27': 'za', '30': 'gr', '31': 'nl',
    '32': 'be', '33': 'fr', '34': 'es', '36': 'hu', '39': 'it', '40': 'ro',
    '41': 'ch', '43': 'at', '44': 'gb', '45': 'dk', '46': 'se', '47': 'no',
    '48': 'pl', '49': 'de', '51': 'pe', '52': 'mx', '53': 'cu', '54': 'ar',
    '55': 'br', '56': 'cl', '57': 'co', '58': 've', '60': 'my', '61': 'au',
    '62': 'id', '63': 'ph', '64': 'nz', '65': 'sg', '66': 'th', '81': 'jp',
    '82': 'kr', '84': 'vn', '86': 'cn', '90': 'tr', '91': 'in', '92': 'pk',
    '93': 'af', '94': 'lk', '95': 'mm', '98': 'ir',
    '211': 'ss', '212': 'ma', '213': 'dz', '216': 'tn', '218': 'ly',
    '220': 'gm', '221': 'sn', '222': 'mr', '223': 'ml', '224': 'gn',
    '225': 'ci', '226': 'bf', '227': 'ne', '228': 'tg', '229': 'bj',
    '230': 'mu', '231': 'lr', '232': 'sl', '233': 'gh', '234': 'ng',
    '235': 'td', '236': 'cf', '237': 'cm', '238': 'cv', '239': 'st',
    '240': 'gq', '241': 'ga', '242': 'cg', '243': 'cd', '244': 'ao',
    '245': 'gw', '248': 'sc', '249': 'sd', '250': 'rw', '251': 'et',
    '252': 'so', '253': 'dj', '254': 'ke', '255': 'tz', '256': 'ug',
    '257': 'bi', '258': 'mz', '260': 'zm', '261': 'mg', '262': 're',
    '263': 'zw', '264': 'na', '265': 'mw', '266': 'ls', '267': 'bw',
    '268': 'sz', '269': 'km', '290': 'sh', '291': 'er', '297': 'aw',
    '298': 'fo', '299': 'gl',
    '350': 'gi', '351': 'pt', '352': 'lu', '353': 'ie', '354': 'is',
    '355': 'al', '356': 'mt', '357': 'cy', '358': 'fi', '359': 'bg',
    '370': 'lt', '371': 'lv', '372': 'ee', '373': 'md', '374': 'am',
    '375': 'by', '376': 'ad', '377': 'mc', '378': 'sm', '380': 'ua',
    '381': 'rs', '382': 'me', '383': 'xk', '385': 'hr', '386': 'si',
    '387': 'ba', '389': 'mk',
    '420': 'cz', '421': 'sk', '423': 'li',
    '500': 'fk', '501': 'bz', '502': 'gt', '503': 'sv', '504': 'hn',
    '505': 'ni', '506': 'cr', '507': 'pa', '508': 'pm', '509': 'ht',
    '590': 'gp', '591': 'bo', '592': 'gy', '593': 'ec', '594': 'gf',
    '595': 'py', '596': 'mq', '597': 'sr', '598': 'uy', '599': 'cw',
    '670': 'tl', '673': 'bn', '674': 'nr', '675': 'pg', '676': 'to',
    '677': 'sb', '678': 'vu', '679': 'fj', '680': 'pw', '681': 'wf',
    '682': 'ck', '683': 'nu', '685': 'ws', '686': 'ki', '687': 'nc',
    '688': 'tv', '689': 'pf', '690': 'tk', '691': 'fm', '692': 'mh',
    '850': 'kp', '852': 'hk', '853': 'mo', '855': 'kh', '856': 'la',
    '880': 'bd', '886': 'tw',
    '960': 'mv', '961': 'lb', '962': 'jo', '963': 'sy', '964': 'iq',
    '965': 'kw', '966': 'sa', '967': 'ye', '968': 'om', '970': 'ps',
    '971': 'ae', '972': 'il', '973': 'bh', '974': 'qa', '975': 'bt',
    '976': 'mn', '977': 'np',
    '992': 'tj', '993': 'tm', '994': 'az', '995': 'ge', '996': 'kg',
    '998': 'uz',
  };

  for (const len of [3, 2, 1]) {
    const prefix = n.slice(0, len);
    if (map[prefix]) return map[prefix];
  }
  return '??';
}

/* -------- PANEL POLLER -------- */

async function fetchFromPanel(count = 50) {
  const sep = API_URL.includes('?') ? '&' : '?';
  const url = `${API_URL}${sep}count=${count}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${API_KEY}`,
        'Accept': 'application/json',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Panel HTTP ${res.status}: ${t.slice(0, 200)}`);
    }

    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error('Panel response not JSON'); }

    let list = [];
    if (Array.isArray(data)) list = data;
    else if (Array.isArray(data.numbers)) list = data.numbers;
    else if (Array.isArray(data.data)) list = data.data;
    else if (Array.isArray(data.otps)) list = data.otps;
    else if (Array.isArray(data.result)) list = data.result;

    return list;
  } finally {
    clearTimeout(timeout);
  }
}

async function pollPanel() {
  console.log('[pollPanel] LOOP STARTED');
  let cycle = 0;
  let consecutiveErrors = 0;

  while (true) {
    cycle++;
    try {
      const list = await fetchFromPanel(50);
      consecutiveErrors = 0;

      if (cycle % 12 === 0) {
        console.log(`[pollPanel] Cycle #${cycle} — got ${list.length} items`);
      }

      for (const n of list) {
        try {
          let service, number, sms, countryRaw;

          if (Array.isArray(n)) {
            service    = n[0];
            number     = n[1];
            sms        = n[2];
            countryRaw = n[4];
          } else if (typeof n === 'object' && n !== null) {
            service    = n.service || n.app || 'any';
            number     = n.number || n.phone || '';
            sms        = n.sms || n.message || n.text || '';
            countryRaw = n.country || n.iso || '';
          } else continue;

          if (!number || !sms) continue;

          const otp = extractOtp(sms);
          if (!otp) continue;

          const iso = countryNameToIso(countryRaw);
          const dup = await findNumber({ number: String(number), otp });
          if (dup) continue;

          const existing = await findNumber({ number: String(number) });
          const previousOwner = existing ? existing.ownerId : undefined;

          console.log('[pollPanel] NEW OTP →', {
            number: String(number), otp, iso, service, owner: previousOwner || 'NONE'
          });

          const row = await upsertNumber({
            number: String(number),
            iso,
            service: service || 'any',
            otp,
            received: true,
            ownerId: previousOwner,
          });

          row.sms = sms;
          row.ownerId = previousOwner;

          await broadcastOtp(row);
        } catch (innerErr) {
          console.error('[pollPanel] Item error:', innerErr.message);
        }
      }
    } catch (e) {
      consecutiveErrors++;
      console.error(`[pollPanel] Cycle #${cycle} ERROR (${consecutiveErrors}):`, e.message);

      if (consecutiveErrors > 5) {
        console.log('[pollPanel] Backoff 60s');
        await new Promise(r => setTimeout(r, 60000));
        consecutiveErrors = 0;
        continue;
      }
    }

    await new Promise(r => setTimeout(r, 10000));
  }
}

function extractOtp(sms) {
  if (!sms) return null;
  const text = String(sms);

  let m = text.match(/code[:\s]+([0-9][0-9\-\s]{2,15})/i);
  if (m) {
    const digits = m[1].replace(/\D/g, '');
    if (digits.length >= 3) return digits;
  }

  m = text.match(/OTP[:\s]+(?:is[:\s]+)?([0-9][0-9\-\s]{2,15})/i);
  if (m) {
    const digits = m[1].replace(/\D/g, '');
    if (digits.length >= 3) return digits;
  }

  const all = text.match(/\b[0-9]{3,10}\b/g);
  if (all && all.length) return all[all.length - 1];

  m = text.match(/\b([0-9]{2,4}-[0-9]{2,4}(?:-[0-9]{2,4})?)\b/);
  if (m) return m[1].replace(/\D/g, '');

  return null;
}

function countryNameToIso(name) {
  if (!name) return '??';
  const n = String(name).trim().toLowerCase();

  const map = {
    'nigeria': 'ng', 'indonesia': 'id', 'pakistan': 'pk', 'india': 'in',
    'usa': 'us', 'united states': 'us', 'united kingdom': 'gb', 'uk': 'gb',
    'bangladesh': 'bd', 'kenya': 'ke', 'armenia': 'am', 'madagascar': 'mg',
    'mali': 'ml', 'niger': 'ne', 'peru': 'pe', 'togo': 'tg', 'tunisia': 'tn',
    'egypt': 'eg', 'turkey': 'tr', 'russia': 'ru', 'china': 'cn', 'japan': 'jp',
    'germany': 'de', 'france': 'fr', 'italy': 'it', 'spain': 'es', 'brazil': 'br',
    'mexico': 'mx', 'canada': 'ca', 'australia': 'au', 'south africa': 'za',
    'ghana': 'gh', 'ethiopia': 'et', 'vietnam': 'vn', 'thailand': 'th',
    'philippines': 'ph', 'malaysia': 'my', 'singapore': 'sg',
    'saudi arabia': 'sa', 'uae': 'ae', 'united arab emirates': 'ae',
    'iraq': 'iq', 'iran': 'ir', 'israel': 'il', 'jordan': 'jo',
    'morocco': 'ma', 'algeria': 'dz', 'libya': 'ly', 'sudan': 'sd',
    'ukraine': 'ua', 'poland': 'pl', 'romania': 'ro', 'netherlands': 'nl',
    'belgium': 'be', 'sweden': 'se', 'norway': 'no', 'denmark': 'dk',
    'finland': 'fi', 'ireland': 'ie', 'portugal': 'pt', 'greece': 'gr',
    'switzerland': 'ch', 'austria': 'at', 'czechia': 'cz', 'czech republic': 'cz',
    'hungary': 'hu', 'bulgaria': 'bg', 'croatia': 'hr', 'serbia': 'rs',
    'slovakia': 'sk', 'slovenia': 'si', 'lithuania': 'lt', 'latvia': 'lv',
    'estonia': 'ee', 'belarus': 'by', 'moldova': 'md', 'albania': 'al',
    'afghanistan': 'af', 'nepal': 'np', 'sri lanka': 'lk', 'myanmar': 'mm',
    'cambodia': 'kh', 'laos': 'la', 'mongolia': 'mn', 'kazakhstan': 'kz',
    'uzbekistan': 'uz', 'kyrgyzstan': 'kg', 'tajikistan': 'tj',
    'turkmenistan': 'tm', 'georgia': 'ge', 'azerbaijan': 'az',
    'syria': 'sy', 'lebanon': 'lb', 'yemen': 'ye', 'oman': 'om',
    'kuwait': 'kw', 'qatar': 'qa', 'bahrain': 'bh', 'cyprus': 'cy',
    'south korea': 'kr', 'north korea': 'kp', 'taiwan': 'tw', 'hong kong': 'hk',
    'new zealand': 'nz', 'argentina': 'ar', 'chile': 'cl', 'colombia': 'co',
    'venezuela': 've', 'ecuador': 'ec', 'bolivia': 'bo', 'paraguay': 'py',
    'uruguay': 'uy', 'cuba': 'cu', 'jamaica': 'jm', 'haiti': 'ht',
    'dominican republic': 'do', 'guatemala': 'gt', 'honduras': 'hn',
    'el salvador': 'sv', 'nicaragua': 'ni', 'costa rica': 'cr',
    'panama': 'pa', 'trinidad and tobago': 'tt',
    'uganda': 'ug', 'tanzania': 'tz', 'rwanda': 'rw', 'zambia': 'zm',
    'zimbabwe': 'zw', 'mozambique': 'mz', 'angola': 'ao', 'cameroon': 'cm',
    'senegal': 'sn', 'ivory coast': 'ci', 'burkina faso': 'bf',
    'benin': 'bj', 'chad': 'td', 'south sudan': 'ss', 'eritrea': 'er',
    'djibouti': 'dj', 'somalia': 'so', 'mauritius': 'mu', 'seychelles': 'sc',
    'botswana': 'bw', 'namibia': 'na', 'lesotho': 'ls', 'eswatini': 'sz',
    'malawi': 'mw',
  };

  return map[n] || name.slice(0, 2).toLowerCase();
}

/* -------- BROADCAST OTP -------- */
async function broadcastOtp(row) {
  const html = otpReceivedHtml(row);
  console.log('[broadcast] Number:', row.number, '| owner:', row.ownerId || 'NONE');

  if (GROUP_ID) {
    try {
      const r = await sendRichNoDelete(BOT_TOKEN, GROUP_ID, html);
      console.log('[broadcast] → Group', GROUP_ID, ':', r.ok ? 'OK' : 'FAIL');
    } catch (e) {
      console.error('[broadcast] Group error:', e.message);
    }
  }

  if (row.ownerId) {
    if (ADMINS.includes(Number(row.ownerId))) {
      console.log('[broadcast] Owner is admin — skip DM');
      return;
    }
    try {
      const r = await sendRichNoDelete(BOT_TOKEN, row.ownerId, html);
      console.log('[broadcast] → Owner DM', row.ownerId, ':', r.ok ? 'OK' : 'FAIL');
    } catch (e) {
      console.error('[broadcast] Owner DM error:', e.message);
    }
  } else {
    console.log('[broadcast] No owner — group only');
  }
}

function pickServiceEmoji(service) {
  const s = String(service || '').toLowerCase();
  if (s.includes('whatsapp'))  return 'whatsapp';
  if (s.includes('telegram'))  return 'telegram';
  if (s.includes('instagram')) return 'instagram';
  if (s.includes('facebook'))  return 'facebook';
  if (s.includes('twitter') || s === 'x') return 'twitter';
  if (s.includes('tiktok'))    return 'tiktok';
  if (s.includes('google'))    return 'google';
  return 'bolt';
}

function pickServiceStyle(service) {
  const s = String(service || '').toLowerCase();
  if (s.includes('whatsapp'))  return 'success';
  if (s.includes('telegram'))  return 'primary';
  if (s.includes('instagram')) return 'danger';
  return 'primary';
}

/* -------- KEEP-ALIVE -------- */
async function keepAlive() {
  while (true) {
    try { await bot.telegram.getMe(); } catch (e) {
      console.error('[keepAlive]', e.message);
    }
    await new Promise(r => setTimeout(r, 5 * 60 * 1000));
  }
}

/* -------- LAUNCH -------- */
(async () => {
  try {
    console.log('[launch] Connecting db...');
    await connectDb();

    console.log('[launch] Getting bot info...');
    const me = await bot.telegram.getMe();
    _botUsername = me.username;
    console.log('[launch] Bot username:', me.username);

    console.log('[launch] Starting polling...');
    bot.launch();

    await new Promise(r => setTimeout(r, 3000));

    console.log('[bot] launched as @' + me.username);
    console.log('[bot] polling active');

    keepAlive();
    pollPanel();
  } catch (e) {
    console.error('[FATAL]', e.message);
    setTimeout(() => process.exit(1), 15000);
  }
})();

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
