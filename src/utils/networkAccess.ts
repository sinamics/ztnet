import { throwError } from "~/server/helpers/errorHandler";
import { checkUserOrganizationRole } from "~/utils/role";
import { Role } from "@prisma/client";

type NetworkAccessContext = {
	session: { user: { id: string } };
	prisma: {
		network: {
			findUnique: (args: {
				where: { nwid: string };
				select: { authorId: boolean; organizationId: boolean };
			}) => Promise<{ authorId: string; organizationId: string | null } | null>;
		};
		userOrganizationRole: {
			findFirst: (args: unknown) => Promise<unknown>;
		};
	};
};

type NetworkMemberContext = {
	prisma: {
		network_members: {
			findUnique: (args: {
				where: { id_nwid: { id: string; nwid: string } };
				select: { deleted: boolean; permanentlyDeleted: boolean };
			}) => Promise<{ deleted: boolean; permanentlyDeleted: boolean } | null>;
		};
	};
};

type OrganizationSettingsContext = {
	prisma: {
		organizationSettings: {
			findUnique: (args: {
				where: { organizationId: string };
				select: { networkConfigRole: boolean };
			}) => Promise<{ networkConfigRole: Role } | null>;
		};
	};
};

/**
 * Checks if the current user has access to a network by verifying:
 *
 * For personal networks (no organizationId on the network in DB):
 *   - The user must be the author (owner) of the network
 *
 * For organization networks (organizationId exists on the network in DB):
 *   - The user must be a member of that organization with at least `minimumRequiredRole`
 *
 * The organizationId is always looked up from the database, NOT from client input,
 * which prevents attackers from bypassing the check by omitting organizationId.
 *
 * Networks in ZeroTier Central are not in the database, so callers skip this check for
 * them. Such a request goes to Central with the user's own API key, which decides about
 * access there. It must not read or change anything stored for a local network.
 *
 * Returns the organization the network belongs to, or null for a personal network.
 * Use this value for logs, webhooks, notifications and queries.
 */
export const checkNetworkAccess = async (
	ctx: NetworkAccessContext,
	nwid: string,
	minimumRequiredRole: Role,
): Promise<string | null> => {
	const network = await ctx.prisma.network.findUnique({
		where: { nwid },
		select: { authorId: true, organizationId: true },
	});

	if (!network) {
		return throwError("Network not found!", "NOT_FOUND");
	}

	// Organization network: check user has the required role in the organization
	if (network.organizationId) {
		await checkUserOrganizationRole({
			ctx,
			organizationId: network.organizationId,
			minimumRequiredRole,
		});
		return network.organizationId;
	}

	// Personal network: only the author (owner) can access
	if (network.authorId !== ctx.session.user.id) {
		return throwError("You do not have access to this network!");
	}

	return null;
};

/** Same check as checkNetworkAccess, answered with a boolean instead of an error. */
export const hasNetworkRole = async (
	ctx: Parameters<typeof checkNetworkAccess>[0],
	nwid: string,
	role: Role,
) => {
	try {
		await checkNetworkAccess(ctx, nwid, role);
		return true;
	} catch {
		return false;
	}
};

/**
 * Minimum role an organization requires to change routes, DNS, IP assignment
 * and flow rules. Organizations that never saved the setting get USER.
 */
export const getNetworkConfigRole = async (
	ctx: OrganizationSettingsContext,
	organizationId: string,
): Promise<Role> => {
	const settings = await ctx.prisma.organizationSettings.findUnique({
		where: { organizationId },
		select: { networkConfigRole: true },
	});
	return settings?.networkConfigRole ?? Role.USER;
};

/**
 * Same as checkNetworkAccess, with the minimum role taken from the organization's
 * network configuration setting. Personal networks keep the owner check.
 */
export const checkNetworkConfigAccess = async (
	ctx: NetworkAccessContext & OrganizationSettingsContext,
	nwid: string,
): Promise<string | null> => {
	const network = await ctx.prisma.network.findUnique({
		where: { nwid },
		select: { authorId: true, organizationId: true },
	});

	const minimumRequiredRole = network?.organizationId
		? await getNetworkConfigRole(ctx, network.organizationId)
		: Role.USER;

	return checkNetworkAccess(ctx, nwid, minimumRequiredRole);
};

/** Member fields the AUTHORIZE_ONLY role may change. Everything else needs USER. */
const AUTHORIZE_ONLY_MEMBER_FIELDS = ["authorized", "name"];

/**
 * Same as checkNetworkAccess, for a change to one network member. AUTHORIZE_ONLY is
 * enough when only the name or the authorization changes, and only for a device that is
 * in the member list: that role cannot pre-authorize a device that never joined, nor
 * bring back one that was stashed or deleted.
 */
export const checkMemberUpdateAccess = async (
	ctx: NetworkAccessContext & NetworkMemberContext,
	nwid: string,
	memberId: string,
	updateParams: Record<string, unknown>,
): Promise<string | null> => {
	const fields = Object.keys(updateParams).filter(
		(field) => updateParams[field] !== undefined,
	);
	const isAuthorizeOrRename =
		fields.length > 0 &&
		fields.every((field) => AUTHORIZE_ONLY_MEMBER_FIELDS.includes(field));

	if (!isAuthorizeOrRename || (await hasNetworkRole(ctx, nwid, Role.USER))) {
		return checkNetworkAccess(ctx, nwid, Role.USER);
	}

	const organizationId = await checkNetworkAccess(ctx, nwid, Role.AUTHORIZE_ONLY);
	const member = await ctx.prisma.network_members.findUnique({
		where: { id_nwid: { id: memberId, nwid } },
		select: { deleted: true, permanentlyDeleted: true },
	});
	if (!member || member.deleted || member.permanentlyDeleted) {
		return throwError(
			"Your role can only authorize or rename devices that are in the member list of this network.",
			"FORBIDDEN",
		);
	}
	return organizationId;
};
