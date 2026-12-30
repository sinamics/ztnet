import fs from "fs";
import { IPv4gen } from "./IPv4gen";
import axios, { type AxiosError, type AxiosResponse } from "axios";
import { APIError } from "~/server/helpers/errorHandler";
import {
	type HttpResponse,
	type ZTControllerCreateNetwork,
	type ZTControllerNodeStatus,
	type ZTControllerStatus,
	// type ZTControllerMemberDetails,
	type MemberDeleteInput,
	type MemberDeleteResponse,
	type ZTControllerGetPeer,
} from "~/types/ztController";

import { type CentralControllerStatus } from "~/types/central/controllerStatus";
import { type CentralMemberConfig } from "~/types/central/members";
import {
	type NetworkBase,
	type CentralNetwork,
	type FlattenCentralNetwork,
} from "~/types/central/network";
import { type MemberEntity } from "~/types/local/member";
import { type NetworkEntity } from "~/types/local/network";
import { type NetworkAndMemberResponse } from "~/types/network";
import { UserContext } from "~/types/ctx";
import os from "os";
import { prisma } from "~/server/db";
import {
	getDefaultLocalControllerUrl,
	getStoredControllerOptions,
} from "~/server/api/services/controllerOptionsService";
import { pinnedHttpsAgent, resolveCentralApiTarget } from "~/utils/centralApiUrl";
import { inMemberOrder, queueDeauthorization } from "~/utils/deauthorizationQueue";
import { Agent as HttpAgent } from "node:http";
import type { Agent } from "node:https";

export let ZT_FOLDER: string;

if (os.platform() === "freebsd") {
	ZT_FOLDER = "/var/db/zerotier-one";
} else {
	ZT_FOLDER = "/var/lib/zerotier-one";
}

export const ZT_FILE: string =
	process.env.ZT_SECRET_FILE || `${ZT_FOLDER}/authtoken.secret`;

const ZT_SECRET =
	process.env.ZT_SECRET ||
	(process.env.IS_GITHUB_ACTION === "true"
		? "dummy_text_to_skip_gh"
		: (() => {
				try {
					return fs.readFileSync(ZT_FILE, "utf8");
				} catch (error) {
					console.error("An error occurred while reading the ZT_SECRET");
					console.error(error);
					return null; // or appropriate fallback value
				}
			})());

// Request-level cache for the user's ZeroTier Central credentials to avoid repeated DB queries
const credentialsCache = new Map<
	string,
	{
		credentials: {
			ztCentralApiKey: string | null;
			ztCentralApiUrl: string | null;
		};
		timestamp: number;
	}
>();

const CACHE_TTL = 60000; // 60 seconds

// Counts every invalidation. A read that started before one must not be
// cached when it finishes: it may carry the values from before the change.
let credentialsCacheEpoch = 0;

/** Call after a user's Central key or URL changed, so the next request uses the new values. */
export const clearCentralCredentialsCache = (userId: string) => {
	credentialsCache.delete(userId);
	credentialsCacheEpoch++;
};

const getApiCredentials = async (
	ctx: UserContext,
): Promise<{
	ztCentralApiKey: string | null;
	ztCentralApiUrl: string | null;
}> => {
	const userId = ctx.session.user.id;
	const now = Date.now();

	// Check cache first
	const cached = credentialsCache.get(userId);
	if (cached && now - cached.timestamp < CACHE_TTL) {
		return cached.credentials;
	}

	const epoch = credentialsCacheEpoch;
	const userWithOptions = await prisma.user.findFirst({
		where: {
			id: userId,
		},
		select: {
			options: {
				select: {
					ztCentralApiKey: true,
					ztCentralApiUrl: true,
				},
			},
		},
	});

	const credentials = userWithOptions?.options || {
		ztCentralApiKey: null,
		ztCentralApiUrl: null,
	};

	// Credentials were saved while this read was in flight, so it may be the
	// old row. Use it for this request, but leave caching to the next one.
	if (epoch !== credentialsCacheEpoch) return credentials;

	// Store in cache
	credentialsCache.set(userId, { credentials, timestamp: now });

	// Clean up old entries (simple cleanup)
	if (credentialsCache.size > 100) {
		const entries = Array.from(credentialsCache.entries());
		for (const [key, value] of entries) {
			if (now - value.timestamp > CACHE_TTL) {
				credentialsCache.delete(key);
			}
		}
	}

	return credentials;
};
/**
 * Connections to the local controller. Its HTTP server answers the second and
 * later requests on a kept alive connection about 40 ms late, and every open
 * connection occupies one of its few worker threads, so a burst of requests
 * leaves the rest waiting for seconds. One connection per request avoids both.
 * The limit is shared by all requests, more at once is slower.
 */
const CONTROLLER_MAX_CONNECTIONS = 5;
const controllerAgent = new HttpAgent({
	keepAlive: false,
	maxSockets: CONTROLLER_MAX_CONNECTIONS,
});

/** How long a request may take once it has a connection. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * How long a request to the local controller may take in total, including the
 * wait for a free connection. The timeout above does not run during that wait,
 * so without this requests would pile up while the controller is unreachable.
 */
const CONTROLLER_DEADLINE_MS = 30_000;

/**
 * Credentials together with the transport rules that go with them, passed to
 * axios as is. They are one object on purpose: a ZeroTier Central request
 * cannot be made with the user's key but without the pinned connection.
 */
interface ApiRequest {
	headers: {
		Authorization?: string;
		"X-ZT1-Auth"?: string;
		"Content-Type": string;
	};
	httpAgent?: HttpAgent;
	httpsAgent?: Agent;
	maxRedirects?: number;
	proxy?: false;
}

interface GetOptionsResponse {
	ztCentralApiUrl?: string;
	localControllerUrl: string;
	request: ApiRequest;
}

const getOptions = async (
	ctx: UserContext,
	isCentral = false,
): Promise<GetOptionsResponse> => {
	if (isCentral) {
		// ZeroTier Central is a personal account, so these are the user's own credentials
		const { ztCentralApiKey, ztCentralApiUrl } = await getApiCredentials(ctx);

		// The URL is user supplied. It has to resolve to a public address, the
		// connection is pinned to that address, and redirects are not followed
		// since they could lead somewhere that was never checked. Proxies from
		// the environment are not used either: axios would hand the hostname to
		// the proxy to resolve and drop the pinned agent.
		const target = await resolveCentralApiTarget(ztCentralApiUrl);
		return {
			ztCentralApiUrl: target.url,
			localControllerUrl: null,
			request: {
				headers: {
					Authorization: `token ${ztCentralApiKey}`,
					"Content-Type": "application/json",
				},
				httpsAgent: pinnedHttpsAgent(target.pinned),
				maxRedirects: 0,
				proxy: false,
			},
		};
	}

	// The local controller is one instance wide setting and never depends on
	// the user making the request. Environment variables win over what an admin
	// saved, which in turn wins over the defaults.
	const stored = await getStoredControllerOptions();
	return {
		localControllerUrl:
			process.env.ZT_ADDR || stored.url || getDefaultLocalControllerUrl(),
		request: {
			headers: {
				"X-ZT1-Auth": process.env.ZT_SECRET || stored.secret || ZT_SECRET,
				"Content-Type": "application/json",
			},
			httpAgent: controllerAgent,
		},
	};
};

export const flattenCentralMember = (member: MemberEntity): MemberEntity => {
	const { id: nodeId, config, ...otherProps } = member;
	const flattenedMember = { nodeId, ...config, ...otherProps };
	return flattenedMember;
};

export const flattenCentralMembers = (members: MemberEntity[]): MemberEntity[] => {
	if (!members) return [];
	return members.map((member) => flattenCentralMember(member));
};

export const flattenNetwork = (network: CentralNetwork): FlattenCentralNetwork => {
	const { id: nwid, config, ...otherProps } = network;
	const flattenedNetwork = { nwid, ...config, ...otherProps };
	return flattenedNetwork;
};

export const flattenNetworks = (networks: CentralNetwork[]): FlattenCentralNetwork[] => {
	return networks.map((network) => flattenNetwork(network));
};

/*
 *    Axios Helper functions
 *
 */

/**
 * The request with its time limits. Every request needs them: one that never
 * ends keeps a controller connection that all other requests share. Call this
 * once per request, the deadline starts here.
 */
const withTimeLimits = (request: ApiRequest, timeout = REQUEST_TIMEOUT_MS) => ({
	...request,
	timeout,
	...(request.httpAgent ? { signal: AbortSignal.timeout(CONTROLLER_DEADLINE_MS) } : {}),
});

const getData = async <T>(addr: string, request: ApiRequest): Promise<T> => {
	try {
		const { data } = await axios.get<T>(addr, withTimeLimits(request));
		return data;
	} catch (error) {
		if (axios.isAxiosError(error)) {
			const statusCode = error.response?.status;
			if (statusCode === 401) {
				throw new APIError("Invalid API Key", error);
			}
			if (statusCode === 404) {
				throw new APIError("Network or Member Not Found", error);
			}
		}
		const message = `An error occurred fetching data from ${addr}`;
		throw new APIError(message, error as AxiosError);
	}
};
const postData = async <T, P = unknown>(
	addr: string,
	request: ApiRequest,
	payload: P,
): Promise<T> => {
	try {
		const { data } = await axios.post<T>(addr, payload, withTimeLimits(request));

		return data;
	} catch (error) {
		const message = `An error occurred while posting data to ${addr}`;
		throw new APIError(message, error as AxiosError);
	}
};

/* 
  Controller API for Admin
*/
interface Ictx {
	ctx: UserContext;
}
//Test API
export const ping_api = async ({ ctx }: Ictx) => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl } = await getOptions(ctx, true);
	const addr = `${ztCentralApiUrl}/network`;

	return await getData<ZTControllerStatus>(addr, request);
};

// Check for controller function and return controller status.
// https://docs.zerotier.com/service/v1/#operation/getControllerStatus

//Get Version
export const get_controller_version = async ({ ctx }: Ictx) => {
	// get headers based on local or central api
	const { request, localControllerUrl } = await getOptions(ctx, false);

	const addr = `${localControllerUrl}/controller`;

	try {
		return await getData<ZTControllerStatus>(addr, request);
	} catch (error) {
		const message = "An error occurred while getting get_controller_version";
		throw new APIError(message, error as AxiosError);
	}
};

// List IDs of all networks hosted by this controller.
// https://docs.zerotier.com/service/v1/#operation/getControllerNetworks

type ZTControllerListNetworks = Array<string>;

// Get all networks
export const get_controller_networks = async (
	ctx: UserContext,
	isCentral = false,
): Promise<NetworkBase[] | string[]> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);

	const addr = isCentral
		? `${ztCentralApiUrl}/network`
		: `${localControllerUrl}/controller/network`;

	try {
		if (isCentral) {
			const data = await getData<CentralNetwork[]>(addr, request);
			return flattenNetworks(data);
		}
		return await getData<ZTControllerListNetworks>(addr, request);
	} catch (error) {
		const prefix = isCentral ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (get_controller_networks)`;
		throw new APIError(message, axios.isAxiosError(error) ? error : undefined);
	}
};

/* 
  Node status and addressing info
  https://docs.zerotier.com/service/v1/#operation/getStatus
*/

export const get_controller_status = async (
	ctx: UserContext,
	isCentral: boolean,
): Promise<ZTControllerNodeStatus | CentralControllerStatus> => {
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);

	const addr = isCentral ? `${ztCentralApiUrl}/status` : `${localControllerUrl}/status`;

	try {
		if (isCentral) {
			return await getData<CentralControllerStatus>(addr, request);
		}
		return await getData<ZTControllerNodeStatus>(addr, request);
	} catch (error) {
		const prefix = isCentral ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (get_controller_status)`;
		throw new APIError(message, error as AxiosError);
	}
};

/* 
  Create new zerotier network
  https://docs.zerotier.com/service/v1/#operation/createNetwork
*/
export const network_create = async (
	ctx: UserContext,
	name: string,
	ipAssignment,
	isCentral = false,
): Promise<ZTControllerCreateNetwork | FlattenCentralNetwork> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);

	// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
	const payload: Partial<CentralNetwork> = {
		name,
		private: true,
		...ipAssignment,
	};

	try {
		if (isCentral) {
			const data = await postData<CentralNetwork>(`${ztCentralApiUrl}/network`, request, {
				config: { ...payload },
				description: "created with ztnet",
			});

			return flattenNetwork(data);
		}
		const controllerStatus = (await get_controller_status(
			ctx,
			isCentral,
		)) as ZTControllerNodeStatus;
		return await postData<ZTControllerCreateNetwork>(
			`${localControllerUrl}/controller/network/${controllerStatus.address}______`,
			request,
			payload,
		);
	} catch (error) {
		const prefix = isCentral ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (network_create)`;
		throw new APIError(message, error as AxiosError);
	}
};

// delete network
// https://docs.zerotier.com/service/v1/#operation/deleteNetwork

export async function network_delete(
	ctx: UserContext,
	nwid: string,
	isCentral = false,
): Promise<HttpResponse> {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);
	const addr = isCentral
		? `${ztCentralApiUrl}/network/${nwid}`
		: `${localControllerUrl}/controller/network/${nwid}`;

	try {
		const response = await axios.delete(addr, withTimeLimits(request));

		return { status: response.status, data: undefined };
	} catch (error) {
		const prefix = isCentral ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (network_delete)`;
		throw new APIError(message, error as AxiosError);
	}
}

// Get Network Member Details by ID
// https://docs.zerotier.com/service/v1/#operation/getControllerNetworkMember

export const network_members = async (
	ctx: UserContext,
	nwid: string,
	isCentral = false,
) => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);

	const addr = isCentral
		? `${ztCentralApiUrl}/network/${nwid}/member`
		: `${localControllerUrl}/controller/network/${nwid}/member`;

	// fetch members
	const fetchedMembers = await getData<MemberEntity[]>(addr, request);

	// fix bug in zerotier version 1.12.1
	// https://github.com/zerotier/ZeroTierOne/issues/2114
	if (!isCentral && Array.isArray(fetchedMembers)) {
		const convertedMembers: { [key: string]: number } = {};
		for (const obj of fetchedMembers) {
			const key = Object.keys(obj)[0];
			convertedMembers[key] = obj[key];
		}
		return convertedMembers;
	}

	return fetchedMembers;
};

export const get_network = async (
	ctx: UserContext,
	nwid: string,
	isCentral = false,
): Promise<NetworkEntity> => {
	// get headers based on local or central api
	const { request, localControllerUrl, ztCentralApiUrl } = await getOptions(
		ctx,
		isCentral,
	);

	const addr = isCentral
		? `${ztCentralApiUrl}/network/${nwid}`
		: `${localControllerUrl}/controller/network/${nwid}`;

	try {
		return await getData<NetworkEntity>(addr, request);
	} catch (error) {
		throw new APIError(error, error as AxiosError);
	}
};

/**
 * Optimized version that fetches network details without individual member details.
 * This significantly improves performance for list operations by avoiding N+1 HTTP calls.
 * Use this for listing networks when full member details are not required.
 *
 * @param ctx - User context
 * @param nwid - Network ID
 * @returns Network details with member count only
 */
export const local_network_and_membercount = async (
	ctx: UserContext,
	nwid: string,
): Promise<{ network: NetworkEntity; memberCount: number }> => {
	const { request, localControllerUrl } = await getOptions(ctx, false);

	try {
		// Fetch network details first, then members sequentially
		// This avoids hitting concurrent connection limits when multiple networks are fetched in parallel
		const network = await getData<NetworkEntity>(
			`${localControllerUrl}/controller/network/${nwid}`,
			request,
		);
		const members = await network_members(ctx, nwid, false);

		// Calculate member count without fetching individual details
		let memberCount = 0;
		if (Array.isArray(members)) {
			memberCount = members.length;
		} else if (typeof members === "object") {
			memberCount = Object.keys(members).length;
		}

		return {
			network,
			memberCount,
		};
	} catch (error) {
		throw new APIError(error, error as AxiosError);
	}
};

export const local_network_and_members = async (
	ctx: UserContext,
	nwid: string,
): Promise<NetworkAndMemberResponse> => {
	const { request, localControllerUrl } = await getOptions(ctx, false);

	try {
		const network = await getData<NetworkEntity>(
			`${localControllerUrl}/controller/network/${nwid}`,
			request,
		);
		const members = await network_members(ctx, nwid, false);

		// Fetch member details in batches to avoid overwhelming the ZeroTier controller
		const BATCH_SIZE = 5;
		const memberEntries = Object.entries(members);
		const membersArr: MemberEntity[] = [];

		for (let i = 0; i < memberEntries.length; i += BATCH_SIZE) {
			const batch = memberEntries.slice(i, i + BATCH_SIZE);
			const batchResults = await Promise.all(
				batch.map(async ([memberId]) => {
					return await getData<MemberEntity>(
						`${localControllerUrl}/controller/network/${nwid}/member/${memberId}`,
						request,
					);
				}),
			);
			membersArr.push(...batchResults);
		}

		return {
			network,
			members: membersArr,
		};
	} catch (error) {
		throw new APIError(error, error as AxiosError);
	}
};
// Get network details
// https://docs.zerotier.com/service/v1/#operation/getNetwork

export const central_network_and_members = async (
	ctx: UserContext,
	nwid: string,
	isCentral = false,
): Promise<NetworkAndMemberResponse> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(
		ctx,
		isCentral,
	);
	try {
		const addr = isCentral
			? `${ztCentralApiUrl}/network/${nwid}`
			: `${localControllerUrl}/controller/network/${nwid}`;

		// Fetch network details first, then members sequentially
		// This avoids hitting concurrent connection limits when multiple networks are fetched in parallel
		const network = await getData<CentralNetwork>(addr, request);
		const members = await network_members(ctx, nwid, isCentral);

		const membersArr = Array.isArray(members)
			? await Promise.all(
					members?.map(async (member) => {
						return await getData<MemberEntity>(
							`${addr}/member/${member?.nodeId}`,
							request,
						);
					}),
				)
			: [];

		// Get available cidr options.
		const getRandomCidr = true;
		const usedIps = [];
		const ipAssignmentPools = IPv4gen(null, usedIps, getRandomCidr);

		const { cidrOptions } = ipAssignmentPools;
		const { id: networkId, config: networkConfig, ...restData } = network;

		return {
			network: {
				cidr: cidrOptions,
				nwid: networkId,
				...restData,
				...networkConfig,
			},
			members: [...flattenCentralMembers(membersArr)],
		};
	} catch (error) {
		const source = isCentral ? "[ZT CENTRAL]" : "";
		const message = `${source} ${error} (central_network_and_members)`;
		throw new APIError(message, error as AxiosError);
	}
};

type networkUpdate = {
	ctx: UserContext;
	nwid: string;
	updateParams: Partial<NetworkEntity>;
	central?: boolean;
};

// Get network details
// https://docs.zerotier.com/service/v1/#operation/getNetwork
export const network_update = async ({
	ctx,
	nwid,
	updateParams: payload,
	central = false,
}: networkUpdate): Promise<Partial<NetworkEntity>> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(ctx, central);
	const addr = central
		? `${ztCentralApiUrl}/network/${nwid}`
		: `${localControllerUrl}/controller/network/${nwid}`;

	try {
		return await postData<NetworkEntity>(addr, request, payload);
	} catch (error) {
		const prefix = central ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (network_update)`;
		throw new APIError(message, error as AxiosError);
	}
};

/**
 * Sends a change of a member to the local controller. A change that takes away
 * a member's access waits for its turn, see deauthorizationQueue. A member
 * without access has nothing to lose, so that change is sent right away.
 */
const sendMemberChange = <T>(
	{ ctx, nwid, memberId }: { ctx: UserContext; nwid: string; memberId: string },
	takesAccess: boolean,
	send: () => Promise<T>,
): Promise<T> =>
	inMemberOrder(nwid, memberId, async () => {
		if (!takesAccess) return send();

		const member = await member_details(ctx, nwid, memberId).catch(() => null);
		if (!member?.authorized) return send();
		return queueDeauthorization(ctx.session.user.id, nwid, send);
	});

// Delete Network Member by ID
// https://docs.zerotier.com/service/v1/#operation/deleteControllerNetworkMember

export const member_delete = async ({
	ctx,
	nwid,
	memberId,
	central = false,
}: MemberDeleteInput): Promise<Partial<MemberDeleteResponse>> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(ctx, central);
	const addr = central
		? `${ztCentralApiUrl}/network/${nwid}/member/${memberId}`
		: `${localControllerUrl}/controller/network/${nwid}/member/${memberId}`;

	const send = async () => {
		const response: AxiosResponse = await axios.delete(addr, withTimeLimits(request));
		return response.status as MemberDeleteResponse;
	};

	try {
		if (central) return await send();
		return await sendMemberChange({ ctx, nwid, memberId }, true, send);
	} catch (error) {
		const prefix = central ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (member_delete)`;
		throw new APIError(message, error as AxiosError);
	}
};

type memberUpdate = {
	ctx: UserContext;
	nwid: string;
	memberId: string;
	updateParams: Partial<MemberEntity> | { config: Partial<CentralMemberConfig> };
	central?: boolean;
	/** Sends a deauthorization right away, also when others were just sent. */
	immediate?: boolean;
};

// Update Network Member by ID
// https://docs.zerotier.com/service/v1/#operation/updateControllerNetworkMember
export const member_update = async ({
	ctx,
	nwid,
	memberId,
	updateParams: payload,
	central = false,
	immediate = false,
}: memberUpdate) => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(ctx, central);
	const addr = central
		? `${ztCentralApiUrl}/network/${nwid}/member/${memberId}`
		: `${localControllerUrl}/controller/network/${nwid}/member/${memberId}`;

	const send = () => postData<MemberEntity>(addr, request, payload);

	try {
		if (central || immediate) return await send();
		const takesAccess = "authorized" in payload && payload.authorized === false;
		return await sendMemberChange({ ctx, nwid, memberId }, takesAccess, send);
	} catch (error) {
		const prefix = central ? "[CENTRAL] " : "";
		const message = `${prefix} ${error} (member_update)`;
		throw new APIError(message, error as AxiosError);
	}
};

// Get Network Member Details by ID
// https://docs.zerotier.com/service/v1/#operation/getControllerNetworkMember

export const member_details = async (
	ctx: UserContext,
	nwid: string,
	memberId: string,
	central = false,
): Promise<MemberEntity> => {
	// get headers based on local or central api
	const { request, ztCentralApiUrl, localControllerUrl } = await getOptions(ctx, central);
	const addr = central
		? `${ztCentralApiUrl}/network/${nwid}/member/${memberId}`
		: `${localControllerUrl}/controller/network/${nwid}/member/${memberId}`;

	return await getData<MemberEntity>(addr, request);
};

// Get all peers
// https://docs.zerotier.com/service/v1/#operation/getPeers
export const peers = async (
	ctx: UserContext,
	options: { timeout?: number } = {},
): Promise<ZTControllerGetPeer[]> => {
	// get headers based on local or central api
	const { localControllerUrl } = await getOptions(ctx, false);

	const addr = `${localControllerUrl}/peer`;
	// get headers based on local or central api
	const { request } = await getOptions(ctx, false);

	try {
		const response: AxiosResponse = await axios.get(
			addr,
			withTimeLimits(request, options.timeout),
		);
		return response.data as ZTControllerGetPeer[];
	} catch (error) {
		const message = `${error} (peers)`;
		throw new APIError(message, error as AxiosError);
	}
};

// Get information about a specific peer by Node ID.
// https://docs.zerotier.com/service/v1/#operation/getPeer
export const peer = async (ctx: UserContext, userZtAddress: string) => {
	const { localControllerUrl } = await getOptions(ctx, false);

	const addr = `${localControllerUrl}/peer/${userZtAddress}`;
	try {
		// get headers based on local or central api
		const { request } = await getOptions(ctx, false);
		const response = await getData<ZTControllerGetPeer>(addr, request);

		if (!response) return {} as ZTControllerGetPeer;
		return response as ZTControllerGetPeer;
	} catch (_error) {
		return [];
	}
};

// Get controller metrics
export const get_controller_metrics = async ({ ctx }: Ictx) => {
	// get headers based on local api
	const { request, localControllerUrl } = await getOptions(ctx, false);

	const addr = `${localControllerUrl}/metrics`;

	try {
		const response = await axios.get(addr, {
			...withTimeLimits(request),
			responseType: "text",
		});
		return response.data;
	} catch (error) {
		const message = "An error occurred while getting controller metrics";
		throw new APIError(message, error as AxiosError);
	}
};
