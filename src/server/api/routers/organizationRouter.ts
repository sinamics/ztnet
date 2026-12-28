import { uniqueNamesGenerator } from "unique-names-generator";
import { z } from "zod";
import {
	createTRPCRouter,
	adminRoleProtectedRoute,
	protectedProcedure,
	publicProcedure,
} from "~/server/api/trpc";
import { IPv4gen } from "~/utils/IPv4gen";
import { deleteNetworkWithoutAccessCheck } from "./networkRouter";
import * as ztController from "~/utils/ztApi";
import {
	ORG_INVITE_TOKEN_SECRET,
	decrypt,
	encrypt,
	generateInstanceSecret,
} from "~/utils/encryption";
import { sendMailWithTemplate } from "~/utils/mail";
import {
	Invitation,
	network,
	network_members,
	Organization,
	Role,
	User,
	UserOrganizationRole,
	Webhook,
} from "@prisma/client";
import { checkUserOrganizationRole } from "~/utils/role";
import { emailSchema } from "./_schema";
import { normalizeEmail } from "~/utils/email";
import { HookType, NetworkCreated, OrgMemberRemoved } from "~/types/webhooks";
import { CustomLimitError, throwError } from "~/server/helpers/errorHandler";
import {
	assertNetworkFitsOrgMemberCap,
	assertOrgNetworkQuota,
	enforceQuota,
	withOrgNetworkQuota,
} from "../services/organizationQuotaService";
import { anyAdminMayDeleteOrganization } from "../services/organizationService";
import { sendWebhook } from "~/utils/webhook";
import { assertPublicHttpsUrl } from "~/utils/ssrfGuard";
import { nameGeneratorConfig } from "../services/networkService";
import rateLimit from "~/utils/rateLimit";
import { RoutesEntity } from "~/types/local/network";
import { MailTemplateKey } from "~/utils/enums";
import { TRPCError } from "@trpc/server";
import { MemberCounts } from "~/types/local/member";
import { UserContext } from "~/types/ctx";
import { ORG_MEMBER_FIELDS, USER_SECRET_FIELDS } from "~/server/api/userFields";
import { emitOrganizationMessage } from "~/server/sync/organizationChat";
import { networkMembersChannel } from "~/utils/socketChannels";

// Create a Zod schema for the HookType enum
const HookTypeEnum = z.enum(Object.values(HookType) as [HookType, ...HookType[]]);

// Rate limit configuration from environment variables
const RATE_LIMIT_WINDOW_MS =
	(Number.parseInt(process.env.RATE_LIMIT_WINDOW || "10", 10) || 10) * 60 * 1000;

const invitationRateLimit = rateLimit({
	interval: RATE_LIMIT_WINDOW_MS,
});

// Invitation mails are bounded per account by one shared budget covering both
// new invitations and resends: RATE_LIMIT_MAX_REQUESTS sends per
// RATE_LIMIT_WINDOW minutes, 60 in 10 by default. The general (not the short)
// limit is used because an admin legitimately invites a whole team at once.
// Without this the mails are unbounded: the per-email "already has a pending
// invitation" check only blocks a repeat to the same address (and is sidestepped
// by deleting and re-inviting), and resendInvite only throttles each single
// invitation to once a minute.
const INVITE_MAIL_LIMIT =
	Number.parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || "60", 10) || 60;
const INVITE_MAIL_TOKEN = (userId: string) => `ORG_INVITE_MAIL:${userId}`;

// Tracks in-flight background reconciliations per organization so that opening
// the org page repeatedly does not pile up overlapping controller syncs.
const orgReconcileInFlight = new Set<string>();

/**
 * Background reconciliation of an organization's network members against the
 * ZeroTier controller.
 *
 * `getOrgById` counts members directly from the database for speed. This runs
 * fire-and-forget (not awaited) to remove members that no longer exist on the
 * controller (404 responses), which keeps the database from accumulating
 * orphaned rows without slowing down page load.
 */
const reconcileOrgNetworkMembers = async (
	ctx: UserContext,
	organizationId: string,
	networks: { nwid: string; networkMembers: network_members[] }[],
) => {
	// Skip if a reconciliation for this org is already running.
	if (orgReconcileInFlight.has(organizationId)) return;
	orgReconcileInFlight.add(organizationId);

	try {
		for (const network of networks) {
			for (const member of network.networkMembers) {
				// Skip deleted or permanently deleted members
				if (member.deleted || member.permanentlyDeleted) {
					continue;
				}

				try {
					await ztController.member_details(ctx, network.nwid, member.id);
				} catch (error) {
					// Get status code directly from APIError
					// biome-ignore lint/suspicious/noExplicitAny: APIError exposes status
					const statusCode = (error as any).status;
					if (statusCode === 404) {
						// Safe to delete - member or network doesn't exist in ZeroTier
						try {
							await ctx.prisma.network_members.delete({
								where: {
									id_nwid: {
										id: member.id,
										nwid: member.nwid,
									},
								},
							});
							console.error(`Cleaned up orphaned member ${member.id} from database`);
						} catch (cleanupError) {
							console.error(
								`Failed to cleanup orphaned member ${member.id}:`,
								cleanupError,
							);
						}
					} else {
						// For any other error, just log and skip
						console.error(
							`Skipping member ${member.id} due to error: ${(error as Error).message}`,
						);
					}
				}
			}
		}
	} finally {
		orgReconcileInFlight.delete(organizationId);
	}
};

export const organizationRouter = createTRPCRouter({
	createOrg: adminRoleProtectedRoute
		.input(
			z.object({
				orgName: z.string(),
				orgDescription: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return await ctx.prisma.$transaction(async (prisma) => {
				// Step 1: Create the organization and add the user as a member
				const newOrg = await prisma.organization.create({
					data: {
						orgName: input.orgName,
						description: input.orgDescription,
						ownerId: ctx.session.user.id, // Set the current user as the owner
						users: {
							connect: { id: ctx.session.user.id }, // Connect the user as a member
						},
					},
				});

				// Step 2: Set the user's role in the organization
				await prisma.userOrganizationRole.create({
					data: {
						userId: ctx.session.user.id,
						organizationId: newOrg.id,
						role: "ADMIN",
					},
				});

				// Optionally, return the updated user with memberOfOrgs included
				return await prisma.user.findUnique({
					where: { id: ctx.session.user.id },
					omit: USER_SECRET_FIELDS,
					include: {
						memberOfOrgs: true,
					},
				});
			});
		}),
	deleteOrg: adminRoleProtectedRoute
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const org = await ctx.prisma.organization.findUnique({
				where: {
					id: input.organizationId,
				},
				select: {
					orgName: true,
					ownerId: true,
					networks: { select: { nwid: true } },
					settings: { select: { allowAdminDelete: true } },
				},
			});
			const owner =
				org &&
				(await ctx.prisma.user.findUnique({
					where: { id: org.ownerId },
					select: { id: true },
				}));
			// Unless any instance admin may delete the organization, only the owner
			// can. Nothing is written before this is decided.
			if (
				!org ||
				!anyAdminMayDeleteOrganization({
					ownerExists: owner !== null,
					allowAdminDelete: org.settings?.allowAdminDelete,
				})
			) {
				await checkUserOrganizationRole({
					ctx,
					organizationId: input.organizationId,
					minimumRequiredRole: Role.ADMIN,
				});
				if (org?.ownerId !== ctx.session.user.id) {
					throw new Error("You are not the owner of this organization.");
				}
			}
			// delete all networks on the controller
			for (const { nwid } of org.networks) {
				await deleteNetworkWithoutAccessCheck(ctx, {
					nwid,
					organizationId: input.organizationId,
				});
				// tell open network pages, as network.deleteNetwork does
				ctx.wss?.to(networkMembersChannel(nwid)).emit(networkMembersChannel(nwid));
			}

			return await ctx.prisma.$transaction(async (prisma) => {
				// Delete all activity logs related to the organization
				await prisma.activityLog.deleteMany({
					where: {
						organizationId: input.organizationId,
					},
				});

				// Without an organization, so the row outlives it in the instance log
				await prisma.activityLog.create({
					data: {
						action: `Deleted organization ${org.orgName} (${input.organizationId})`,
						performedById: ctx.session.user.id,
					},
				});

				// Finally, delete the organization itself
				return await prisma.organization.deleteMany({
					where: {
						id: input.organizationId,
					},
				});
			});
		}),
	updateMeta: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				orgName: z.string().min(3).max(40).optional(),
				orgDescription: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// The settings page changes the name and the description separately
			const changes = [
				...(input.orgName !== undefined
					? [`Updated organization Name: ${input.orgName}`]
					: []),
				...(input.orgDescription !== undefined
					? ["Updated the organization's description"]
					: []),
			];

			// Log the action
			if (changes.length > 0) {
				await ctx.prisma.activityLog.create({
					data: {
						action: changes.join("; "),
						performedById: ctx.session.user.id,
						organizationId: input.organizationId || null,
					},
				});
			}
			// update the organization
			return await ctx.prisma.organization.update({
				where: {
					id: input.organizationId,
				},
				data: {
					orgName: input.orgName,
					description: input.orgDescription,
				},
			});
		}),
	getOrgIdbyUserid: protectedProcedure.query(async ({ ctx }) => {
		// get all organizations this user is a member of
		return await ctx.prisma.organization.findMany({
			where: {
				users: {
					some: {
						id: ctx.session.user.id,
					},
				},
			},
			select: {
				id: true,
				orgName: true,
			},
		});
	}),
	getAllOrg: adminRoleProtectedRoute.query(async ({ ctx }) => {
		// get all organizations related to the user
		const organizations = await ctx.prisma.organization.findMany({
			where: {
				ownerId: ctx.session.user.id,
			},
			include: {
				userRoles: true,
				users: { select: ORG_MEMBER_FIELDS },
				invitations: {
					include: {
						invitation: true,
					},
				},
				webhooks: true,
			},
			//order by desc
			orderBy: {
				createdAt: "desc",
			},
		});

		// Add URL to each invitation
		const organizationsWithInvitationLinks = organizations?.map((org) => {
			return {
				...org,
				invitations: org.invitations.map((orgInvitation) => {
					return {
						...orgInvitation,
						tokenUrl: `${process.env.NEXTAUTH_URL}/locale-redirect?organizationInvite=${orgInvitation.invitation.token}`,
					};
				}),
			};
		});

		return organizationsWithInvitationLinks;
	}),
	getOrgUserRoleById: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				userId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});

			return await ctx.prisma.userOrganizationRole.findUnique({
				where: {
					userId_organizationId: {
						organizationId: input.organizationId,
						userId: input.userId,
					},
				},
			});
		}),
	getPlatformUsers: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// get all users
			return await ctx.prisma.user.findMany({
				select: {
					id: true,
					name: true,
					email: true,
				},
			});
		}),

	getOrgUsers: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});

			// get all organizations related to the user
			const organization = await ctx.prisma.organization.findUnique({
				where: {
					id: input.organizationId,
				},
				select: {
					userRoles: true,
					users: {
						select: {
							id: true,
							name: true,
							email: true,
						},
					},
				},
			});

			// return user with role flatten and sort by id
			const users = organization?.users
				.map((user) => {
					const role = organization.userRoles.find((role) => role.userId === user.id);
					return {
						...user,
						role: role?.role,
					};
				})
				.sort((a, b) => a.id.localeCompare(b.id)); // Sort users by id in ascending order

			return users;
		}),
	getOrgById: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});

			// Webhooks are managed by organization admins, so only they get the list
			const canManageWebhooks = await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			}).then(
				() => true,
				() => false,
			);

			// Define the interface for member counts

			interface OrganizationWithCounts extends Organization {
				userRoles: UserOrganizationRole[];
				users: Pick<User, keyof typeof ORG_MEMBER_FIELDS>[];
				webhooks: Webhook[];
				invitations: Invitation[];
				memberCounts: MemberCounts;
				networks: (network & {
					networkMembers: network_members[];
					memberCounts: MemberCounts;
				})[];
			}

			const rawOrganization = (await ctx.prisma.organization.findUnique({
				where: {
					id: input.organizationId,
				},
				include: {
					userRoles: true,
					// every member can call this, so only what members may see of each other
					users: { select: ORG_MEMBER_FIELDS },
					webhooks: canManageWebhooks,
					invitations: true,
					networks: {
						include: {
							networkMembers: true,
						},
					},
				},
			})) as unknown as Omit<OrganizationWithCounts, "memberCounts">;

			if (!rawOrganization) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Organization not found",
				});
			}

			// Initialize organization with member counts
			const organization: OrganizationWithCounts = {
				...rawOrganization,
				webhooks: rawOrganization.webhooks ?? [],
				memberCounts: {
					authorized: 0,
					total: 0,
					display: "0 (0)",
				},
				networks: rawOrganization.networks.map((network) => ({
					...network,
					memberCounts: {
						authorized: 0,
						total: 0,
						display: "0 (0)",
					},
				})),
			};

			// Count authorized and total members directly from the database.
			// This avoids one controller request per member on page load. The previous
			// implementation called the ZeroTier controller sequentially for every
			// member, which made this query extremely slow for large organizations.
			// The `authorized`/`deleted` flags are kept in sync with the controller by
			// the per-network page (see syncMemberPeersAndStatus).
			for (const network of organization.networks) {
				for (const member of network.networkMembers) {
					// Skip deleted or permanently deleted members
					if (member.deleted || member.permanentlyDeleted) {
						continue;
					}

					if (member.authorized) {
						network.memberCounts.authorized += 1;
						organization.memberCounts.authorized += 1;
					}
					network.memberCounts.total += 1;
					organization.memberCounts.total += 1;
				}
				network.memberCounts.display = `${network.memberCounts.authorized} (${network.memberCounts.total})`;
			}
			organization.memberCounts.display = `${organization.memberCounts.authorized} (${organization.memberCounts.total})`;

			// Fire-and-forget reconciliation against the controller to clean up
			// members that no longer exist on ZeroTier (404). This intentionally does
			// not block the response so the page loads from the database immediately.
			void reconcileOrgNetworkMembers(
				ctx,
				input.organizationId,
				organization.networks,
			).catch((error) => {
				console.error("Error reconciling organization network members:", error);
			});

			return organization;
		}),
	createOrgNetwork: protectedProcedure
		.input(
			z.object({
				networkName: z.string().optional(),
				orgName: z.string().optional(),
				organizationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (input.organizationId) {
				await checkUserOrganizationRole({
					ctx,
					organizationId: input.organizationId,
					minimumRequiredRole: Role.USER,
				});
			}

			// Refuse early when the organization network quota is used up, before
			// anything is created on the controller.
			await enforceQuota(() => assertOrgNetworkQuota(ctx.prisma, input.organizationId));

			// get used IPs from the database
			const usedCidr = await ctx.prisma.network.findMany({
				where: {
					organizationId: input.organizationId,
				},
				select: {
					routes: true,
				},
			});
			// Extract the target from the routes
			const usedIPs = usedCidr.map((nw) =>
				(nw.routes as RoutesEntity[])?.map((r) => r.target),
			);

			// Generate ipv4 address, cidr, start & end
			const ipAssignmentPools = IPv4gen(null, usedIPs);

			if (!input?.networkName) {
				// Generate adjective and noun word
				input.networkName = uniqueNamesGenerator(nameGeneratorConfig);
			}

			// Create ZT network
			const newNw = await ztController.network_create(
				ctx,
				input.networkName,
				ipAssignmentPools,
				false, // central
			);

			// Store the created network in the database. The quota is checked again
			// under a lock on the organization, so concurrent requests cannot both
			// slip past the check above. If this request lost that race, the
			// controller network it just created is removed again.
			try {
				await withOrgNetworkQuota(ctx.prisma, input.organizationId, (tx) =>
					tx.organization.update({
						where: { id: input.organizationId },
						data: {
							networks: {
								create: {
									name: input.networkName,
									nwid: newNw.nwid,
									description: input.orgName,
									routes: {
										create: ipAssignmentPools.routes.map((route) => ({
											target: route.target,
											via: route.via,
										})),
									},
								},
							},
						},
						select: { id: true },
					}),
				);
			} catch (error) {
				if (error instanceof CustomLimitError) {
					await ztController
						.network_delete(ctx, newNw.nwid)
						.catch((cleanupError) =>
							console.error(
								`Failed to remove network ${newNw.nwid} after quota refusal:`,
								cleanupError,
							),
						);
					return throwError(error.message, "FORBIDDEN");
				}
				throw error;
			}

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Created a new network: ${newNw.nwid}`,
					performedById: ctx.session.user.id,
					organizationId: input.organizationId || null, // Use null if organizationId is not provided
				},
			});

			try {
				// Send webhook
				await sendWebhook<NetworkCreated>({
					hookType: HookType.NETWORK_CREATED,
					organizationId: input?.organizationId,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: newNw.nwid,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}

			// Send notification to organization admins
			try {
				const { sendOrganizationAdminNotification } = await import(
					"~/utils/organizationNotifications"
				);
				await sendOrganizationAdminNotification({
					organizationId: input.organizationId,
					eventType: "NETWORK_CREATED",
					eventData: {
						actorEmail: ctx.session.user.email,
						actorName: ctx.session.user.name,
						networkId: newNw.nwid,
						networkName: input.networkName,
					},
				});
			} catch (_error) {
				// Don't fail the operation if notification fails
			}

			return newNw;
		}),
	changeUserRole: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				userId: z.string(),
				role: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (input.userId === ctx.session.user.id) {
				throw new Error("You cannot change your own role.");
			}

			// Check if the user has permission to update the network
			if (input.organizationId) {
				await checkUserOrganizationRole({
					ctx,
					organizationId: input.organizationId,
					minimumRequiredRole: Role.ADMIN,
				});
			}

			// The owner needs ADMIN to manage and delete the organization. Setting it
			// back to ADMIN stays possible, for owners whose role was changed before.
			if (input.role !== Role.ADMIN) {
				const org = await ctx.prisma.organization.findUnique({
					where: { id: input.organizationId },
					select: { ownerId: true },
				});
				if (org?.ownerId === input.userId) {
					return throwError(
						"You cannot change the role of the organization owner.",
						"FORBIDDEN",
					);
				}
			}

			// get the user name and current role
			const user = await ctx.prisma.user.findUnique({
				where: {
					id: input.userId,
				},
				select: {
					name: true,
					email: true,
				},
			});

			const currentRole = await ctx.prisma.userOrganizationRole.findUnique({
				where: {
					userId_organizationId: {
						organizationId: input.organizationId,
						userId: input.userId,
					},
				},
				select: {
					role: true,
				},
			});

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Changed user ${user.name} role to ${input.role} in organization.`,
					performedById: ctx.session.user.id,
					organizationId: input.organizationId || null,
				},
			});

			// change the user's role in the organization
			const result = await ctx.prisma.userOrganizationRole.update({
				where: {
					userId_organizationId: {
						organizationId: input.organizationId,
						userId: input.userId,
					},
				},
				data: {
					role: input.role as Role,
				},
			});

			// Send notification to organization admins
			try {
				const { sendOrganizationAdminNotification } = await import(
					"~/utils/organizationNotifications"
				);
				await sendOrganizationAdminNotification({
					organizationId: input.organizationId,
					eventType: "PERMISSION_CHANGED",
					eventData: {
						actorEmail: ctx.session.user.email,
						actorName: ctx.session.user.name,
						targetName: user.name,
						targetEmail: user.email,
						oldRole: currentRole?.role || "UNKNOWN",
						newRole: input.role,
					},
				});
			} catch (_error) {
				// Don't fail the operation if notification fails
			}

			return result;
		}),
	sendMessage: protectedProcedure
		.input(
			z.object({
				message: z.string().optional(),
				organizationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Ensure a message was provided
			if (!input.message) {
				throw new Error("Message content cannot be empty.");
			}
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});
			// Get the current user's ID
			const userId = ctx.session.user.id;

			// Create a new message in the database
			const newMessage = await ctx.prisma.messages.create({
				data: {
					content: input.message,
					userId, // Associate the message with the current user
					organizationId: input.organizationId, // Associate the message with the specified organization
				},
				include: {
					user: {
						select: {
							name: true,
							email: true,
							id: true,
						},
					},
				},
			});

			// Update LastReadMessage for the sender
			await ctx.prisma.lastReadMessage.upsert({
				where: {
					userId_organizationId: {
						userId: userId,
						organizationId: input.organizationId,
					},
				},
				update: {
					lastMessageId: newMessage.id,
				},
				create: {
					userId: userId,
					organizationId: input.organizationId,
					lastMessageId: newMessage.id,
				},
			});

			// emit to the members of the organization
			try {
				await emitOrganizationMessage(
					ctx.wss,
					ctx.prisma,
					input.organizationId,
					newMessage,
				);
			} catch {
				// the message is stored, a failed push must not fail the request
			}

			// Return the newly created message
			return newMessage;
		}),
	getMessages: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});

			const userId = ctx.session.user.id;

			// Get the ID of the last message read by the current user
			const lastRead = await ctx.prisma.lastReadMessage.findUnique({
				where: {
					userId_organizationId: {
						userId: userId,
						organizationId: input.organizationId,
					},
				},
			});

			// Get all messages associated with the current organization
			const messages = await ctx.prisma.messages.findMany({
				where: {
					organizationId: input.organizationId,
				},
				take: 30,
				orderBy: {
					createdAt: "desc",
				},
				include: {
					user: {
						select: {
							name: true,
							email: true,
							id: true,
						},
					},
				},
			});

			// Optionally, mark messages as read/unread based on the lastReadMessageId
			const processedMessages = messages.reverse().map((message) => {
				return {
					...message,
					isRead: lastRead ? message.id <= lastRead.lastMessageId : false,
				};
			});

			return processedMessages;
		}),
	markMessagesAsRead: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user is a member of this organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});

			// Get the current user's ID
			const userId = ctx.session.user.id;
			// Find the latest message in the organization
			const latestMessage = await ctx.prisma.messages.findFirst({
				where: {
					organizationId: input.organizationId,
				},
				orderBy: {
					createdAt: "desc",
				},
			});

			// Check if there's a latest message
			if (!latestMessage) {
				return null; // or handle the case where there are no messages
			}
			// Get the ID of the last message read by the current user
			return await ctx.prisma.lastReadMessage.upsert({
				where: {
					userId_organizationId: {
						userId: userId,
						organizationId: input.organizationId,
					},
				},
				update: {
					lastMessageId: latestMessage.id,
				},
				create: {
					userId: userId,
					organizationId: input.organizationId,
					lastMessageId: latestMessage.id,
				},
			});
		}),
	getOrgNotifications: protectedProcedure
		.input(z.object({ organizationId: z.string().optional() }))
		.query(async ({ ctx }) => {
			// Get the current user's ID
			const userId = ctx.session.user.id;

			// Get a list of organizations associated with the user through UserOrganizationRole
			const userOrganizations = await ctx.prisma.userOrganizationRole.findMany({
				where: { userId: userId },
				select: { organizationId: true },
			});

			// Initialize an object to hold the notification status for each organization
			const notifications = {};

			// Check unread messages for each organization
			for (const userOrg of userOrganizations) {
				const lastRead = await ctx.prisma.lastReadMessage.findUnique({
					where: {
						userId_organizationId: {
							userId: userId,
							organizationId: userOrg.organizationId,
						},
					},
				});

				const latestMessage = await ctx.prisma.messages.findFirst({
					where: {
						organizationId: userOrg.organizationId,
					},
					orderBy: {
						createdAt: "desc",
					},
				});

				const hasUnreadMessages =
					latestMessage && (!lastRead || latestMessage.id > lastRead.lastMessageId);

				// Add the unread message status to the notifications object
				notifications[userOrg.organizationId] = { hasUnreadMessages: hasUnreadMessages };
			}

			// Return the notifications object
			return notifications;
		}),

	addUser: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				userId: z.string(),
				userName: z.string(),
				organizationRole: z.enum(["READ_ONLY", "AUTHORIZE_ONLY", "USER", "ADMIN"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// check if the user is already a member of the organization
			const userRole = await ctx.prisma.userOrganizationRole.findFirst({
				where: {
					organizationId: input.organizationId,
					userId: input.userId,
				},
			});
			if (userRole) {
				throw new Error("User is already a member of the organization.");
			}
			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Added user ${input.userName} to organization.`,
					performedById: ctx.session.user.id,
					organizationId: input?.organizationId, // Use null if organizationId is not provided
				},
			});
			// Add user to the organization
			const updatedOrganization = await ctx.prisma.organization.update({
				where: {
					id: input.organizationId,
				},
				data: {
					userRoles: {
						create: {
							userId: input.userId,
							role: input.organizationRole,
						},
					},
					users: {
						connect: {
							id: input.userId,
						},
					},
				},
				include: {
					users: { select: ORG_MEMBER_FIELDS },
				},
			});

			// Send notification to organization admins
			try {
				const { sendOrganizationAdminNotification } = await import(
					"~/utils/organizationNotifications"
				);

				// Get the user's email for the notification
				const targetUser = await ctx.prisma.user.findUnique({
					where: { id: input.userId },
					select: { email: true },
				});

				await sendOrganizationAdminNotification({
					organizationId: input.organizationId,
					eventType: "USER_ADDED",
					eventData: {
						actorEmail: ctx.session.user.email,
						actorName: ctx.session.user.name,
						targetName: input.userName,
						targetEmail: targetUser?.email || input.userId, // Use email or fallback to userId
						newRole: input.organizationRole,
					},
				});
			} catch (_error) {
				// Don't fail the operation if notification fails
			}

			return updatedOrganization;
		}),
	leave: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				userId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const isSelfLeave = ctx.session.user.id === input.userId;

			// Self-leave: user must be a member. Kick: caller must be admin.
			if (isSelfLeave) {
				await checkUserOrganizationRole({
					ctx,
					organizationId: input.organizationId,
					minimumRequiredRole: Role.READ_ONLY,
				});
			} else {
				await checkUserOrganizationRole({
					ctx,
					organizationId: input.organizationId,
					minimumRequiredRole: Role.ADMIN,
				});
			}

			const org = await ctx.prisma.organization.findUnique({
				where: {
					id: input.organizationId,
				},
				include: {
					users: {
						select: {
							email: true,
							id: true,
						},
					},
				},
			});

			// make sure the user is not the owner of the organization
			if (org?.ownerId === input.userId) {
				throw new Error("You cannot kick the organization owner.");
			}

			// Find the email of the user
			const user = org.users.find((user) => user.id === input.userId);
			if (!user) {
				throw new Error("User not found in organization.");
			}

			// Get the full user details for notifications
			const fullUser = await ctx.prisma.user.findUnique({
				where: {
					id: input.userId,
				},
				select: {
					name: true,
					email: true,
				},
			});

			// Send webhook
			try {
				await sendWebhook<OrgMemberRemoved>({
					hookType: HookType.ORG_MEMBER_REMOVED,
					organizationId: input?.organizationId,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					removedUserId: user.id,
					removedUserEmail: user.email,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}

			// leave organization
			await ctx.prisma.organization.update({
				where: {
					id: input.organizationId,
				},
				data: {
					users: {
						disconnect: {
							id: input.userId,
						},
					},
					userRoles: {
						deleteMany: {
							userId: input.userId,
							organizationId: input.organizationId,
						},
					},
				},
			});

			// Send notification to organization admins
			try {
				const { sendOrganizationAdminNotification } = await import(
					"~/utils/organizationNotifications"
				);
				await sendOrganizationAdminNotification({
					organizationId: input.organizationId,
					eventType: "USER_REMOVED",
					eventData: {
						actorEmail: ctx.session.user.email,
						actorName: ctx.session.user.name,
						targetName: fullUser?.name || user.email,
						targetEmail: user.email,
					},
				});
			} catch (_error) {
				// Don't fail the operation if notification fails
			}

			// Log the action
			return await ctx.prisma.activityLog.create({
				data: {
					action: `User ${user.email} left organization.`,
					performedById: ctx.session.user.id,
					organizationId: input.organizationId,
				},
			});
		}),
	getLogs: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.READ_ONLY,
			});
			// Get all messages associated with the current user
			const logs = await ctx.prisma.activityLog.findMany({
				where: {
					organizationId: input.organizationId,
				},
				take: 100,
				orderBy: {
					createdAt: "desc",
				},
				include: {
					performedBy: {
						select: {
							name: true,
						},
					},
				},
			});

			return logs;
		}),
	preValidateUserInvite: publicProcedure
		.input(
			z.object({
				token: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			if (!input.token) {
				throw new Error("An error occurred while processing the invitation link.");
			}

			// add rate limit
			const INVITATION_REQUEST_LIMIT = 50;
			try {
				await invitationRateLimit.check(
					ctx.req,
					ctx.res,
					INVITATION_REQUEST_LIMIT,
					"ORGANIZATION_INVITATION",
				);
			} catch {
				throwError("Rate limit exceeded, try again later.", "TOO_MANY_REQUESTS");
			}

			try {
				const secret = generateInstanceSecret(ORG_INVITE_TOKEN_SECRET);
				const decryptedToken = decrypt(input.token, secret) as string;
				const tokenPayload = JSON.parse(decryptedToken);

				// JSON parsed from the token, so the shape is not guaranteed. Fail
				// with the same generic message as every other invalid-invitation path.
				if (typeof tokenPayload?.email !== "string") {
					throw new Error("An error occurred while processing the invitation link.");
				}

				// The invitation must still be linked to the organization named in
				// the token. A revoked or already used invitation has no such link.
				const orgInvitation =
					typeof tokenPayload.organizationId === "string"
						? await ctx.prisma.organizationInvitation.findFirst({
								where: {
									organizationId: tokenPayload.organizationId,
									invitation: { token: input.token },
								},
								include: { invitation: true },
							})
						: null;
				const invitation = orgInvitation?.invitation;

				// Check if the invitation is valid
				if (!invitation) {
					throw new Error("An error occurred while processing the invitation link.");
				}

				// Check if the token is expired
				if (invitation.expiresAt.getTime() < Date.now()) {
					throw new Error("An error occurred while processing the invitation link.");
				}

				// Check if the user already exists, then add him to the organization
				const doesUserExist = await ctx.prisma.user.findFirst({
					where: {
						email: normalizeEmail(tokenPayload.email),
					},
					select: { id: true, name: true },
				});

				// if ctx user and the user has a valid invite add him.
				if (doesUserExist) {
					// The page asks for a sign-in first and then comes back here. The
					// invitation stays valid until then.
					if (ctx.session?.user?.id !== doesUserExist.id) {
						return { signInRequired: true };
					}
					// make sure the user does not exist in the organization
					const isMember = await ctx.prisma.userOrganizationRole.findFirst({
						where: {
							organizationId: tokenPayload.organizationId,
							userId: doesUserExist.id,
						},
					});

					if (isMember) {
						throw new Error("You are already a member of the organization.");
					}
					// Consume the invitation and add the user in one transaction, so
					// the link works exactly once. If the invitation is already gone
					// (used or revoked meanwhile) nothing is written.
					await ctx.prisma.$transaction(async (tx) => {
						const consumed = await tx.invitation.deleteMany({
							where: { id: invitation.id },
						});
						if (consumed.count !== 1) {
							throw new Error("An error occurred while processing the invitation link.");
						}
						// any other pending invitation of this user to the organization
						// is void now as well
						await tx.invitation.deleteMany({
							where: {
								email: {
									equals: invitation.email ?? tokenPayload.email,
									mode: "insensitive",
								},
								organizations: {
									some: { organizationId: orgInvitation.organizationId },
								},
							},
						});
						await tx.organization.update({
							where: {
								id: orgInvitation.organizationId,
							},
							data: {
								userRoles: {
									create: {
										userId: doesUserExist.id,
										role: invitation.role,
									},
								},
								users: {
									connect: {
										id: doesUserExist.id,
									},
								},
							},
						});
					});

					// Log the action
					await ctx.prisma.activityLog.create({
						data: {
							action: `User ${doesUserExist.name} joined organization ${tokenPayload.organizationId}`,
							performedById: tokenPayload.invitedById,
							organizationId: tokenPayload.organizationId,
						},
					});

					// This procedure is public: anyone holding the invitation link gets
					// this response, so it carries nothing about the invited account.
					return {
						organizationId: tokenPayload.organizationId,
					};
				}
			} catch (error) {
				throw new Error(error.message);
			}
			// if the user does not exist, return empty object
			return {};
		}),
	resendInvite: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				invitationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgInvite = await ctx.prisma.organizationInvitation.findFirst({
				where: {
					id: input.invitationId,
					organizationId: input.organizationId,
				},
				include: {
					invitation: true,
				},
			});

			if (!orgInvite) {
				throw new Error("Invitation not found.");
			}

			// make sure mailSentAt is more than 1 minute ago
			if (
				orgInvite.invitation.mailSentAt &&
				orgInvite.invitation.mailSentAt.getTime() > Date.now() - 60000
			) {
				throw new Error("You can only resend an invitation after 1 minute.");
			}
			// make sure the user has the required permissions
			await checkUserOrganizationRole({
				ctx,
				organizationId: orgInvite.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Count resends against the same per-account budget as new invitations,
			// so the per-invitation one-minute throttle cannot be turned into an
			// unbounded flood across many invitations.
			try {
				await invitationRateLimit.check(
					{},
					ctx.res,
					INVITE_MAIL_LIMIT,
					INVITE_MAIL_TOKEN(ctx.session.user.id),
				);
			} catch {
				throwError("Rate limit exceeded, try again later.", "TOO_MANY_REQUESTS");
			}

			try {
				// create invitation link
				const invitationLink = `${process.env.NEXTAUTH_URL}/locale-redirect?organizationInvite=${orgInvite.invitation.token}`;

				// get organization name
				const organization = await ctx.prisma.organization.findUnique({
					where: {
						id: orgInvite.organizationId,
					},
				});

				if (!organization) {
					throw new Error("Organization not found.");
				}

				// Send email
				await sendMailWithTemplate(MailTemplateKey.InviteOrganization, {
					to: orgInvite.invitation.email,
					userId: ctx.session.user.id,
					templateData: {
						toEmail: orgInvite.invitation.email,
						fromAdmin: ctx.session.user.name,
						fromOrganization: organization.orgName,
						invitationLink: invitationLink,
					},
				});

				// Update mailSentAt
				await ctx.prisma.invitation.update({
					where: { id: orgInvite.invitationId },
					data: { mailSentAt: new Date() },
				});

				return { success: true, message: "Invitation resent successfully." };
			} catch (error) {
				return throwError(error.message);
			}
		}),

	// define mail options
	inviteUserByMail: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				role: z.nativeEnum(Role),
				email: emailSchema(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { organizationId, email, role } = input;

			if (!email) {
				throw new Error("Email cannot be empty.");
			}

			if (!organizationId) {
				throw new Error("Organization ID cannot be empty.");
			}

			if (!role) {
				throw new Error("Role cannot be empty.");
			}

			// make sure user has the required permissions
			await checkUserOrganizationRole({
				ctx,
				organizationId: organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// check if the user already exists
			const doesUserExist = await ctx.prisma.user.findFirst({
				where: {
					email,
				},
			});

			if (doesUserExist) {
				// make sure the user does not exist in the organization
				const isMember = await ctx.prisma.userOrganizationRole.findFirst({
					where: {
						organizationId: organizationId,
						userId: doesUserExist.id,
					},
				});

				if (isMember) {
					throw new Error("User is already a member of the organization.");
				}
			}

			// check if the user has pending invitation
			const existingInvitation = await ctx.prisma.organizationInvitation.findFirst({
				where: {
					organizationId: organizationId,
					invitation: {
						email: email,
					},
				},
			});

			if (existingInvitation) {
				throw new Error("User already has a pending invitation.");
			}

			// Bound how many invitation mails one account can send, so a flood of
			// invitations to many different addresses is cut off. The budget is
			// shared with resendInvite (same token), so deleting and re-inviting, or
			// resending, cannot get around it. An empty request object keeps the
			// client address out of the key, so the budget is the same whichever
			// client the calls come from, and it is counted before anything is
			// logged or sent.
			try {
				await invitationRateLimit.check(
					{},
					ctx.res,
					INVITE_MAIL_LIMIT,
					INVITE_MAIL_TOKEN(ctx.session.user.id),
				);
			} catch {
				throwError("Rate limit exceeded, try again later.", "TOO_MANY_REQUESTS");
			}

			try {
				const tokenPayload = {
					email: email,
					organizationId: organizationId,
					role: role,
					invitedById: ctx.session.user.id,
					expiresAt: Date.now() + 86400000, // Current time + 24 hour
				};

				// Encrypt the payload
				const secret = generateInstanceSecret(ORG_INVITE_TOKEN_SECRET); // Use SMTP_SECRET or any other relevant context
				const encryptedToken = encrypt(JSON.stringify(tokenPayload), secret);

				function normalizeBaseUrl(baseUrl: string) {
					// Ensure there's no trailing slash
					return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
				}

				// create invitation link
				const invitationLink = `${normalizeBaseUrl(
					process.env.NEXTAUTH_URL,
				)}/locale-redirect?organizationInvite=${encryptedToken}`;

				// get organization name
				const organization = await ctx.prisma.organization.findUnique({
					where: {
						id: organizationId,
					},
				});

				if (!organization) {
					throw new Error("Organization not found.");
				}

				// log the action
				await ctx.prisma.activityLog.create({
					data: {
						action: `Sent an invitation to ${email} to join organization ${organization.orgName}`,
						performedById: ctx.session.user.id,
						organizationId: organizationId,
					},
				});

				// Send invitation email
				await sendMailWithTemplate(MailTemplateKey.InviteOrganization, {
					to: email,
					userId: ctx.session.user.id,
					templateData: {
						toEmail: email,
						fromAdmin: ctx.session.user.name,
						fromOrganization: organization.orgName,
						invitationLink,
					},
				});

				// Store the token in the database
				await ctx.prisma.invitation.create({
					data: {
						token: encryptedToken,
						email: email,
						url: invitationLink,
						timesCanUse: 1,
						invitedById: ctx.session.user.id,
						expiresAt: new Date(tokenPayload.expiresAt),
						mailSentAt: new Date(),
						role: role,
						organizations: {
							create: {
								organizationId: organizationId,
							},
						},
					},
				});

				return { invitationLink, encryptedToken };
			} catch (error) {
				return throwError(error.message);
			}
		}),
	deleteInvite: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				invitationId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { organizationId, invitationId } = input;

			await checkUserOrganizationRole({
				ctx,
				organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Delete the invitation itself, not only its link to the organization,
			// so the token stops working. The link row is removed by cascade.
			return await ctx.prisma.invitation.deleteMany({
				where: {
					organizations: {
						some: { id: invitationId, organizationId },
					},
				},
			});
		}),
	getInvites: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { organizationId } = input;
			// make sure the user is member of the organization and has the required permissions
			await checkUserOrganizationRole({
				ctx,
				organizationId: organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			const orgInvite = await ctx.prisma.organizationInvitation.findMany({
				where: {
					organizationId,
				},
				include: {
					invitation: true,
				},
			});

			// add hasExpired field to the invites
			return orgInvite.map((org) => {
				return {
					...org,
					hasExpired: org.invitation.expiresAt.getTime() < Date.now(),
					resendable:
						!org.invitation.mailSentAt ||
						org.invitation.mailSentAt.getTime() < Date.now() - 60000,
				};
			});
		}),
	transferNetworkOwnership: protectedProcedure
		.input(
			z.object({
				organizationId: z.string({ error: "Organization ID is required" }),
				nwid: z.string({ error: "Network ID is required" }),
				// The network note becomes readable to the organization, so the owner
				// can have it removed as part of the move.
				clearNotes: z.boolean().default(false),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization and has the required permissions
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.USER,
			});

			// Only the owner of a personal network can transfer it.
			const personalNetwork = await ctx.prisma.network.findFirst({
				where: { nwid: input.nwid, authorId: ctx.session.user.id },
				select: { nwid: true },
			});
			if (!personalNetwork) {
				return throwError("Network not found!", "NOT_FOUND");
			}

			// A transfer adds a network to the organization, so it follows the same
			// quotas as creating one there. The network quota is checked under a lock
			// on the organization, in the same transaction as the move.
			await enforceQuota(async () => {
				await assertNetworkFitsOrgMemberCap(
					ctx.prisma,
					input.organizationId,
					input.nwid,
					async () => {
						const controllerNetwork = await ztController.get_network(ctx, input.nwid);
						return controllerNetwork?.private !== false;
					},
				);
				await withOrgNetworkQuota(ctx.prisma, input.organizationId, async (tx) => {
					await tx.network.update({
						where: { nwid: input.nwid, authorId: ctx.session.user.id },
						data: { organizationId: input.organizationId, authorId: null },
					});
					if (input.clearNotes) {
						await tx.networkNote.deleteMany({ where: { nwid: input.nwid } });
					}
				});
			});

			// Log the action
			return await ctx.prisma.activityLog.create({
				data: {
					action: `Transferred private network ${input.nwid} to organization ${input.organizationId}`,
					performedById: ctx.session.user.id,
					organizationId: input?.organizationId, // Use null if organizationId is not provided
				},
			});
		}),
	deleteOrgWebhooks: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				webhookId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// create webhook
			return await ctx.prisma.webhook.deleteMany({
				where: {
					id: input.webhookId,
					organizationId: input.organizationId,
				},
			});
		}),
	addOrgWebhooks: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				webhookUrl: z.string(),
				webhookName: z.string(),
				hookType: z.array(HookTypeEnum),
				webhookId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Validate the URL to be HTTPS and not point at an internal address
			try {
				assertPublicHttpsUrl(input.webhookUrl);
			} catch (error) {
				return throwError(error.message);
			}

			if (input.hookType.length === 0) {
				// throw error
				return throwError("Webhook needs to have at least one action type");
			}

			// update an existing webhook, but only one that belongs to this organization
			if (input.webhookId) {
				const existingWebhook = await ctx.prisma.webhook.findFirst({
					where: {
						id: input.webhookId,
						organizationId: input.organizationId,
					},
					select: { id: true },
				});

				if (!existingWebhook) {
					return throwError("Webhook not found in this organization");
				}

				return await ctx.prisma.webhook.update({
					where: {
						id: existingWebhook.id,
					},
					data: {
						url: input.webhookUrl,
						description: "",
						name: input.webhookName,
						eventTypes: input.hookType,
					},
				});
			}

			// create webhook
			return await ctx.prisma.webhook.create({
				data: {
					url: input.webhookUrl,
					description: "",
					name: input.webhookName,
					eventTypes: input.hookType,
					organization: {
						connect: { id: input.organizationId },
					},
				},
			});
		}),
	updateOrganizationSettings: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				renameNodeGlobally: z.boolean().optional(),
				networkConfigRole: z.enum([Role.USER, Role.MODERATOR, Role.ADMIN]).optional(),
				allowAdminDelete: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Only the owner may let others delete the organization
			if (input.allowAdminDelete !== undefined) {
				const org = await ctx.prisma.organization.findUnique({
					where: { id: input.organizationId },
					select: { ownerId: true },
				});
				if (org?.ownerId !== ctx.session.user.id) {
					return throwError(
						"Only the owner of the organization can change this setting.",
						"FORBIDDEN",
					);
				}
			}

			// update organization name
			return await ctx.prisma.organizationSettings.upsert({
				where: {
					organizationId: input.organizationId,
				},
				create: {
					organizationId: input.organizationId,
					renameNodeGlobally: input.renameNodeGlobally,
					networkConfigRole: input.networkConfigRole,
					allowAdminDelete: input.allowAdminDelete,
				},
				update: {
					renameNodeGlobally: input.renameNodeGlobally,
					networkConfigRole: input.networkConfigRole,
					allowAdminDelete: input.allowAdminDelete,
				},
			});
		}),
	getOrganizationSettings: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			return await ctx.prisma.organizationSettings.findFirst({
				where: {
					organizationId: input.organizationId,
				},
			});
		}),
	updateOrganizationNotificationSettings: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				nodeAddedNotification: z.boolean().optional(),
				nodeDeletedNotification: z.boolean().optional(),
				nodePermanentlyDeletedNotification: z.boolean().optional(),
				userAddedNotification: z.boolean().optional(),
				userRemovedNotification: z.boolean().optional(),
				permissionChangedNotification: z.boolean().optional(),
				networkCreatedNotification: z.boolean().optional(),
				networkDeletedNotification: z.boolean().optional(),
				emailNotificationsEnabled: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			const { organizationId, ...updateData } = input;

			// update organization notification settings
			return await ctx.prisma.organizationSettings.upsert({
				where: {
					organizationId: input.organizationId,
				},
				create: {
					organizationId: input.organizationId,
					...updateData,
				},
				update: {
					...updateData,
				},
			});
		}),

	getOrganizationNotificationTemplate: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				templateType: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			const settings = await ctx.prisma.organizationSettings.findUnique({
				where: {
					organizationId: input.organizationId,
				},
			});

			// Get the template field name based on template type
			const templateFieldMap: { [key: string]: keyof typeof settings } = {
				nodeAdded: "nodeAddedTemplate",
				nodeDeleted: "nodeDeletedTemplate",
				nodePermanentlyDeleted: "nodePermanentlyDeletedTemplate",
				userAdded: "userAddedTemplate",
				userRemoved: "userRemovedTemplate",
				permissionChanged: "permissionChangedTemplate",
				networkCreated: "networkCreatedTemplate",
				networkDeleted: "networkDeletedTemplate",
			};

			const templateField = templateFieldMap[input.templateType];
			if (!templateField) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Invalid template type",
				});
			}

			// If organization has a custom template, return it
			if (settings?.[templateField]) {
				return settings[templateField];
			}

			// Otherwise return default template based on type
			const defaultTemplates = {
				nodeAdded: {
					subject: "New Node Added to {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new node has been added to the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				nodeDeleted: {
					subject: "Node Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A node has been deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				nodePermanentlyDeleted: {
					subject: "Node Permanently Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A node has been permanently deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				userAdded: {
					subject: "New User Added to {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new user has been added to the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				userRemoved: {
					subject: "User Removed from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A user has been removed from the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				permissionChanged: {
					subject: "User Permissions Changed in {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />User permissions have been changed in the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Old Role: {{oldRole}}<br />- New Role: {{newRole}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				networkCreated: {
					subject: "New Network Created in {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new network has been created in the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				networkDeleted: {
					subject: "Network Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A network has been deleted from the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
			};

			return defaultTemplates[input.templateType] || defaultTemplates.nodeAdded;
		}),

	getDefaultOrganizationNotificationTemplate: protectedProcedure
		.input(
			z.object({
				templateType: z.string(),
			}),
		)
		.mutation(async ({ input }) => {
			const defaultTemplates = {
				nodeAdded: {
					subject: "New Node Added to {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new node has been added to the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				nodeDeleted: {
					subject: "Node Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A node has been deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				nodePermanentlyDeleted: {
					subject: "Node Permanently Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A node has been permanently deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				userAdded: {
					subject: "New User Added to {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new user has been added to the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				userRemoved: {
					subject: "User Removed from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A user has been removed from the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				permissionChanged: {
					subject: "User Permissions Changed in {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />User permissions have been changed in the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Old Role: {{oldRole}}<br />- New Role: {{newRole}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				networkCreated: {
					subject: "New Network Created in {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A new network has been created in the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
				networkDeleted: {
					subject: "Network Deleted from {{organizationName}}",
					body: "Hello {{adminName}},<br /><br />A network has been deleted from the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
				},
			};

			return defaultTemplates[input.templateType] || defaultTemplates.nodeAdded;
		}),

	updateOrganizationNotificationTemplate: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				templateType: z.string(),
				template: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Parse and validate the template JSON
			let templateData: { subject: string; body: string };
			try {
				templateData = JSON.parse(input.template) as { subject: string; body: string };
			} catch {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Invalid template JSON",
				});
			}

			// Get the template field name based on template type
			const templateFieldMap: { [key: string]: string } = {
				nodeAdded: "nodeAddedTemplate",
				nodeDeleted: "nodeDeletedTemplate",
				nodePermanentlyDeleted: "nodePermanentlyDeletedTemplate",
				userAdded: "userAddedTemplate",
				userRemoved: "userRemovedTemplate",
				permissionChanged: "permissionChangedTemplate",
				networkCreated: "networkCreatedTemplate",
				networkDeleted: "networkDeletedTemplate",
			};

			const templateField = templateFieldMap[input.templateType];
			if (!templateField) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Invalid template type",
				});
			}

			// Update the organization settings with the new template
			return await ctx.prisma.organizationSettings.upsert({
				where: {
					organizationId: input.organizationId,
				},
				create: {
					organizationId: input.organizationId,
					[templateField]: templateData,
				},
				update: {
					[templateField]: templateData,
				},
			});
		}),

	sendTestOrganizationNotification: protectedProcedure
		.input(
			z.object({
				organizationId: z.string(),
				templateType: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// make sure the user is member of the organization
			await checkUserOrganizationRole({
				ctx,
				organizationId: input.organizationId,
				minimumRequiredRole: Role.ADMIN,
			});

			// Get organization details
			const organization = await ctx.prisma.organization.findUnique({
				where: { id: input.organizationId },
			});

			if (!organization) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Organization not found",
				});
			}

			// Get template
			const templateResult = await ctx.prisma.organizationSettings.findUnique({
				where: { organizationId: input.organizationId },
			});

			const templateFieldMap: { [key: string]: keyof typeof templateResult } = {
				nodeAdded: "nodeAddedTemplate",
				nodeDeleted: "nodeDeletedTemplate",
				nodePermanentlyDeleted: "nodePermanentlyDeletedTemplate",
				userAdded: "userAddedTemplate",
				userRemoved: "userRemovedTemplate",
				permissionChanged: "permissionChangedTemplate",
				networkCreated: "networkCreatedTemplate",
				networkDeleted: "networkDeletedTemplate",
			};

			const templateField = templateFieldMap[input.templateType];
			let template = templateResult?.[templateField];

			// Use default template if no custom template exists
			if (!template) {
				const defaultTemplates = {
					nodeAdded: {
						subject: "New Node Added to {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A new node has been added to the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					nodeDeleted: {
						subject: "Node Deleted from {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A node has been deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					nodePermanentlyDeleted: {
						subject: "Node Permanently Deleted from {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A node has been permanently deleted from the organization {{organizationName}}.<br /><br />Node Details:<br />- Name: {{nodeName}}<br />- ID: {{nodeId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					userAdded: {
						subject: "New User Added to {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A new user has been added to the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					userRemoved: {
						subject: "User Removed from {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A user has been removed from the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					permissionChanged: {
						subject: "User Permissions Changed in {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />User permissions have been changed in the organization {{organizationName}}.<br /><br />User Details:<br />- Name: {{userName}}<br />- Email: {{userEmail}}<br />- Old Role: {{oldRole}}<br />- New Role: {{newRole}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					networkCreated: {
						subject: "New Network Created in {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A new network has been created in the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
					networkDeleted: {
						subject: "Network Deleted from {{organizationName}}",
						body: "Hello {{adminName}},<br /><br />A network has been deleted from the organization {{organizationName}}.<br /><br />Network Details:<br />- Name: {{networkName}}<br />- ID: {{networkId}}<br />- Timestamp: {{timestamp}}<br /><br />Best regards,<br />The ZTNet Team",
					},
				};
				template = defaultTemplates[input.templateType];
			}

			if (!template) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Template not found",
				});
			}

			// Prepare test data
			const testData = {
				organizationName: organization.orgName,
				adminName: ctx.session.user.name || "Admin",
				timestamp: new Date().toLocaleString(),
				nodeName: "Test Node",
				nodeId: "test123456",
				userName: "Test User",
				userEmail: "test@example.com",
				oldRole: "USER",
				newRole: "ADMIN",
				networkName: "Test Network",
				networkId: "nw123456789",
			};

			// Replace template variables
			let subject = (template as { subject: string; body: string }).subject;
			let body = (template as { subject: string; body: string }).body;

			for (const [key, value] of Object.entries(testData)) {
				const placeholder = `{{${key}}}`;
				subject = subject.replace(new RegExp(placeholder, "g"), value);
				body = body.replace(new RegExp(placeholder, "g"), value);
			}

			// Send test email to the current user using the transporter directly
			const { createTransporter } = await import("~/utils/mail");
			const transporter = await createTransporter();

			const globalOptions = await ctx.prisma.globalOptions.findFirst({
				where: { id: 1 },
			});

			if (!globalOptions?.smtpEmail) {
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "SMTP configuration not found",
				});
			}

			const mailOptions = {
				from: globalOptions.smtpEmail,
				to: ctx.session.user.email,
				subject: `[TEST] ${subject}`,
				html: body,
			};

			// Send the email directly
			await transporter.sendMail(mailOptions);

			return { success: true };
		}),
});
