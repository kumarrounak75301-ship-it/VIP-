export const CHANNELS = [
  { id: '@Akatsuki_emp', title: 'Akatsuki Emp', url: 'https://t.me/Akatsuki_emp' },
  { id: '@VIP_DISCUSSION', title: 'VIP Discussion', url: 'https://t.me/VIP_DISCUSSION' },
  { id: '@VIP_L00TS', title: 'VIP Loots', url: 'https://t.me/VIP_L00TS' },
  { id: '@VIP_Pannel_channel', title: 'VIP Panel', url: 'https://t.me/VIP_Pannel_channel' },
];

export const GROUP = {
  id: '@VIP_Pannel_channel',
  title: 'VIP Panel',
  url: 'https://t.me/VIP_Pannel_channel',
};

export async function isMember(ctx, id) {
  try {
    const m = await ctx.telegram.getChatMember(id, ctx.from.id);
    return ['creator', 'administrator', 'member', 'restricted'].includes(m.status);
  } catch {
    return false;
  }
}

export async function allJoined(ctx) {
  for (const c of CHANNELS) {
    if (!(await isMember(ctx, c.id))) return false;
  }
  // GROUP same as last channel — already checked in loop if identical; keep explicit for API
  if (!(await isMember(ctx, GROUP.id))) return false;
  return true;
}

export function joinKeyboard() {
  const rows = CHANNELS.map((c) => [{ text: `📢 ${c.title}`, url: c.url }]);
  rows.push([{ text: '✅ I Joined — Verify', callback_data: 'verify' }]);
  return { inline_keyboard: rows };
}
