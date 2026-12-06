/* ============================================================
   KXSEBOT - All-in-one Discord bot
   Music • Moderation • Antinuke • Anti-raid • Anti-spam
   Tickets • Stickers • Join-to-Create • Logs
   ============================================================ */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const {
  Client, GatewayIntentBits, Partials, EmbedBuilder, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, AuditLogEvent,
  AttachmentBuilder, StringSelectMenuBuilder, MessageFlags,
} = require('discord.js');
const { Player, QueueRepeatMode } = require('discord-player');
const { DefaultExtractors } = require('@discord-player/extractor');
const { YoutubeiExtractor } = require('discord-player-youtubei');

try { process.env.FFMPEG_PATH = process.env.FFMPEG_PATH || require('ffmpeg-static'); } catch {}

const PREFIX = process.env.PREFIX || '*';
const DEFAULT_SONG = process.env.DEFAULT_SONG || 'lofi hip hop radio';
const BOT = 'Kxsebot';
const COLOR = 0x8b5cf6;
const EPH = MessageFlags.Ephemeral;

/* ---------------- Keep-alive web server (for free hosts) ---------------- */
http.createServer((_, r) => r.end(`${BOT} is online`)).listen(process.env.PORT || 3000);

/* ---------------- Tiny JSON database ---------------- */
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(path.join(DATA, 'stickers'), { recursive: true });
const DB_FILE = path.join(DATA, 'db.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch {}
let saveTimer;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => fs.writeFile(DB_FILE, JSON.stringify(db), () => {}), 500); };
const G = (id) => {
  const g = (db[id] ||= {});
  g.afk ||= {}; g.whitelist ||= []; g.stickers ||= {}; g.panels ||= {}; g.temp ||= {};
  g.inviters ||= {}; g.pendingBots ||= {}; g.approvedBots ||= [];
  g.antinuke ??= true; g.antiraid ??= true; g.antispam ??= true;
  return g;
};

/* ---------------- Style helpers ---------------- */
const emb = (title, desc) => new EmbedBuilder().setColor(COLOR).setTitle(title).setDescription(desc || null)
  .setFooter({ text: `${BOT} • Protection & Music` }).setTimestamp();
const okE = (d) => emb('✅ Success', d).setColor(0x22c55e);
const badE = (d) => emb('❌ Error', d).setColor(0xef4444);
const warnE = (t, d) => emb(t, d).setColor(0xf59e0b);
const ts = (ms, f = 'F') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not download that image.');
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = path.extname(new URL(url).pathname) || '.png';
  return { buf, ext };
}

/* ---------------- Client ---------------- */
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildInvites, GatewayIntentBits.GuildWebhooks,
  ],
  partials: [Partials.Message, Partials.Channel],
});
let player;

/* ---------------- Logging ---------------- */
const send = (guild, id, payload) => { const ch = id && guild.channels.cache.get(id); return ch?.send(payload).catch(() => {}); };
const logFull = (guild, title, desc, color = COLOR) => send(guild, G(guild.id).fullLogs, { embeds: [emb(title, desc).setColor(color)], allowedMentions: { parse: [] } });
const logBot = (guild, payload) => send(guild, G(guild.id).botLogs || G(guild.id).fullLogs, payload);

/* ============================================================
   COMMAND FRAMEWORK (every command works as /slash AND *prefix)
   ============================================================ */
const commands = new Map();
const def = (c) => commands.set(c.name, c);

function buildSlash(c) {
  const b = new SlashCommandBuilder().setName(c.name).setDescription(c.desc).setDMPermission(false);
  if (c.perm) b.setDefaultMemberPermissions(c.perm);
  for (const o of c.opts || []) {
    const fn = (x) => {
      x.setName(o.name).setDescription(o.desc || o.name).setRequired(!!o.req);
      if (o.choices) x.addChoices(...o.choices.map((v) => ({ name: v, value: v })));
      return x;
    };
    ({
      user: () => b.addUserOption(fn), string: () => b.addStringOption(fn), int: () => b.addIntegerOption(fn),
      role: () => b.addRoleOption(fn), channel: () => b.addChannelOption(fn), file: () => b.addAttachmentOption(fn),
    })[o.type]();
  }
  return b.toJSON();
}

function makeCtx(src, args, isSlash) {
  const c = {
    src, isSlash, args, guild: src.guild, member: src.member, user: src.member.user, channel: src.channel,
    async defer() { if (isSlash) await src.deferReply(); else await src.channel.sendTyping().catch(() => {}); },
    async reply(p) {
      if (isSlash) return src.deferred && !src.replied ? src.editReply(p) : src.replied ? src.followUp(p) : src.reply(p);
      return src.reply({ ...p, allowedMentions: { repliedUser: false, parse: [] } });
    },
    ok: (t) => c.reply({ embeds: [okE(t)] }),
    err: (t) => c.reply({ embeds: [badE(t)] }),
  };
  return c;
}

async function parsePrefixArgs(c, msg, tokens) {
  const args = {};
  for (const o of c.opts || []) {
    if (o.type === 'file') {
      const a = msg.attachments.first();
      if (a) args[o.name] = a; else if (o.req) return { err: `Attach an image for \`${o.name}\`.` };
      continue;
    }
    let tok = tokens.shift();
    if (o.type === 'string' && o.rest) { tok = [tok, ...tokens].filter((x) => x !== undefined).join(' ') || undefined; tokens.length = 0; }
    if (!tok) { if (o.req) return { err: `Missing \`${o.name}\`.` }; continue; }
    const id = tok.replace(/\D/g, '');
    let v;
    try {
      if (o.type === 'user') v = await client.users.fetch(id);
      else if (o.type === 'role') v = msg.guild.roles.cache.get(id);
      else if (o.type === 'channel') v = msg.guild.channels.cache.get(id);
      else if (o.type === 'int') v = parseInt(tok);
      else v = tok;
    } catch { v = null; }
    if (v == null || Number.isNaN(v)) { if (o.req) return { err: `Invalid \`${o.name}\`.` }; continue; }
    args[o.name] = v;
  }
  return { args };
}

const usage = (c) => `${PREFIX}${c.name} ${(c.opts || []).map((o) => (o.req ? `<${o.name}>` : `[${o.name}]`)).join(' ')}`.trim();

async function run(c, ctx) {
  try {
    if (c.perm && !ctx.member.permissions.has(c.perm)) return ctx.err('You do not have permission to use this command.');
    await c.run(ctx);
  } catch (e) {
    console.error(`[${c.name}]`, e);
    const m = /Missing|hierarchy|Permissions/i.test(e.message) ? 'I am missing permissions or my role is too low.' : e.message;
    ctx.err(m).catch(() => {});
  }
}

const canAct = (c, tm) => tm.id !== c.guild.ownerId && tm.id !== c.user.id &&
  (c.user.id === c.guild.ownerId || c.member.roles.highest.position > tm.roles.highest.position);

/* ============================================================
   COMMANDS
   ============================================================ */
def({ name: 'help', desc: 'Show all Kxsebot commands', async run(c) {
  const e = emb(`✨ ${BOT} — Command Menu`, `Prefix: \`${PREFIX}\` • Slash commands also work (/)`)
    .addFields(
      { name: '🎵 Music', value: '`join` `play` `skip` `stop` `leave`' },
      { name: '🔨 Moderation', value: '`ban` `kick` `mute` `unmute` `addrole` `removerole` `autorole`' },
      { name: '🛡️ Security', value: '`antinuke` `antiraid` `antispam` `whitelist`' },
      { name: '📜 Logs', value: '`setbotlogs` `setfulllogs` `viewprofile`' },
      { name: '🎙️ Voice Master', value: '`setjoin2create` `interface`' },
      { name: '🎫 Tickets', value: '`ticketpanel`' },
      { name: '🖼️ Stickers', value: '`stickeradd` `sticker` `stickerlist` `stickerremove`' },
      { name: '🧰 Utility', value: '`afk` `ping` `help`' },
    );
  c.reply({ embeds: [e] });
} });

def({ name: 'ping', desc: 'Check bot latency', run: (c) => c.reply({ embeds: [emb('🏓 Pong!', `Latency: **${client.ws.ping}ms**`)] }) });

def({ name: 'afk', desc: 'Set your AFK status', opts: [{ name: 'reason', type: 'string', rest: 1, desc: 'Why are you AFK?' }],
  async run(c) {
    G(c.guild.id).afk[c.user.id] = { reason: c.args.reason || 'AFK', since: Date.now() }; save();
    c.reply({ embeds: [emb('💤 AFK Enabled', `**${c.user.username}** is now AFK: ${c.args.reason || 'AFK'}`)] });
  } });

/* ---------- Moderation ---------- */
def({ name: 'ban', desc: 'Ban a user', perm: P.BanMembers,
  opts: [{ name: 'user', type: 'user', req: 1 }, { name: 'reason', type: 'string', rest: 1 }],
  async run(c) {
    const { user, reason = 'No reason provided' } = c.args;
    const tm = await c.guild.members.fetch(user.id).catch(() => null);
    if (tm && !canAct(c, tm)) return c.err('You cannot ban this member.');
    await c.guild.members.ban(user, { reason: `${c.user.tag}: ${reason}` });
    c.reply({ embeds: [okE(`🔨 **${user.tag}** was banned.\n**Reason:** ${reason}`)] });
  } });

def({ name: 'kick', desc: 'Kick a member', perm: P.KickMembers,
  opts: [{ name: 'user', type: 'user', req: 1 }, { name: 'reason', type: 'string', rest: 1 }],
  async run(c) {
    const { user, reason = 'No reason provided' } = c.args;
    const tm = await c.guild.members.fetch(user.id).catch(() => null);
    if (!tm) return c.err('That user is not in this server.');
    if (!canAct(c, tm)) return c.err('You cannot kick this member.');
    await tm.kick(`${c.user.tag}: ${reason}`);
    c.reply({ embeds: [okE(`👢 **${user.tag}** was kicked.\n**Reason:** ${reason}`)] });
  } });

def({ name: 'mute', desc: 'Timeout a member', perm: P.ModerateMembers,
  opts: [{ name: 'user', type: 'user', req: 1 }, { name: 'minutes', type: 'int', desc: 'Duration in minutes (default 10)' }, { name: 'reason', type: 'string', rest: 1 }],
  async run(c) {
    const tm = await c.guild.members.fetch(c.args.user.id).catch(() => null);
    if (!tm) return c.err('That user is not in this server.');
    if (!canAct(c, tm)) return c.err('You cannot mute this member.');
    const min = Math.min(Math.max(c.args.minutes || 10, 1), 40320);
    await tm.timeout(min * 60000, c.args.reason || 'Muted');
    c.reply({ embeds: [okE(`🔇 **${tm.user.tag}** muted for **${min} minute(s)**.`)] });
  } });

def({ name: 'unmute', desc: 'Remove a timeout', perm: P.ModerateMembers, opts: [{ name: 'user', type: 'user', req: 1 }],
  async run(c) {
    const tm = await c.guild.members.fetch(c.args.user.id).catch(() => null);
    if (!tm) return c.err('That user is not in this server.');
    await tm.timeout(null);
    c.ok(`🔊 **${tm.user.tag}** has been unmuted.`);
  } });

def({ name: 'addrole', desc: 'Give a role to a member', perm: P.ManageRoles,
  opts: [{ name: 'user', type: 'user', req: 1 }, { name: 'role', type: 'role', req: 1 }],
  async run(c) {
    const tm = await c.guild.members.fetch(c.args.user.id); const role = c.guild.roles.cache.get(c.args.role.id);
    if (c.user.id !== c.guild.ownerId && role.position >= c.member.roles.highest.position) return c.err('That role is higher than or equal to yours.');
    await tm.roles.add(role); c.ok(`➕ Added ${role} to **${tm.user.tag}**.`);
  } });

def({ name: 'removerole', desc: 'Remove a role from a member', perm: P.ManageRoles,
  opts: [{ name: 'user', type: 'user', req: 1 }, { name: 'role', type: 'role', req: 1 }],
  async run(c) {
    const tm = await c.guild.members.fetch(c.args.user.id); const role = c.guild.roles.cache.get(c.args.role.id);
    if (c.user.id !== c.guild.ownerId && role.position >= c.member.roles.highest.position) return c.err('That role is higher than or equal to yours.');
    await tm.roles.remove(role); c.ok(`➖ Removed ${role} from **${tm.user.tag}**.`);
  } });

def({ name: 'autorole', desc: 'Set the role given to new members (leave empty to disable)', perm: P.ManageRoles,
  opts: [{ name: 'role', type: 'role', desc: 'Role to auto-assign' }],
  async run(c) {
    const g = G(c.guild.id);
    if (!c.args.role) { delete g.autorole; save(); return c.ok('Autorole disabled.'); }
    g.autorole = c.args.role.id; save(); c.ok(`New members will now receive <@&${g.autorole}>.`);
  } });

/* ---------- Music ---------- */
async function startMusic(guild, vc, textCh, query, auto) {
  const { track } = await player.play(vc, query, {
    nodeOptions: { metadata: { channel: textCh }, selfDeaf: true, volume: 60, leaveOnEmpty: true, leaveOnEmptyCooldown: 60000, leaveOnEnd: false, leaveOnStop: true },
  });
  if (auto) player.nodes.get(guild.id)?.setRepeatMode(QueueRepeatMode.AUTOPLAY);
  return track;
}
const nowPlaying = (t) => emb('🎶 Now Playing', `**[${t.title}](${t.url})**\n${t.author} • \`${t.duration}\``).setThumbnail(t.thumbnail);

def({ name: 'join', desc: 'Join your voice channel and start playing music automatically',
  async run(c) {
    const vc = c.member.voice.channel; if (!vc) return c.err('Join a voice channel first.');
    await c.defer();
    const t = await startMusic(c.guild, vc, c.channel, DEFAULT_SONG, true);
    c.reply({ embeds: [nowPlaying(t).setDescription(`Joined **${vc.name}** and started playing automatically.\n\n**[${t.title}](${t.url})**`)] });
  } });

def({ name: 'play', alias: ['p'], desc: 'Play a song (name or link)', opts: [{ name: 'query', type: 'string', rest: 1, req: 1 }],
  async run(c) {
    const vc = c.member.voice.channel; if (!vc) return c.err('Join a voice channel first.');
    await c.defer();
    const t = await startMusic(c.guild, vc, c.channel, c.args.query, false);
    c.reply({ embeds: [emb('➕ Added to Queue', `**[${t.title}](${t.url})**\n${t.author} • \`${t.duration}\``).setThumbnail(t.thumbnail)] });
  } });

def({ name: 'skip', desc: 'Skip the current song', async run(c) {
  const q = player.nodes.get(c.guild.id); if (!q) return c.err('Nothing is playing.');
  q.node.skip(); c.ok('⏭️ Skipped.');
} });
def({ name: 'stop', desc: 'Stop music and clear the queue', async run(c) {
  const q = player.nodes.get(c.guild.id); if (!q) return c.err('Nothing is playing.');
  q.delete(); c.ok('⏹️ Stopped and left the channel.');
} });
def({ name: 'leave', desc: 'Leave the voice channel', async run(c) {
  const q = player.nodes.get(c.guild.id); if (!q) return c.err('I am not in a voice channel.');
  q.delete(); c.ok('👋 Left the voice channel.');
} });

/* ---------- Logs & profile ---------- */
def({ name: 'setbotlogs', desc: 'Set the channel for bot-join approvals & security alerts', perm: P.Administrator,
  opts: [{ name: 'channel', type: 'channel', req: 1 }],
  async run(c) { G(c.guild.id).botLogs = c.args.channel.id; save(); c.ok(`Bot logs set to ${c.args.channel}.`); } });

def({ name: 'setfulllogs', desc: 'Set the channel for full server logs', perm: P.Administrator,
  opts: [{ name: 'channel', type: 'channel', req: 1 }],
  async run(c) { G(c.guild.id).fullLogs = c.args.channel.id; save(); c.ok(`Full logs set to ${c.args.channel}.`); } });

def({ name: 'viewprofile', desc: 'View info about a member', opts: [{ name: 'user', type: 'user', req: 1 }],
  async run(c) {
    const u = await client.users.fetch(c.args.user.id, { force: true });
    const m = await c.guild.members.fetch(u.id).catch(() => null);
    const g = G(c.guild.id); const inv = g.inviters[u.id];
    const roles = m ? m.roles.cache.filter((r) => r.id !== c.guild.id).sort((a, b) => b.position - a.position).map((r) => r.toString()).join(' ') : '';
    const e = emb(`👤 ${u.username}`, null).setThumbnail(u.displayAvatarURL({ size: 256 })).addFields(
      { name: '🆔 Discord ID', value: `\`${u.id}\``, inline: true },
      { name: '🤖 Bot', value: u.bot ? 'Yes' : 'No', inline: true },
      { name: '📅 Account Created', value: `${ts(u.createdTimestamp)}\n(${ts(u.createdTimestamp, 'R')})` },
      { name: '📥 Joined Server', value: m ? `${ts(m.joinedTimestamp)}\n(${ts(m.joinedTimestamp, 'R')})` : 'Not in server' },
      { name: '✉️ Invited By', value: inv ? `<@${inv}>` : 'Unknown' },
      { name: `🎭 Roles`, value: (roles || 'None').slice(0, 1000) },
    );
    c.reply({ embeds: [e] });
  } });

/* ---------- Security toggles ---------- */
for (const [name, label] of [['antinuke', 'Anti-Nuke'], ['antiraid', 'Anti-Raid'], ['antispam', 'Anti-Spam']]) {
  def({ name, desc: `Turn ${label} on or off`, perm: P.Administrator, opts: [{ name: 'mode', type: 'string', req: 1, choices: ['on', 'off'] }],
    async run(c) {
      if (c.user.id !== c.guild.ownerId && !c.member.permissions.has(P.Administrator)) return c.err('Admins only.');
      G(c.guild.id)[name] = c.args.mode.toLowerCase() === 'on'; save();
      c.ok(`🛡️ ${label} is now **${G(c.guild.id)[name] ? 'ENABLED' : 'DISABLED'}**.`);
    } });
}

def({ name: 'whitelist', desc: 'Whitelist a user from Anti-Nuke (server owner only)', perm: P.Administrator,
  opts: [{ name: 'action', type: 'string', req: 1, choices: ['add', 'remove', 'list'] }, { name: 'user', type: 'user' }],
  async run(c) {
    if (c.user.id !== c.guild.ownerId) return c.err('Only the server owner can manage the whitelist.');
    const g = G(c.guild.id); const a = c.args.action.toLowerCase();
    if (a === 'list') return c.reply({ embeds: [emb('✅ Whitelist', g.whitelist.map((i) => `<@${i}>`).join('\n') || 'Empty')] });
    if (!c.args.user) return c.err('Pick a user.');
    if (a === 'add') { if (!g.whitelist.includes(c.args.user.id)) g.whitelist.push(c.args.user.id); }
    else g.whitelist = g.whitelist.filter((i) => i !== c.args.user.id);
    save(); c.ok(`Whitelist updated (${a}) for **${c.args.user.tag}**.`);
  } });

/* ---------- Join to Create + Interface ---------- */
def({ name: 'setjoin2create', desc: 'Set the "Join to Create" voice channel', perm: P.ManageChannels,
  opts: [{ name: 'channel', type: 'channel', req: 1, desc: 'The voice channel members join to get their own room' }],
  async run(c) {
    if (c.args.channel.type !== ChannelType.GuildVoice) return c.err('Please choose a voice channel.');
    G(c.guild.id).j2c = c.args.channel.id; save();
    c.ok(`Join to Create set to ${c.args.channel}. Members who join it get a private temporary room.`);
  } });

def({ name: 'interface', desc: 'Send the VoiceMaster control panel', perm: P.ManageGuild,
  opts: [{ name: 'channel', type: 'channel', desc: 'Where to send the panel' }],
  async run(c) {
    const ch = c.args.channel || c.channel;
    const e = emb('🎛️ VoiceMaster Interface', 'Use the buttons below to control your temporary voice channel.').addFields({
      name: 'Button Usage', value:
        '🔒 — `Lock` the voice channel\n🔓 — `Unlock` the voice channel\n👻 — `Ghost` the voice channel\n👁️ — `Reveal` the voice channel\n' +
        '🎙️ — `Claim` the voice channel\n🔌 — `Disconnect` a member\n🎵 — `Toggle` music mode\nℹ️ — `View` channel information\n' +
        '➕ — `Increase` the user limit\n➖ — `Decrease` the user limit',
    });
    const b = (id, emoji, label) => new ButtonBuilder().setCustomId(`vm:${id}`).setEmoji(emoji).setStyle(ButtonStyle.Secondary);
    const rows = [
      new ActionRowBuilder().addComponents(b('lock', '🔒'), b('unlock', '🔓'), b('ghost', '👻'), b('reveal', '👁️'), b('claim', '🎙️')),
      new ActionRowBuilder().addComponents(b('disconnect', '🔌'), b('music', '🎵'), b('info', 'ℹ️'), b('plus', '➕'), b('minus', '➖')),
    ];
    await ch.send({ embeds: [e], components: rows }); c.ok(`Interface sent to ${ch}.`);
  } });

async function vmButton(i) {
  const g = G(i.guild.id); const vc = i.member.voice.channel; const act = i.customId.split(':')[1];
  const fail = (t) => i.reply({ embeds: [badE(t)], flags: EPH });
  const done = (t) => i.reply({ embeds: [okE(t)], flags: EPH });
  if (!vc || !g.temp[vc.id]) return fail('Join your temporary voice channel first.');
  const owner = g.temp[vc.id];
  if (act === 'claim') {
    if (owner === i.user.id) return fail('You already own this channel.');
    if (vc.members.has(owner)) return fail('The owner is still in the channel.');
    g.temp[vc.id] = i.user.id; save();
    await vc.permissionOverwrites.edit(i.user.id, { ViewChannel: true, Connect: true, MoveMembers: true, MuteMembers: true });
    return done('🎙️ You now own this channel.');
  }
  if (act === 'info') {
    return i.reply({ flags: EPH, embeds: [emb('ℹ️ Channel Information').addFields(
      { name: 'Name', value: vc.name, inline: true }, { name: 'Owner', value: `<@${owner}>`, inline: true },
      { name: 'Members', value: `${vc.members.size}${vc.userLimit ? `/${vc.userLimit}` : ''}`, inline: true },
      { name: 'Bitrate', value: `${vc.bitrate / 1000}kbps`, inline: true },
      { name: 'Locked', value: vc.permissionsFor(i.guild.id).has(P.Connect) ? 'No' : 'Yes', inline: true },
      { name: 'Hidden', value: vc.permissionsFor(i.guild.id).has(P.ViewChannel) ? 'No' : 'Yes', inline: true })] });
  }
  if (owner !== i.user.id) return fail('Only the channel owner can use this.');
  const everyone = i.guild.id;
  switch (act) {
    case 'lock': await vc.permissionOverwrites.edit(everyone, { Connect: false }); return done('🔒 Channel locked.');
    case 'unlock': await vc.permissionOverwrites.edit(everyone, { Connect: null }); return done('🔓 Channel unlocked.');
    case 'ghost':
      for (const m of vc.members.values()) await vc.permissionOverwrites.edit(m.id, { ViewChannel: true, Connect: true });
      await vc.permissionOverwrites.edit(everyone, { ViewChannel: false }); return done('👻 Channel hidden.');
    case 'reveal': await vc.permissionOverwrites.edit(everyone, { ViewChannel: null }); return done('👁️ Channel visible.');
    case 'plus': await vc.setUserLimit(Math.min((vc.userLimit || 0) + 1, 99)); return done(`➕ User limit: **${vc.userLimit}**`);
    case 'minus': await vc.setUserLimit(Math.max((vc.userLimit || 0) - 1, 0)); return done(`➖ User limit: **${vc.userLimit || 'Unlimited'}**`);
    case 'disconnect': {
      const others = vc.members.filter((m) => m.id !== i.user.id);
      if (!others.size) return fail('There is nobody else in the channel.');
      const menu = new StringSelectMenuBuilder().setCustomId('vm:kick').setPlaceholder('Choose a member to disconnect')
        .addOptions(others.first(25).map((m) => ({ label: m.displayName.slice(0, 100), value: m.id })));
      return i.reply({ components: [new ActionRowBuilder().addComponents(menu)], flags: EPH });
    }
    case 'music': {
      const q = player.nodes.get(i.guild.id);
      if (q && q.channel?.id === vc.id) { q.delete(); return done('🎵 Music mode **OFF**.'); }
      await i.deferReply({ flags: EPH });
      await startMusic(i.guild, vc, i.channel, DEFAULT_SONG, true);
      return i.editReply({ embeds: [okE('🎵 Music mode **ON** — playing automatically.')] });
    }
  }
}

/* ---------- Tickets ---------- */
def({ name: 'ticketpanel', desc: 'Create a ticket panel with a button', perm: P.Administrator, slashOnly: 1,
  opts: [
    { name: 'title', type: 'string', req: 1, desc: 'Panel title' },
    { name: 'description', type: 'string', req: 1, desc: 'Panel description' },
    { name: 'channel', type: 'channel', desc: 'Where to post the panel' },
    { name: 'category', type: 'channel', desc: 'Category where tickets are created' },
    { name: 'staffrole', type: 'role', desc: 'Role that can see tickets' },
    { name: 'nameformat', type: 'string', desc: 'Ticket name, e.g. ticket-{username}' },
    { name: 'image', type: 'file', desc: 'Image for the panel' },
  ],
  async run(c) {
    await c.defer(); const a = c.args; const ch = a.channel || c.channel;
    const e = emb(`🎫 ${a.title}`, a.description); const files = [];
    if (a.image) { const d = await download(a.image.url); files.push(new AttachmentBuilder(d.buf, { name: `panel${d.ext}` })); e.setImage(`attachment://panel${d.ext}`); }
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tk:create').setLabel('Create Ticket').setEmoji('🎫').setStyle(ButtonStyle.Primary));
    const m = await ch.send({ embeds: [e], files, components: [row] });
    G(c.guild.id).panels[m.id] = { category: a.category?.id, staff: a.staffrole?.id, fmt: a.nameformat || 'ticket-{username}' }; save();
    c.ok(`Ticket panel sent to ${ch}.`);
  } });

async function ticketButton(i) {
  const g = G(i.guild.id); const act = i.customId.split(':')[1];
  if (act === 'create') {
    const panel = g.panels[i.message.id] || { fmt: 'ticket-{username}' };
    const existing = i.guild.channels.cache.find((ch) => ch.topic === `ticket:${i.user.id}`);
    if (existing) return i.reply({ embeds: [badE(`You already have a ticket: ${existing}`)], flags: EPH });
    await i.deferReply({ flags: EPH });
    const name = panel.fmt.replace(/{username}/gi, i.user.username).replace(/{id}/gi, i.user.id)
      .toLowerCase().replace(/[^a-z0-9-_]/g, '-').slice(0, 90) || `ticket-${i.user.id}`;
    const allow = [P.ViewChannel, P.SendMessages, P.AttachFiles, P.ReadMessageHistory];
    const overwrites = [
      { id: i.guild.id, deny: [P.ViewChannel] },
      { id: i.user.id, allow }, { id: client.user.id, allow: [...allow, P.ManageChannels] },
    ];
    if (panel.staff) overwrites.push({ id: panel.staff, allow });
    const ch = await i.guild.channels.create({ name, type: ChannelType.GuildText, parent: panel.category || null, topic: `ticket:${i.user.id}`, permissionOverwrites: overwrites });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tk:close').setLabel('Close Ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger));
    await ch.send({ content: `${i.user}${panel.staff ? ` <@&${panel.staff}>` : ''}`, embeds: [emb('🎫 Ticket Opened', 'Support will be with you shortly.\nDescribe your issue below.')], components: [row] });
    logFull(i.guild, '🎫 Ticket Created', `${i.user} opened ${ch}`);
    return i.editReply({ embeds: [okE(`Your ticket is ready: ${ch}`)] });
  }
  if (act === 'close') {
    const ownerId = i.channel.topic?.replace('ticket:', '');
    if (i.user.id !== ownerId && !i.member.permissions.has(P.ManageChannels) && !i.member.roles.cache.some((r) => i.channel.permissionOverwrites.cache.has(r.id)))
      return i.reply({ embeds: [badE('Only staff or the ticket owner can close this.')], flags: EPH });
    await i.reply({ embeds: [warnE('🔒 Closing Ticket', 'This channel will be deleted in 5 seconds.')] });
    logFull(i.guild, '🎫 Ticket Closed', `**${i.channel.name}** closed by ${i.user}`, 0xef4444);
    setTimeout(() => i.channel.delete().catch(() => {}), 5000);
  }
}

/* ---------- Stickers ---------- */
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
def({ name: 'stickeradd', desc: 'Add a custom sticker', perm: P.ManageMessages,
  opts: [{ name: 'title', type: 'string', req: 1, desc: 'Sticker name' }, { name: 'image', type: 'file', req: 1, desc: 'Sticker image' }],
  async run(c) {
    await c.defer(); const t = slug(c.args.title); if (!t) return c.err('Invalid sticker title.');
    const d = await download(c.args.image.url);
    const file = path.join(DATA, 'stickers', `${c.guild.id}_${t}${d.ext}`); fs.writeFileSync(file, d.buf);
    G(c.guild.id).stickers[t] = { file, by: c.user.id }; save();
    c.reply({ embeds: [okE(`🖼️ Sticker **${t}** saved! Use \`/sticker ${t}\` or \`${PREFIX}${t}\`.`)] });
  } });
def({ name: 'sticker', desc: 'Send a saved sticker', opts: [{ name: 'title', type: 'string', req: 1 }],
  async run(c) {
    const s = G(c.guild.id).stickers[slug(c.args.title)];
    if (!s || !fs.existsSync(s.file)) return c.err('Sticker not found. See `/stickerlist`.');
    c.reply({ files: [new AttachmentBuilder(s.file)] });
  } });
def({ name: 'stickerlist', desc: 'List all stickers', async run(c) {
  const l = Object.keys(G(c.guild.id).stickers);
  c.reply({ embeds: [emb('🖼️ Sticker List', l.length ? l.map((x) => `• \`${x}\``).join('\n') : 'No stickers yet. Add one with `/stickeradd`.')] });
} });
def({ name: 'stickerremove', desc: 'Delete a sticker', perm: P.ManageMessages, opts: [{ name: 'title', type: 'string', req: 1 }],
  async run(c) {
    const g = G(c.guild.id); const t = slug(c.args.title); const s = g.stickers[t];
    if (!s) return c.err('Sticker not found.');
    fs.unlink(s.file, () => {}); delete g.stickers[t]; save(); c.ok(`Sticker **${t}** removed.`);
  } });

/* ============================================================
   SECURITY: ANTI-NUKE
   ============================================================ */
const nukeLog = new Map(); const punished = new Set();
const isImmune = (g, guild, id) => id === client.user.id || id === guild.ownerId || g.whitelist.includes(id) || g.approvedBots.includes(id);

async function punish(guild, ex, reason) {
  const key = `${guild.id}:${ex.id}`; if (punished.has(key)) return; punished.add(key); setTimeout(() => punished.delete(key), 30000);
  const m = await guild.members.fetch(ex.id).catch(() => null);
  let result = '🔨 Banned';
  try { await guild.members.ban(ex.id, { reason: `[Kxsebot Antinuke] ${reason}` }); }
  catch {
    try { if (m) await m.roles.set(m.roles.cache.filter((r) => r.managed || r.id === guild.id).map((r) => r.id)); result = '🧹 Roles stripped (could not ban)'; }
    catch { result = '⚠️ Could not punish (role hierarchy)'; }
  }
  logBot(guild, { embeds: [emb('🚨 Anti-Nuke Triggered', `**User:** ${ex.tag || ex.username} (\`${ex.id}\`)\n**Reason:** ${reason}\n**Action:** ${result}`).setColor(0xef4444)] });
}

async function nukeCheck(guild, auditType, label, limit = 3, targetId = null) {
  const g = G(guild.id); if (!g.antinuke) return;
  await sleep(800);
  const logs = await guild.fetchAuditLogs({ type: auditType, limit: 3 }).catch(() => null);
  const e = logs?.entries.find((x) => Date.now() - x.createdTimestamp < 8000 && (!targetId || x.target?.id === targetId));
  if (!e || !e.executor || isImmune(g, guild, e.executor.id)) return;
  const key = `${guild.id}:${e.executor.id}:${label}`;
  const arr = (nukeLog.get(key) || []).filter((t) => Date.now() - t < 10000); arr.push(Date.now()); nukeLog.set(key, arr);
  const pending = g.pendingBots[e.executor.id] !== undefined;
  if (arr.length >= limit || pending) punish(guild, e.executor, `Mass/unauthorised action: ${label}${pending ? ' (unapproved bot)' : ''}`);
}

client.on('channelDelete', (ch) => { if (ch.guild) { nukeCheck(ch.guild, AuditLogEvent.ChannelDelete, 'channel delete'); logFull(ch.guild, '🗑️ Channel Deleted', `**#${ch.name}**`, 0xef4444); } });
client.on('channelCreate', (ch) => { if (ch.guild) { nukeCheck(ch.guild, AuditLogEvent.ChannelCreate, 'channel create', 5); logFull(ch.guild, '📁 Channel Created', `${ch}`, 0x22c55e); } });
client.on('roleDelete', (r) => { nukeCheck(r.guild, AuditLogEvent.RoleDelete, 'role delete'); logFull(r.guild, '🗑️ Role Deleted', `**${r.name}**`, 0xef4444); });
client.on('roleCreate', (r) => { nukeCheck(r.guild, AuditLogEvent.RoleCreate, 'role create', 5); logFull(r.guild, '🎭 Role Created', `${r}`, 0x22c55e); });
client.on('guildBanAdd', (b) => { nukeCheck(b.guild, AuditLogEvent.MemberBanAdd, 'mass ban', 3, b.user.id); logFull(b.guild, '🔨 Member Banned', `**${b.user.tag}** (\`${b.user.id}\`)`, 0xef4444); });
client.on('guildBanRemove', (b) => logFull(b.guild, '♻️ Member Unbanned', `**${b.user.tag}**`, 0x22c55e));
client.on('webhooksUpdate', (ch) => { if (ch.guild) nukeCheck(ch.guild, AuditLogEvent.WebhookCreate, 'webhook create', 3); });

/* ============================================================
   MEMBERS: invites, autorole, bot approval, anti-raid
   ============================================================ */
const invites = new Map();
const cacheInvites = async (guild) => { const inv = await guild.invites.fetch().catch(() => null); if (inv) invites.set(guild.id, new Map(inv.map((x) => [x.code, x.uses]))); return inv; };
client.on('inviteCreate', (i) => cacheInvites(i.guild));
client.on('inviteDelete', (i) => cacheInvites(i.guild));

const joins = new Map(); const raidUntil = new Map();
async function antiRaid(member) {
  const g = G(member.guild.id); if (!g.antiraid) return false;
  const arr = (joins.get(member.guild.id) || []).filter((x) => Date.now() - x.t < 10000); arr.push({ id: member.id, t: Date.now() });
  joins.set(member.guild.id, arr);
  if (arr.length >= 5 && !(raidUntil.get(member.guild.id) > Date.now())) {
    raidUntil.set(member.guild.id, Date.now() + 120000);
    logBot(member.guild, { embeds: [emb('🚨 Raid Detected', 'Mass join detected. **Raid mode ON for 2 minutes** — new joins will be kicked.').setColor(0xef4444)] });
    for (const x of arr) { const m = member.guild.members.cache.get(x.id); m?.kick('[Kxsebot] Anti-raid').catch(() => {}); }
    return true;
  }
  if (raidUntil.get(member.guild.id) > Date.now()) { await member.kick('[Kxsebot] Anti-raid (raid mode)').catch(() => {}); return true; }
  return false;
}

client.on('guildMemberAdd', async (member) => {
  const { guild } = member; const g = G(guild.id);
  if (member.user.bot) {
    if (member.id === client.user.id || g.approvedBots.includes(member.id)) return;
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 }).catch(() => null);
    const inviter = logs?.entries.find((e) => e.target?.id === member.id)?.executor;
    g.pendingBots[member.id] = inviter?.id || null; save();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bot:accept:${member.id}`).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`bot:reject:${member.id}`).setLabel('Reject & Kick').setEmoji('⛔').setStyle(ButtonStyle.Danger));
    return logBot(guild, { embeds: [emb('🤖 New Bot Awaiting Approval', null).setColor(0xf59e0b).setThumbnail(member.user.displayAvatarURL()).addFields(
      { name: 'Bot', value: `${member.user.tag}\n\`${member.id}\``, inline: true },
      { name: 'Invited By', value: inviter ? `${inviter}\n\`${inviter.id}\`` : 'Unknown', inline: true },
      { name: 'Created', value: ts(member.user.createdTimestamp, 'R'), inline: true },
      { name: 'Status', value: '⏳ Pending — any destructive action by this bot will trigger Anti-Nuke.' })], components: [row] });
  }
  if (await antiRaid(member)) return;
  const before = invites.get(guild.id) || new Map(); const now = await cacheInvites(guild);
  const used = now?.find((x) => x.uses > (before.get(x.code) || 0));
  if (used?.inviter) { g.inviters[member.id] = used.inviter.id; save(); }
  if (g.autorole) member.roles.add(g.autorole).catch(() => {});
  logFull(guild, '📥 Member Joined', `${member} — **${member.user.tag}**\nCreated: ${ts(member.user.createdTimestamp, 'R')}\nInvited by: ${used?.inviter ? `<@${used.inviter.id}>` : 'Unknown'}`, 0x22c55e);
});

client.on('guildMemberRemove', (m) => {
  nukeCheck(m.guild, AuditLogEvent.MemberKick, 'mass kick', 3, m.id);
  logFull(m.guild, '📤 Member Left', `**${m.user.tag}** (\`${m.id}\`)`, 0xef4444);
});
client.on('guildMemberUpdate', (o, n) => {
  const add = n.roles.cache.filter((r) => !o.roles.cache.has(r.id)); const rem = o.roles.cache.filter((r) => !n.roles.cache.has(r.id));
  if (add.size || rem.size) logFull(n.guild, '🎭 Roles Updated', `${n}\n${add.size ? `➕ ${add.map((r) => r).join(' ')}\n` : ''}${rem.size ? `➖ ${rem.map((r) => r).join(' ')}` : ''}`);
});

async function botButton(i) {
  if (i.user.id !== i.guild.ownerId && !i.member.permissions.has(P.Administrator)) return i.reply({ embeds: [badE('Only administrators can do this.')], flags: EPH });
  const [, act, id] = i.customId.split(':'); const g = G(i.guild.id);
  const base = EmbedBuilder.from(i.message.embeds[0]);
  if (act === 'accept') {
    delete g.pendingBots[id]; if (!g.approvedBots.includes(id)) g.approvedBots.push(id); save();
    base.setColor(0x22c55e).spliceFields(3, 1, { name: 'Status', value: `✅ Accepted by ${i.user}` });
  } else {
    delete g.pendingBots[id]; save();
    await i.guild.members.kick(id, `Rejected by ${i.user.tag}`).catch(() => {});
    base.setColor(0xef4444).spliceFields(3, 1, { name: 'Status', value: `⛔ Rejected & kicked by ${i.user}` });
  }
  i.update({ embeds: [base], components: [] });
}

/* ============================================================
   MESSAGES: prefix commands, AFK, anti-spam, logs
   ============================================================ */
const msgLog = new Map();
async function antiSpam(msg) {
  const g = G(msg.guild.id); if (!g.antispam || msg.member.permissions.has(P.ManageMessages)) return false;
  const key = `${msg.guild.id}:${msg.author.id}`;
  const arr = (msgLog.get(key) || []).filter((x) => Date.now() - x.t < 5000); arr.push({ t: Date.now(), m: msg }); msgLog.set(key, arr);
  if (arr.length >= 6 || msg.mentions.users.size >= 5) {
    msgLog.delete(key);
    msg.member.timeout(5 * 60000, '[Kxsebot] Spam').catch(() => {});
    msg.channel.bulkDelete(arr.map((x) => x.m.id).filter(Boolean), true).catch(() => {});
    msg.channel.send({ embeds: [warnE('🚫 Anti-Spam', `${msg.author} was muted for 5 minutes for spamming.`)] }).catch(() => {});
    logFull(msg.guild, '🚫 Spam Detected', `${msg.author} muted for 5 minutes.`, 0xf59e0b);
    return true;
  }
  return false;
}

client.on('messageCreate', async (msg) => {
  if (!msg.guild || msg.author.bot) return;
  if (!msg.member) await msg.guild.members.fetch(msg.author.id).catch(() => {});
  if (!msg.member) return;
  if (await antiSpam(msg)) return;
  const g = G(msg.guild.id);

  if (msg.content.startsWith(PREFIX)) {
    const tokens = msg.content.slice(PREFIX.length).trim().split(/\s+/); const name = (tokens.shift() || '').toLowerCase();
    const c = [...commands.values()].find((x) => !x.slashOnly && (x.name === name || x.alias?.includes(name)));
    if (c) {
      const { args, err } = await parsePrefixArgs(c, msg, tokens);
      const ctx = makeCtx(msg, args, false);
      if (err) return ctx.reply({ embeds: [badE(`${err}\n**Usage:** \`${usage(c)}\``)] });
      await run(c, ctx);
      if (c.name === 'afk') return;
    } else if (g.stickers[slug(name)] && fs.existsSync(g.stickers[slug(name)].file)) {
      return msg.channel.send({ files: [new AttachmentBuilder(g.stickers[slug(name)].file)] });
    }
  }

  // AFK handling
  if (g.afk[msg.author.id] && !msg.content.toLowerCase().startsWith(`${PREFIX}afk`)) {
    delete g.afk[msg.author.id]; save();
    msg.reply({ embeds: [emb('👋 Welcome Back', `${msg.author}, your AFK status was removed.`)], allowedMentions: { repliedUser: false } }).then((m) => setTimeout(() => m.delete().catch(() => {}), 6000)).catch(() => {});
  }
  for (const u of msg.mentions.users.values()) {
    const a = g.afk[u.id];
    if (a) msg.reply({ embeds: [emb('💤 User is AFK', `**${u.username}** is AFK: ${a.reason}\nSince ${ts(a.since, 'R')}`)], allowedMentions: { repliedUser: false } }).catch(() => {});
  }
});

client.on('messageDelete', (m) => { if (m.guild && m.author && !m.author.bot && m.content) logFull(m.guild, '🗑️ Message Deleted', `**Author:** ${m.author}\n**Channel:** ${m.channel}\n**Content:** ${m.content.slice(0, 1000)}`, 0xef4444); });
client.on('messageUpdate', (o, n) => { if (n.guild && n.author && !n.author.bot && o.content && o.content !== n.content) logFull(n.guild, '✏️ Message Edited', `**Author:** ${n.author}\n**Channel:** ${n.channel}\n**Before:** ${o.content.slice(0, 500)}\n**After:** ${(n.content || '').slice(0, 500)}`, 0xf59e0b); });

/* ============================================================
   VOICE: Join-to-Create + logs
   ============================================================ */
client.on('voiceStateUpdate', async (o, n) => {
  const g = G(n.guild.id); const m = n.member;
  if (g.j2c && n.channelId === g.j2c && o.channelId !== n.channelId) {
    try {
      const ch = await n.guild.channels.create({
        name: `🔊 ${m.displayName}'s Room`, type: ChannelType.GuildVoice, parent: n.channel.parentId,
        permissionOverwrites: [{ id: m.id, allow: [P.ViewChannel, P.Connect, P.MoveMembers, P.MuteMembers] }],
      });
      g.temp[ch.id] = m.id; save(); await m.voice.setChannel(ch);
    } catch (e) { console.error('j2c', e.message); }
  }
  if (o.channelId && o.channelId !== n.channelId && g.temp[o.channelId]) {
    const ch = o.guild.channels.cache.get(o.channelId);
    if (!ch || ch.members.size === 0) { await ch?.delete().catch(() => {}); delete g.temp[o.channelId]; save(); }
  }
  if (!m.user.bot && o.channelId !== n.channelId) {
    const t = !o.channelId ? `🔊 ${m} joined **${n.channel.name}**` : !n.channelId ? `🔇 ${m} left **${o.channel.name}**` : `🔀 ${m} moved **${o.channel.name}** → **${n.channel.name}**`;
    logFull(n.guild, '🎙️ Voice Activity', t);
  }
});

/* ============================================================
   INTERACTIONS
   ============================================================ */
client.on('interactionCreate', async (i) => {
  try {
    if (i.isChatInputCommand()) {
      if (!i.guild) return;
      const c = commands.get(i.commandName); if (!c) return;
      const args = {};
      for (const o of c.opts || []) {
        const v = ({
          user: () => i.options.getUser(o.name), string: () => i.options.getString(o.name), int: () => i.options.getInteger(o.name),
          role: () => i.options.getRole(o.name), channel: () => i.options.getChannel(o.name), file: () => i.options.getAttachment(o.name),
        })[o.type]();
        if (v != null) args[o.name] = v;
      }
      if (!i.member.permissions) i.member = await i.guild.members.fetch(i.user.id);
      return run(c, makeCtx(i, args, true));
    }
    if (i.isButton()) {
      const k = i.customId.split(':')[0];
      if (k === 'vm') return vmButton(i);
      if (k === 'tk') return ticketButton(i);
      if (k === 'bot') return botButton(i);
    }
    if (i.isStringSelectMenu() && i.customId === 'vm:kick') {
      const g = G(i.guild.id); const vc = i.member.voice.channel;
      if (!vc || g.temp[vc.id] !== i.user.id) return i.update({ embeds: [badE('You do not own a voice channel.')], components: [] });
      const t = vc.members.get(i.values[0]); await t?.voice.disconnect();
      return i.update({ embeds: [okE(`🔌 Disconnected ${t || 'member'}.`)], components: [] });
    }
  } catch (e) {
    console.error('interaction', e);
    const p = { embeds: [badE(e.message)], flags: EPH };
    (i.replied || i.deferred ? i.followUp(p) : i.reply(p)).catch(() => {});
  }
});

/* ============================================================
   READY
   ============================================================ */
client.once('clientReady', async () => {
  console.log(`✅ ${BOT} online as ${client.user.tag}`);
  client.user.setActivity(`${PREFIX}help | ${BOT}`);

  player = new Player(client);
  await player.extractors.loadMulti(DefaultExtractors);
  await player.extractors.register(YoutubeiExtractor, {});
  player.events.on('playerStart', (q, t) => q.metadata?.channel?.send({ embeds: [nowPlaying(t)] }).catch(() => {}));
  player.events.on('error', (_, e) => console.error('player error', e.message));
  player.events.on('playerError', (_, e) => console.error('track error', e.message));

  const body = [...commands.values()].map(buildSlash);
  if (process.env.GUILD_ID) await client.application.commands.set(body, process.env.GUILD_ID);
  else await client.application.commands.set(body);
  for (const guild of client.guilds.cache.values()) cacheInvites(guild);
});

process.on('unhandledRejection', (e) => console.error('unhandled', e));
client.login(process.env.DISCORD_TOKEN);
