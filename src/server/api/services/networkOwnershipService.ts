import type { Prisma, PrismaClient } from "@prisma/client";
import type { UserContext } from "~/types/ctx";
import { throwError } from "~/server/helpers/errorHandler";
import { removeNetworkFromController } from "~/server/api/services/networkService";
import * as ztController from "~/utils/ztApi";

/**
 * Personal network ownership, changed by the instance admin only. Callers must be
 * behind `adminRoleProtectedRoute`: the admin does not own the networks, so
 * `checkNetworkAccess` does not apply here. Every query is tied to `fromUserId`
 * instead, so a network id alone never moves a network.
 */

type TransferInput = {
	fromUserId: string;
	toUserId: string;
	/** Omit to transfer every network the user owns. */
	nwids?: string[];
	performedById: string;
};

/**
 * Row locks on the users. They serialize transfers to the same recipient, so the
 * group limit cannot be overshot, and they block a new network from being linked
 * to a user that is about to be deleted. Sorted, so two requests cannot deadlock.
 */
const lockUsers = async (tx: Prisma.TransactionClient, userIds: string[]) => {
	for (const id of [...userIds].sort()) {
		await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR UPDATE`;
	}
};

const isPast = (date: Date | null | undefined) => Boolean(date && date < new Date());

const assertRecipientCanOwn = async (
	tx: Prisma.TransactionClient,
	toUserId: string,
	incoming: number,
) => {
	const recipient = await tx.user.findUnique({
		where: { id: toUserId },
		select: {
			email: true,
			role: true,
			isActive: true,
			expiresAt: true,
			userGroup: { select: { maxNetworks: true, expiresAt: true } },
			_count: { select: { network: true } },
		},
	});
	if (!recipient) {
		return throwError("The new owner was not found", "NOT_FOUND");
	}

	// The daily expiry job deauthorizes every member on the networks of an
	// expired user, so such an account must not receive any.
	const expired =
		recipient.role !== "ADMIN" &&
		(isPast(recipient.expiresAt) || isPast(recipient.userGroup?.expiresAt));
	if (!recipient.isActive || expired) {
		return throwError("The new owner's account is disabled or expired");
	}

	const limit = recipient.userGroup?.maxNetworks;
	if (typeof limit === "number" && recipient._count.network + incoming > limit) {
		return throwError(
			`The new owner's user group allows ${limit} networks, and the account already has ${recipient._count.network}.`,
			"FORBIDDEN",
		);
	}
	return recipient;
};

const transferInTransaction = async (
	tx: Prisma.TransactionClient,
	{ fromUserId, toUserId, nwids, performedById }: TransferInput,
) => {
	if (fromUserId === toUserId) {
		return throwError("The user already owns these networks");
	}
	await lockUsers(tx, [fromUserId, toUserId]);

	const requested = nwids && [...new Set(nwids)];
	const where = {
		authorId: fromUserId,
		...(requested ? { nwid: { in: requested } } : {}),
	};
	const networks = await tx.network.findMany({
		where,
		select: { nwid: true, nw_userid: { select: { email: true } } },
	});
	if (requested && networks.length !== requested.length) {
		return throwError("Network not found!", "NOT_FOUND");
	}
	if (networks.length === 0) return 0;

	const recipient = await assertRecipientCanOwn(tx, toUserId, networks.length);

	await tx.network.updateMany({ where, data: { authorId: toUserId } });
	await tx.activityLog.createMany({
		data: networks.map(({ nwid, nw_userid }) => ({
			action: `Transferred network ${nwid} from ${nw_userid?.email} to ${recipient.email}`,
			performedById,
		})),
	});
	return networks.length;
};

/** Moves personal networks to another user, all of them or none. */
export const transferUserNetworks = (prisma: PrismaClient, input: TransferInput) =>
	prisma.$transaction((tx) => transferInTransaction(tx, input));

/** Transfers every network of a user and deletes the user, in one transaction. */
export const transferNetworksAndDeleteUser = (
	prisma: PrismaClient,
	input: Omit<TransferInput, "nwids">,
) =>
	prisma.$transaction(async (tx) => {
		await transferInTransaction(tx, input);
		await tx.user.delete({ where: { id: input.fromUserId }, select: { id: true } });
	});

/**
 * Deletes every network a user owns. The controller goes first: when it fails,
 * the error stops the deletion and the remaining networks keep their owner, so
 * nothing is left running on the controller that ZTNET no longer knows about.
 */
export const deleteUserNetworks = async (ctx: UserContext, userId: string) => {
	const { prisma } = ctx;
	const networks = await prisma.network.findMany({
		where: { authorId: userId },
		select: { nwid: true },
	});
	if (networks.length === 0) return;

	// A network that is already gone from the controller only has a row left.
	const onController = new Set(
		(await ztController.get_controller_networks(ctx)) as string[],
	);
	for (const { nwid } of networks) {
		if (onController.has(nwid)) {
			await removeNetworkFromController(ctx, nwid);
		}
		await prisma.network.deleteMany({ where: { nwid, authorId: userId } });
		await prisma.activityLog.create({
			data: {
				action: `Deleted network ${nwid}`,
				performedById: ctx.session.user.id,
			},
		});
	}
};

/**
 * Deletes a user that owns no networks. Deleting the row would cascade to the
 * networks in the database and leave them running on the controller, so it is
 * refused while there are any.
 */
export const deleteUserWithoutNetworks = (prisma: PrismaClient, userId: string) =>
	prisma.$transaction(async (tx) => {
		await lockUsers(tx, [userId]);
		if ((await tx.network.count({ where: { authorId: userId } })) > 0) {
			return throwError(
				"This user owns networks. Choose whether to transfer or delete them.",
				"PRECONDITION_FAILED",
			);
		}
		await tx.user.delete({ where: { id: userId }, select: { id: true } });
	});
