import { prisma } from "~/server/db";

/**
 * True when the instance requires two factor authentication and this user still
 * has to set it up. Until then the session may only be used to do that.
 *
 * Users without a local password only sign in through OAuth, where the provider
 * is responsible for the second factor. They have nothing to set up here, and
 * the same goes for everyone when OAuth is the only way to sign in.
 */
export const isTwoFactorSetupRequired = async (userId: string): Promise<boolean> => {
	if (process.env.OAUTH_EXCLUSIVE_LOGIN?.toLowerCase() === "true") return false;

	const options = await prisma.globalOptions.findFirst({
		where: { id: 1 },
		select: { requireTwoFactor: true },
	});
	if (!options?.requireTwoFactor) return false;

	const pendingUser = await prisma.user.findFirst({
		where: { id: userId, twoFactorEnabled: false, hash: { not: null } },
		select: { id: true },
	});
	return pendingUser !== null;
};
