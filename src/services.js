import { ActivityType } from 'discord.js';

const voiceSessions = new Map();
const presenceSessions = new Map();
const sessionKey = (guildId, userId) => `${guildId}:${userId}`;

function roleIds(member) {
  return member?.roles?.cache ? [...member.roles.cache.keys()] : [];
}

async function finishVoice(store, session, now = Date.now()) {
  if (!session) return;
  const seconds = (now - session.startedAt) / 1000;
  await store.recordVoice(session.guildId, session.userId, session.channelId, seconds);
}

async function finishPresence(store, session, now = Date.now()) {
  if (!session) return;
  const seconds = (now - session.startedAt) / 1000;
  await store.recordStatus(session.guildId, session.status, seconds);
  await Promise.all(
    session.activities.map((activity) =>
      store.recordActivity(session.guildId, session.userId, activity, seconds),
    ),
  );
}

function trackedActivities(presence) {
  return (presence?.activities ?? [])
    .filter((activity) => activity.type !== ActivityType.Custom && activity.name)
    .map((activity) => activity.name)
    .filter((name, index, all) => all.indexOf(name) === index)
    .slice(0, 5);
}

export function initializeSessions(client, store) {
  const now = Date.now();
  for (const guild of client.guilds.cache.values()) {
    store.recordMemberCount(guild.id, guild.memberCount).catch(console.error);
    for (const state of guild.voiceStates.cache.values()) {
      if (!state.channelId || state.member?.user.bot) continue;
      if (store.isExcluded(guild.id, { channelId: state.channelId, userId: state.id, roleIds: roleIds(state.member) })) continue;
      voiceSessions.set(sessionKey(guild.id, state.id), {
        guildId: guild.id,
        userId: state.id,
        channelId: state.channelId,
        startedAt: now,
      });
    }
    for (const presence of guild.presences.cache.values()) {
      if (presence.user?.bot) continue;
      const member = presence.member;
      if (store.isExcluded(guild.id, { userId: presence.userId, roleIds: roleIds(member) })) continue;
      presenceSessions.set(sessionKey(guild.id, presence.userId), {
        guildId: guild.id,
        userId: presence.userId,
        status: presence.status ?? 'offline',
        activities: trackedActivities(presence),
        startedAt: now,
      });
    }
  }
}

export async function handleVoiceUpdate(oldState, newState, store) {
  const key = sessionKey(newState.guild.id, newState.id);
  await finishVoice(store, voiceSessions.get(key));
  voiceSessions.delete(key);
  if (!newState.channelId || newState.member?.user.bot) return;
  if (
    store.isExcluded(newState.guild.id, {
      channelId: newState.channelId,
      userId: newState.id,
      roleIds: roleIds(newState.member),
    })
  ) return;
  voiceSessions.set(key, {
    guildId: newState.guild.id,
    userId: newState.id,
    channelId: newState.channelId,
    startedAt: Date.now(),
  });
}

export async function handlePresenceUpdate(oldPresence, newPresence, store) {
  if (!newPresence?.guild || newPresence.user?.bot) return;
  const key = sessionKey(newPresence.guild.id, newPresence.userId);
  await finishPresence(store, presenceSessions.get(key));
  presenceSessions.delete(key);
  if (
    store.isExcluded(newPresence.guild.id, {
      userId: newPresence.userId,
      roleIds: roleIds(newPresence.member),
    })
  ) return;
  presenceSessions.set(key, {
    guildId: newPresence.guild.id,
    userId: newPresence.userId,
    status: newPresence.status ?? 'offline',
    activities: trackedActivities(newPresence),
    startedAt: Date.now(),
  });
}

export async function flushSessions(store) {
  const now = Date.now();
  for (const session of voiceSessions.values()) {
    await finishVoice(store, session, now);
    session.startedAt = now;
  }
  for (const session of presenceSessions.values()) {
    await finishPresence(store, session, now);
    session.startedAt = now;
  }
}

export async function applyStatroles(client, store) {
  for (const guild of client.guilds.cache.values()) {
    const rules = store.getSettings(guild.id).statroles;
    if (!rules.length) continue;
    let members;
    try {
      members = await guild.members.fetch();
    } catch (error) {
      console.error(`Could not fetch members for statroles in ${guild.id}:`, error.message);
      continue;
    }
    for (const rule of rules) {
      const role = guild.roles.cache.get(rule.roleId);
      if (!role?.editable) continue;
      const summary = store.summary(guild.id, rule.days);
      const values = rule.metric === 'voice' ? summary.voiceUsers : summary.users;
      const threshold = rule.metric === 'voice' ? rule.threshold * 60 : rule.threshold;
      for (const member of members.values()) {
        if (member.user.bot) continue;
        const qualifies = (values[member.id] ?? 0) >= threshold;
        const hasRole = member.roles.cache.has(role.id);
        try {
          if (qualifies && !hasRole) await member.roles.add(role, 'Activity-role requirement met');
          if (!qualifies && hasRole) await member.roles.remove(role, 'Activity-role requirement no longer met');
        } catch (error) {
          console.error(`Could not update statrole ${role.id} for ${member.id}:`, error.message);
        }
      }
    }
  }
}

export async function updateCounters(client, store) {
  for (const guild of client.guilds.cache.values()) {
    const counters = store.getSettings(guild.id).counters;
    if (!counters.length) continue;
    const today = store.summary(guild.id, 1);
    const online = guild.presences.cache.filter((presence) => presence.status !== 'offline').size;
    for (const counter of counters) {
      const channel = guild.channels.cache.get(counter.channelId);
      if (!channel?.manageable) continue;
      const name = counter.template
        .replaceAll('{members}', guild.memberCount.toLocaleString())
        .replaceAll('{messages}', today.messages.toLocaleString())
        .replaceAll('{voice}', Math.round(today.voiceSeconds / 60).toLocaleString())
        .replaceAll('{online}', online.toLocaleString())
        .slice(0, 100);
      if (channel.name === name) continue;
      try {
        await channel.setName(name, 'Statistics counter update');
      } catch (error) {
        console.error(`Could not update counter ${channel.id}:`, error.message);
      }
    }
  }
}
