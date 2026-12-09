export const SERVICE_TIERS = ["auto", "default", "flex", "priority", "ultrafast"] as const;

export type ServiceTier = typeof SERVICE_TIERS[number];

export function isServiceTier(value: unknown): value is ServiceTier {
	return SERVICE_TIERS.some(tier => tier === value);
}
