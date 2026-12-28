import type { User } from "@prisma/client";
import { compare } from "bcryptjs";
import type { NextApiResponse } from "next";
import rateLimit from "~/utils/rateLimit";

// Same window and budget as the other sensitive auth operations:
// RATE_LIMIT_MAX_REQUESTS_SHORT attempts per RATE_LIMIT_WINDOW minutes.
const RATE_LIMIT_WINDOW_MS =
	(Number.parseInt(process.env.RATE_LIMIT_WINDOW || "10", 10) || 10) * 60 * 1000;
const ATTEMPT_LIMIT =
	Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS_SHORT || "10", 10) || 10;

const limiter = rateLimit({ interval: RATE_LIMIT_WINDOW_MS });

export type AccountPasswordResult = "correct" | "incorrect" | "too-many-attempts";

/**
 * Checks the password a signed in user enters to confirm a change to their own
 * account. Every place that asks for it shares one budget per account. The empty
 * request object keeps the client address out of the key.
 */
export const checkAccountPassword = async (
	user: Pick<User, "id" | "hash">,
	password: string,
	res: Pick<NextApiResponse, "setHeader"> | null,
): Promise<AccountPasswordResult> => {
	try {
		await limiter.check({}, res, ATTEMPT_LIMIT, `ACCOUNT_PASSWORD:${user.id}`);
	} catch {
		return "too-many-attempts";
	}
	return (await compare(password, user.hash)) ? "correct" : "incorrect";
};
