import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';

const daysOption = (option) =>
  option
    .setName('days')
    .setDescription('Number of days to include; otherwise uses the server default')
    .setMinValue(1)
    .setMaxValue(365);

const metricChoices = (option) =>
  option
    .setName('metric')
    .setDescription('Statistic to display')
    .setRequired(true)
    .addChoices(
      { name: 'Messages', value: 'messages' },
      { name: 'Voice time', value: 'voice' },
      { name: 'Member joins', value: 'joins' },
      { name: 'Member leaves', value: 'leaves' },
    );

// Restricted commands default to Discord administrators. A server administrator
// can additionally allow the configured Pulseboard roles under
// Server Settings > Integrations > Pulseboard.
const restricted = (builder) =>
  builder
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

const admin = restricted;
const privacy = (builder) =>
  process.env.BOT_PUBLIC_PRIVACY_COMMANDS === 'true'
    ? builder.setDMPermission(false)
    : restricted(builder);

export const commandBuilders = [
  restricted(
    new SlashCommandBuilder()
      .setName('stats')
      .setDescription('Show message, voice, and activity stats for a member')
      .addUserOption((option) => option.setName('member').setDescription('Defaults to you'))
      .addIntegerOption(daysOption),
  ),
  restricted(
    new SlashCommandBuilder()
      .setName('channelstats')
      .setDescription('Show message and voice stats for a channel')
      .addChannelOption((option) => option.setName('channel').setDescription('Defaults to this channel'))
      .addIntegerOption(daysOption),
  ),
  restricted(
    new SlashCommandBuilder()
      .setName('leaderboard')
      .setDescription('Show the most active members')
      .addStringOption((option) =>
        option
          .setName('metric')
          .setDescription('How to rank members')
          .addChoices(
            { name: 'Messages', value: 'messages' },
            { name: 'Voice time', value: 'voice' },
          ),
      )
      .addIntegerOption(daysOption),
  ),
  restricted(
    new SlashCommandBuilder()
      .setName('serverstats')
      .setDescription('Show an overview of this server')
      .addIntegerOption(daysOption),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('kpis')
      .setDescription('Show activation, engagement, retention, and lifecycle KPIs')
      .addIntegerOption(daysOption),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('weeklyreport')
      .setDescription('Show the latest immutable weekly KPI report'),
  ),
  restricted(
    new SlashCommandBuilder()
      .setName('activities')
      .setDescription('Show the most-used games and applications')
      .addIntegerOption(daysOption),
  ),
  restricted(
    new SlashCommandBuilder()
      .setName('chart')
      .setDescription('Generate a daily statistics chart')
      .addStringOption(metricChoices)
      .addIntegerOption(daysOption),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('exportstats')
      .setDescription('Export server statistics as CSV and JSON')
      .addIntegerOption(daysOption),
  ),
  privacy(
    new SlashCommandBuilder()
      .setName('forgetme')
      .setDescription('Remove your member-linked message, voice, and activity stats'),
  ),
  privacy(
    new SlashCommandBuilder()
      .setName('statsinfo')
      .setDescription('Explain tracking, privacy, and available commands'),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('dashboard')
      .setDescription('Get the private web dashboard address'),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('memberdata')
      .setDescription('Inspect a member’s persistent activity record')
      .addUserOption((option) =>
        option.setName('member').setDescription('Member to inspect').setRequired(true),
      ),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('filter')
      .setDescription('Include or exclude a channel, member, or role from new stats')
      .addStringOption((option) =>
        option
          .setName('action')
          .setDescription('Change to make')
          .setRequired(true)
          .addChoices(
            { name: 'Exclude', value: 'add' },
            { name: 'Include again', value: 'remove' },
            { name: 'List filters', value: 'list' },
          ),
      )
      .addChannelOption((option) => option.setName('channel').setDescription('Channel to change'))
      .addUserOption((option) => option.setName('member').setDescription('Member to change'))
      .addRoleOption((option) => option.setName('role').setDescription('Role to change')),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('statrole')
      .setDescription('Automatically assign a role based on recent activity')
      .addStringOption((option) =>
        option
          .setName('action')
          .setDescription('Change to make')
          .setRequired(true)
          .addChoices(
            { name: 'Add or update', value: 'set' },
            { name: 'Remove', value: 'remove' },
            { name: 'List', value: 'list' },
          ),
      )
      .addRoleOption((option) => option.setName('role').setDescription('Role managed by the bot'))
      .addStringOption((option) =>
        option
          .setName('metric')
          .setDescription('Activity requirement')
          .addChoices(
            { name: 'Messages', value: 'messages' },
            { name: 'Voice minutes', value: 'voice' },
          ),
      )
      .addIntegerOption((option) =>
        option.setName('threshold').setDescription('Required messages or voice minutes').setMinValue(1),
      )
      .addIntegerOption(daysOption),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('counter')
      .setDescription('Update a channel name with live server statistics')
      .addStringOption((option) =>
        option
          .setName('action')
          .setDescription('Change to make')
          .setRequired(true)
          .addChoices(
            { name: 'Add or update', value: 'set' },
            { name: 'Remove', value: 'remove' },
            { name: 'List', value: 'list' },
          ),
      )
      .addChannelOption((option) => option.setName('channel').setDescription('Channel whose name is updated'))
      .addStringOption((option) =>
        option
          .setName('template')
          .setDescription('Example: Members: {members} | Today: {messages}')
          .setMaxLength(100),
      ),
  ),
  admin(
    new SlashCommandBuilder()
      .setName('statsettings')
      .setDescription('View or change server statistics settings')
      .addIntegerOption((option) =>
        option
          .setName('lookback')
          .setDescription('Default number of days shown by commands')
          .setMinValue(1)
          .setMaxValue(365),
      ),
  ),
  admin(new SlashCommandBuilder().setName('diagnose').setDescription('Check setup, permissions, and tracking health')),
];

export const commandData = commandBuilders.map((command) => command.toJSON());
export const adminPermission = PermissionFlagsBits.Administrator;
