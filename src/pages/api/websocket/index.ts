import type { NextApiRequest, NextApiResponse } from "next";
import { Server } from "socket.io";
import { Role } from "@prisma/client";
import { getActiveSession } from "~/lib/authSession";
import { isTwoFactorSetupRequired } from "~/server/api/services/twoFactorPolicyService";
import { prisma } from "~/server/db";
import { checkNetworkAccess } from "~/utils/networkAccess";
import { syncManager, networkRoom } from "~/server/sync/syncManager";
import { isAccountActive } from "~/utils/accountStatus";
import { userRoom } from "~/utils/socketChannels";
import type { UserContext } from "~/types/ctx";

// How often the account status is refreshed for a connected socket.
const ACCOUNT_CHECK_INTERVAL_MS = 60 * 1000;

interface SocketIoExtension {
	socket: {
		server: {
			io: Server;
		};
	};
}

export type NextApiResponseWithSocketIo = NextApiResponse & SocketIoExtension;
const SocketHandler = async (req: NextApiRequest, res: NextApiResponseWithSocketIo) => {
	const session = await getActiveSession(req.headers);
	if (!session) {
		res.status(401).json({ message: "Authorization Error" });
		return;
	}
	if (await isTwoFactorSetupRequired(session.user.id)) {
		res.status(403).json({ message: "Two factor authentication setup is required" });
		return;
	}

	if (session.user.requestChangePassword) {
		res.status(403).json({ message: "Password change is required" });
		return;
	}

	if (!res.socket.server.io) {
		// biome-ignore lint/suspicious/noConsoleLog: <explanation>
		console.log("Socket is initializing");

		//@ts-expect-error assinging to a property that doesn't exist
		const io = new Server(res.socket.server, {
			addTrailingSlash: false,
		});
		res.socket.server.io = io;

		// Require a valid session for EVERY socket: reject unauthenticated
		// connections outright (no unauthenticated client may hold a socket at all),
		// then enforce per-network access again at subscribe time (defense in depth).
		io.use(async (socket, next) => {
			try {
				const s = await getActiveSession(socket.handshake.headers);
				if (!s) return next(new Error("unauthorized"));
				if (s.user.requestChangePassword || (await isTwoFactorSetupRequired(s.user.id))) {
					return next(new Error("unauthorized"));
				}
				socket.data.userId = s.user.id;
				socket.data.sessionId = s.session.id;
				next();
			} catch {
				next(new Error("unauthorized"));
			}
		});

		// Subscription-driven live member sync: while a client is viewing a network,
		// the SyncManager reconciles it every ~10s and pushes a "changed" event.
		io.on("connection", (socket) => {
			const subscribed = new Set<string>();
			const userId = socket.data.userId as string | undefined;
			const ctx = {
				session: { user: { id: userId } },
				prisma,
			} as unknown as UserContext;

			// Events meant for one user, such as organization chat messages, are
			// emitted to this room.
			if (userId) socket.join(userRoom(userId));

			// There is no event for every status change, so refresh it on a timer.
			const accountCheck = setInterval(async () => {
				try {
					if (!userId || !(await isAccountActive(userId))) socket.disconnect(true);
				} catch {
					// database unavailable, checked again at the next interval
				}
			}, ACCOUNT_CHECK_INTERVAL_MS);

			socket.on("subscribe:network", async ({ nwid }: { nwid?: string }) => {
				if (!nwid || subscribed.has(nwid) || !userId) return;
				// before the check, so a second click does not subscribe twice
				subscribed.add(nwid);
				try {
					await checkNetworkAccess(ctx, nwid, Role.READ_ONLY);
				} catch {
					return; // no access → ignore silently
				}
				socket.join(networkRoom(nwid));
				syncManager.acquire(io, ctx, nwid);
			});

			socket.on("unsubscribe:network", ({ nwid }: { nwid?: string }) => {
				if (!nwid || !subscribed.delete(nwid)) return;
				socket.leave(networkRoom(nwid));
				syncManager.release(nwid);
			});

			socket.on("disconnect", () => {
				clearInterval(accountCheck);
				for (const nwid of subscribed) syncManager.release(nwid);
				subscribed.clear();
			});
		});
	}
	res.end();
};

export const config = {
	api: {
		bodyParser: false,
	},
};

export default SocketHandler;
