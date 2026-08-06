import { ChannelType } from 'discord.js';

const DISCORD_ID = /^\d{17,20}$/;

export const DEFAULT_ENGAGEMENT_SETTINGS = Object.freeze({
  announcementChannelIds: [],
  trackScheduledEvents: true,
});

export function normalizeEngagementSettings(value = {}) {
  return {
    announcementChannelIds: [...new Set(
      (Array.isArray(value.announcementChannelIds) ? value.announcementChannelIds : [])
        .map(String)
        .filter((id) => DISCORD_ID.test(id)),
    )].slice(0, 50),
    trackScheduledEvents: value.trackScheduledEvents !== false,
  };
}

export function reactionEmojiKey(emoji = {}) {
  const id = String(emoji.id ?? '');
  const name = String(emoji.name ?? '').trim().slice(0, 100);
  return id ? `custom:${id}` : `unicode:${name || 'unknown'}`;
}

export function isAnnouncementChannelCandidate(channel) {
  if (!channel) return false;
  if (channel.type === ChannelType.GuildAnnouncement) return true;
  return /(^|[-_\s])announcements?($|[-_\s])/i.test(String(channel.name ?? ''));
}

export function scheduledEventRecord(event) {
  return {
    guildId: event.guildId ?? event.guild?.id,
    eventId: event.id,
    channelId: event.channelId ?? null,
    name: String(event.name ?? 'Scheduled event').slice(0, 100),
    scheduledStartAt: event.scheduledStartAt ?? null,
    scheduledEndAt: event.scheduledEndAt ?? null,
    status: String(event.status ?? 'UNKNOWN'),
    entityType: String(event.entityType ?? 'UNKNOWN'),
    userCount: Number.isInteger(event.userCount) ? event.userCount : null,
  };
}
