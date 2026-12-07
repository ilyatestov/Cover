import rulesJson from './rules.json' with { type: 'json' };
import type { DistributorProfileId, DistributorRuleProfile } from './types';

interface RulesFileShape {
  defaultProfileId: DistributorProfileId;
  profiles: DistributorRuleProfile[];
}

const parsed = rulesJson as unknown as RulesFileShape;

export const DEFAULT_PROFILE_ID: DistributorProfileId = parsed.defaultProfileId ?? 'standard';
export const DISTRIBUTOR_PROFILES: readonly DistributorRuleProfile[] = parsed.profiles;

export function getDistributorProfile(
  profileId?: DistributorProfileId | string | null
): DistributorRuleProfile {
  if (profileId) {
    const found = DISTRIBUTOR_PROFILES.find((p) => p.id === profileId);
    if (found) return found;
  }
  return DISTRIBUTOR_PROFILES[0];
}
