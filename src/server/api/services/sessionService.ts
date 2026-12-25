import type { PrismaClient } from "@prisma/client";
import type { Server } from "socket.io";
import { userRoom } from "~/utils/socketChannels";

/**
 * Sign a user out everywhere and close their live connections, except for the
 * session given as `keepSessionId`.
 */
export async function endUserSessions(
	ctx: { prisma: Pick<PrismaClient, "session">; wss?: Server | null },
	userId: string,
	keepSessionId?: string,
): Promise<void> {
	await ctx.prisma.session.deleteMany({
		where: { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
	});

	const sockets = (await ctx.wss?.in(userRoom(userId)).fetchSockets()) ?? [];
	for (const socket of sockets) {
		if (!keepSessionId || socket.data.sessionId !== keepSessionId) {
			socket.disconnect(true);
		}
	}
}
