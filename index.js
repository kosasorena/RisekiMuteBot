import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  MessageFlags,
  ActivityType,
  Events,
} from 'discord.js';

const PREFIX = '【離席中】';
const AWAY_FILE = new URL('./away.json', import.meta.url);
const SYNC_FILE = new URL('./sync.json', import.meta.url);

const load = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};
let away = load(AWAY_FILE);
let sync = load(SYNC_FILE);
const saveAway = () => fs.writeFileSync(AWAY_FILE, JSON.stringify(away, null, 2));
const saveSync = () => fs.writeFileSync(SYNC_FILE, JSON.stringify(sync, null, 2));

const entryNick = (e) => (e && typeof e === 'object' ? e.nick ?? null : e ?? null);
const entryAuto = (e) => !!(e && typeof e === 'object' && e.auto);

const commands = [
  new SlashCommandBuilder()
    .setName('riseki')
    .setDescription('離席モードにする')
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('tadaima')
    .setDescription('離席モードを外す')
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('status-sync')
    .setDescription('Discordのステータスと離席を連動する')
    .addBooleanOption((o) =>
      o.setName('enabled').setDescription('オンにするならTrue').setRequired(true),
    )
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('status')
    .setDescription('離席中かどうかを確認する')
    .setDMPermission(false),
].map((c) => c.toJSON());

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildPresences,
  ],
});

async function goAway(member, { auto = false } = {}) {
  const key = `${member.guild.id}:${member.id}`;
  const notes = [];
  const original = member.nickname ?? null;
  const newNick = (PREFIX + member.displayName).slice(0, 32);

  try {
    await member.setNickname(newNick, '離席');
  } catch {
    notes.push('ニックネームを変更できませんでした');
  }

  away[key] = { nick: original, auto };
  saveAway();

  if (member.voice.channel) {
    try {
      await member.voice.setMute(true, '離席');
      notes.push('サーバーミュートしました');
    } catch {
      notes.push('サーバーミュートできませんでした');
    }
  } else {
    notes.push('ボイスチャンネルにいないので次に参加した時に自動でミュートします');
  }
  return notes;
}

async function comeBack(member) {
  const key = `${member.guild.id}:${member.id}`;
  let original;
  if (key in away) {
    original = entryNick(away[key]);
  } else if (member.displayName.startsWith(PREFIX)) {
    original = member.displayName.slice(PREFIX.length) || null;
  } else {
    return null;
  }
  const notes = [];

  try {
    await member.setNickname(original, '離席解除');
  } catch {
    notes.push('ニックネームを元に戻せませんでした');
  }

  if (member.voice.channel) {
    try {
      await member.voice.setMute(false, '離席解除');
      notes.push('ミュートを解除しました');
    } catch {
      notes.push('ミュートを解除できませんでした');
    }
  }

  delete away[key];
  saveAway();
  return notes;
}

let lastCount = -1;
function updatePresence() {
  if (!client.isReady()) return;
  const n = Object.keys(away).length;
  if (n === lastCount) return;
  lastCount = n;
  client.user.setPresence({
    status: 'idle',
    activities: [{ name: `離席中 ${n}人`, type: ActivityType.Playing }],
  });
}

client.once(Events.ClientReady, async (c) => {
  try {
    if (process.env.GUILD_ID) {
      await c.application.commands.set(commands, process.env.GUILD_ID);
    } else {
      await c.application.commands.set(commands);
    }
    console.log(`Logged in as ${c.user.tag} / コマンド登録完了`);
  } catch (e) {
    console.error('コマンド登録に失敗:', e);
  }
  updatePresence();
  setInterval(updatePresence, 1000);
});

client.on(Events.ShardResume, () => {
  lastCount = -1;
});
client.on(Events.ShardReady, () => {
  lastCount = -1;
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;

  const member = interaction.member;
  const key = `${interaction.guildId}:${interaction.user.id}`;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch (e) {
    console.error('応答の受付に失敗:', e.message);
    return;
  }
  const reply = (content) => interaction.editReply({ content });

  try {
    if (interaction.commandName === 'riseki') {
      if (key in away || member.displayName.startsWith(PREFIX))
        return await reply('すでに離席中です');
      const notes = await goAway(member);
      return await reply(`離席モードにしました\n${notes.join('\n')}`);
    }

    if (interaction.commandName === 'tadaima') {
      const notes = await comeBack(member);
      if (!notes) return await reply('離席中ではありません');
      return await reply(`おかえりなさい\n${notes.join('\n')}`);
    }

    if (interaction.commandName === 'status') {
      const isAway = key in away || member.displayName.startsWith(PREFIX);
      const lines = [isAway ? '離席中です' : '離席中ではありません'];
      if (key in away) lines.push(`設定方法 ${entryAuto(away[key]) ? 'ステータス連動' : '手動'}`);
      lines.push(`ステータス連動 ${sync[key] ? 'オン' : 'オフ'}`);
      return await reply(lines.join('\n'));
    }

    if (interaction.commandName === 'status-sync') {
      const enabled = interaction.options.getBoolean('enabled', true);
      if (enabled) sync[key] = true;
      else delete sync[key];
      saveSync();
      return await reply(
        enabled
          ? 'ステータス連動をオンにしました\n退席中になると自動で離席します\nオンラインに戻ると自動で解除します'
          : 'ステータス連動をオフにしました',
      );
    }
  } catch (e) {
    console.error('コマンド処理に失敗:', e.message);
    try {
      await reply('エラーが発生しました');
    } catch {}
  }
});

client.on(Events.PresenceUpdate, async (oldPresence, newPresence) => {
  try {
    if (!newPresence.guild) return;
    const key = `${newPresence.guild.id}:${newPresence.userId}`;
    if (!sync[key]) return;

    const status = newPresence.status;
    if (oldPresence?.status === status) return;

    if (status === 'idle' && !(key in away)) {
      const member = await newPresence.guild.members.fetch(newPresence.userId);
      if (member.displayName.startsWith(PREFIX)) return;
      await goAway(member, { auto: true });
    } else if ((status === 'online' || status === 'dnd') && entryAuto(away[key])) {
      const member = await newPresence.guild.members.fetch(newPresence.userId);
      await comeBack(member);
    }
  } catch (e) {
    console.error('ステータス連動に失敗:', e.message);
  }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  if (!newState.channelId || oldState.channelId === newState.channelId) return;
  const key = `${newState.guild.id}:${newState.id}`;
  if (!(key in away) || newState.serverMute) return;
  try {
    await newState.setMute(true, '離席中');
  } catch (e) {
    console.error('自動ミュート失敗:', e.message);
  }
});

http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('OK');
  })
  .listen(process.env.PORT || 3000);

client.on(Events.Error, (e) => console.error('client error:', e.message));

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));

if (!process.env.DISCORD_TOKEN) {
  console.error('環境変数 DISCORD_TOKEN が設定されていません');
} else {
  client.login(process.env.DISCORD_TOKEN).catch((e) => {
    console.error('Discordへのログインに失敗:', e.message);
  });
}
