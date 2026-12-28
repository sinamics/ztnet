import { toNodeHandler } from "better-auth/node";
import { auth } from "~/lib/auth";
import { CLIENT_ADDRESS_HEADER, getClientAddress } from "~/utils/clientAddress";
import type { NextApiRequest, NextApiResponse } from "next";

// better-auth handles its own body parsing
export const config = {
	api: {
		bodyParser: false,
	},
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	// Better Auth counts sign-in attempts per address, see `ipAddressHeaders`.
	const address = getClientAddress(req);
	if (address) req.headers[CLIENT_ADDRESS_HEADER] = address;
	else delete req.headers[CLIENT_ADDRESS_HEADER];

	return toNodeHandler(auth)(req, res);
}
