import { createTRPCRouter, adminRoleProtectedRoute } from "~/server/api/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import * as ztController from "~/utils/ztApi";
import { isAccountUsable } from "~/utils/accountStatus";
import { userRoom } from "~/utils/socketChannels";
import { mailTemplateMap, sendMailWithTemplate } from "~/utils/mail";
import { type GlobalOptions, type Prisma, Role } from "@prisma/client";
import { throwError } from "~/server/helpers/errorHandler";
import type { ZTControllerNodeStatus } from "~/types/ztController";
import { execFileSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { WorldConfig } from "~/types/worldConfig";
import axios from "axios";
import { updateLocalConf } from "~/utils/planet";
import jwt from "jsonwebtoken";
import { decrypt, encrypt, generateInstanceSecret } from "~/utils/encryption";
import { SMTP_SECRET } from "~/utils/encryption";
import { ZT_FOLDER } from "~/utils/ztApi";
import { isRunningInDocker } from "~/utils/docker";
import { globalSiteVersion } from "~/utils/global";
import { isBackupVersionMismatch } from "~/utils/backupVersion";
import { removeBackupLeftovers } from "~/utils/backupLeftovers";
import { parseDatabaseUrl } from "~/utils/databaseUrl";
import { detectServerMajor, resolvePgDumpPath } from "~/utils/pgVersion";
import { getNetworkClassCIDR } from "~/utils/IPv4gen";
import type { InvitationLinkType } from "~/types/invitation";
import { MailTemplateKey } from "~/utils/enums";
import {
	SMTP_CA_MAX_LENGTH,
	type SmtpCaCertificateInfo,
	describeSmtpCaCertificate,
	normalizeSmtpCaCertificate,
} from "~/utils/smtpCa";
import path from "node:path";
import archiver from "archiver";
import { BackupMetadata } from "~/types/backupRestore";
import { checkAndDeactivateExpiredUsers } from "~/cronTasks";
import { emailSchema, MemberStatusEventQuerySchema } from "./_schema";
import {
	EMPTY_MEMBER_STATUS_EVENT_PAGE,
	MEMBER_STATUS_LOG_LIMITS,
	isMemberStatusLogEnabled,
	pruneMemberStatusEvents,
	queryMemberStatusEvents,
	resetMemberStatusBaseline,
	runExclusive,
	wakeMemberStatusSampler,
} from "~/server/api/services/memberStatusLogService";
import { ORG_MEMBER_FIELDS, USER_SECRET_FIELDS } from "~/server/api/userFields";
import { anyAdminMayDeleteOrganization } from "~/server/api/services/organizationService";
import {
	deleteUserNetworks,
	deleteUserWithoutNetworks,
	transferNetworksAndDeleteUser,
	transferUserNetworks,
} from "~/server/api/services/networkOwnershipService";
import {
	ACTIVITY_LOG_RETENTION_LIMITS,
	pruneActivityLogEntries,
} from "~/server/api/services/activityLogService";
import {
	getDefaultLocalControllerUrl,
	getStoredControllerOptions,
	normalizeLocalControllerUrl,
	saveControllerOptions,
} from "~/server/api/services/controllerOptionsService";

// AUTHORIZE_ONLY only means something inside an organization.
const SITE_ROLES: Role[] = Object.values(Role).filter(
	(role) => role !== Role.AUTHORIZE_ONLY,
);

type WithError<T> = T & { error?: boolean; message?: string };
type GlobalOptionsResponse = WithError<
	Omit<GlobalOptions, "smtpPassword" | "smtpCaCert">
> & {
	smtpPassword: null;
	hasSmtpPassword: boolean;
	smtpCaCertificates: SmtpCaCertificateInfo[];
};

// A quota is a positive whole number, or null for unlimited.
const organizationQuotaValue = z
	.number()
	.int("The limit must be a whole number")
	.min(1, "The limit must be at least 1")
	.max(1_000_000, "The limit is too high")
	.nullable();

type QuotaNetwork = { nwid: string; name: string | null };

// The controller is shared by every user, so the admin page may only run a
// few lookups against it at a time, however many networks there are.
const PUBLIC_CHECK_CONCURRENCY = 5;

/**
 * Asks the controller which of the given networks are public, a few at a time.
 * A network the controller cannot answer for never breaks the admin page: it
 * is returned as unchecked, so the admin is told the answer is incomplete.
 */
const findPublicNetworks = async (
	// biome-ignore lint/suspicious/noExplicitAny: tRPC context
	ctx: any,
	networks: QuotaNetwork[],
) => {
	const states: ("public" | "private" | "unchecked")[] = new Array(networks.length);
	let next = 0;
	const worker = async () => {
		while (next < networks.length) {
			const index = next++;
			try {
				const controllerNetwork = await ztController.get_network(
					ctx,
					networks[index].nwid,
				);
				states[index] = controllerNetwork?.private === false ? "public" : "private";
			} catch {
				states[index] = "unchecked";
			}
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(PUBLIC_CHECK_CONCURRENCY, networks.length) }, worker),
	);
	return {
		publicNetworks: networks.filter((_, index) => states[index] === "public"),
		uncheckedNetworks: networks.filter((_, index) => states[index] === "unchecked"),
	};
};

export const adminRouter = createTRPCRouter({
	updateUser: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.string(),
				params: z.object({
					isActive: z.boolean().optional(),
					expiresAt: z.date().nullable().optional(),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (ctx.session.user.id === input.id) {
				throwError("You can't change your own status");
			}

			// get user and validate that is not a admin user
			const user = await ctx.prisma.user.findUnique({
				where: {
					id: input.id,
				},
			});
			if (user.role === "ADMIN") {
				throwError("You can't change the status of admin users");
			}

			const updated = await ctx.prisma.user.update({
				where: {
					id: input.id,
				},
				data: {
					...input.params,
				},
				omit: USER_SECRET_FIELDS,
			});
			if (!isAccountUsable(updated)) {
				ctx.wss?.in(userRoom(input.id)).disconnectSockets(true);
			}
			return updated;
		}),
	// For users who lost their authenticator. They can sign in with only their
	// password afterwards, and set it up again if the instance requires it.
	resetUserTwoFactor: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (ctx.session.user.id === input.id) {
				throwError("You can't reset your own two factor authentication");
			}

			await ctx.prisma.user.update({
				where: { id: input.id },
				data: {
					twoFactorEnabled: false,
					twoFactorSecret: null,
					twoFactorRecoveryCodes: [],
				},
				select: { id: true },
			});
			return { success: true };
		}),
	/**
	 * Deletes a user. When the user owns networks, the caller has to say what
	 * happens to them: `transferNetworksTo` gives them to another user,
	 * `deleteNetworks` removes them from the controller as well.
	 */
	deleteUser: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.string(),
				transferNetworksTo: z.string().optional(),
				deleteNetworks: z.boolean().default(false),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (ctx.session.user.id === input.id) {
				throwError("You can't delete your own account");
			}

			const user = await ctx.prisma.user.findUnique({
				where: {
					id: input.id,
				},
				select: { role: true },
			});
			if (!user) {
				return throwError("User not found", "NOT_FOUND");
			}

			if (user.role === "ADMIN") {
				throwError("You can't delete admin users");
			}

			if (input.transferNetworksTo) {
				await transferNetworksAndDeleteUser(ctx.prisma, {
					fromUserId: input.id,
					toUserId: input.transferNetworksTo,
					performedById: ctx.session.user.id,
				});
			} else {
				if (input.deleteNetworks) {
					await deleteUserNetworks(ctx, input.id);
				}
				await deleteUserWithoutNetworks(ctx.prisma, input.id);
			}

			return { id: input.id };
		}),
	/** The personal networks a user owns, for the transfer list in the user options. */
	getUserNetworks: adminRoleProtectedRoute
		.input(z.object({ userId: z.string() }))
		.query(async ({ ctx, input }) => {
			const networks = await ctx.prisma.network.findMany({
				where: { authorId: input.userId },
				select: {
					nwid: true,
					name: true,
					_count: {
						select: {
							networkMembers: { where: { deleted: false, permanentlyDeleted: false } },
						},
					},
				},
				orderBy: [{ name: "asc" }, { nwid: "asc" }],
			});
			return networks.map(({ _count, ...network }) => ({
				...network,
				memberCount: _count.networkMembers,
			}));
		}),
	transferNetworks: adminRoleProtectedRoute
		.input(
			z.object({
				fromUserId: z.string(),
				toUserId: z.string(),
				nwids: z.array(z.string()).min(1, "Select at least one network"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const transferred = await transferUserNetworks(ctx.prisma, {
				...input,
				performedById: ctx.session.user.id,
			});
			return { transferred };
		}),
	createUser: adminRoleProtectedRoute
		.input(
			z.object({
				name: z.string().min(1, "Name is required"),
				email: emailSchema("Valid email is required"),
				password: z.string().min(6, "Password must be at least 6 characters"),
				role: z
					.nativeEnum(Role)
					.refine((value) => SITE_ROLES.includes(value), { message: "Role is not valid" })
					.default(Role.READ_ONLY),
				userGroupId: z.number().optional(),
				expiresAfterDays: z.number().optional(),
				requestChangePassword: z.boolean().default(false),
				organizationId: z.string().optional(),
				organizationRole: z.nativeEnum(Role).default(Role.USER),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const {
				name,
				email,
				password,
				role,
				userGroupId,
				expiresAfterDays,
				requestChangePassword,
				organizationId,
				organizationRole,
			} = input;

			// Check if user with this email already exists
			const existingUser = await ctx.prisma.user.findUnique({
				where: { email },
			});

			if (existingUser) {
				throwError("User with this email already exists");
			}

			// Hash the password
			const bcrypt = await import("bcryptjs");
			const hash = bcrypt.hashSync(password, 10);

			// Calculate expiration date if specified
			let expiresAt: Date | null = null;
			if (expiresAfterDays && expiresAfterDays > 0) {
				expiresAt = new Date();
				expiresAt.setDate(expiresAt.getDate() + expiresAfterDays);
			}

			// Get user group if specified, or default group
			let finalUserGroupId = userGroupId;
			if (!finalUserGroupId) {
				const defaultUserGroup = await ctx.prisma.userGroup.findFirst({
					where: { isDefault: true },
				});
				finalUserGroupId = defaultUserGroup?.id;
			}

			// Create the user
			const newUser = await ctx.prisma.user.create({
				data: {
					name,
					email,
					hash,
					role,
					userGroupId: finalUserGroupId,
					expiresAt,
					requestChangePassword,
					lastLogin: new Date().toISOString(),
					options: {
						create: {},
					},
				},
				select: {
					id: true,
					name: true,
					email: true,
					role: true,
					userGroupId: true,
					expiresAt: true,
					requestChangePassword: true,
					createdAt: true,
				},
			});

			// If organization is specified, add user to organization with specified role
			if (organizationId && organizationRole) {
				// Verify that the organization exists and the current admin has access to it
				const organization = await ctx.prisma.organization.findFirst({
					where: {
						id: organizationId,
						ownerId: ctx.session.user.id, // Only allow adding to organizations owned by the admin
					},
				});

				if (!organization) {
					throwError("Organization not found or access denied");
				}

				// Add the user to the organization
				await ctx.prisma.organization.update({
					where: { id: organizationId },
					data: {
						users: {
							connect: { id: newUser.id },
						},
					},
				});

				// Set the user's role in the organization
				await ctx.prisma.userOrganizationRole.create({
					data: {
						userId: newUser.id,
						organizationId: organizationId,
						role: organizationRole,
					},
				});
			}

			return newUser;
		}),
	getUser: adminRoleProtectedRoute
		.input(
			z.object({
				userId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			return await ctx.prisma.user.findFirst({
				select: {
					id: true,
					name: true,
					email: true,
					emailVerified: true,
					lastLogin: true,
					lastseen: true,
					online: true,
					role: true,
					_count: {
						select: {
							network: true,
						},
					},
					userGroup: true,
					userGroupId: true,
					isActive: true,
					expiresAt: true,
					twoFactorEnabled: true,
				},

				where: {
					id: input.userId,
				},
			});
		}),
	getUsers: adminRoleProtectedRoute
		.input(
			z.object({
				isAdmin: z.boolean().default(false),
			}),
		)
		.query(async ({ ctx, input }) => {
			const users = await ctx.prisma.user.findMany({
				select: {
					id: true,
					name: true,
					email: true,
					emailVerified: true,
					lastLogin: true,
					createdAt: true,
					expiresAt: true,
					lastseen: true,
					online: true,
					role: true,
					_count: {
						select: {
							network: true,
						},
					},
					userGroup: true,
					userGroupId: true,
					isActive: true,
					twoFactorEnabled: true,
				},

				where: input.isAdmin ? { role: "ADMIN" } : undefined,
			});
			// Users without a password sign in through OAuth only and cannot have a
			// second factor here. Asked separately, so the hash is never selected.
			const oauthOnlyUsers = await ctx.prisma.user.findMany({
				where: { hash: null },
				select: { id: true },
			});
			const oauthOnlyIds = new Set(oauthOnlyUsers.map((user) => user.id));

			return users.map((user) => ({ ...user, oauthOnly: oauthOnlyIds.has(user.id) }));
		}),
	generateInviteLink: adminRoleProtectedRoute
		.input(
			z.object({
				// Optional invitation code, empty means the link alone is enough. Trimmed
				// because the code typed at registration is trimmed too.
				secret: z.string().trim(),
				expireTime: z.string(),
				timesCanUse: z.string().optional(),
				groupId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { secret, expireTime, timesCanUse, groupId } = input;

			// The code the user has to type is held in the database and checked
			// there at registration, so it never needs to travel in the link. A JWT
			// is signed but not encrypted, so anything put in it can be read by
			// whoever holds the link; carry only a random id instead of the code.
			const token = jwt.sign({ jti: crypto.randomUUID() }, process.env.NEXTAUTH_SECRET, {
				expiresIn: `${expireTime}m`,
			});
			const url = `${process.env.NEXTAUTH_URL}/locale-redirect?invite=${token}`;

			// Store the token, email, createdBy, and expiration in the UserInvitation table
			await ctx.prisma.invitation.create({
				data: {
					token,
					url,
					secret,
					groupId,
					timesCanUse: Number.parseInt(timesCanUse) || 1,
					expiresAt: new Date(Date.now() + Number.parseInt(expireTime) * 60 * 1000),
					invitedById: ctx.session.user.id,
				},
			});

			return token;
		}),
	getInvitationLink: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const invite = await ctx.prisma.invitation.findMany({
			where: {
				invitedById: ctx.session.user.id,
				// Exclude organization invitations by filtering out invitations that have organizations
				organizations: {
					none: {},
				},
			},
		});

		// map over and check if groupId exists, and if so get the group name
		const invitationLinks: InvitationLinkType[] = await Promise.all(
			invite.map(async (inv) => {
				let groupName = null;
				if (inv.groupId) {
					const group = await ctx.prisma.userGroup.findUnique({
						where: {
							id: Number.parseInt(inv.groupId, 10),
						},
					});
					groupName = group?.name || null;
				}
				return {
					...inv,
					groupName,
				};
			}),
		);

		return invitationLinks;
	}),
	deleteInvitationLink: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.number(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return await ctx.prisma.invitation.delete({
				where: {
					id: input.id,
				},
			});
		}),
	/**
	 * Connection settings for the local ZeroTier controller. The stored secret
	 * is never returned, only whether one is set.
	 */
	getControllerOptions: adminRoleProtectedRoute.query(async () => {
		const stored = await getStoredControllerOptions();

		return {
			localControllerUrl: stored.url,
			defaultLocalControllerUrl: getDefaultLocalControllerUrl(),
			hasLocalControllerSecret: Boolean(stored.secret),
			urlFromEnv: Boolean(process.env.ZT_ADDR),
			secretFromEnv: Boolean(process.env.ZT_SECRET),
		};
	}),
	/**
	 * Sets the controller every user and background job talks to. Only the
	 * fields that are sent are changed, an empty value resets that field.
	 */
	setControllerOptions: adminRoleProtectedRoute
		.input(
			z.object({
				localControllerUrl: z.string().max(2048).optional(),
				localControllerSecret: z.string().max(512).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			if (input.localControllerUrl !== undefined && process.env.ZT_ADDR) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Remove the ZT_ADDR environment variable to use this feature!",
				});
			}
			if (input.localControllerSecret !== undefined && process.env.ZT_SECRET) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Remove the ZT_SECRET environment variable to use this feature!",
				});
			}

			let url: string | null | undefined;
			if (input.localControllerUrl !== undefined) {
				try {
					url = normalizeLocalControllerUrl(input.localControllerUrl);
				} catch (error) {
					throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
				}
			}

			await saveControllerOptions({
				url,
				secret:
					input.localControllerSecret !== undefined
						? input.localControllerSecret.trim() || null
						: undefined,
			});

			return { success: true };
		}),
	getControllerStats: adminRoleProtectedRoute.query(async ({ ctx }) => {
		try {
			const isCentral = false;
			const networks = await ztController.get_controller_networks(ctx, isCentral);
			const networkCount = networks.length;
			let totalMembers = 0;
			const assignedIPs = new Set<string>();
			for (const network of networks) {
				const networkDetails = await ztController.local_network_and_membercount(
					ctx,
					network as string,
				);
				totalMembers += networkDetails.memberCount;

				// @ts-expect-error
				const usedIp = getNetworkClassCIDR(networkDetails?.network?.ipAssignmentPools);
				if (usedIp[0]?.target) assignedIPs.add(usedIp[0]?.target);
			}

			const controllerStatus = (await ztController.get_controller_status(
				ctx,
				isCentral,
			)) as ZTControllerNodeStatus;
			return {
				networkCount,
				totalMembers,
				controllerStatus,
				assignedIPs: Array.from(assignedIPs),
			};
		} catch (error) {
			return throwError(error);
		}
	}),

	// Set global options
	getAllOptions: adminRoleProtectedRoute.query(
		async ({ ctx }): Promise<GlobalOptionsResponse | null> => {
			let options = (await ctx.prisma.globalOptions.findFirst({
				where: {
					id: 1,
				},
			})) as WithError<GlobalOptions>;

			if (options?.smtpPassword && !options.smtpPassword.includes(":")) {
				options = {
					...options,
					error: true,
					message:
						"Please re-enter your SMTP password to enhance security through database hashing.",
				};
			}
			// Never send actual password to client - only indicate if one exists
			if (options) {
				const { smtpCaCert, ...rest } = options;
				return {
					...rest,
					smtpCaCertificates: describeSmtpCaCertificate(smtpCaCert, options.smtpHost),
					smtpPassword: null,
					hasSmtpPassword: Boolean(options.smtpPassword),
				} as GlobalOptionsResponse;
			}
			return null;
		},
	),

	// Set global options
	changeRole: adminRoleProtectedRoute
		.input(
			z.object({
				role: z.string().refine((value) => SITE_ROLES.includes(value as Role), {
					message: "Role is not valid",
					path: ["role"],
				}),
				id: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { id, role } = input;

			if (ctx.session.user.id === id) {
				throwError("You can't change your own role");
			}

			// If the role is set to Admin, also set the userGroupId to null (i.e., delete the userGroup for the user)
			const updateData =
				role === "ADMIN"
					? {
							role: role as Role,
							userGroupId: null,
							expiresAt: null,
							isActive: true,
						}
					: {
							role: role as Role,
						};

			return await ctx.prisma.user.update({
				where: {
					id,
				},
				data: updateData,
				omit: USER_SECRET_FIELDS,
			});
		}),
	updateGlobalOptions: adminRoleProtectedRoute
		.input(
			z.object({
				enableRegistration: z.boolean().optional(),
				firstUserRegistration: z.boolean().optional(),
				enablePersonalNetworks: z.boolean().optional(),
				requireTwoFactor: z.boolean().optional(),
				userRegistrationNotification: z.boolean().optional(),
				welcomeMessageTitle: z.string().max(50).optional(),
				welcomeMessageBody: z.string().max(350).optional(),
				siteName: z.string().max(30).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			return await ctx.prisma.globalOptions.update({
				where: {
					id: 1,
				},
				data: {
					...input,
				},
			});
		}),
	getMailTemplates: adminRoleProtectedRoute
		.input(
			z.object({
				template: z.string(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const templates = await ctx.prisma.globalOptions.findFirst({
				where: {
					id: 1,
				},
			});

			return JSON.parse(templates?.[input.template]) ?? mailTemplateMap[input.template]();
		}),

	setMail: adminRoleProtectedRoute
		.input(
			z.object({
				smtpHost: z.string().optional(),
				smtpPort: z.string().optional(),
				smtpSecure: z.boolean().optional(),
				smtpEmail: z.string().optional(),
				smtpFromName: z.string().optional(),
				smtpPassword: z.string().nullable().optional(), // null = clear, string = set, undefined = no change
				smtpUsername: z.string().optional(),
				smtpUseSSL: z.boolean().optional(),
				smtpIgnoreTLS: z.boolean().optional(),
				smtpRequireTLS: z.boolean().optional(),
				smtpEncryption: z.enum(["NONE", "SSL", "STARTTLS"]).optional(),
				smtpUseAuthentication: z.boolean().optional(),
				// null = remove, string = set, undefined = no change
				smtpCaCert: z.string().max(SMTP_CA_MAX_LENGTH).nullable().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Handle password: encrypt if set, clear if null, ignore if undefined
			let passwordUpdate: { smtpPassword?: string | null } = {};
			if (input.smtpPassword === null) {
				// Explicitly clear the password
				passwordUpdate = { smtpPassword: null };
			} else if (input.smtpPassword) {
				// Encrypt and set new password
				passwordUpdate = {
					smtpPassword: encrypt(input.smtpPassword, generateInstanceSecret(SMTP_SECRET)),
				};
			}
			// If undefined, don't include in update (keeps existing value)

			const { smtpPassword, smtpCaCert, ...restInput } = input;

			let caCertUpdate: { smtpCaCert?: string | null } = {};
			if (smtpCaCert === null) {
				caCertUpdate = { smtpCaCert: null };
			} else if (smtpCaCert !== undefined) {
				try {
					caCertUpdate = { smtpCaCert: normalizeSmtpCaCertificate(smtpCaCert) };
				} catch (error) {
					throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
				}
			}

			return await ctx.prisma.globalOptions.update({
				where: {
					id: 1,
				},
				data: {
					...restInput,
					...passwordUpdate,
					...caCertUpdate,
				},
			});
		}),
	setMailTemplates: adminRoleProtectedRoute
		.input(
			z.object({
				template: z.string(),
				type: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { type, template } = input;
			return await ctx.prisma.globalOptions.update({
				where: { id: 1 },
				data: { [type]: template },
			});
		}),
	getDefaultMailTemplate: adminRoleProtectedRoute
		.input(
			z.object({
				template: z.string(),
			}),
		)
		.mutation(({ input }) => {
			return mailTemplateMap[input.template]();
		}),
	sendTestMail: adminRoleProtectedRoute
		.input(
			z.object({
				type: z.nativeEnum(MailTemplateKey),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { type } = input;
			const { user } = ctx.session;

			const templateData = {
				// Common tags
				toEmail: user.email,
				toName: user.name,
				fromName: user.name,
				fromAdmin: user.name,
				fromOrganization: "Test Organization",

				// Specific tags for each template
				invitationLink: "https://ztnet.network/invite",
				forgotLink: "https://ztnet.network/reset-password",
				notificationMessage: "This is a test notification message",
				nwid: "8056c2e21c000001",
				accessTime: new Date().toISOString(),
				ipAddress: "192.168.1.1",
				browserInfo: "Test Browser (Test OS)",
				accountPageUrl: "https://ztnet.network/account",

				// Additional tags that might be used in future templates
				userId: user.id,
				userRole: "Admin",
				applicationName: "ZTNET",
				supportEmail: "support@ztnet.network",
				loginUrl: "https://ztnet.network/login",
				expirationTime: "24 hours",
				actionRequired: "Please verify your email address",
				customMessage: "This is a custom message for testing purposes",

				// verifyEmailTemplate specific tags
				verifyLink: "https://ztnet.network/verify-email",
			};

			await sendMailWithTemplate(type, {
				to: user.email,
				userId: user.id,
				templateData,
				sendInBackground: false, // Wait for actual SMTP response for test emails
			});

			return { success: true, message: `Test email for ${type} sent successfully` };
		}),

	/**
	 * `unlinkedNetwork` is an admin protected query that fetches and returns detailed information about networks
	 * that are present in the controller but not stored in the database.
	 *
	 * First, it fetches the network IDs from the controller and from the database.
	 *
	 * It then compares these lists to find networks that exist in the controller but not in the database.
	 *
	 * For each of these unlinked networks, it fetches the network details and member count from the controller.
	 *
	 * @access restricted to admins
	 * @param {Object} ctx - context object that carries important information like database instance
	 * @param {Object} input - input object that contains possible query parameters or payload
	 * @returns an array of unlinked network details with their member count
	 */
	unlinkedNetwork: adminRoleProtectedRoute
		.input(
			z.object({
				getDetails: z.boolean().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			try {
				const ztNetworks = (await ztController.get_controller_networks(ctx)) as string[];
				const dbNetworks = await ctx.prisma.network.findMany({
					select: { nwid: true },
				});

				// create a set of nwid for faster lookup
				const dbNetworkIds = new Set(dbNetworks.map((network) => network.nwid));

				// find networks that are not in database
				const unlinkedNetworks = ztNetworks.filter(
					(networkId) => !dbNetworkIds.has(networkId),
				);

				if (unlinkedNetworks.length === 0) return [];

				if (input.getDetails) {
					return await Promise.all(
						unlinkedNetworks.map((unlinked) =>
							ztController.local_network_and_membercount(ctx, unlinked),
						),
					);
				}

				return unlinkedNetworks;
			} catch (_error) {
				return throwError("Failed to fetch unlinked networks", _error);
			}
		}),
	assignNetworkToUser: adminRoleProtectedRoute
		.input(
			z.object({
				userId: z.string(),
				nwid: z.string(),
				nwname: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				// console.log(ipAssignmentPools);
				// Store the created network in the database
				const updatedUser = await ctx.prisma.user.update({
					where: {
						id: input.userId,
					},
					data: {
						network: {
							create: {
								nwid: input.nwid,
								name: input.nwname || "",
							},
						},
					},
					select: {
						network: true,
					},
				});
				return updatedUser;

				// return ipAssignmentPools;
			} catch (err: unknown) {
				if (err instanceof Error) {
					// Log the error and throw a custom error message

					console.error(err);
					throwError("Could not create network! Please try again");
				} else {
					// Throw a generic error for unknown error types
					throwError("An unknown error occurred");
				}
			}
		}),
	addUserGroup: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.number().optional(),
				groupName: z
					.string()
					.nonempty()
					.refine((val) => val.trim().length > 0, {
						message: "Group name cannot be empty",
					}),
				maxNetworks: z
					.string()
					.nonempty()
					.refine((val) => val.trim().length > 0, {
						message: "Max networks cannot be empty",
					}),
				isDefault: z
					.boolean()
					.refine((val) => typeof val !== "string", {
						message: "Default must be a boolean, not a string",
					})
					.optional()
					.refine((val) => val !== undefined, {
						message: "Default is required",
					}),
				expiresAt: z
					.string()
					.optional()
					.transform((val) => {
						if (!val || val === "") return null;
						return val;
					})
					.refine(
						(val) => {
							if (val === null) return true;
							return !Number.isNaN(Date.parse(val));
						},
						{
							message: "Invalid date format",
						},
					)
					.refine(
						(val) => {
							if (val === null) return true;
							const selectedDate = new Date(val);
							const today = new Date();
							today.setHours(0, 0, 0, 0); // Set to start of day for comparison
							return selectedDate >= today;
						},
						{
							message: "Expiration date cannot be in the past",
						},
					),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				// If isDefault is true, update all other groups to have isDefault as false
				if (input.isDefault) {
					await ctx.prisma.userGroup.updateMany({
						where: {
							isDefault: true,
						},
						data: {
							isDefault: false,
						},
					});
				}

				// Parse the expiration date if provided and set to end of day
				let expiresAt: Date | null = null;
				if (input.expiresAt && input.expiresAt !== "") {
					const date = new Date(input.expiresAt);
					// Set to end of day (23:59:59.999) to ensure expiration happens after the full day
					date.setHours(23, 59, 59, 999);
					expiresAt = date;
				}

				// Use upsert to either update or create a new userGroup
				return await ctx.prisma.userGroup.upsert({
					where: {
						id: input.id || -1,
					},
					create: {
						name: input.groupName,
						maxNetworks: Number.parseInt(input.maxNetworks),
						isDefault: input.isDefault,
						expiresAt,
					},
					update: {
						name: input.groupName,
						maxNetworks: Number.parseInt(input.maxNetworks),
						isDefault: input.isDefault,
						expiresAt,
					},
				});
			} catch (err: unknown) {
				if (err instanceof Error) {
					// Log the error and throw a custom error message
					throwError("Could not process user group operation! Please try again");
				} else {
					// Throw a generic error for unknown error types
					throwError("An unknown error occurred");
				}
			}
		}),
	getUserGroups: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const userGroups = await ctx.prisma.userGroup.findMany({
			select: {
				id: true,
				name: true,
				maxNetworks: true,
				isDefault: true,
				expiresAt: true,
				_count: {
					select: {
						users: true,
					},
				},
			},
		});

		return userGroups;
	}),
	deleteUserGroup: adminRoleProtectedRoute
		.input(
			z.object({
				id: z.number().refine((val) => val > 0, {
					message: "A valid group ID is required",
				}),
				removeUsers: z.boolean().default(false).optional(), // Option to automatically remove users
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				// Check if the user group exists
				const existingGroup = await ctx.prisma.userGroup.findUnique({
					where: {
						id: input.id,
					},
				});

				if (!existingGroup) {
					throwError("User group not found!");
				}

				// Check if there are users still assigned to this group
				const usersInGroup = await ctx.prisma.user.findMany({
					where: {
						userGroupId: input.id,
					},
					select: {
						id: true,
						name: true,
						email: true,
					},
				});

				if (usersInGroup.length > 0) {
					if (input.removeUsers) {
						// Remove all users from the group first
						await ctx.prisma.user.updateMany({
							where: {
								userGroupId: input.id,
							},
							data: {
								userGroupId: null,
								expiresAt: null, // Remove expiration when removing from group
							},
						});
					} else {
						const userList = usersInGroup.map((u) => u.name || u.email).join(", ");
						throwError(
							`Cannot delete user group "${existingGroup.name}". ${usersInGroup.length} user(s) are still assigned to this group: ${userList}. Please manually remove these users from the group first by editing each user individually, then try deleting the group again.`,
						);
					}
				}

				// Delete the user group
				await ctx.prisma.userGroup.delete({
					where: {
						id: input.id,
					},
				});

				const removedUsersMessage =
					usersInGroup.length > 0 && input.removeUsers
						? ` ${usersInGroup.length} user(s) were automatically removed from the group.`
						: "";

				return { message: `User group successfully deleted.${removedUsersMessage}` };
			} catch (err: unknown) {
				if (err instanceof Error) {
					// Log the error and throw a custom error message
					throwError(`Could not delete user group: ${err.message}`);
				} else {
					// Throw a generic error for unknown error types
					throwError("An unknown error occurred.");
				}
			}
		}),
	assignUserGroup: adminRoleProtectedRoute
		.input(
			z.object({
				userid: z.string(),
				userGroupId: z.string().nullable(), // Allow null value for userGroupId
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (ctx.session.user.id === input.userid) {
				throwError("You can't change your own Group");
			}

			// Check if the user and the user group exist
			const user = await ctx.prisma.user.findUnique({
				where: {
					id: input.userid,
				},
			});

			// do not add usergroup if admin user
			if (user.role === "ADMIN" && input.userGroupId !== "none") {
				throwError("You can't add groups to admin users");
			}

			try {
				// If "none" is selected, remove the user from the group
				if (input.userGroupId === "none") {
					return await ctx.prisma.user.update({
						where: {
							id: input.userid,
						},
						data: {
							userGroupId: null, // Remove the user's association with a userGroup
							expiresAt: null, // Remove expiration when removing from group
						},
						omit: USER_SECRET_FIELDS,
					});
				}

				const userGroup = await ctx.prisma.userGroup.findUnique({
					where: {
						id: Number.parseInt(input.userGroupId),
					},
					select: {
						id: true,
						name: true,
						expiresAt: true,
					},
				});

				if (!user || !userGroup) {
					throw new Error("User or UserGroup not found");
				}

				// Calculate expiration date if the group has expiration settings
				let expiresAt: Date | null = null;
				if (userGroup.expiresAt) {
					// If the group has an expiration date, set the user's expiration to that date
					expiresAt = new Date(userGroup.expiresAt);
				}

				// Assign the user to the user group
				return await ctx.prisma.user.update({
					where: {
						id: input.userid,
					},
					data: {
						userGroupId: Number.parseInt(input.userGroupId), // Link the user to the userGroup
						expiresAt, // Set expiration based on group settings
					},
					omit: USER_SECRET_FIELDS,
				});
			} catch (err: unknown) {
				if (err instanceof Error) {
					// Log the error and throw a custom error message
					throwError(`Error assigning user to group: ${err.message}`);
				} else {
					// Throw a generic error for unknown error types
					throwError("An unknown error occurred");
				}
			}
		}),
	getIdentity: adminRoleProtectedRoute.query(async () => {
		let ip = "External IP";
		try {
			const response = await axios.get("https://api.ip.sb/ip");
			ip = response.data.trim();
		} catch (error) {
			console.error("Failed to fetch public IP:", error);
		}

		// Get identity from the file system
		const identityPath = `${ZT_FOLDER}/identity.public`;
		const identity = fs.existsSync(identityPath)
			? fs.readFileSync(identityPath, "utf-8").trim()
			: "";

		return { ip, identity };
	}),
	getPlanet: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const paths = {
			backupDir: `${ZT_FOLDER}/planet_backup`,
			planetPath: `${ZT_FOLDER}/planet`,
			mkworldDir: `${ZT_FOLDER}/zt-mkworld`,
		};

		const options = await ctx.prisma.globalOptions.findFirst({
			where: {
				id: 1,
			},
			select: {
				planet: {
					select: {
						id: true,
						plID: true,
						plBirth: true,
						plRecommend: true,
						rootNodes: true,
					},
				},
			},
		});
		// Check if the backup directory exists
		const backupExists = fs.existsSync(paths.backupDir);

		// If backup exists and no planet data is found in the database
		if (backupExists && !options?.planet) {
			return {
				error: new Error(
					"Inconsistent configuration: Planet backup exists but no planet data in the database.",
				),
				rootNodes: [], // Assuming rootNodes as an empty array in case of error
				...options?.planet,
			};
		}

		return options?.planet;
	}),
	makeWorld: adminRoleProtectedRoute
		.input(
			z
				.object({
					plID: z.number().optional(),
					plRecommend: z.boolean().default(true),
					plBirth: z.number().optional(),
					rootNodes: z.array(
						z.object({
							identity: z.string().min(1, "Identity must have a value."),
							endpoints: z
								.any()
								.refine(
									(data): data is string[] =>
										Array.isArray(data) && data.every((item) => typeof item === "string"),
									{
										message: "Endpoints must be an array of strings.",
									},
								),
							comments: z.string().optional(),
						}),
					),
				})
				.refine(
					// Validator function
					(data) => {
						if (!data.plRecommend) {
							return data.plID !== null && data.plBirth !== null;
						}
						return true;
					},
					// Error message
					{
						message:
							"If plRecommend is false, both plID and plBirth need to be provided.",
						path: ["plID", "plBirth"], // Path of the fields the error refers to
					},
				),
		)

		.mutation(async ({ ctx, input }) => {
			// data.plID 149604618 // official world in production ZeroTier Cloud
			// data.plID  227883110  // reserved world for future
			// data.plBirth 1567191349589
			try {
				const mkworldDir = `${ZT_FOLDER}/zt-mkworld`;
				const planetPath = `${ZT_FOLDER}/planet`;
				const backupDir = `${ZT_FOLDER}/planet_backup`;

				// Check for write permission on the directory
				try {
					fs.accessSync(ZT_FOLDER, fs.constants.W_OK);
				} catch (_err) {
					if (isRunningInDocker()) {
						throwError(
							`Please remove the :ro flag from the docker volume mount for ${ZT_FOLDER}`,
						);
					} else {
						throwError(
							`Permission error: cannot write to ${ZT_FOLDER}. Make sure the folder is writable.`,
						);
					}
				}

				// Check if identity.public exists
				if (!fs.existsSync(`${ZT_FOLDER}/identity.public`)) {
					throwError("identity.public file does NOT exist, cannot generate planet file.");
				}

				// Check if ztmkworld executable exists
				const ztmkworldBinPath = "/usr/local/bin/ztmkworld";
				if (!fs.existsSync(ztmkworldBinPath)) {
					throwError("ztmkworld executable does not exist at the specified location.");
				}
				// Ensure /var/lib/zerotier-one/zt-mkworld directory exists
				if (!fs.existsSync(mkworldDir)) {
					fs.mkdirSync(mkworldDir);
				}

				// Backup existing planet file if it exists
				if (fs.existsSync(planetPath)) {
					// we only backup the orginal planet file once
					if (!fs.existsSync(backupDir)) {
						fs.mkdirSync(backupDir);

						const timestamp = new Date().toISOString().replace(/[^a-zA-Z0-9]/g, "_");
						fs.copyFileSync(planetPath, `${backupDir}/planet.bak.${timestamp}`);
					}
				}
				// const identity = fs.readFileSync(`${ZT_FOLDER}/identity.public`, "utf-8").trim();

				/*
				 *
				 * Mock the mkworld.config.json file and write it to the file system
				 *
				 */

				const config: WorldConfig = {
					rootNodes: input.rootNodes.map((node) => ({
						comments: node.comments || "ztnet.network",
						identity: node.identity,
						endpoints: node.endpoints,
					})),
					signing: ["previous.c25519", "current.c25519"],
					output: "planet.custom",
					plID: input.plID || 0,
					plBirth: input.plBirth || 0,
					plRecommend: input.plRecommend,
				};

				fs.writeFileSync(`${mkworldDir}/mkworld.config.json`, JSON.stringify(config));

				/*
				 *
				 * Update local.conf file with the new port number
				 *
				 */
				// Extract the port numbers from the first endpoint string
				const portNumbers = input.rootNodes[0].endpoints[0]
					.split(",")
					.map((endpoint) => Number.parseInt(endpoint.split("/").pop() || "", 10));

				try {
					await updateLocalConf(portNumbers);
				} catch (error) {
					throwError(error);
				}

				/*
				 *
				 * Generate planet file using mkworld
				 *
				 */
				try {
					execSync(
						// "cd /etc/zt-mkworld && /usr/local/bin/ztmkworld -c /etc/zt-mkworld/mkworld.config.json",
						// use mkworldDir
						`cd ${mkworldDir} && ${ztmkworldBinPath} -c ${mkworldDir}/mkworld.config.json`,
					);
				} catch (_error) {
					throwError(
						"Could not create planet file. Please make sure your config is valid.",
					);
				}
				// Copy generated planet file
				fs.copyFileSync(`${mkworldDir}/planet.custom`, planetPath);

				/*
				 *
				 * Update DB with the new planet file details
				 *
				 */
				await ctx.prisma.planet.upsert({
					where: {
						id: 1,
					},
					update: {
						globalOptions: {
							connect: {
								id: 1,
							},
						},
						// Data for updating an existing Planet
						plBirth: input.plBirth || 0,
						plID: input.plID || 0,
						rootNodes: {
							deleteMany: {},
							create: config.rootNodes,
						},
					},
					create: {
						globalOptions: {
							connect: {
								id: 1,
							},
						},
						// Data for creating a new Planet
						plBirth: input.plBirth || 0,
						plID: input.plID || 0,
						rootNodes: {
							create: config.rootNodes,
						},
					},
				});

				return config;
			} catch (err: unknown) {
				if (err instanceof Error) {
					// Log the error and throw a custom error message
					throwError(`${err.message}`);
				} else {
					// Throw a generic error for unknown error types
					throwError("An unknown error occurred");
				}
			}
		}),
	resetWorld: adminRoleProtectedRoute.mutation(async ({ ctx }) => {
		const paths = {
			backupDir: `${ZT_FOLDER}/planet_backup`,
			planetPath: `${ZT_FOLDER}/planet`,
			mkworldDir: `${ZT_FOLDER}/zt-mkworld`,
		};

		const resetDatabase = async () => {
			await ctx.prisma.planet.deleteMany({});
		};

		try {
			// Ensure backup directory exists
			if (!fs.existsSync(paths.backupDir)) {
				await resetDatabase();
				throw new Error("Backup directory does not exist.");
			}

			// Get list of backup files and find the most recent
			const backups = fs
				.readdirSync(paths.backupDir)
				.filter((file) => file.startsWith("planet.bak."))
				.sort();

			// Restore from the latest backup
			const latestBackup = backups.at(-1);
			if (latestBackup) {
				fs.copyFileSync(`${paths.backupDir}/${latestBackup}`, paths.planetPath);
			}

			// Clean up backup and mkworld directories
			fs.rmSync(paths.backupDir, { recursive: true, force: true });
			fs.rmSync(paths.mkworldDir, { recursive: true, force: true });
			/*
			 *
			 * Reset local.conf with default port number
			 *
			 */
			try {
				await updateLocalConf([9993]);
			} catch (error) {
				throwError(error);
			}

			await resetDatabase();
			return { success: true };
		} catch (err) {
			if (err instanceof Error) {
				throwError(`Error during reset: ${err.message}`);
			} else {
				throwError("An unknown error occurred during reset.");
			}
		}
	}),

	createBackup: adminRoleProtectedRoute
		.input(
			z.object({
				includeDatabase: z.boolean().default(true),
				includeZerotier: z.boolean().default(true),
				backupName: z.string().optional(),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
				// Include the running app version (set at build time) in the default name,
				// sanitized so it is always safe to use as a filename.
				const versionPart = globalSiteVersion.replace(/[^A-Za-z0-9._-]/g, "_");
				const backupName = input.backupName || `ztnet-backup-${versionPart}-${timestamp}`;
				const backupDir = path.join(process.cwd(), "tmp", "backups");
				const tempDir = path.join(backupDir, "temp", Date.now().toString());
				const backupPath = path.join(backupDir, `${backupName}.tar.gz`);

				// Ensure backup and temp directories exist
				fs.mkdirSync(backupDir, { recursive: true });
				fs.mkdirSync(tempDir, { recursive: true });

				try {
					// Backup database
					if (input.includeDatabase) {
						const dbUrl = process.env.DATABASE_URL;
						if (!dbUrl) {
							throw new Error("DATABASE_URL not found");
						}

						if (!dbUrl.includes("postgresql")) {
							throw new Error("Only PostgreSQL databases are supported");
						}

						try {
							const dumpPath = path.join(tempDir, "database_dump.sql");

							// Parse PostgreSQL URL
							const { host, port, username, password, database } =
								parseDatabaseUrl(dbUrl);

							// Set environment variables for pg_dump
							const env = {
								...process.env,
								PGPASSWORD: password,
							};

							// Use the bundled pg_dump that matches the server's major version,
							// since pg_dump refuses to dump servers newer than itself.
							const serverMajor = detectServerMajor({
								host,
								port,
								username,
								database,
								env,
							});
							const pgDumpBinary = resolvePgDumpPath(serverMajor);

							// Run without a shell and write stdout straight to the dump file,
							// so connection values with special characters cannot break the command.
							const dumpFd = fs.openSync(dumpPath, "w");
							try {
								execFileSync(
									pgDumpBinary,
									[
										"-h",
										host,
										"-p",
										port,
										"-U",
										username,
										"-d",
										database,
										"--verbose",
										"--clean",
										"--if-exists",
									],
									{
										env,
										stdio: ["ignore", dumpFd, "inherit"],
									},
								);
							} finally {
								fs.closeSync(dumpFd);
							}

							// Check if dump file was created and has content
							if (fs.existsSync(dumpPath)) {
								const stats = fs.statSync(dumpPath);
								if (stats.size === 0) {
									throw new Error("Database dump file is empty");
								}
							} else {
								throw new Error("Database dump file was not created");
							}
						} catch (error) {
							throw new Error(`Database backup failed: ${error.message}`);
						}
					}

					// Backup ZeroTier folder
					if (input.includeZerotier && ZT_FOLDER && fs.existsSync(ZT_FOLDER)) {
						const ztBackupPath = path.join(tempDir, "zerotier");

						// Copy ZeroTier folder to temp directory
						try {
							execSync(`cp -r "${ZT_FOLDER}" "${ztBackupPath}"`, {
								stdio: ["pipe", "pipe", "inherit"],
							});
						} catch (error) {
							throw new Error(`ZeroTier backup failed: ${error.message}`);
						}
						removeBackupLeftovers(ztBackupPath);
					}

					// Add metadata
					const metadata = {
						created: new Date().toISOString(),
						version: process.env.NEXT_PUBLIC_APP_VERSION || "unknown",
						includeDatabase: input.includeDatabase,
						includeZerotier: input.includeZerotier,
						docker: isRunningInDocker(),
					};

					const metadataPath = path.join(tempDir, "backup_metadata.json");
					fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));

					// Create tar.gz archive using system tar command
					try {
						// Change to temp directory and create archive with relative paths
						execSync(`cd "${tempDir}" && tar -czf "${backupPath}" .`, {
							stdio: ["pipe", "pipe", "inherit"],
						});
					} catch (error) {
						throw new Error(`Archive creation failed: ${error.message}`);
					}

					// Verify archive was created successfully
					if (!fs.existsSync(backupPath)) {
						throw new Error("Backup archive was not created");
					}

					// Clean up temp directory
					fs.rmSync(tempDir, { recursive: true, force: true });

					// Return backup info
					const stats = fs.statSync(backupPath);
					return {
						success: true,
						backupPath,
						fileName: `${backupName}.tar.gz`,
						size: stats.size,
						created: new Date().toISOString(),
					};
				} catch (error) {
					// Clean up temp directory on error
					if (fs.existsSync(tempDir)) {
						fs.rmSync(tempDir, { recursive: true, force: true });
					}
					throw error;
				}
			} catch (error) {
				throwError(`Backup creation failed: ${error.message}`);
			}
		}),

	// Download backup file
	downloadBackup: adminRoleProtectedRoute
		.input(
			z.object({
				fileName: z.string(),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const backupDir = path.join(process.cwd(), "tmp", "backups");
				const filePath = path.join(backupDir, input.fileName);

				if (!fs.existsSync(filePath)) {
					throwError("Backup file not found");
				}

				// Security check - ensure file is within backup directory
				const resolvedPath = path.resolve(filePath);
				const resolvedBackupDir = path.resolve(backupDir);
				if (!resolvedPath.startsWith(resolvedBackupDir)) {
					throwError("Invalid file path");
				}

				const fileBuffer = fs.readFileSync(filePath);
				return {
					data: fileBuffer.toString("base64"),
					fileName: input.fileName,
					size: fileBuffer.length,
				};
			} catch (error) {
				throwError(`Download failed: ${error.message}`);
			}
		}),

	// List available backups
	listBackups: adminRoleProtectedRoute.query(async () => {
		try {
			const backupDir = path.join(process.cwd(), "tmp", "backups");

			if (!fs.existsSync(backupDir)) {
				return [];
			}

			const files = fs.readdirSync(backupDir);
			const backups = files
				.filter((file) => file.endsWith(".tar.gz"))
				.map((file) => {
					const filePath = path.join(backupDir, file);
					const stats = fs.statSync(filePath);
					return {
						fileName: file,
						size: stats.size,
						created: stats.birthtime.toISOString(),
						modified: stats.mtime.toISOString(),
					};
				})
				.sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime());

			return backups;
		} catch (_error) {
			return [];
		}
	}),

	// Delete backup
	deleteBackup: adminRoleProtectedRoute
		.input(
			z.object({
				fileName: z.string(),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const backupDir = path.join(process.cwd(), "tmp", "backups");
				const filePath = path.join(backupDir, input.fileName);

				// Security check
				const resolvedPath = path.resolve(filePath);
				const resolvedBackupDir = path.resolve(backupDir);
				if (!resolvedPath.startsWith(resolvedBackupDir)) {
					throwError("Invalid file path");
				}

				if (fs.existsSync(filePath)) {
					fs.unlinkSync(filePath);
					return { success: true };
				}
				throwError("Backup file not found");
			} catch (error) {
				throwError(`Delete failed: ${error.message}`);
			}
		}),
	restoreBackup: adminRoleProtectedRoute
		.input(
			z.object({
				fileName: z.string(),
				restoreDatabase: z.boolean().default(true),
				restoreZerotier: z.boolean().default(true),
				// Set by the client after the user accepted the version mismatch warning.
				confirmVersionMismatch: z.boolean().default(false),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const backupDir = path.join(process.cwd(), "tmp", "backups");
				const backupPath = path.join(backupDir, input.fileName);
				const extractDir = path.join(backupDir, "extract", Date.now().toString());

				// Security check
				const resolvedPath = path.resolve(backupPath);
				const resolvedBackupDir = path.resolve(backupDir);
				if (!resolvedPath.startsWith(resolvedBackupDir)) {
					throwError("Invalid file path");
				}

				if (!fs.existsSync(backupPath)) {
					throwError("Backup file not found");
				}

				// Create extraction directory
				fs.mkdirSync(extractDir, { recursive: true });

				// Extract backup using tar (available by default on Debian and FreeBSD)
				try {
					// Determine compression type from file extension
					let tarOptions = "-xf";
					if (input.fileName.endsWith(".tar.gz") || input.fileName.endsWith(".tgz")) {
						tarOptions = "-xzf";
					} else if (input.fileName.endsWith(".tar.bz2")) {
						tarOptions = "-xjf";
					} else if (input.fileName.endsWith(".tar.xz")) {
						tarOptions = "-xJf";
					}

					execSync(`tar ${tarOptions} "${backupPath}" -C "${extractDir}"`, {
						stdio: ["pipe", "pipe", "inherit"],
					});
				} catch (extractError) {
					throw new Error(`Failed to extract backup: ${extractError.message}`);
				}

				// Read metadata
				const metadataPath = path.join(extractDir, "backup_metadata.json");
				let metadata: BackupMetadata = {};
				if (fs.existsSync(metadataPath)) {
					metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
				}

				// Warn (not block) when the backup comes from a different app version.
				// Nothing has been restored yet, so just report back and let the user decide.
				if (
					!input.confirmVersionMismatch &&
					isBackupVersionMismatch(metadata.version, globalSiteVersion)
				) {
					fs.rmSync(extractDir, { recursive: true, force: true });
					return {
						success: false as const,
						requiresConfirmation: true as const,
						backupVersion: metadata.version as string,
						currentVersion: globalSiteVersion,
					};
				}

				// Restore database
				if (input.restoreDatabase) {
					const sqlDumpPath = path.join(extractDir, "database_dump.sql");
					const dbUrl = process.env.DATABASE_URL;

					if (!dbUrl) {
						throw new Error("DATABASE_URL not found");
					}

					if (!dbUrl.includes("postgresql")) {
						throw new Error("Only PostgreSQL databases are supported");
					}

					if (fs.existsSync(sqlDumpPath)) {
						// Check dump file size
						const dumpStats = fs.statSync(sqlDumpPath);
						if (dumpStats.size === 0) {
							throw new Error("Database dump file is empty");
						}

						// Parse PostgreSQL URL
						const { host, port, username, password, database } = parseDatabaseUrl(dbUrl);

						// Set environment variables for psql
						const env = {
							...process.env,
							PGPASSWORD: password,
						};

						// Run without a shell and feed the dump via stdin, so connection
						// values with special characters cannot break the command.
						const sqlFd = fs.openSync(sqlDumpPath, "r");
						try {
							execFileSync(
								"psql",
								["-h", host, "-p", port, "-U", username, "-d", database],
								{
									env,
									stdio: [sqlFd, "pipe", "inherit"],
								},
							);
						} finally {
							fs.closeSync(sqlFd);
						}
					}
				}

				// Restore ZeroTier folder
				if (input.restoreZerotier && ZT_FOLDER) {
					const ztBackupPath = path.join(extractDir, "zerotier");
					if (fs.existsSync(ztBackupPath)) {
						removeBackupLeftovers(ztBackupPath);
						const dockerMode = isRunningInDocker();

						if (dockerMode) {
							// Docker Compose setup - ZeroTier runs in separate container
							// Check if zerotier container is running and stop it
							try {
								const containerCheck = execSync(
									"docker ps --format '{{.Names}}' | grep -w zerotier",
									{ encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] },
								);

								if (containerCheck.trim()) {
									try {
										execSync("docker stop zerotier", { stdio: "ignore", timeout: 30000 });
										await new Promise((resolve) => setTimeout(resolve, 3000));
									} catch {
										// Continue anyway if we can't stop the container
									}
								}
							} catch {
								// Docker command not available or container not found - continue anyway
							}

							// Backup current folder
							const ztBackupCurrent = `${ZT_FOLDER}.backup.${Date.now()}`;
							if (fs.existsSync(ZT_FOLDER)) {
								let backupSuccess = false;
								let retries = 5;

								while (!backupSuccess && retries > 0) {
									try {
										execSync("sync", { stdio: "ignore" });
										execSync(`cp -r "${ZT_FOLDER}" "${ztBackupCurrent}"`, {
											stdio: "ignore",
										});
										backupSuccess = true;
									} catch {
										retries--;
										if (retries > 0) {
											await new Promise((resolve) => setTimeout(resolve, 3000));
										}
									}
								}
							}

							// Clear existing contents
							try {
								const items = fs.readdirSync(ZT_FOLDER);
								for (const item of items) {
									const itemPath = path.join(ZT_FOLDER, item);
									const stat = fs.statSync(itemPath);
									if (stat.isDirectory()) {
										fs.rmSync(itemPath, { recursive: true, force: true });
									} else {
										fs.unlinkSync(itemPath);
									}
								}
							} catch {
								// Continue if we can't clear contents
							}

							// Copy restored files. "/." includes hidden files without a shell
							// pattern: in dash, ".[^.]*" also matches ".." and copied the whole
							// backup, database dump included, into the ZeroTier folder.
							try {
								execSync(`cp -r "${ztBackupPath}"/. "${ZT_FOLDER}"/`, {
									stdio: "ignore",
								});
							} catch (copyError) {
								throw new Error(`Failed to copy restored files: ${copyError.message}`);
							}

							// Set proper permissions
							try {
								execSync(`chown -R 999:999 "${ZT_FOLDER}"`, { stdio: "ignore" });
								execSync(`chmod -R 700 "${ZT_FOLDER}"`);
							} catch {
								// Continue if we can't set permissions
							}

							// Start the ZeroTier container
							try {
								execSync("docker start zerotier", { stdio: "ignore", timeout: 30000 });
								await new Promise((resolve) => setTimeout(resolve, 5000));
							} catch {
								// Don't throw error, just log warning - the restore was successful
								console.warn(
									"Could not start ZeroTier container automatically. Please run: docker restart zerotier",
								);
							}
						} else {
							// Host installation - ZeroTier runs as system service
							// Stop ZeroTier service on host
							const stopMethods = [
								() => execSync("systemctl stop zerotier-one", { stdio: "ignore" }),
								() => execSync("service zerotier-one stop", { stdio: "ignore" }),
								() => execSync("pkill -f zerotier-one", { stdio: "ignore" }),
							];

							for (const method of stopMethods) {
								try {
									method();
									break;
								} catch {
									// Try next method
								}
							}

							// Wait for service to stop
							await new Promise((resolve) => setTimeout(resolve, 2000));

							// Force kill any remaining processes
							try {
								execSync("pkill -9 -f zerotier", { stdio: "ignore" });
								await new Promise((resolve) => setTimeout(resolve, 1000));
							} catch {
								// Continue if no processes to kill
							}

							// Backup current folder
							const ztBackupCurrent = `${ZT_FOLDER}.backup.${Date.now()}`;
							if (fs.existsSync(ZT_FOLDER)) {
								let backupSuccess = false;
								let retries = 3;

								while (!backupSuccess && retries > 0) {
									try {
										fs.renameSync(ZT_FOLDER, ztBackupCurrent);
										backupSuccess = true;
									} catch (renameError) {
										retries--;
										if (renameError.code === "EBUSY" && retries > 0) {
											await new Promise((resolve) => setTimeout(resolve, 2000));
										} else if (retries === 0) {
											// Fallback to copy
											try {
												execSync(`cp -r "${ZT_FOLDER}" "${ztBackupCurrent}"`);
												execSync(`rm -rf "${ZT_FOLDER}"`);
												backupSuccess = true;
											} catch (_copyError) {
												throw new Error(
													`Failed to backup current ZeroTier folder: ${renameError.message}`,
												);
											}
										}
									}
								}
							}

							// Copy restored folder
							fs.mkdirSync(path.dirname(ZT_FOLDER), { recursive: true });
							execSync(`cp -r "${ztBackupPath}" "${ZT_FOLDER}"`);

							// Set proper permissions for host installation
							try {
								execSync(`chown -R root:root "${ZT_FOLDER}"`);
								execSync(`chmod -R 700 "${ZT_FOLDER}"`);
							} catch {
								// Continue if we can't set permissions
							}

							// Start ZeroTier service on host
							const startMethods = [
								() => execSync("systemctl start zerotier-one", { stdio: "ignore" }),
								() => execSync("service zerotier-one start", { stdio: "ignore" }),
								() => execSync("zerotier-one -d", { stdio: "ignore" }),
							];

							let serviceStarted = false;
							for (const method of startMethods) {
								try {
									method();
									serviceStarted = true;
									break;
								} catch {
									// Try next method
								}
							}

							if (!serviceStarted) {
								console.warn(
									"Could not start ZeroTier service automatically. Please run: systemctl start zerotier-one",
								);
							}
						}
					}
				}

				// Clean up extraction directory
				fs.rmSync(extractDir, { recursive: true, force: true });

				return {
					success: true as const,
					requiresConfirmation: false as const,
					metadata,
					restoredDatabase: input.restoreDatabase,
					restoredZerotier: input.restoreZerotier,
				};
			} catch (mainError) {
				throwError(`Restore failed: ${mainError.message}`);
			}
		}),

	// Upload backup file
	uploadBackup: adminRoleProtectedRoute
		.input(
			z.object({
				fileName: z.string(),
				fileData: z.string(), // base64 encoded file data
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const backupDir = path.join(process.cwd(), "tmp", "backups");
				fs.mkdirSync(backupDir, { recursive: true });

				const filePath = path.join(backupDir, input.fileName);

				// Security check - ensure filename is safe
				if (
					!input.fileName.endsWith(".tar.gz") ||
					input.fileName.includes("..") ||
					input.fileName.includes("/")
				) {
					throwError("Invalid filename");
				}

				// Convert base64 to buffer and save - fix the Buffer type issue
				const fileBuffer = Buffer.from(input.fileData, "base64");
				fs.writeFileSync(filePath, new Uint8Array(fileBuffer));

				const stats = fs.statSync(filePath);
				return {
					success: true,
					fileName: input.fileName,
					size: stats.size,
					uploaded: new Date().toISOString(),
				};
			} catch (error) {
				throwError(`Upload failed: ${error.message}`);
			}
		}),
	/**
	 * Every organization on the instance and who owns it. Instance admins are not
	 * members of all of them, so this returns only what the admin list shows.
	 */
	getOrganizations: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const organizations = await ctx.prisma.organization.findMany({
			select: {
				id: true,
				orgName: true,
				description: true,
				ownerId: true,
				settings: { select: { allowAdminDelete: true } },
				_count: { select: { users: true } },
			},
			orderBy: { createdAt: "desc" },
		});
		// ownerId is not a relation, and the user it names may have been deleted
		const owners = await ctx.prisma.user.findMany({
			where: { id: { in: organizations.map((org) => org.ownerId) } },
			select: ORG_MEMBER_FIELDS,
		});

		return organizations.map(({ ownerId, settings, _count, ...org }) => {
			const owner = owners.find((user) => user.id === ownerId) ?? null;
			return {
				...org,
				memberCount: _count.users,
				owner,
				canDelete:
					ownerId === ctx.session.user.id ||
					anyAdminMayDeleteOrganization({
						ownerExists: owner !== null,
						allowAdminDelete: settings?.allowAdminDelete,
					}),
			};
		});
	}),
	/**
	 * Every organization on the instance with its quotas and current usage.
	 * Organizations under a member cap also list their public networks, because
	 * the cap cannot be enforced on those.
	 */
	getOrganizationQuotas: adminRoleProtectedRoute.query(async ({ ctx }) => {
		const organizations = await ctx.prisma.organization.findMany({
			select: {
				id: true,
				orgName: true,
				maxNetworks: true,
				maxMembersPerNetwork: true,
				networks: { select: { nwid: true, name: true } },
			},
			orderBy: { createdAt: "desc" },
		});

		const authorizedPerNetwork = await ctx.prisma.network_members.groupBy({
			by: ["nwid"],
			where: {
				authorized: true,
				deleted: false,
				permanentlyDeleted: false,
				nwid_ref: { organizationId: { not: null } },
			},
			_count: { _all: true },
		});
		const authorizedByNwid = new Map(
			authorizedPerNetwork.map((row) => [row.nwid, row._count._all]),
		);

		// One bounded pass over the networks of every capped organization, so the
		// number of controller requests in flight does not grow with the number
		// of organizations.
		const { publicNetworks, uncheckedNetworks } = await findPublicNetworks(
			ctx,
			organizations
				.filter((org) => org.maxMembersPerNetwork !== null)
				.flatMap((org) => org.networks),
		);
		const publicNwids = new Set(publicNetworks.map((nw) => nw.nwid));
		const uncheckedNwids = new Set(uncheckedNetworks.map((nw) => nw.nwid));

		return organizations.map(({ networks, ...org }) => {
			const memberCounts = networks.map((nw) => authorizedByNwid.get(nw.nwid) ?? 0);
			const cap = org.maxMembersPerNetwork;
			return {
				...org,
				networkCount: networks.length,
				// Authorized members on the busiest network, the number to compare
				// against the per network cap.
				largestNetworkMembers: Math.max(0, ...memberCounts),
				networksOverMemberCap:
					cap === null ? 0 : memberCounts.filter((count) => count > cap).length,
				publicNetworks:
					cap === null ? [] : networks.filter((nw) => publicNwids.has(nw.nwid)),
				uncheckedNetworks:
					cap === null ? [] : networks.filter((nw) => uncheckedNwids.has(nw.nwid)),
			};
		});
	}),
	/**
	 * Sets the quotas of one organization. Instance admins only: organization
	 * owners and admins have no procedure or REST route that writes these fields.
	 * `null` means unlimited. Lowering a quota below the current usage is allowed
	 * and removes nothing, it only blocks new additions.
	 */
	updateOrganizationQuotas: adminRoleProtectedRoute
		.input(
			z.object({
				organizationId: z.string(),
				maxNetworks: organizationQuotaValue,
				maxMembersPerNetwork: organizationQuotaValue,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organization = await ctx.prisma.organization.findUnique({
				where: { id: input.organizationId },
				select: { id: true, networks: { select: { nwid: true, name: true } } },
			});
			if (!organization) {
				return throwError("Organization not found", "NOT_FOUND");
			}

			const updated = await ctx.prisma.organization.update({
				where: { id: input.organizationId },
				data: {
					maxNetworks: input.maxNetworks,
					maxMembersPerNetwork: input.maxMembersPerNetwork,
				},
				select: { id: true, maxNetworks: true, maxMembersPerNetwork: true },
			});

			await ctx.prisma.activityLog.create({
				data: {
					action: `Instance admin set organization quotas: networks ${
						input.maxNetworks ?? "unlimited"
					}, authorized members per network ${input.maxMembersPerNetwork ?? "unlimited"}`,
					performedById: ctx.session.user.id,
					organizationId: input.organizationId,
				},
			});

			// Existing public networks are left as they are. They are returned so
			// the admin can be warned that the cap does not apply to them.
			const { publicNetworks, uncheckedNetworks } =
				input.maxMembersPerNetwork === null
					? { publicNetworks: [], uncheckedNetworks: [] }
					: await findPublicNetworks(ctx, organization.networks);

			return { ...updated, publicNetworks, uncheckedNetworks };
		}),
	/**
	 * Member status log settings. Saving wakes the sampler, so the change is
	 * picked up right away and not at its next run.
	 */
	updateMemberStatusLogSettings: adminRoleProtectedRoute
		.input(
			z.object({
				enabled: z.boolean().optional(),
				logConnectionChanges: z.boolean().optional(),
				retentionDays: z
					.number()
					.int()
					.min(MEMBER_STATUS_LOG_LIMITS.retentionDays.min)
					.max(MEMBER_STATUS_LOG_LIMITS.retentionDays.max)
					.optional(),
				sampleInterval: z
					.number()
					.int()
					.min(MEMBER_STATUS_LOG_LIMITS.sampleInterval.min)
					.max(MEMBER_STATUS_LOG_LIMITS.sampleInterval.max)
					.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Queued behind a sample that may be running: it finishes under the
			// settings it started with, and only then are they changed and the
			// baseline reset. It can no longer write after the reset.
			const options = await runExclusive(async () => {
				const updated = await ctx.prisma.globalOptions.update({
					where: { id: 1 },
					data: {
						memberStatusLogEnabled: input.enabled,
						memberStatusLogRetentionDays: input.retentionDays,
						memberStatusLogSampleInterval: input.sampleInterval,
						memberStatusLogConnectionChanges: input.logConnectionChanges,
					},
					select: {
						memberStatusLogEnabled: true,
						memberStatusLogRetentionDays: true,
						memberStatusLogSampleInterval: true,
						memberStatusLogConnectionChanges: true,
					},
				});

				// Off means no baseline: the next time the log is enabled it starts
				// from scratch instead of comparing against a stale status.
				// The same goes for switching Direct/Relay logging: the stored
				// statuses were kept under the other rule and cannot be compared
				// across it.
				if (input.enabled === false || input.logConnectionChanges !== undefined) {
					await resetMemberStatusBaseline();
				}
				return updated;
			});
			// A shorter retention applies now, not at the next nightly prune.
			if (input.retentionDays !== undefined) {
				await pruneMemberStatusEvents(new Date(), input.retentionDays);
			}
			wakeMemberStatusSampler();

			return options;
		}),
	/** Instance wide view of the member status log, every local network. */
	getMemberStatusLog: adminRoleProtectedRoute
		.input(
			MemberStatusEventQuerySchema.extend({
				nwid: z.string().optional(),
				addressSearch: z.string().max(10).optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			if (!(await isMemberStatusLogEnabled())) {
				return {
					enabled: false,
					...EMPTY_MEMBER_STATUS_EVENT_PAGE,
					members: {},
					hasEvents: false,
				};
			}

			const result = await queryMemberStatusEvents({
				nwid: input.nwid || undefined,
				addressSearch: input.addressSearch?.trim() || undefined,
				status: input.status,
				includeConnectionChanges: input.includeConnectionChanges,
				cursor: input.cursor,
				pageSize: input.pageSize,
			});

			// Events only carry the node address. Resolve the networks each node
			// on this page is a member of, for display.
			const addresses = [...new Set(result.events.map((e) => e.address))];
			const rows = addresses.length
				? await ctx.prisma.network_members.findMany({
						where: {
							deleted: false,
							OR: [{ address: { in: addresses } }, { id: { in: addresses } }],
						},
						select: {
							id: true,
							address: true,
							name: true,
							nwid: true,
							nwid_ref: { select: { name: true, organizationId: true } },
						},
					})
				: [];
			const members: Record<
				string,
				Array<{
					name: string | null;
					nwid: string;
					networkName: string | null;
					organizationId: string | null;
				}>
			> = {};
			for (const row of rows) {
				const address = row.address || row.id;
				if (!members[address]) members[address] = [];
				members[address].push({
					name: row.name,
					nwid: row.nwid,
					networkName: row.nwid_ref?.name ?? null,
					organizationId: row.nwid_ref?.organizationId ?? null,
				});
			}

			// Whether anything is stored at all, whatever the filters show. This
			// is what decides if there is something to clear.
			const hasEvents =
				result.events.length > 0 ||
				(await ctx.prisma.memberStatusEvent.findFirst({ select: { id: true } })) !== null;

			return { enabled: true, ...result, members, hasEvents };
		}),
	/** Local networks to pick from in the instance wide log filter. */
	getMemberStatusLogNetworks: adminRoleProtectedRoute.query(async ({ ctx }) => {
		return await ctx.prisma.network.findMany({
			select: { nwid: true, name: true },
			orderBy: { name: "asc" },
		});
	}),
	/** Deletes every stored member status event. */
	clearMemberStatusLog: adminRoleProtectedRoute.mutation(async ({ ctx }) => {
		const { count } = await ctx.prisma.memberStatusEvent.deleteMany({});
		return { deleted: count };
	}),
	/**
	 * Every activity log row on the instance, newest first. Rows without an
	 * organization come from personal networks and are shown nowhere else.
	 */
	getActivityLog: adminRoleProtectedRoute
		.input(
			z.object({
				// undefined: every row, null: rows without an organization
				organizationId: z.string().nullish(),
				userId: z.string().optional(),
				actionType: z.enum(["NETWORK", "MEMBER", "ORGANIZATION"]).optional(),
				from: z.date().optional(),
				// exclusive
				to: z.date().optional(),
				// matches the action text and the name or email of who did it
				search: z.string().trim().max(100).optional(),
				// last row of the previous page
				cursor: z.object({ createdAt: z.date(), id: z.number().int() }).nullish(),
				pageSize: z.number().int().min(1).max(100).default(25),
			}),
		)
		.query(async ({ ctx, input }) => {
			const { cursor, search } = input;
			// shortcut: actions are free text, so the type is a keyword match. Replace
			// with a type column if the log ever stores one.
			const actionTypes = {
				NETWORK: {
					action: { contains: "network", mode: "insensitive" },
					NOT: { action: { contains: "member", mode: "insensitive" } },
				},
				MEMBER: { action: { contains: "member", mode: "insensitive" } },
				ORGANIZATION: { action: { contains: "organization", mode: "insensitive" } },
			} as const;
			const filters: Prisma.ActivityLogWhereInput[] = [
				input.organizationId !== undefined
					? { organizationId: input.organizationId }
					: {},
				input.userId ? { performedById: input.userId } : {},
				input.actionType ? actionTypes[input.actionType] : {},
				input.from || input.to ? { createdAt: { gte: input.from, lt: input.to } } : {},
				search
					? {
							OR: [
								{ action: { contains: search, mode: "insensitive" } },
								{
									performedBy: { name: { contains: search, mode: "insensitive" } },
								},
								{
									performedBy: {
										email: { contains: search, mode: "insensitive" },
									},
								},
							],
						}
					: {},
			];
			const [rows, total] = await Promise.all([
				ctx.prisma.activityLog.findMany({
					where: {
						AND: [
							...filters,
							cursor
								? {
										OR: [
											{ createdAt: { lt: cursor.createdAt } },
											{ createdAt: cursor.createdAt, id: { lt: cursor.id } },
										],
									}
								: {},
						],
					},
					orderBy: [{ createdAt: "desc" }, { id: "desc" }],
					// one extra row tells whether there is a next page
					take: input.pageSize + 1,
					select: {
						id: true,
						action: true,
						createdAt: true,
						performedBy: { select: { id: true, name: true, email: true } },
						organization: { select: { id: true, orgName: true } },
					},
				}),
				// matching rows on every page, for "page x of y"
				ctx.prisma.activityLog.count({ where: { AND: filters } }),
			]);

			const logs = rows.slice(0, input.pageSize);
			const last = logs[logs.length - 1];
			return {
				logs,
				total,
				nextCursor:
					rows.length > input.pageSize
						? { createdAt: last.createdAt, id: last.id }
						: null,
			};
		}),
	/** Sets how long activity log rows are kept. Null keeps every row. */
	updateActivityLogSettings: adminRoleProtectedRoute
		.input(
			z.object({
				retentionDays: z
					.number()
					.int()
					.min(ACTIVITY_LOG_RETENTION_LIMITS.min)
					.max(ACTIVITY_LOG_RETENTION_LIMITS.max)
					.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const action = input.retentionDays
				? `Set activity log retention to ${input.retentionDays} days`
				: "Set activity log retention to keep every entry";
			// The setting and its audit entry are committed together, before the
			// prune: a prune that fails part way still leaves who changed it. The
			// entry is newer than any cutoff, so the prune never removes it.
			const [{ activityLogRetentionDays }, auditEntry] = await ctx.prisma.$transaction([
				ctx.prisma.globalOptions.update({
					where: { id: 1 },
					data: { activityLogRetentionDays: input.retentionDays },
					select: { activityLogRetentionDays: true },
				}),
				ctx.prisma.activityLog.create({
					data: { action, performedById: ctx.session.user.id },
					select: { id: true },
				}),
			]);
			// A shorter retention applies now, not at the next nightly prune.
			const deleted = await pruneActivityLogEntries(new Date(), activityLogRetentionDays);
			if (activityLogRetentionDays) {
				await ctx.prisma.activityLog.update({
					where: { id: auditEntry.id },
					data: { action: `${action}, deleted ${deleted} older entries` },
				});
			}
			return { retentionDays: activityLogRetentionDays, deleted };
		}),
	/** Organizations to pick from in the activity log filter. */
	getActivityLogOrganizations: adminRoleProtectedRoute.query(async ({ ctx }) => {
		return await ctx.prisma.organization.findMany({
			select: { id: true, orgName: true },
			orderBy: { orgName: "asc" },
		});
	}),
});
