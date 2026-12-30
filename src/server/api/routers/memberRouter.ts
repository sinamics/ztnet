import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import * as ztController from "~/utils/ztApi";
import { TRPCError } from "@trpc/server";
import { type MemberEntity } from "~/types/local/member";
import { checkUserOrganizationRole } from "~/utils/role";
import {
	checkMemberUpdateAccess,
	checkNetworkAccess,
	hasNetworkRole,
} from "~/utils/networkAccess";
import {
	preferredMemberName,
	serializeMemberRow,
} from "~/server/api/services/memberService";
import { Role } from "@prisma/client";
import {
	HookType,
	MemberConfigChanged,
	MemberDeleted,
	MemberJoined,
} from "~/types/webhooks";
import { sendWebhook } from "~/utils/webhook";
import { throwError } from "~/server/helpers/errorHandler";
import { NOTES_MAX_LENGTH } from "~/utils/notes";
import { isValidIP } from "../utils/ipUtils";
import {
	assertOrgMemberCanBeHidden,
	assertOrgMemberCap,
	assertOrgMemberRestoreFitsCap,
	enforceQuota,
} from "~/server/api/services/organizationQuotaService";
import { ZT_MEMBER_ID_INVALID_MESSAGE, ZT_MEMBER_ID_PATTERN } from "~/utils/zerotierId";
import { checkCentralNetwork } from "~/server/api/services/networkService";

const memberIdSchema = (errorMessage: string) =>
	z
		.string({ error: errorMessage })
		.regex(ZT_MEMBER_ID_PATTERN, ZT_MEMBER_ID_INVALID_MESSAGE);

// Minimum roles for member notes: READ_ONLY users cannot see them, USER and up
// can read and edit, like every other member action (a USER can already delete
// the member, and its note with it). Kept as constants so they can later become
// instance/organization settings. On personal networks
// checkNetworkAccess only admits the network's author, whatever these values are.
export const MEMBER_NOTES_VIEW_ROLE: Role = Role.USER;
export const MEMBER_NOTES_EDIT_ROLE: Role = Role.USER;

// Removing a permanently deleted member for good lets the device come back as a
// new join request, so organization networks keep it to admins.
export const REMOVE_PERMANENTLY_DELETED_ROLE: Role = Role.ADMIN;

export const networkMemberRouter = createTRPCRouter({
	getAll: protectedProcedure.query(async ({ ctx }) => {
		const networks = await ctx.prisma.network.findMany({
			where: {
				authorId: ctx.session.user.id,
			},
		});
		return networks;
	}),
	getMemberById: protectedProcedure
		.input(
			z.object({
				central: z.boolean().default(false),
				id: memberIdSchema("No member id provided!"),
				nwid: z.string({ error: "No network id provided!" }),
			}),
		)
		.query(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			if (!input.central) await checkNetworkAccess(ctx, input.nwid, Role.READ_ONLY);

			const ztMembers = await ztController.member_details(
				ctx,
				input.nwid,
				input.id,
				input.central,
			);

			if (input.central) {
				return ztController.flattenCentralMember(ztMembers);
			}
			const dbMember = await ctx.prisma.network_members.findFirst({
				where: {
					id: input.id,
					nwid: input.nwid,
				},
			});
			// serializeMemberRow: the controllerConfig cache column is internal —
			// the fresh controller object is merged in directly instead.
			return {
				...serializeMemberRow(dbMember),
				...ztMembers,
				name: preferredMemberName(dbMember?.name, ztMembers?.name),
			};
		}),
	create: protectedProcedure
		.input(
			z.object({
				organizationId: z.string().optional(),
				id: memberIdSchema("No member id provided!"),
				nwid: z.string({ error: "No network id provided!" }),
				central: z.boolean().default(false),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			const organizationId = input.central
				? await checkCentralNetwork(ctx, input.nwid)
				: await checkNetworkAccess(ctx, input.nwid, Role.USER);

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Created member ${input.id} in network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});
			if (input.central) {
				return await ztController.member_update({
					ctx,
					nwid: input.nwid,
					memberId: input.id,
					central: input.central,
					updateParams: {
						hidden: false,
					},
				});
			}
			// The controller has to know the member as well. A row that it does not
			// know is removed the next time the network is synced. Empty params
			// change nothing on a member that already exists there.
			const addToController = () =>
				ztController.member_update({
					ctx,
					nwid: input.nwid,
					memberId: input.id,
					updateParams: {},
				});

			// check if user exist in db, and if so set deleted:false and permanentlyDeleted:false
			const member = await ctx.prisma.network_members.findUnique({
				where: {
					id_nwid: {
						id: input.id,
						nwid: input.nwid,
					},
				},
			});
			if (member) {
				// Organization member cap: a stashed row that is still flagged
				// authorized counts again once it is restored.
				await enforceQuota(() =>
					assertOrgMemberRestoreFitsCap(ctx.prisma, input.nwid, input.id),
				);

				// Get user options to determine naming behavior for existing member
				const userOptions = await ctx.prisma.userOptions.findFirst({
					where: {
						userId: ctx.session.user.id,
					},
				});

				// Determine the name for the existing member
				let memberName: string | null = member.name; // Keep existing name by default

				// Check if global naming is enabled and look for existing name
				const shouldUseGlobalNaming = userOptions?.renameNodeGlobally || false;

				// Only look for existing names if global naming is enabled
				if (shouldUseGlobalNaming) {
					if (!organizationId) {
						// Look for existing name in other networks
						const existingMember = await ctx.prisma.network_members.findFirst({
							where: {
								id: input.id,
								deleted: false,
								nwid_ref: {
									authorId: ctx.session.user.id,
									organizationId: null,
								},
								nwid: {
									not: input.nwid, // Exclude current network
								},
								name: {
									not: null,
								},
							},
							select: { name: true },
						});

						if (existingMember?.name) {
							memberName = existingMember.name;
						}
					} else {
						// Check organization settings for global naming
						const organizationOptions = await ctx.prisma.organizationSettings.findUnique({
							where: { organizationId },
						});

						if (organizationOptions?.renameNodeGlobally) {
							// Look for existing name in organization networks
							const existingMember = await ctx.prisma.network_members.findFirst({
								where: {
									id: input.id,
									deleted: false,
									nwid_ref: {
										organizationId,
									},
									nwid: {
										not: input.nwid, // Exclude current network
									},
									name: {
										not: null,
									},
								},
								select: { name: true },
							});

							if (existingMember?.name) {
								memberName = existingMember.name;
							}
						}
					}
				} else {
					// Global naming is disabled, check if "Add Member ID as Name" is enabled
					if (userOptions?.addMemberIdAsName) {
						memberName = input.id;
					}
				}

				const updatedMember = await ctx.prisma.network_members.update({
					where: {
						id_nwid: {
							id: input.id,
							nwid: input.nwid,
						},
					},
					data: {
						deleted: false,
						permanentlyDeleted: false,
						name: memberName,
					},
				});
				await addToController();

				// Send organization admin notification for manually adding existing member
				if (organizationId) {
					try {
						const { sendOrganizationAdminNotification } = await import(
							"~/utils/organizationNotifications"
						);

						// Get network info for notification
						const network = await ctx.prisma.network.findUnique({
							where: { nwid: input.nwid },
							select: { name: true },
						});

						await sendOrganizationAdminNotification({
							organizationId,
							eventType: "NODE_ADDED",
							eventData: {
								actorEmail: ctx.session.user.email,
								actorName: ctx.session.user.name,
								networkId: input.nwid,
								networkName: network?.name || input.nwid,
								nodeId: input.id,
								nodeName: memberName || input.id,
							},
						});
					} catch (error) {
						// Don't fail the operation if notification fails
						console.error("Failed to send node added notification:", error);
					}
				}

				return updatedMember;
			}

			try {
				// Send webhook
				await sendWebhook<MemberJoined>({
					hookType: HookType.NETWORK_JOIN,
					organizationId: organizationId ?? undefined,
					memberId: input.id,
					networkId: input.nwid,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}

			// if not, create new member
			// Get user options to determine naming behavior
			const userOptions = await ctx.prisma.userOptions.findFirst({
				where: {
					userId: ctx.session.user.id,
				},
			});

			// Determine the name for the new member
			let memberName: string | undefined = undefined;

			// Check if global naming is enabled and look for existing name
			const shouldUseGlobalNaming = userOptions?.renameNodeGlobally || false;

			// Only look for existing names if global naming is enabled
			if (shouldUseGlobalNaming) {
				if (!organizationId) {
					// Look for existing name in other networks
					const existingMember = await ctx.prisma.network_members.findFirst({
						where: {
							id: input.id,
							deleted: false,
							nwid_ref: {
								authorId: ctx.session.user.id,
								organizationId: null,
							},
							name: {
								not: null,
							},
						},
						select: { name: true },
					});

					if (existingMember?.name) {
						memberName = existingMember.name;
					}
				} else {
					// Check organization settings for global naming
					const organizationOptions = await ctx.prisma.organizationSettings.findUnique({
						where: { organizationId },
					});

					if (organizationOptions?.renameNodeGlobally) {
						// Look for existing name in organization networks
						const existingMember = await ctx.prisma.network_members.findFirst({
							where: {
								id: input.id,
								deleted: false,
								nwid_ref: {
									organizationId,
								},
								name: {
									not: null,
								},
							},
							select: { name: true },
						});

						if (existingMember?.name) {
							memberName = existingMember.name;
						}
					}
				}
			}

			// If no name from global naming (or global naming is disabled) and "Add Member ID as Name" is enabled, use member ID
			if (!memberName && userOptions?.addMemberIdAsName) {
				memberName = input.id;
			}

			await ctx.prisma.network_members.create({
				data: {
					id: input.id,
					address: input.id,
					name: memberName,
					lastSeen: new Date(),
					creationTime: new Date(),
					nwid_ref: {
						connect: { nwid: input.nwid },
					},
				},
			});
			await addToController();

			// Send organization admin notification for manually adding new member
			if (organizationId) {
				try {
					const { sendOrganizationAdminNotification } = await import(
						"~/utils/organizationNotifications"
					);

					// Get network info for notification
					const network = await ctx.prisma.network.findUnique({
						where: { nwid: input.nwid },
						select: { name: true },
					});

					await sendOrganizationAdminNotification({
						organizationId,
						eventType: "NODE_ADDED",
						eventData: {
							actorEmail: ctx.session.user.email,
							actorName: ctx.session.user.name,
							networkId: input.nwid,
							networkName: network?.name || input.nwid,
							nodeId: input.id,
							nodeName: memberName || input.id,
						},
					});
				} catch (error) {
					// Don't fail the operation if notification fails
					console.error("Failed to send node added notification:", error);
				}
			}
		}),

	Update: protectedProcedure
		.input(
			z.object({
				nwid: z.string({ error: "No network id provided!" }),
				memberId: memberIdSchema("No member id provided!"),
				central: z.boolean().default(false),
				organizationId: z.string().optional(),
				updateParams: z.object({
					name: z.string().optional(),
					description: z.string().optional(),
					activeBridge: z.boolean().optional(),
					noAutoAssignIps: z.boolean().optional(),
					ipAssignments: z
						.array(z.string({ error: "No Ip assignment provided!" }))
						.optional(),
					authorized: z.boolean({ error: "No boolean value provided!" }).optional(),
					capabilities: z.array(z.number()).optional(),
					tags: z.array(z.tuple([z.number(), z.number()])).optional(),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { nwid, memberId, central, updateParams } = input;
			// Check if the user has permission to change these fields of the member
			const organizationId = central
				? await checkCentralNetwork(ctx, nwid)
				: await checkMemberUpdateAccess(ctx, nwid, memberId, updateParams);

			// Organization member cap: refuse to authorize one more member once the
			// network is full. Re-saving an already authorized member passes, and a
			// stashed member has to be restored first so that it is counted.
			if (!central && updateParams.authorized === true) {
				await enforceQuota(() => assertOrgMemberCap(ctx.prisma, nwid, memberId));
			}

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Updated member ${memberId} in network ${nwid}. ${JSON.stringify(
						updateParams,
					)}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});

			// get the user options
			const userOptions = await ctx.prisma.userOptions.findFirst({
				where: {
					userId: ctx.session.user.id,
				},
			});

			// Handle global name updates ONLY when global naming is enabled
			// This section handles updating names across multiple networks, not the current network
			if (!central && updateParams.name) {
				const shouldUpdateNameGlobally = userOptions?.renameNodeGlobally || false;

				if (shouldUpdateNameGlobally && !organizationId) {
					// Personal networks: Find all OTHER networks where this member exists
					const networksWithMember = await ctx.prisma.network_members.findMany({
						where: {
							id: memberId,
							deleted: false,
							nwid: { not: nwid }, // Exclude current network - it gets updated later
							nwid_ref: {
								authorId: ctx.session.user.id,
								organizationId: null,
							},
						},
						select: { nwid: true },
					});

					// Update both controller and database for OTHER networks where the member exists
					for (const { nwid: networkId } of networksWithMember) {
						// Update ZeroTier controller
						await ztController.member_update({
							ctx,
							nwid: networkId,
							memberId: memberId,
							//@ts-expect-error
							updateParams: updateParams,
						});

						// Update database
						await ctx.prisma.network_members.updateMany({
							where: {
								id: memberId,
								nwid: networkId,
								deleted: false,
							},
							data: {
								name: updateParams.name,
								...(updateParams.description !== undefined && {
									description: updateParams.description,
								}),
							},
						});
					}
				} else if (organizationId) {
					// No row means the settings were never saved and the defaults apply.
					// Do not create it here, simultaneous updates would collide.
					const organizationOptions = await ctx.prisma.organizationSettings.findUnique({
						where: { organizationId },
					});

					if (organizationOptions?.renameNodeGlobally) {
						// Organization networks: Find all OTHER networks where this member exists
						const networksWithMember = await ctx.prisma.network_members.findMany({
							where: {
								id: memberId,
								deleted: false,
								nwid: { not: nwid }, // Exclude current network - it gets updated later
								nwid_ref: {
									organizationId,
								},
							},
							select: { nwid: true },
						});

						// Update both controller and database for OTHER networks where the member exists
						for (const { nwid: networkId } of networksWithMember) {
							// Update ZeroTier controller. Only the name is propagated: the
							// other fields (authorized in particular) belong to the network
							// being edited and must not leak into the other networks, where
							// they would bypass the organization member cap.
							await ztController.member_update({
								ctx,
								nwid: networkId,
								memberId: memberId,
								updateParams: { name: updateParams.name },
							});

							// Update database
							await ctx.prisma.network_members.updateMany({
								where: {
									id: memberId,
									nwid: networkId,
									deleted: false,
								},
								data: {
									name: updateParams.name,
								},
							});
						}
					}
				}
			}

			// Prepare payload
			const payload: Partial<MemberEntity> = {};
			for (const [key, value] of Object.entries(updateParams)) {
				if (key === "ipAssignments" && Array.isArray(value)) {
					const invalidIPs = value.filter(
						(ip) => typeof ip === "string" && !isValidIP(ip),
					);
					if (invalidIPs.length > 0) {
						throw new TRPCError({
							message: "Invalid IP addresses provided",
							code: "BAD_REQUEST",
						});
					}
				}
				payload[key] = value;
			}

			// Central keeps the name and description next to the config, not in it
			const { name, description, ...config } = payload;
			const finalUpdateParams = central ? { name, description, config } : payload;

			// if central is true, send the request to the central API and return the response
			const updatedMember = await ztController
				.member_update({
					ctx,
					nwid: nwid,
					memberId: memberId,
					central: central,
					updateParams: finalUpdateParams,
				})
				.catch(() => {
					throw new TRPCError({
						message:
							"Member does not exsist in the network, did you add this device manually? \r\n Make sure it has properly joined the network",
						code: "FORBIDDEN",
					});
				});

			// Update database for non-central networks
			if (!central) {
				// Check if member exists in database
				const dbMember = await ctx.prisma.network_members.findUnique({
					where: {
						id_nwid: {
							id: memberId,
							nwid: nwid,
						},
					},
				});

				if (dbMember) {
					// Prepare database update data - only include fields that are stored in database
					const databaseUpdateData: Record<string, unknown> = {};

					// Always include name if it's being updated - global naming doesn't prevent current network updates
					if (payload.name !== undefined) {
						databaseUpdateData.name = payload.name;
					}
					if (payload.authorized !== undefined) {
						databaseUpdateData.authorized = payload.authorized;
					}
					// Add description field support
					if (updateParams.description !== undefined) {
						databaseUpdateData.description = updateParams.description;
					}
					// Write-through the cached controller config so the DB-first member
					// list reflects the change immediately (before the next reconcile).
					if (payload.ipAssignments !== undefined) {
						databaseUpdateData.ipAssignments = payload.ipAssignments;
					}
					if (payload.noAutoAssignIps !== undefined) {
						databaseUpdateData.noAutoAssignIps = payload.noAutoAssignIps;
					}
					if (payload.activeBridge !== undefined) {
						databaseUpdateData.activeBridge = payload.activeBridge;
					}

					// Update database if there are fields to update
					if (Object.keys(databaseUpdateData).length > 0) {
						await ctx.prisma.network_members.update({
							where: {
								id_nwid: {
									id: memberId,
									nwid: nwid,
								},
							},
							data: databaseUpdateData,
						});
					}
				} else if (payload.authorized === true) {
					// The controller knows this member but the database does not yet.
					// Write the authorization through now, so the member is counted
					// against the organization member cap before the next request,
					// not only after the next reconcile.
					await ctx.prisma.network_members.upsert({
						where: { id_nwid: { id: memberId, nwid } },
						update: { authorized: true },
						create: {
							id: memberId,
							address: memberId,
							lastSeen: new Date(),
							creationTime: new Date(),
							name: payload.name || null,
							authorized: true,
							nwid_ref: { connect: { nwid } },
						},
					});
				}
			}

			try {
				// Send webhook
				await sendWebhook<MemberConfigChanged>({
					hookType: HookType.MEMBER_CONFIG_CHANGED,
					organizationId: organizationId ?? undefined,
					memberId: memberId,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: nwid,
					changes: payload,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}

			// Send organization admin notification for node (member) authorization changes
			if (organizationId && payload.authorized !== undefined) {
				try {
					const { sendOrganizationAdminNotification } = await import(
						"~/utils/organizationNotifications"
					);

					// Only send NODE_DELETED notification when node is being de-authorized
					// NODE_ADDED is now handled when the node first joins in memberService.ts
					if (!payload.authorized) {
						// Get network and member info for notification
						const network = await ctx.prisma.network.findUnique({
							where: { nwid },
							select: { name: true },
						});

						const member = await ctx.prisma.network_members.findUnique({
							where: {
								id_nwid: {
									id: memberId,
									nwid: nwid,
								},
							},
							select: { name: true },
						});

						await sendOrganizationAdminNotification({
							organizationId,
							eventType: "NODE_DELETED",
							eventData: {
								actorEmail: ctx.session.user.email,
								actorName: ctx.session.user.name,
								networkId: nwid,
								networkName: network?.name || nwid,
								nodeId: memberId,
								nodeName: member?.name || payload.name || memberId,
							},
						});
					}
				} catch (_error) {
					// Don't fail the operation if notification fails
				}
			}

			return updatedMember;
		}),
	Tags: protectedProcedure
		.input(
			z.object({
				nwid: z.string({ error: "No network id provided!" }),
				memberId: memberIdSchema("No member id provided!"),
				central: z.boolean().default(false),
				organizationId: z.string().optional(),
				updateParams: z.object({
					tags: z
						.array(z.tuple([z.number(), z.number()]).or(z.array(z.never())))
						.optional(),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			const organizationId = input.central
				? await checkCentralNetwork(ctx, input.nwid)
				: await checkNetworkAccess(ctx, input.nwid, Role.USER);

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Updated tags for member ${input.memberId} in network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});
			const tags = input.updateParams.tags;
			const adjustedTags = tags && tags.length === 0 ? [] : tags;

			const payload: Partial<MemberEntity> = {};
			Object.assign(payload, {}, { tags: adjustedTags });

			const updateParams = input.central ? { config: { ...payload } } : { ...payload };

			// if central is true, send the request to the central API and return the response
			const updatedMember = await ztController
				.member_update({
					ctx,
					nwid: input.nwid,
					memberId: input.memberId,
					central: input.central,
					updateParams,
				})
				.catch(() => {
					throw new TRPCError({
						message:
							"Member does not exsist in the network, did you add this device manually? \r\n Make sure it has properly joined the network",
						code: "FORBIDDEN",
					});
				});

			try {
				// Send webhook
				await sendWebhook<MemberConfigChanged>({
					hookType: HookType.MEMBER_CONFIG_CHANGED,
					organizationId: organizationId ?? undefined,
					memberId: input.memberId,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: input.nwid,
					changes: payload,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}
			return updatedMember;
		}),
	UpdateDatabaseOnly: protectedProcedure
		.input(
			z.object({
				nwid: z.string(),
				id: memberIdSchema("No member id provided!"),
				central: z.boolean().default(false),
				organizationId: z.string().optional(),
				updateParams: z.object({
					deleted: z.boolean().optional(),
					description: z.string().optional(),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			const organizationId = await checkNetworkAccess(ctx, input.nwid, Role.USER);

			// Organization member cap. Restoring a row that is still flagged
			// authorized makes it count again, and hiding an authorized row would
			// free a slot while the device stays authorized on the controller.
			if (input.updateParams.deleted === false) {
				await enforceQuota(() =>
					assertOrgMemberRestoreFitsCap(ctx.prisma, input.nwid, input.id),
				);
			} else if (input.updateParams.deleted === true) {
				await enforceQuota(() =>
					assertOrgMemberCanBeHidden(ctx.prisma, input.nwid, input.id),
				);
			}

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Updated member ${input.id} in network ${input.nwid}. ${JSON.stringify(
						input.updateParams,
					)}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});

			const response = await ctx.prisma.network.update({
				where: {
					nwid: input.nwid,
				},
				data: {
					networkMembers: {
						update: {
							where: {
								id_nwid: {
									id: input.id,
									nwid: input.nwid,
								},
							},
							data: {
								...input.updateParams,
								// Restoring clears both flags, like the REST API does.
								...(input.updateParams.deleted === false
									? { permanentlyDeleted: false }
									: {}),
							},
						},
					},
				},
				include: {
					networkMembers: {
						where: {
							id: input.id,
						},
					},
				},
			});

			try {
				// Send webhook
				await sendWebhook({
					hookType: HookType.MEMBER_CONFIG_CHANGED,
					organizationId: organizationId ?? undefined,
					memberId: input.id,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: input.nwid,
					changes: input.updateParams,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}
			return { member: response.networkMembers[0] };
		}),
	stash: protectedProcedure
		.input(
			z.object({
				organizationId: z.string().optional(),
				nwid: z.string({ error: "network ID not provided!" }),
				id: memberIdSchema("id not provided!"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			const organizationId = await checkNetworkAccess(ctx, input.nwid, Role.USER);

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Stashed member ${input.id} in network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});
			const caller = networkMemberRouter.createCaller(ctx);
			//user needs to be de-authorized before deleted.
			// adding try catch to prevent error if user is not part of the network but still in the database.
			let response: MemberEntity | undefined;
			try {
				response = await caller.Update({
					memberId: input.id,
					nwid: input.nwid,
					updateParams: {
						authorized: false,
						ipAssignments: [],
						tags: [],
						capabilities: [],
					},
				});
			} catch (error) {
				console.error(error);
			}

			// Organization member cap: when the deauthorization above failed and the
			// member is still authorized, hiding it would free a slot for a device
			// the controller keeps authorized.
			if (!response) {
				await enforceQuota(() =>
					assertOrgMemberCanBeHidden(ctx.prisma, input.nwid, input.id),
				);
			}

			// Set member with deleted status in database.
			await ctx.prisma.network
				.update({
					where: {
						nwid: input.nwid,
					},
					data: {
						networkMembers: {
							updateMany: {
								where: { id: input.id, nwid: input.nwid },
								data: {
									deleted: true,
								},
							},
						},
					},
				})
				// biome-ignore lint/suspicious/noConsoleLog: <explanation>
				.catch((err: string) => console.log(err));

			try {
				// Send webhook
				await sendWebhook<MemberConfigChanged>({
					hookType: HookType.MEMBER_CONFIG_CHANGED,
					organizationId: organizationId ?? undefined,
					memberId: input.id,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: input.nwid,
					changes: { stashed: true },
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}

			return response;
		}),
	delete: protectedProcedure
		.input(
			z.object({
				organizationId: z.string().optional(),
				central: z.boolean().default(false),
				nwid: z.string({ error: "network ID not provided!" }),
				id: memberIdSchema("memberId not provided!"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			const organizationId = input.central
				? await checkCentralNetwork(ctx, input.nwid)
				: await checkNetworkAccess(ctx, input.nwid, Role.USER);

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Deleted member ${input.id} in network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});

			// Check if member is already stashed (deleted=true) in database
			const existingMember = input.central
				? null
				: await ctx.prisma.network_members.findFirst({
						where: {
							id: input.id,
							nwid: input.nwid,
						},
					});

			// If member is not already stashed, remove from controller first
			if (!existingMember?.deleted) {
				await ztController.member_delete({
					ctx,
					central: input.central,
					nwid: input.nwid,
					memberId: input.id,
				});
			}
			// For stashed members, we only delete from database to prevent reappearing as "new nodes"

			if (input.central) return { deleted: true };

			// For stashed members (deleted=true), mark as permanently deleted
			// Keep them in database to prevent reappearing as "new nodes"
			if (existingMember?.deleted) {
				// Member is already stashed, mark as permanently deleted
				await ctx.prisma.network_members.update({
					where: {
						id_nwid: {
							id: input.id,
							nwid: input.nwid,
						},
					},
					data: {
						permanentlyDeleted: true,
					},
				});

				// Send organization admin notification for permanent deletion
				if (organizationId) {
					try {
						const { sendOrganizationAdminNotification } = await import(
							"~/utils/organizationNotifications"
						);

						// Get network and member info for notification
						const [network, member] = await Promise.all([
							ctx.prisma.network.findUnique({
								where: { nwid: input.nwid },
								select: { name: true },
							}),
							ctx.prisma.network_members.findFirst({
								where: { id: input.id, nwid: input.nwid },
								select: { name: true },
							}),
						]);

						await sendOrganizationAdminNotification({
							organizationId,
							eventType: "NODE_PERMANENTLY_DELETED",
							eventData: {
								actorEmail: ctx.session.user.email,
								actorName: ctx.session.user.name,
								networkId: input.nwid,
								networkName: network?.name || input.nwid,
								nodeId: input.id,
								nodeName: member?.name || input.id,
							},
						});
					} catch (error) {
						// Don't fail the operation if notification fails
						console.error("Failed to send node permanently deleted notification:", error);
					}
				}

				return { deleted: true };
			}

			// Regular member deletion - remove from database completely
			await ctx.prisma.network_members.delete({
				where: {
					id_nwid: {
						id: input.id,
						nwid: input.nwid,
					},
				},
			});

			// Send organization admin notification for permanent deletion
			if (organizationId) {
				try {
					const { sendOrganizationAdminNotification } = await import(
						"~/utils/organizationNotifications"
					);

					// Get network info for notification
					const network = await ctx.prisma.network.findUnique({
						where: { nwid: input.nwid },
						select: { name: true },
					});

					await sendOrganizationAdminNotification({
						organizationId,
						eventType: "NODE_PERMANENTLY_DELETED",
						eventData: {
							actorEmail: ctx.session.user.email,
							actorName: ctx.session.user.name,
							networkId: input.nwid,
							networkName: network?.name || input.nwid,
							nodeId: input.id,
							nodeName: existingMember?.name || input.id,
						},
					});
				} catch (error) {
					// Don't fail the operation if notification fails
					console.error("Failed to send node permanently deleted notification:", error);
				}
			}

			try {
				// Send webhook
				await sendWebhook<MemberDeleted>({
					hookType: HookType.MEMBER_DELETED,
					organizationId: organizationId ?? undefined,
					deletedMemberId: input.id,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: input.nwid,
				});
			} catch (error) {
				// add error messge that webhook failed
				throwError(error.message);
			}
		}),
	removePermanentlyDeleted: protectedProcedure
		.input(
			z.object({
				nwid: z.string({ error: "network ID not provided!" }),
				id: memberIdSchema("memberId not provided!"),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkNetworkAccess(ctx, input.nwid, REMOVE_PERMANENTLY_DELETED_ROLE);

			const member = await ctx.prisma.network_members.findFirst({
				where: { id: input.id, nwid: input.nwid, permanentlyDeleted: true },
				select: { id: true, nwid_ref: { select: { organizationId: true } } },
			});
			if (!member) {
				return throwError("Member is not permanently deleted!", "NOT_FOUND");
			}

			// The member stays on the controller while it is permanently deleted.
			try {
				await ztController.member_delete({
					ctx,
					central: false,
					nwid: input.nwid,
					memberId: input.id,
				});
			} catch (error) {
				if ((error as { status?: number }).status !== 404) throw error;
			}

			// Notes and label assignments are removed with the row (cascade). The flag is
			// checked again, so a member re-activated during the controller call is kept.
			const { count } = await ctx.prisma.network_members.deleteMany({
				where: { id: input.id, nwid: input.nwid, permanentlyDeleted: true },
			});
			if (count === 0) {
				return throwError(
					"Member was re-activated while it was being removed!",
					"CONFLICT",
				);
			}

			const organizationId = member.nwid_ref.organizationId;
			await ctx.prisma.activityLog.create({
				data: {
					action: `Removed permanently deleted member ${input.id} from network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});

			try {
				await sendWebhook<MemberDeleted>({
					hookType: HookType.MEMBER_DELETED,
					organizationId: organizationId ?? undefined,
					deletedMemberId: input.id,
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: input.nwid,
				});
			} catch (error) {
				console.error("Failed to send member deleted webhook:", error);
			}

			return { removed: true };
		}),
	getNotedMemberIds: protectedProcedure
		.input(z.object({ nwid: z.string() }))
		.query(async ({ ctx, input }) => {
			await checkNetworkAccess(ctx, input.nwid, Role.READ_ONLY);

			if (!(await hasNetworkRole(ctx, input.nwid, MEMBER_NOTES_VIEW_ROLE))) {
				return { memberIds: [] as string[], canView: false };
			}

			// Only ids are returned, so the table can show an indicator without
			// shipping note bodies with every member list.
			const rows = await ctx.prisma.networkMemberNote.findMany({
				where: { member: { nwid: input.nwid } },
				select: { member: { select: { id: true } } },
			});
			return { memberIds: rows.map((row) => row.member.id), canView: true };
		}),
	getMemberNotes: protectedProcedure
		.input(
			z.object({ nwid: z.string(), memberId: memberIdSchema("No member id provided!") }),
		)
		.query(async ({ ctx, input }) => {
			await checkNetworkAccess(ctx, input.nwid, MEMBER_NOTES_VIEW_ROLE);

			const note = await ctx.prisma.networkMemberNote.findFirst({
				where: { member: { nwid: input.nwid, id: input.memberId } },
				select: { notes: true, updatedAt: true },
			});
			const canEdit = await hasNetworkRole(ctx, input.nwid, MEMBER_NOTES_EDIT_ROLE);

			return { notes: note?.notes ?? "", updatedAt: note?.updatedAt ?? null, canEdit };
		}),
	updateMemberNotes: protectedProcedure
		.input(
			z.object({
				nwid: z.string(),
				memberId: memberIdSchema("No member id provided!"),
				notes: z.string().max(NOTES_MAX_LENGTH),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkNetworkAccess(ctx, input.nwid, MEMBER_NOTES_EDIT_ROLE);

			const member = await ctx.prisma.network_members.findUnique({
				where: { id_nwid: { id: input.memberId, nwid: input.nwid } },
				select: { nodeid: true, nwid_ref: { select: { organizationId: true } } },
			});
			if (!member) {
				return throwError("Member not found!", "NOT_FOUND");
			}

			const notes = input.notes.trim();
			if (notes) {
				await ctx.prisma.networkMemberNote.upsert({
					where: { nodeid: member.nodeid },
					create: { nodeid: member.nodeid, notes, updatedById: ctx.session.user.id },
					update: { notes, updatedById: ctx.session.user.id },
				});
			} else {
				await ctx.prisma.networkMemberNote.deleteMany({
					where: { nodeid: member.nodeid },
				});
			}

			// The note text itself is never written to the activity log.
			await ctx.prisma.activityLog.create({
				data: {
					action: `${notes ? "Updated" : "Cleared"} notes of member ${input.memberId} in network ${input.nwid}`,
					performedById: ctx.session.user.id,
					organizationId: member.nwid_ref.organizationId,
				},
			});

			return { hasNotes: !!notes };
		}),
	getMemberAnotations: protectedProcedure
		.input(
			z.object({
				nwid: z.string(),
				nodeid: z.number(),
			}),
		)
		.query(async ({ ctx, input }) => {
			// Check if the user has permission to access this network
			await checkNetworkAccess(ctx, input.nwid, Role.READ_ONLY);

			// nodeid is a global key, so tie both the member and the label to the
			// network the caller was checked against.
			return await ctx.prisma.networkMemberNotation.findMany({
				where: {
					nodeid: input.nodeid,
					member: { nwid: input.nwid },
					label: { nwid: input.nwid },
				},
				include: {
					label: true,
				},
			});
		}),
	removeMemberAnotations: protectedProcedure
		.input(
			z.object({
				organizationId: z.string().optional(),
				notationId: z.number(),
				nodeid: z.number(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Look up the notation to get the network id, then check access
			const notation = await ctx.prisma.notation.findUnique({
				where: { id: input.notationId },
				select: { nwid: true },
			});
			if (!notation) {
				throwError("Notation not found!", "NOT_FOUND");
			}
			const organizationId = await checkNetworkAccess(ctx, notation.nwid, Role.USER);

			// Log the action
			await ctx.prisma.activityLog.create({
				data: {
					action: `Removed notation ${input.notationId} from member ${input.nodeid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});
			await ctx.prisma.networkMemberNotation.delete({
				where: {
					notationId_nodeid: {
						notationId: input.notationId,
						nodeid: input.nodeid,
					},
				},
			});

			// Delete the label itself when no other member uses it. One query, because
			// deleting a label also removes it from every member that has it.
			await ctx.prisma.notation.deleteMany({
				where: { id: input.notationId, networkMembers: { none: {} } },
			});
		}),
	bulkDeleteStashed: protectedProcedure
		.input(
			z.object({
				nwid: z.string(),
				organizationId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { nwid } = input;

			// Check if the user has permission to access this network
			const organizationId = await checkNetworkAccess(ctx, nwid, Role.USER);

			// Find all members that are stashed (deleted=true)
			const membersToDelete = await ctx.prisma.network_members.findMany({
				where: {
					nwid,
					deleted: true,
				},
			});

			if (membersToDelete.length === 0) {
				return {
					deletedCount: 0,
					message: "No stashed members found to delete.",
				};
			}

			const memberIds = membersToDelete.map((member) => member.id);

			// Mark all stashed members as permanently deleted instead of deleting them
			// This prevents them from reappearing as "new nodes" when they reconnect
			const updatedMembers = await ctx.prisma.network_members.updateMany({
				where: {
					nwid,
					id: { in: memberIds },
					deleted: true, // Only update members that are already stashed
				},
				data: {
					permanentlyDeleted: true,
				},
			});

			// Log the activity
			await ctx.prisma.activityLog.create({
				data: {
					action: `Bulk deleted ${updatedMembers.count} stashed members from network ${nwid}`,
					performedById: ctx.session.user.id,
					organizationId,
				},
			});

			// Send webhook notification for bulk delete
			try {
				await sendWebhook<MemberDeleted>({
					organizationId: organizationId ?? undefined,
					hookType: HookType.MEMBER_DELETED,
					deletedMemberId: "bulk",
					userId: ctx.session.user.id,
					userEmail: ctx.session.user.email,
					networkId: nwid,
				});
			} catch (error) {
				// Log webhook error but don't fail the operation
				console.error("Failed to send bulk delete webhook:", error);
			}

			return {
				deletedCount: updatedMembers.count,
				message: `Successfully marked ${updatedMembers.count} stashed members as permanently deleted. They will not reappear as new nodes if they reconnect.`,
			};
		}),
});
