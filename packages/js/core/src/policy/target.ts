/**
 * Audience matching of a common Target (§S12.2 "Targeting", §S7.3 overlay target).
 *
 * Identity selectors (all, devices, users, subscribers, households, groups) are OR-ed; constraints (channels,
 * contents, regions, platforms, percent) are AND-ed with that result; an empty constraint list does not constrain.
 * Exact rules chosen here (proposed spec text in the WEB-3 report):
 *  - A target that sets no identity selector at all (all false or absent, every list empty) leaves the identity
 *    unrestricted, as an absent overlay target does; the constraints still apply.
 *  - users matches the host's userId as given or as the identity.hash client form (sha256 of salt:id, or of id).
 *  - regions matches geo.country or geo.region of the host context (ISO 3166-1 / ISO 3166-2 codes).
 *  - channels and contents compare with Source.channelId / Source.contentId of what is playing; nothing playing
 *    fails a non-empty list.
 *  - percent: stable bucket of sha256(deviceId + ":" + key) < percent (key: envelope id, or overlay id).
 */
import type { OverlayTarget } from "../overlay/model.js";
import { bucketWord } from "../util/stable-bucket.js";
import { sha256Sync, sha256SyncHex } from "../util/sha256.js";
import { utf8Encode } from "../util/encoding.js";

export interface TargetFacts {
  deviceId: string;
  platform: string;
  userId: string | null;
  /** identity.salt when identity.hash is client (null: none). */
  userSalt: string | null;
  subscriberId: string | null;
  householdId: string | null;
  groups: readonly string[];
  country: string | null;
  region: string | null;
  /** What plays now. */
  channelId: string | null;
  contentId: string | null;
}

export function inPercent(deviceId: string, key: string, percent: number): boolean {
  if (percent >= 100) return true;
  if (percent <= 0) return false;
  return bucketWord(sha256Sync(utf8Encode(`${deviceId}:${key}`))) % 100 < percent;
}

/** Why a target did not match, or null when it matches. */
export function targetMismatch(t: OverlayTarget, f: TargetFacts, percentKey: string): string | null {
  const identitySet = t.all || t.devices.length > 0 || t.users.length > 0 || t.subscribers.length > 0 || t.households.length > 0 || t.groups.length > 0;
  if (identitySet) {
    const userForms = f.userId === null ? [] : [f.userId, sha256SyncHex(f.userSalt ? `${f.userSalt}:${f.userId}` : f.userId)];
    const hit =
      t.all ||
      t.devices.includes(f.deviceId) ||
      t.users.some((u) => userForms.includes(u)) ||
      (f.subscriberId !== null && t.subscribers.includes(f.subscriberId)) ||
      (f.householdId !== null && t.households.includes(f.householdId)) ||
      t.groups.some((g) => f.groups.includes(g));
    if (!hit) return "identity";
  }
  if (t.channels.length > 0 && (f.channelId === null || !t.channels.includes(f.channelId))) return "channel";
  if (t.contents.length > 0 && (f.contentId === null || !t.contents.includes(f.contentId))) return "content";
  if (t.regions.length > 0 && !t.regions.some((r) => r === f.country || r === f.region)) return "region";
  if (t.platforms.length > 0 && !t.platforms.includes(f.platform)) return "platform";
  if (!inPercent(f.deviceId, percentKey, t.percent)) return "percent";
  return null;
}
