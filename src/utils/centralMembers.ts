import type { MemberEntity } from "~/types/local/member";
import { compareMemberStatus } from "./memberStatus";
import { sortIP } from "./sorting";

const firstAddress = (member: MemberEntity) =>
	member.ipAssignments?.[0]?.split("/")[0] ?? "";

const sortValue = (member: MemberEntity, column: string): bigint | number | string => {
	if (column === "ipAssignments") return sortIP(firstAddress(member));
	if (column === "physicalAddress") {
		return sortIP(member.physicalAddress?.split("/")[0] ?? "");
	}
	const value: unknown = member[column as keyof MemberEntity];
	if (typeof value === "number" || typeof value === "boolean") return Number(value);
	return typeof value === "string" ? value.toLowerCase() : "";
};

/**
 * Searches and sorts the members of a ZeroTier Central network. They are not in the
 * database, so the queries for local networks can't be used. Equal members stay in the
 * order of their ID, so that pages never overlap.
 */
export const findCentralMembers = (
	members: MemberEntity[],
	{
		search = "",
		sortBy,
		sortDir,
	}: { search?: string; sortBy: string; sortDir: "asc" | "desc" },
): MemberEntity[] => {
	const needle = search.toLowerCase();
	const direction = sortDir === "desc" ? -1 : 1;
	const compare = (a: MemberEntity, b: MemberEntity) => {
		if (sortBy === "conStatus") return compareMemberStatus(a, b, true);
		const [valueA, valueB] = [sortValue(a, sortBy), sortValue(b, sortBy)];
		return valueA < valueB ? -1 : valueA > valueB ? 1 : 0;
	};

	return members
		.filter(
			(member) =>
				[member.id, member.name, member.physicalAddress].some((value) =>
					value?.toLowerCase().includes(needle),
				) || member.ipAssignments?.includes(search),
		)
		.sort((a, b) => direction * compare(a, b) || (a.id < b.id ? -1 : 1));
};
