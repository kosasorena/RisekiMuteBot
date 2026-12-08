import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  MessageFlags,
  Events,
} from 'discord.js';

const PREFIX = '【離席中】';
const DATA_FILE = new URL('./away.json', import.meta.url);

// 離席中ユーザーの元ニックネームを保存 (再起動しても復元できるようにファイルへ永続化)
// key: `${guildId}:${userId}` -> value: 元のニックネーム (未設定なら null)
let away = {};
try {
  away = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch {
  /* 初回は無し */
}
const save = () => fs.writeFileSync(DATA_FILE, JSON.stringify(away, null, 2));

const commands = [
  new SlashCommandBuilder()
    .setName('riseki')
    .setDescription('離席モード: ニックネームに【離席中】を付けてサーバーミュートします')
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('tadaima')
    .setDescription('離席解除: ニックネームを元に戻してサーバーミュートを解除します')
    .setDMPermission(false),
].map((c) => c.toJSON());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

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
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;

  const member = interaction.member;
  const key = `${interaction.guildId}:${interaction.user.id}`;
  const reply = (content) =>
    interaction.reply({ content, flags: MessageFlags.Ephemeral });

  // ---------- /riseki ----------
  if (interaction.commandName === 'riseki') {
    if (key in away || member.displayName.startsWith(PREFIX))
      return reply('すでに離席中です。戻るときは `/tadaima` を使ってください。');

    const original = member.nickname ?? null; // サーバーニックネーム(未設定ならnull)
    const base = member.displayName;
    // ニックネームは32文字まで
    const newNick = (PREFIX + base).slice(0, 32);

    const notes = [];

    try {
      await member.setNickname(newNick, '離席');
    } catch {
      notes.push('⚠️ ニックネームを変更できませんでした(サーバーオーナー、またはBotより上のロールの人は変更できません)。');
    }

    away[key] = original;
    save();

    if (member.voice.channel) {
      try {
        await member.voice.setMute(true, '離席');
        notes.push('🔇 サーバーミュートしました。');
      } catch {
        notes.push('⚠️ サーバーミュートできませんでした(Botに「メンバーをミュート」権限が必要です)。');
      }
    } else {
      notes.push('ℹ️ 今はボイスチャンネルにいないので、次に参加した時に自動でミュートします。');
    }

    return reply(`離席モードにしました。\n${notes.join('\n')}`);
  }

  // ---------- /tadaima ----------
  if (interaction.commandName === 'tadaima') {
    let original;
    if (key in away) {
      original = away[key];
    } else if (member.displayName.startsWith(PREFIX)) {
      // Render再起動などで記録が消えていた場合は、接頭辞を外して復元
      original = member.displayName.slice(PREFIX.length) || null;
    } else {
      return reply('離席中ではありません。');
    }
    const notes = [];

    try {
      await member.setNickname(original, '離席解除');
    } catch {
      notes.push('⚠️ ニックネームを元に戻せませんでした。');
    }

    if (member.voice.channel) {
      try {
        await member.voice.setMute(false, '離席解除');
        notes.push('🔊 ミュートを解除しました。');
      } catch {
        notes.push('⚠️ ミュートを解除できませんでした。');
      }
    }

    delete away[key];
    save();

    return reply(`おかえりなさい!\n${notes.join('\n')}`);
  }
});

// 離席中にボイスチャンネルへ入った/移動した場合もミュートを維持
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

// Render(Web Service)用のヘルスチェック兼 UptimeRobot 用エンドポイント
http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('OK');
  })
  .listen(process.env.PORT || 3000);

client.login(process.env.DISCORD_TOKEN);
