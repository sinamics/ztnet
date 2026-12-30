import { uniqueNamesGenerator } from "unique-names-generator";
import { APIError, CustomLimitError, throwError } from "~/server/helpers/errorHandler";
import { type Config, adjectives, animals } from "unique-names-generator";
import { IPv4gen } from "~/utils/IPv4gen";
import * as ztController from "~/utils/ztApi";
import type { UserContext } from "~/types/ctx";

/**
 * Configuration object for new network name.
 */
export const nameGeneratorConfig: Config = {
	dictionaries: [adjectives, animals],
	separator: "-",
	length: 2,
};

/**
 * Creates a network service.
 * @param {Object} ctx - The context object.
 * @param {Object} input - The input object.
 * @returns {Promise<Object>} - The created network service.
 * @throws {CustomLimitError} - If personal networks are disabled, or the user has reached the maximum number of networks allowed for their user group.
 * @throws {Error} - If an error occurs while creating the network service.
 */
export const networkProvisioningFactory = async ({ ctx, input }) => {
	try {
		// Central networks live in the ZeroTier Central account, not in ZTNET,
		// so only local personal networks follow the global switch.
		if (!input.central) {
			const options = await ctx.prisma.globalOptions.findFirst({
				where: { id: 1 },
				select: { enablePersonalNetworks: true },
			});
			if (options && !options.enablePersonalNetworks) {
				throw new CustomLimitError(
					"Personal networks are disabled. Create the network in an organization.",
				);
			}
		}

		// 1. Fetch the user with its related UserGroup
		const userWithGroup = await ctx.prisma.user.findUnique({
			where: { id: ctx.session.user.id },
			select: {
				userGroup: true,
			},
		});

		if (userWithGroup?.userGroup) {
			// 2. Fetch the current number of networks linked to the user
			const currentNetworksCount = await ctx.prisma.network.count({
				where: { authorId: ctx.session.user.id },
			});

			// Check against the defined limit
			const networkLimit = userWithGroup.userGroup.maxNetworks;
			if (currentNetworksCount >= networkLimit) {
				throw new CustomLimitError(
					"You have reached the maximum number of networks allowed for your user group.",
				);
			}
		}
		// get used IPs from the database
		const usedCidr = await ctx.prisma.network.findMany({
			where: {
				authorId: ctx.session.user.id,
			},
			select: {
				routes: true,
			},
		});
		// Extract the target from the routes
		const usedIPs = usedCidr.map((nw) => nw.routes?.map((r) => r.target));

		// Flatten the array
		// Generate ipv4 address, cidr, start & end
		const ipAssignmentPools = IPv4gen(null, usedIPs, input.central);

		if (!input?.name) {
			// Generate adjective and noun word
			input.name = uniqueNamesGenerator(nameGeneratorConfig);
		}

		// Create ZT network
		const newNw = await ztController.network_create(
			ctx,
			input.name,
			ipAssignmentPools,
			input.central,
		);

		if (input.central) return newNw;

		// Store the created network in the database
		await ctx.prisma.user.update({
			where: {
				id: ctx.session.user.id,
			},
			data: {
				network: {
					create: {
						name: newNw.name,
						nwid: newNw.nwid,
						routes: {
							create: ipAssignmentPools.routes.map((route) => ({
								target: route.target,
								via: route.via,
							})),
						},
					},
				},
			},
			select: {
				network: true,
			},
		});
		return newNw;
	} catch (err: unknown) {
		if (err instanceof CustomLimitError) {
			throwError(err.message);
		} else if (err instanceof Error) {
			console.error(err);
			throwError("Could not create network! Please try again");
		} else {
			throwError("An unknown error occurred");
		}
	}
};

/**
 * The access check for a network in ZeroTier Central. It is not in the database, so
 * Central is asked, with the user's own API key. Throws when Central does not give the
 * network to this user. Returns null, because it belongs to no organization.
 *
 * Such a request must not read or change anything stored for a local network.
 */
export const checkCentralNetwork = async (
	ctx: UserContext,
	nwid: string,
): Promise<null> => {
	if (!/^[0-9a-f]{16}$/.test(nwid)) throwError("Invalid network ID provided");
	await ztController.get_network(ctx, nwid, true);
	return null;
};

/**
 * The ids of all networks the local controller has. ZTNET can still know a
 * network that is gone there, and asking for it fails. This list tells the two
 * apart, a 404 does not: a wrong controller URL gives that as well.
 */
export const controllerNetworkIds = async (ctx: {
	session: { user: { id: string } };
}): Promise<Set<string>> => {
	const networks = await ztController.get_controller_networks(ctx as UserContext);
	if (!Array.isArray(networks)) {
		throw new Error("The controller did not return a list of networks");
	}
	return new Set(networks as string[]);
};

/**
 * Deletes a network from the controller. Its members are deauthorized first.
 * A network that is already gone from the local controller counts as deleted,
 * so an earlier deletion that stopped halfway can be completed.
 */
export const removeNetworkFromController = async (
	ctx: UserContext,
	nwid: string,
	central = false,
) => {
	let members: Awaited<ReturnType<typeof ztController.network_members>>;
	try {
		members = await ztController.network_members(ctx, nwid, central);
	} catch (error) {
		const notFound = error instanceof APIError && error.status === 404;
		if (!central && notFound && !(await controllerNetworkIds(ctx)).has(nwid)) return;
		throw error;
	}
	// Central returns a list of members, the local controller an object keyed by id
	const memberIds = Array.isArray(members)
		? members.map((member) => member.nodeId)
		: Object.keys(members);
	for (const memberId of memberIds) {
		await ztController.member_update({
			ctx,
			nwid,
			central,
			memberId,
			// The whole network goes away. Waiting between members would take minutes.
			immediate: true,
			updateParams: central ? { config: { authorized: false } } : { authorized: false },
		});
	}
	await ztController.network_delete(ctx, nwid, central);
};
