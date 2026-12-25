import { Role } from "@prisma/client";
import { z } from "zod";
import {
	adminRoleProtectedRoute,
	createTRPCRouter,
	protectedProcedure,
} from "~/server/api/trpc";
import { throwError } from "~/server/helpers/errorHandler";
import { checkNetworkAccess, hasNetworkRole } from "~/utils/networkAccess";
import { NOTES_MAX_LENGTH } from "~/utils/notes";
import { checkUserOrganizationRole } from "~/utils/role";

// Network notes follow the member notes: hidden from READ_ONLY, open to USER and
// up. On personal networks only the author passes checkNetworkAccess.
const NETWORK_NOTES_ROLE: Role = Role.USER;

// Organization notes are read by everyone who works on its networks, and written
// by the same role that may change the organization name and description.
const ORG_NOTES_VIEW_ROLE: Role = Role.USER;
const ORG_NOTES_EDIT_ROLE: Role = Role.ADMIN;

const notesInput = z.string().trim().max(NOTES_MAX_LENGTH);

const HIDDEN_NOTES = { notes: "", canView: false, canEdit: false };

const hasOrganizationRole = async (
	ctx: Parameters<typeof checkUserOrganizationRole>[0]["ctx"],
	organizationId: string,
	minimumRequiredRole: Role,
) => {
	try {
		await checkUserOrganizationRole({ ctx, organizationId, minimumRequiredRole });
		return true;
	} catch {
		return false;
	}
};

/** An admin does not get to see what the other admins wrote about them. */
const assertNotOwnAccount = (sessionUserId: string, userId: string) => {
	if (sessionUserId === userId) {
		throwError("You can't access the notes about your own account", "FORBIDDEN");
	}
};

// The note text itself is never written to the activity log.
const logAction = (notes: string, target: string) =>
	`${notes ? "Updated" : "Cleared"} notes of ${target}`;

export const notesRouter = createTRPCRouter({
	getNetworkNotes: protectedProcedure
		.input(z.object({ nwid: z.string() }))
		.query(async ({ ctx, input }) => {
			await checkNetworkAccess(ctx, input.nwid, Role.READ_ONLY);
			if (!(await hasNetworkRole(ctx, input.nwid, NETWORK_NOTES_ROLE))) {
				return HIDDEN_NOTES;
			}

			const note = await ctx.prisma.networkNote.findUnique({
				where: { nwid: input.nwid },
				select: { notes: true },
			});
			return { notes: note?.notes ?? "", canView: true, canEdit: true };
		}),
	updateNetworkNotes: protectedProcedure
		.input(z.object({ nwid: z.string(), notes: notesInput }))
		.mutation(async ({ ctx, input: { nwid, notes } }) => {
			await checkNetworkAccess(ctx, nwid, NETWORK_NOTES_ROLE);

			const updatedById = ctx.session.user.id;
			if (notes) {
				await ctx.prisma.networkNote.upsert({
					where: { nwid },
					create: { nwid, notes, updatedById },
					update: { notes, updatedById },
				});
			} else {
				await ctx.prisma.networkNote.deleteMany({ where: { nwid } });
			}

			const network = await ctx.prisma.network.findUnique({
				where: { nwid },
				select: { organizationId: true },
			});
			await ctx.prisma.activityLog.create({
				data: {
					action: logAction(notes, `network ${nwid}`),
					performedById: updatedById,
					organizationId: network?.organizationId ?? null,
				},
			});
			return { hasNotes: !!notes };
		}),

	getOrganizationNotes: protectedProcedure
		.input(z.object({ organizationId: z.string() }))
		.query(async ({ ctx, input: { organizationId } }) => {
			await checkUserOrganizationRole({
				ctx,
				organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});
			if (!(await hasOrganizationRole(ctx, organizationId, ORG_NOTES_VIEW_ROLE))) {
				return HIDDEN_NOTES;
			}

			const note = await ctx.prisma.organizationNote.findUnique({
				where: { organizationId },
				select: { notes: true },
			});
			const canEdit = await hasOrganizationRole(ctx, organizationId, ORG_NOTES_EDIT_ROLE);
			return { notes: note?.notes ?? "", canView: true, canEdit };
		}),
	updateOrganizationNotes: protectedProcedure
		.input(z.object({ organizationId: z.string(), notes: notesInput }))
		.mutation(async ({ ctx, input: { organizationId, notes } }) => {
			await checkUserOrganizationRole({
				ctx,
				organizationId,
				minimumRequiredRole: ORG_NOTES_EDIT_ROLE,
			});

			const updatedById = ctx.session.user.id;
			if (notes) {
				await ctx.prisma.organizationNote.upsert({
					where: { organizationId },
					create: { organizationId, notes, updatedById },
					update: { notes, updatedById },
				});
			} else {
				await ctx.prisma.organizationNote.deleteMany({ where: { organizationId } });
			}

			await ctx.prisma.activityLog.create({
				data: {
					action: logAction(notes, "the organization"),
					performedById: updatedById,
					organizationId,
				},
			});
			return { hasNotes: !!notes };
		}),

	// Only ids are returned, so the users table can show an indicator without
	// shipping the note texts.
	getNotedUserIds: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const rows = await ctx.prisma.userNote.findMany({
			where: { userId: { not: ctx.session.user.id } },
			select: { userId: true },
		});
		return rows.map((row) => row.userId);
	}),
	getUserNotes: adminRoleProtectedRoute
		.input(z.object({ userId: z.string() }))
		.query(async ({ ctx, input: { userId } }) => {
			assertNotOwnAccount(ctx.session.user.id, userId);

			const note = await ctx.prisma.userNote.findUnique({
				where: { userId },
				select: { notes: true },
			});
			return { notes: note?.notes ?? "", canView: true, canEdit: true };
		}),
	updateUserNotes: adminRoleProtectedRoute
		.input(z.object({ userId: z.string(), notes: notesInput }))
		.mutation(async ({ ctx, input: { userId, notes } }) => {
			assertNotOwnAccount(ctx.session.user.id, userId);

			const user = await ctx.prisma.user.findUnique({
				where: { id: userId },
				select: { id: true },
			});
			if (!user) return throwError("User not found!", "NOT_FOUND");

			const updatedById = ctx.session.user.id;
			if (notes) {
				await ctx.prisma.userNote.upsert({
					where: { userId },
					create: { userId, notes, updatedById },
					update: { notes, updatedById },
				});
			} else {
				await ctx.prisma.userNote.deleteMany({ where: { userId } });
			}

			await ctx.prisma.activityLog.create({
				data: {
					action: logAction(notes, `user ${userId}`),
					performedById: updatedById,
				},
			});
			return { hasNotes: !!notes };
		}),
});
