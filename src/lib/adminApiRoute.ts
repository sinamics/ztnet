import type { NextApiRequest, NextApiResponse } from "next";
import { getActiveSession } from "~/lib/authSession";
import { isTwoFactorSetupRequired } from "~/server/api/services/twoFactorPolicyService";

/**
 * For plain API routes: applies the same rules as adminRoleProtectedRoute in tRPC.
 * Answers the request and returns false when the user may not go on.
 */
export const requireAdmin = async (
	req: NextApiRequest,
	res: NextApiResponse,
): Promise<boolean> => {
	const session = await getActiveSession(req.headers);
	if (!session) {
		res.status(401).json({ message: "Authorization Error" });
		return false;
	}
	if (session.user?.role !== "ADMIN") {
		res.status(403).json({ message: "Forbidden" });
		return false;
	}
	if (await isTwoFactorSetupRequired(session.user.id)) {
		res.status(403).json({ message: "Two factor authentication setup is required" });
		return false;
	}
	if (session.user.requestChangePassword) {
		res.status(403).json({ message: "Password change is required" });
		return false;
	}
	return true;
};
