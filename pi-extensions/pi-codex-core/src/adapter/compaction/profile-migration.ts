import type { EffectiveModelProfile, ResolvedModelProfile } from "@oai404iao/pi-codex-runtime/internal/model-catalog/types";
import { createHash } from "node:crypto";

// Current bundled hashes and reviewed historical hashes in release order.
const reviewedProfiles: Record<string, readonly [current: string, ...historical: string[]]> = {
	"openai/gpt-5.6-sol": ["a12fca7f9c21046b", "3ffd88597175e11a", "6cb0962048490234", "ca494cf82f19d13c"],
	"openai/gpt-6.1-sol": ["a12fca7f9c21046b", "3ffd88597175e11a", "6cb0962048490234", "ca494cf82f19d13c"],
	"openai/gpt-5.6-terra": ["c456091aa7a74718", "3ffd88597175e11a", "684fb3bd165b4364", "4e248e2fbc560038"],
	"openai/gpt-5.6-luna": ["c456091aa7a74718", "3ffd88597175e11a", "684fb3bd165b4364", "4e248e2fbc560038"],
	"openai/gpt-5.5": ["c82e1612936ac39a", "0170ea402464164e", "0121c311a15cd358", "6e4ad1e55781fd74"],
	"openai/gpt-5.4": ["e312b2fb5501a5c6", "e020eb8c2dfe85f6", "e1d625d42c91b055", "7184c9573c20d378"],
	"openai/gpt-5.4-mini": ["af2dabff599df506", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8"],
	"openai/gpt-5.2": ["2821da1094381e32", "46448b062babfe16", "91ef9c281a8a9fd4", "0b5f2bda5a3d6bb2"],
	"openai/codex-auto-review": ["af2dabff599df506", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8"],
	"openai/gpt-5": ["282c3b6a05ca880b", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce"],
	"openai/gpt-5-mini": ["2821da1094381e32", "46448b062babfe16", "91ef9c281a8a9fd4", "0b5f2bda5a3d6bb2"],
	"openai/gpt-5.1": ["282c3b6a05ca880b", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce"],
	"openai/gpt-5.1-codex": ["282c3b6a05ca880b", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce"],
	"openai/gpt-5.3-codex": ["af2dabff599df506", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8"],
	"openai-codex/gpt-5.6-sol": ["8f693b639b0ad193", "edf3dad13ceaa4d6", "848ea196a09d3ab0", "6ed90ecabea9b8bf"],
	"openai-codex/gpt-6-sol": ["a38cd3a21eb2cebd", "cadfaef369d49300", "372ef25b035a56bb", "79b762db68178a02"],
	"openai-codex/gpt-6-luna": ["a38cd3a21eb2cebd", "cadfaef369d49300", "372ef25b035a56bb", "79b762db68178a02"],
	"openai-codex/gpt-6-astra": ["8f693b639b0ad193", "edf3dad13ceaa4d6", "848ea196a09d3ab0", "6ed90ecabea9b8bf"],
	"openai-codex/gpt-5.6-terra": ["cd3805d88006027c", "edf3dad13ceaa4d6", "7666ef477e06833e", "b4e138126aa10f5f"],
	"openai-codex/gpt-5.6-luna": ["cd3805d88006027c", "edf3dad13ceaa4d6", "7666ef477e06833e", "b4e138126aa10f5f"],
	"openai-codex/gpt-5.5": ["fd234e2667b3fb6d", "9e7f4d6833f6fa90", "977f83e16ab2bbff", "53799230e8ba5f76"],
	"openai-codex/gpt-5.4": ["446cadea639307d1", "ffd0ddaf49ad4cbf", "6f61d2933d73bfc1", "f00d72db4938fd6e"],
	"openai-codex/gpt-5.4-mini": ["89437275862983ba", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735"],
	"openai-codex/gpt-5.2": ["f22794aa75016248", "cf9d2786d1ce5bb7", "612c070f776a1741", "d788b58cccba0816"],
	"openai-codex/codex-auto-review": ["89437275862983ba", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735"],
	"openai-codex/gpt-5": ["74a532cb043d00c6", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f"],
	"openai-codex/gpt-5-mini": ["f22794aa75016248", "cf9d2786d1ce5bb7", "612c070f776a1741", "d788b58cccba0816"],
	"openai-codex/gpt-5.1": ["74a532cb043d00c6", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f"],
	"openai-codex/gpt-5.1-codex": ["74a532cb043d00c6", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f"],
	"openai-codex/gpt-5.3-codex": ["89437275862983ba", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735"],
};

function profileDigest(value: unknown): string {
	const stable = (item: unknown): unknown => {
		if (Array.isArray(item)) return item.map(stable);
		if (!item || typeof item !== "object") return item;
		return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, stable(entry)]));
	};
	return createHash("sha256").update(JSON.stringify(stable(value))).digest("hex").slice(0, 16);
}

function matchesPreviousPricingShape(profile: EffectiveModelProfile, hash: string): boolean {
	const { serviceTierCostMultipliers, ...rest } = profile;
	const entries = Object.entries(serviceTierCostMultipliers);
	if (entries.length === 0) return profileDigest({ ...rest, fast: false }) === hash;
	if (entries.length !== 1) return false;
	const [[serviceTier, costMultiplier]] = entries;
	return profileDigest({ ...rest, fast: { serviceTier, costMultiplier } }) === hash;
}

export function matchesCheckpointProfile(profile: ResolvedModelProfile | undefined, hash: string): boolean {
	if (!profile) return false;
	// The wire-off suffix belongs to transport cache isolation, not checkpoint identity.
	if (/^[a-f0-9]{16}:wire-off$/.test(hash)) hash = hash.slice(0, -":wire-off".length);
	if (profile.profileHash === hash) return true;
	if (profile.profileHash !== profileDigest(profile.effective)) return false;
	const useResponsesProfile = profile.effective.compaction === "pi";
	const effective = useResponsesProfile ? { ...profile.effective, compaction: "responses" as const } : profile.effective;
	// Generation policy may change without changing any replay-affecting profile field.
	const effectiveHash = useResponsesProfile ? profileDigest(effective) : profile.profileHash;
	if (effectiveHash === hash || matchesPreviousPricingShape(effective, hash)) return true;
	const sources = useResponsesProfile ? profile.sources.filter(source => source !== "legacy") : profile.sources;
	if (sources.length !== 1 || sources[0] !== "bundled") return false;
	const reviewed = reviewedProfiles[profile.id];
	if (!reviewed) return false;
	const [currentHash, ...historicalHashes] = reviewed;
	return effectiveHash === currentHash && historicalHashes.includes(hash);
}
