import { prisma } from "~/server/db";

const ACCOUNT_STATUS_FIELDS = {
	isActive: true,
	role: true,
	expiresAt: true,
	userGroup: { select: { expiresAt: true } },
} as const;

type AccountStatus = {
	isActive: boolean;
	role: string;
	expiresAt?: Date | null;
	userGroup?: { expiresAt?: Date | null } | null;
};

const isPast = (date: Date | null | undefined) =>
	Boolean(date && new Date(date) < new Date());

/** Shared account status rule. */
export function isAccountUsable(user: AccountStatus): boolean {
	if (!user.isActive || isPast(user.expiresAt)) return false;
	return user.role === "ADMIN" || !isPast(user.userGroup?.expiresAt);
}

/** Account status for a user id, read from the database. */
export async function isAccountActive(userId: string): Promise<boolean> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: ACCOUNT_STATUS_FIELDS,
	});
	return Boolean(user && isAccountUsable(user));
}
