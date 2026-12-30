import type { PrismaClient } from "@prisma/client";
import type { MemberCounts } from "~/types/local/member";

/** Counts with the text the network tables show: "authorized (total)". */
export const toMemberCounts = (authorized: number, total: number): MemberCounts => ({
	authorized,
	total,
	display: `${authorized} (${total})`,
});

/**
 * Counts the active members of every given network in one query, without loading
 * the member rows. Stashed and permanently deleted members are left out. Networks
 * without members get zeros, so every requested id has an entry.
 */
export const countMembersByNetwork = async (
	db: Pick<PrismaClient, "network_members">,
	nwids: string[],
): Promise<Map<string, MemberCounts>> => {
	const counts = new Map(nwids.map((nwid) => [nwid, toMemberCounts(0, 0)]));
	if (nwids.length === 0) return counts;

	const groups = await db.network_members.groupBy({
		by: ["nwid", "authorized"],
		where: { nwid: { in: nwids }, deleted: false, permanentlyDeleted: false },
		_count: { _all: true },
	});
	for (const { nwid, authorized, _count } of groups) {
		const current = counts.get(nwid) ?? toMemberCounts(0, 0);
		counts.set(
			nwid,
			toMemberCounts(
				current.authorized + (authorized ? _count._all : 0),
				current.total + _count._all,
			),
		);
	}
	return counts;
};
