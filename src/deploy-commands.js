import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { commandData } from './commands.js';

const { DISCORD_CLIENT_ID, DISCORD_GUILD_ID, DISCORD_TOKEN } = process.env;

if (!DISCORD_CLIENT_ID || !DISCORD_TOKEN) {
  throw new Error('Set DISCORD_CLIENT_ID and DISCORD_TOKEN in .env before deploying commands.');
}

const route = DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
  : Routes.applicationCommands(DISCORD_CLIENT_ID);

const scope = DISCORD_GUILD_ID ? `test server ${DISCORD_GUILD_ID}` : 'all installed servers';
const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);

await rest.put(route, { body: commandData });
console.log(`Deployed ${commandData.length} commands to ${scope}.`);
console.log('Restricted commands default to Discord Administrators.');
console.log('To allow a Pulseboard role, configure BOT_ALLOWED_ROLE_IDS and allow that role under Server Settings > Integrations > Pulseboard.');
