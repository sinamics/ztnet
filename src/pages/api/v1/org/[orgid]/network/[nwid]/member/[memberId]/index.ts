import { Role, network_members } from "@prisma/client";
import type { NextApiRequest, NextApiResponse } from "next";
import type { MemberEntity } from "~/types/local/member";
import { appRouter } from "~/server/api/root";
import {
	cacheControllerMember,
	preferredMemberName,
	serializeMemberRow,
} from "~/server/api/services/memberService";
import { prisma } from "~/server/db";
import { SecuredOrganizationApiRoute } from "~/utils/apiRouteAuth";
import { handleApiErrors } from "~/utils/errors";
import rateLimit, { RATE_LIMIT_CONFIG } from "~/utils/rateLimit";
import { checkMemberUpdateAccess } from "~/utils/networkAccess";
import * as ztController from "~/utils/ztApi";
import {
	assertOrgMemberCap,
	enforceQuota,
} from "~/server/api/services/organizationQuotaService";
import {
	HandlerContextSchema,
	NoBodyHandlerContextSchema,
	PostBodySchema,
} from "./_schema";

// Rate limit using environment configuration
const limiter = rateLimit({
	interval: RATE_LIMIT_CONFIG.API_WINDOW_MS,
});

export default async function apiNetworkUpdateMembersHandler(
	req: NextApiRequest,
	res: NextApiResponse,
) {
	try {
		await limiter.check(
			req,
			res,
			RATE_LIMIT_CONFIG.API_MAX_REQUESTS,
			"ORGANIZATION_MEMBERID_CACHE_TOKEN",
		);
	} catch {
		return res.status(429).json({ error: "Rate limit exceeded" });
	}

	// create a switch based on the HTTP method
	switch (req.method) {
		case "GET":
			await GET_orgNetworkMemberById(req, res);
			break;
		case "POST":
			await POST_orgUpdateNetworkMember(req, res);
			break;
		case "DELETE":
			await DELETE_orgStashNetworkMember(req, res);
			break;
		default:
			// Method Not Allowed
			res.status(405).json({ error: "Method Not Allowed" });
			break;
	}
}

/**
 * Handles the POST request to update network members.
 *
 * @param req - The NextApiRequest object.
 * @param res - The NextApiResponse object.
 * @returns A JSON response indicating the success or failure of the update operation.
 */
// AUTHORIZE_ONLY may authorize and rename; checkMemberUpdateAccess refuses it any other field.
export const POST_orgUpdateNetworkMember = SecuredOrganizationApiRoute(
	{ requiredRole: Role.AUTHORIZE_ONLY, requireNetworkId: true },
	async (_req, res, context) => {
		try {
			const validatedContext = HandlerContextSchema.parse(context);
			const { networkId, orgId, body, userId, memberId } = validatedContext;

			const validatedBody = PostBodySchema.parse(body);
			// structure of the updateableFields object:

			// Fields that are cached in the DB (authorized/ipAssignments/flags) are
			// routed to BOTH so the controller change is mirrored into the DB cache
			// immediately; capabilities/tags/ssoExempt have no DB column and stay
			// controller-only (reconcile keeps the cache columns honest regardless).
			const updateableFields = {
				name: { type: "string", destinations: ["database", "controller"] },
				authorized: { type: "boolean", destinations: ["database", "controller"] },
				activeBridge: { type: "boolean", destinations: ["database", "controller"] },
				capabilities: { type: "array", destinations: ["controller"] },
				ipAssignments: { type: "array", destinations: ["database", "controller"] },
				noAutoAssignIps: { type: "boolean", destinations: ["database", "controller"] },
				ssoExempt: { type: "boolean", destinations: ["controller"] },
				tags: { type: "array", destinations: ["controller"] },
			};

			// The `deleted` field is handled explicitly below, not through the generic
			// updateable-field loop. Sending `deleted: false` restores a stashed
			// member; `deleted: true` is rejected (use the DELETE method to stash).
			if (validatedBody.deleted === true) {
				return res.status(400).json({
					error:
						"Setting `deleted: true` is not supported. Use the DELETE method to stash a member.",
				});
			}
			const restoreRequested = validatedBody.deleted === false;

			const databasePayload: Partial<network_members> = {};
			const controllerPayload: Partial<network_members> = {};

			// Iterate over keys in the request body
			for (const [key, value] of Object.entries(validatedBody)) {
				if (key === "deleted") continue;
				// Check if the key is not in updateableFields
				if (!(key in updateableFields)) {
					return res.status(400).json({ error: `Invalid field: ${key}` });
				}

				try {
					if (updateableFields[key].destinations.includes("database")) {
						databasePayload[key] = value;
					}
					if (updateableFields[key].destinations.includes("controller")) {
						controllerPayload[key] = value;
					}
				} catch (error) {
					return res.status(400).json({ error: error.message });
				}
			}

			// assemble the context object
			const ctx = {
				session: {
					user: {
						id: userId as string,
					},
				},
				prisma,
				wss: null,
			};

			// Check if the user has permission to change these fields of the member
			await checkMemberUpdateAccess(ctx, networkId, memberId, validatedBody);
			// Verify the network exists and belongs to this organization
			const network = await prisma.network.findUnique({
				where: { nwid: networkId, organizationId: orgId },
				include: {
					networkMembers: {
						where: { id: memberId },
					},
				},
			});

			if (!network) {
				return res.status(404).json({ error: "Network not found or access denied." });
			}
			const dbMember = network.networkMembers?.[0];

			// A stashed (deleted) member cannot be modified unless the request
			// explicitly restores it with `deleted: false`. This prevents the
			// inconsistent state where a member is authorized on the controller while
			// still flagged as deleted in the database (see issue #930).
			if (dbMember?.deleted && !restoreRequested) {
				return res.status(409).json({
					error:
						"Member is deleted. Set `deleted: false` to restore the member before modifying it.",
				});
			}

			// Organization member cap: refuse to authorize one more member once the
			// network is full. Re-saving an already authorized member passes. A
			// restore counts too when it leaves the member authorized, which is the
			// case for a stashed row that still carries `authorized: true` unless
			// the same request deauthorizes it.
			const restoresAuthorized =
				restoreRequested &&
				controllerPayload.authorized === undefined &&
				dbMember?.authorized === true;
			if (controllerPayload.authorized === true || restoresAuthorized) {
				await enforceQuota(() =>
					assertOrgMemberCap(ctx.prisma, networkId, memberId, {
						restoring: restoreRequested,
					}),
				);
			}

			// Restore the member in the database when requested.
			if (restoreRequested) {
				databasePayload.deleted = false;
				databasePayload.permanentlyDeleted = false;
			}

			// Update the controller (this also creates the member on ZT if it doesn't exist).
			// It goes first. A change that it refuses must not stay behind in the database,
			// where nothing would correct it.
			if (Object.keys(controllerPayload).length > 0) {
				await ztController.member_update({
					// @ts-expect-error
					ctx,
					nwid: networkId,
					memberId: memberId,
					// @ts-expect-error
					updateParams: controllerPayload,
				});
			}

			if (dbMember) {
				// Member exists in DB, update if there are database fields to update
				if (Object.keys(databasePayload).length > 0) {
					await ctx.prisma.network.update({
						where: {
							nwid: networkId,
						},
						data: {
							networkMembers: {
								update: {
									where: {
										id_nwid: {
											id: memberId,
											nwid: networkId,
										},
									},
									data: {
										...databasePayload,
									},
								},
							},
						},
						select: {
							networkMembers: {
								where: {
									id: memberId,
								},
							},
						},
					});
				}
			} else {
				// Member doesn't exist in DB, create it — seed the cached config fields
				// (authorized/ipAssignments/flags) from the request so the DB-first list
				// is correct immediately, not only after the next reconcile.
				// A sync may have added it since the controller knows it. With `nwid` instead
				// of a nested `connect` this is one statement, so the two can't collide.
				await ctx.prisma.network_members.upsert({
					where: { id_nwid: { id: memberId, nwid: networkId } },
					update: databasePayload,
					create: {
						id: memberId,
						address: memberId,
						lastSeen: new Date(),
						creationTime: new Date(),
						name: (databasePayload.name as string) || null,
						authorized: databasePayload.authorized,
						ipAssignments: databasePayload.ipAssignments,
						noAutoAssignIps: databasePayload.noAutoAssignIps,
						activeBridge: databasePayload.activeBridge,
						nwid: networkId,
					},
				});
			}

			// Fetch the latest data from both database and controller
			const updatedDbMember = await ctx.prisma.network_members.findUnique({
				where: {
					id_nwid: {
						id: memberId,
						nwid: networkId,
					},
				},
			});

			let controllerMember: MemberEntity | null = null;
			try {
				controllerMember = await ztController.member_details(
					// @ts-expect-error
					ctx,
					networkId,
					memberId,
					false,
				);
			} catch {
				// Member may not exist on controller yet if only DB fields were sent
			}

			// Write-through: persist the refetched controller object so DB-first
			// list reads reflect this update immediately (#983/#984).
			if (controllerMember?.id) {
				await cacheControllerMember(networkId, controllerMember);
			}

			// Merge the database and controller data
			const mergedMember = {
				...serializeMemberRow(updatedDbMember),
				...controllerMember,
				name: preferredMemberName(updatedDbMember?.name, controllerMember?.name),
			};

			return res.status(200).json(mergedMember);
		} catch (cause) {
			return handleApiErrors(cause, res);
		}
	},
);

/**
 * Handles the HTTP DELETE request to delete a member from a network.
 *
 * @param req - The NextApiRequest object representing the incoming request.
 * @param res - The NextApiResponse object representing the outgoing response.
 * @returns A JSON response indicating the success or failure of the operation.
 */
export const DELETE_orgStashNetworkMember = SecuredOrganizationApiRoute(
	{ requiredRole: Role.USER, requireNetworkId: true },
	async (_req, res, context) => {
		try {
			const validatedContext = NoBodyHandlerContextSchema.parse(context);
			const { networkId, orgId, memberId, ctx } = validatedContext;

			// @ts-expect-error
			const caller = appRouter.createCaller(ctx);
			const networkAndMembers = await caller.networkMember.stash({
				nwid: networkId,
				id: memberId,
				organizationId: orgId,
			});

			return res.status(200).json(networkAndMembers);
		} catch (cause) {
			return handleApiErrors(cause, res);
		}
	},
);

/**
 * Retrieves a network member by their ID.
 *
 * @param _req - The request object.
 * @param res - The response object.
 * @param networkId - The ID of the network.
 * @param memberId - The ID of the member.
 * @param ctx - The context object.
 * @returns The network member and associated network information.
 */
export const GET_orgNetworkMemberById = SecuredOrganizationApiRoute(
	{ requiredRole: Role.READ_ONLY, requireNetworkId: true },
	async (_req, res, context) => {
		try {
			const validatedContext = NoBodyHandlerContextSchema.parse(context);
			const { networkId, memberId, ctx } = validatedContext;

			// PERFORMANCE: Fetch only the single member we need, not all members
			const controllerMemberDetails = await ztController.member_details(
				// @ts-expect-error: fake request object
				ctx,
				networkId,
				memberId,
				false,
			);

			// @ts-expect-error
			const caller = appRouter.createCaller(ctx);
			const networkAndMembers = await caller.networkMember.getMemberById({
				nwid: networkId,
				id: memberId,
			});

			return res.status(200).json({
				...networkAndMembers,
				...controllerMemberDetails,
				// The name set in ZTNET, as in the member list. The controller may have none.
				name: networkAndMembers.name,
			});
		} catch (cause) {
			return handleApiErrors(cause, res);
		}
	},
);
