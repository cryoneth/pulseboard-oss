import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import test from 'node:test';
import { commandData } from '../src/commands.js';
import {
  FixedWindowRateLimiter,
  interactionAccess,
  isStrongSecret,
  parseDiscordIds,
} from '../src/security.js';

const USER_ROLE = '123456789012345678';
const ADMIN_ROLE = '234567890123456789';
const CHANNEL = '345678901234567890';

function interaction({ administrator = false, roles = [], channelId = CHANNEL } = {}) {
  return {
    channelId,
    user: { id: '456789012345678901' },
    guild: { ownerId: '999999999999999999' },
    member: { roles },
    memberPermissions: {
      has: (permission) => permission === PermissionFlagsBits.Administrator && administrator,
    },
  };
}

const policy = {
  adminCommands: new Set(['dashboard', 'filter']),
  privacyCommands: new Set(['forgetme', 'statsinfo']),
  environment: {
    BOT_ALLOWED_ROLE_IDS: USER_ROLE,
    BOT_ADMIN_ROLE_IDS: ADMIN_ROLE,
    BOT_ALLOWED_CHANNEL_IDS: CHANNEL,
    BOT_PUBLIC_PRIVACY_COMMANDS: 'true',
  },
};

test('restricts commands to administrators and configured roles', () => {
  assert.equal(interactionAccess(interaction(), 'stats', policy).allowed, false);
  assert.equal(
    interactionAccess(interaction({ roles: [USER_ROLE] }), 'stats', policy).allowed,
    true,
  );
  assert.equal(
    interactionAccess(interaction({ roles: [USER_ROLE] }), 'dashboard', policy).allowed,
    false,
  );
  assert.equal(
    interactionAccess(interaction({ roles: [ADMIN_ROLE] }), 'dashboard', policy).allowed,
    true,
  );
  assert.equal(
    interactionAccess(interaction({ administrator: true }), 'dashboard', policy).allowed,
    true,
  );
  assert.equal(
    interactionAccess(
      interaction({ roles: [USER_ROLE], channelId: '567890123456789012' }),
      'stats',
      policy,
    ).allowed,
    false,
  );
  assert.equal(interactionAccess(interaction(), 'forgetme', policy).allowed, true);
});

test('uses safe defaults and validates security configuration', () => {
  assert.deepEqual(
    [...parseDiscordIds(` ${USER_ROLE},bad,${ADMIN_ROLE} `)],
    [USER_ROLE, ADMIN_ROLE],
  );
  assert.equal(isStrongSecret('replace_with_a_long_random_private_key'), false);
  assert.equal(isStrongSecret('short'), false);
  assert.equal(isStrongSecret('c83a9ec42c1240f7989ccf624e8a3a5cd884c9e0a8f14579'), true);

  const stats = commandData.find((command) => command.name === 'stats');
  const forgetme = commandData.find((command) => command.name === 'forgetme');
  const kpis = commandData.find((command) => command.name === 'kpis');
  const weekly = commandData.find((command) => command.name === 'weeklyreport');
  assert.equal(stats.default_member_permissions, PermissionFlagsBits.Administrator.toString());
  assert.equal(forgetme.default_member_permissions, PermissionFlagsBits.Administrator.toString());
  assert.equal(kpis.default_member_permissions, PermissionFlagsBits.Administrator.toString());
  assert.equal(weekly.default_member_permissions, PermissionFlagsBits.Administrator.toString());
  assert.equal(stats.dm_permission, false);
});

test('rate limiter blocks excess requests and resets', () => {
  const limiter = new FixedWindowRateLimiter({ limit: 2, windowMs: 1_000 });
  assert.equal(limiter.hit('member', 100).allowed, true);
  assert.equal(limiter.hit('member', 200).allowed, true);
  assert.equal(limiter.hit('member', 300).allowed, false);
  assert.equal(limiter.hit('member', 1_101).allowed, true);
  limiter.reset('member');
  assert.equal(limiter.hit('member', 1_102).allowed, true);
});
