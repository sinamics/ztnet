import { Role, network } from "@prisma/client";
import type { NextApiRequest, NextApiResponse } from "next";
import { appRouter } from "~/server/api/root";
import { prisma } from "~/server/db";
import { SecuredOrganizationApiRoute } from "~/utils/apiRouteAuth";
import { handleApiErrors, publicErrorMessage } from "~/utils/errors";
import { getNetworkConfigRole } from "~/utils/networkAccess";
import rateLimit, { RATE_LIMIT_CONFIG } from "~/utils/rateLimit";
import { checkUserOrganizationRole } from "~/utils/role";
import * as ztController from "~/utils/ztApi";
import {
	assertOrgNetworkCanBePublic,
	enforceQuota,
} from "~/server/api/services/organizationQuotaService";
import { HandlerContextSchema, NetworkUpdateSchema } from "./_schema";

// Rate limit using environment configuration
const limiter = rateLimit({
	interval: RATE_LIMIT_CONFIG.API_WINDOW_MS,
});

export default async function apiNetworkByIdHandler(
	req: NextApiRequest,
	res: NextApiResponse,
) {
	try {
		await limiter.check(
			req,
			res,
			RATE_LIMIT_CONFIG.API_MAX_REQUESTS,
			"ORGANIZATION_NETWORKID_CACHE_TOKEN",
		);
	} catch {
		return res.status(429).json({ error: "Rate limit exceeded" });
	}
	// create a switch based on the HTTP method
	switch (req.method) {
		case "GET":
			await GET_network(req, res);
			break;
		case "POST":
			await POST_network(req, res);
			break;
		case "DELETE":
			await DELETE_network(req, res);
			break;
		default:
			res.status(405).json({ error: "Method Not Allowed" });
			break;
	}
}

// Updating network configuration is a write, so it needs the same role floor
// as creating or deleting a network and as updating a member. READ_ONLY keys
// may only use GET.
export const POST_network = SecuredOrganizationApiRoute(
	{ requiredRole: Role.USER, requireNetworkId: true },
	async (_req, res, context) => {
		try {
			const validatedContext = HandlerContextSchema.parse(context);
			const { networkId, ctx, body } = validatedContext;

			// Validate the body against the NetworkUpdateSchema
			const validatedBody = NetworkUpdateSchema.parse(body);

			// Same rule as the tRPC procedures: these fields need the organization's
			// network configuration role, checked before anything is written
			const networkConfigFields = [
				"routes",
				"dns",
				"ipAssignmentPools",
				"v4AssignMode",
				"v6AssignMode",
				"flowRule",
			];
			if (networkConfigFields.some((field) => field in validatedBody)) {
				await checkUserOrganizationRole({
					ctx,
					organizationId: context.orgId,
					minimumRequiredRole: await getNetworkConfigRole(ctx, context.orgId),
				});
			}

			const updateableFields = {
				name: { type: "string", destinations: ["controller", "database"] },
				description: { type: "string", destinations: ["database"] },
				flowRule: { type: "string", destinations: ["custom"] },
				mtu: { type: "string", destinations: ["controller"] },
				private: { type: "boolean", destinations: ["controller"] },
				dns: { type: "array", destinations: ["controller"] },
				ipAssignmentPools: { type: "array", destinations: ["controller"] },
				routes: { type: "array", destinations: ["controller"] },
				v4AssignMode: { type: "object", destinations: ["controller"] },
				v6AssignMode: { type: "object", destinations: ["controller"] },
			};

			// A public network authorizes every node that joins, so it cannot be
			// combined with an organization cap on authorized members. Checked
			// before anything is applied (the flow rule below is written inside the
			// loop), so a refused request changes nothing.
			if (validatedBody.private === false) {
				await enforceQuota(() => assertOrgNetworkCanBePublic(ctx.prisma, networkId));
			}

			const databasePayload: Partial<network> = {};
			const controllerPayload: Partial<network> = {};

			// @ts-expect-error
			const caller = appRouter.createCaller(ctx);

			// Iterate over keys in the request body
			for (const [key, value] of Object.entries(validatedBody)) {
				// Check if the key is not in updateableFields
				if (!(key in updateableFields)) {
					return res.status(400).json({ error: `Invalid field: ${key}` });
				}

				try {
					// if custom and flowRule call the caller.setFlowRule
					if (key === "flowRule") {
						// @ts-expect-error
						const caller = appRouter.createCaller(ctx);
						await caller.network.setFlowRule({
							nwid: networkId,
							updateParams: {
								flowRoute: value as string,
							},
						});
					}
					if (updateableFields[key].destinations.includes("database")) {
						databasePayload[key] = value;
					}
					if (updateableFields[key].destinations.includes("controller")) {
						controllerPayload[key] = value;
					}
				} catch (error) {
					return res.status(400).json({ error: publicErrorMessage(error) });
				}
			}

			const network = await caller.network
				.getNetworkById({ nwid: networkId })
				.then(async (res) => {
					return res.network || null;
				});

			if (!network) {
				return res.status(401).json({ error: "Network not found or access denied." });
			}

			/**
			 * Update the network in the controller
			 */
			if (Object.keys(controllerPayload).length > 0) {
				await ztController.network_update({
					// @ts-expect-error
					ctx,
					nwid: networkId,
					// @ts-expect-error
					updateParams: controllerPayload,
				});
			}

			if (Object.keys(databasePayload).length > 0) {
				await ctx.prisma.network.update({
					where: {
						nwid: networkId,
					},
					data: {
						...databasePayload,
					},
				});
			}

			const ztControllerResponse = await ztController.local_network_and_membercount(
				//@ts-expect-error
				ctx,
				networkId,
			);
			return res.status(200).json(ztControllerResponse?.network);
		} catch (cause) {
			return handleApiErrors(cause, res);
		}
	},
);

export const GET_network = SecuredOrganizationApiRoute(
	{ requiredRole: Role.READ_ONLY, requireNetworkId: true },
	async (_req, res, { networkId, orgId, ctx }) => {
		try {
			// Scoped by organizationId as well as nwid so the lookup is correct on
			// its own, independent of the check the wrapper already performs.
			const network = await prisma.network.findFirst({
				where: { nwid: networkId, organizationId: orgId },
				select: { description: true },
			});

			if (!network) {
				return res.status(401).json({ error: "Network not found or access denied." });
			}

			const ztControllerResponse = await ztController.local_network_and_membercount(
				//@ts-expect-error
				ctx,
				networkId,
			);
			return res.status(200).json({
				...network,
				...ztControllerResponse?.network,
			});
		} catch (cause) {
			return handleApiErrors(cause, res);
		}
	},
);

export const DELETE_network = SecuredOrganizationApiRoute(
	{ requiredRole: Role.USER, requireNetworkId: true },
	async (_req, res, { orgId, networkId, ctx }) => {
		try {
			// @ts-expect-error
			const caller = appRouter.createCaller(ctx);

			await caller.network.deleteNetwork({
				nwid: networkId,
				organizationId: orgId,
			});

			res.status(204).end();
		} catch (cause) {
			handleApiErrors(cause, res);
		}
	},
);
