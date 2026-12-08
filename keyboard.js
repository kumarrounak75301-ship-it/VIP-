import { Markup } from 'telegraf';

export function mainKeyboard() {
  return Markup.keyboard([
    ['🔢 GET NUMBER', '👨‍💻 DEVELOPER'],
    ['🔥 TOP APPS', '📊 TRAFFIC'],
    ['❓ HELP', '⚙️ ADMIN PANEL'],
  ]).resize();
}

export function adminKeyboard() {
  return Markup.inlineKeyboard([
    [ Markup.button.callback('📢 Broadcast', 'adm_broadcast') ],
    [ Markup.button.callback('➕ Add Numbers', 'adm_add') ],
    [ Markup.button.callback('🗑 Delete Numbers', 'adm_del') ],
  ]);
}

export function deleteCountriesKeyboard(countries) {
  const rows = [];
  for (const c of countries) {
    rows.push([ Markup.button.callback(`🗑 ${c}`, `del_c:${c}`) ]);
  }
  rows.push([ Markup.button.callback('⬅️ Back', 'adm_back') ]);
  return Markup.inlineKeyboard(rows);
}
