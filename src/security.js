import { PermissionFlagsBits } from 'discord.js';

const PLACEHOLDER_SECRET = /(replace|placeholder|change[_ -]?me|your[_ -]?(token|secret|key)|example)/i;

export function parseDiscordIds(value) {
  return new Set(
    String(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => /^\d{17,20}$/.test(item)),
  );
}

export function isStrongSecret(value) {
  const secret = String(value ?? '').trim();
  return secret.length >= 32 && !PLACEHOLDER_SECRET.test(secret);
}

export function interactionRoleIds(interaction) {
  const roles = interaction.member?.roles;
  if (roles?.cache) return new Set(roles.cache.keys());
  if (Array.isArray(roles)) return new Set(roles);
  return new Set();
}

export function isDiscordAdministrator(interaction) {
  if (interaction.guild?.ownerId === interaction.user?.id) return true;
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
}

export function interactionAccess(
  interaction,
  commandName,
  {
    adminCommands = new Set(),
    privacyCommands = new Set(['forgetme', 'statsinfo']),
    environment = process.env,
  } = {},
) {
  const administrator = isDiscordAdministrator(interaction);
  const roles = interactionRoleIds(interaction);
  const adminRoles = parseDiscordIds(environment.BOT_ADMIN_ROLE_IDS);
  const allowedRoles = parseDiscordIds(environment.BOT_ALLOWED_ROLE_IDS);
  const allowedChannels = parseDiscordIds(environment.BOT_ALLOWED_CHANNEL_IDS);
  const hasAdminRole = [...roles].some((id) => adminRoles.has(id));
  const hasAllowedRole = [...roles].some((id) => allowedRoles.has(id));
  const privacyIsPublic = environment.BOT_PUBLIC_PRIVACY_COMMANDS === 'true';

  if (privacyCommands.has(commandName) && privacyIsPublic) {
    return { allowed: true, level: 'privacy' };
  }
  if (allowedChannels.size && !allowedChannels.has(interaction.channelId)) {
    return {
      allowed: false,
      reason: 'Pulseboard commands are not enabled in this channel.',
    };
  }
  if (adminCommands.has(commandName)) {
    return administrator || hasAdminRole
      ? { allowed: true, level: administrator ? 'administrator' : 'bot-admin-role' }
      : {
          allowed: false,
          reason: 'This command requires Discord Administrator or an approved Pulseboard admin role.',
        };
  }
  return administrator || hasAdminRole || hasAllowedRole
    ? {
        allowed: true,
        level: administrator ? 'administrator' : hasAdminRole ? 'bot-admin-role' : 'allowed-role',
      }
    : {
        allowed: false,
        reason: 'Pulseboard is restricted to administrators and approved roles.',
      };
}

export class FixedWindowRateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.entries = new Map();
  }

  hit(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    if (this.entries.size > 10_000) this.prune(now);
    return {
      allowed: entry.count <= this.limit,
      remaining: Math.max(0, this.limit - entry.count),
      retryAfterMs: Math.max(0, entry.resetAt - now),
    };
  }

  reset(key) {
    this.entries.delete(key);
  }

  prune(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) this.entries.delete(key);
    }
  }
}
