import { prisma } from "~/server/db";
import { RoutesEntity } from "~/types/local/network";

interface SyncRoutesParams {
	networkId: string;
	networkFromDatabase: {
		routes: RoutesEntity[];
	};
	ztControllerRoutes: RoutesEntity[];
}

export const syncNetworkRoutes = async ({
	networkId,
	networkFromDatabase,
	ztControllerRoutes,
}: SyncRoutesParams) => {
	try {
		const dbRoutesRaw = networkFromDatabase?.routes;

		if (!dbRoutesRaw || Array.isArray(dbRoutesRaw) === false) {
			return networkFromDatabase;
		}

		// Order rows that carry a user note first, so the keep-first de-duplication
		// below preserves notes (and stays consistent with the first-match lookup in
		// existingRouteMap).
		const dbRoutes = [...dbRoutesRaw].sort(
			(a, b) => Number(!!b.notes?.trim()) - Number(!!a.notes?.trim()),
		);

		// Create Sets for deduplication
		const dbRouteKeys = new Set(dbRoutes.map(getRouteKey));
		const ztRouteKeys = new Set(ztControllerRoutes.map(getRouteKey));

		// Create maps after deduplication
		const existingRouteMap = new Map(
			Array.from(dbRouteKeys).map((key) => {
				const route = dbRoutes.find((r) => getRouteKey(r) === key);
				return [key, route!];
			}),
		);

		const newRouteMap = new Map(
			Array.from(ztRouteKeys).map((key) => {
				const route = ztControllerRoutes.find((r) => getRouteKey(r) === key);
				return [key, route!];
			}),
		);

		// Find routes to create, update, and delete
		const routesToCreate: RoutesEntity[] = [];
		const routesToUpdate: RoutesEntity[] = [];
		const routesToDelete: string[] = [];

		// Self-heal: collapse duplicate DB rows that share the same key (target|via).
		// The controller is the source of truth and never holds duplicates, so any
		// extra DB row is stale and must be deleted. dbRoutes is ordered note-first
		// above, so keeping the first occurrence per key preserves any user note.
		const seenKeys = new Set<string>();
		for (const route of dbRoutes) {
			const key = getRouteKey(route);
			if (seenKeys.has(key)) {
				if (route.id) routesToDelete.push(route.id);
			} else {
				seenKeys.add(key);
			}
		}

		// Find routes to create or update
		for (const [key, ztRoute] of newRouteMap) {
			const existingRoute = existingRouteMap.get(key);
			if (!existingRoute) {
				// Only add if we haven't seen this route before
				if (!routesToCreate.some((r) => getRouteKey(r) === key)) {
					routesToCreate.push(ztRoute);
				}
			} else if (hasRouteChanged(existingRoute, ztRoute)) {
				// Only add if we haven't seen this route before
				if (!routesToUpdate.some((r) => getRouteKey(r) === key)) {
					routesToUpdate.push({
						...ztRoute,
						id: existingRoute.id,
					});
				}
			}
		}

		// Find routes to delete (routes in DB that don't exist in ZT anymore)
		const seenDeleteKeys = new Set<string>();
		for (const [key, dbRoute] of existingRouteMap) {
			if (!newRouteMap.has(key) && !seenDeleteKeys.has(dbRoute.id)) {
				// A changed gateway looks like one route removed and one added for the same
				// target. Update the row instead, so the route keeps its id and note.
				const changedIndex = routesToCreate.findIndex((r) => r.target === dbRoute.target);
				if (changedIndex !== -1) {
					const [changedRoute] = routesToCreate.splice(changedIndex, 1);
					routesToUpdate.push({ ...changedRoute, id: dbRoute.id });
					continue;
				}
				routesToDelete.push(dbRoute.id);
				seenDeleteKeys.add(dbRoute.id);
			}
		}

		// Only proceed if there are changes to make
		if (
			routesToCreate.length === 0 &&
			routesToUpdate.length === 0 &&
			routesToDelete.length === 0
		) {
			return networkFromDatabase;
		}

		// Perform all database operations in a transaction
		const updatedNetwork = await prisma.$transaction(async (tx) => {
			// Create new routes. Re-read the current keys inside the transaction so a
			// route inserted by a prior/concurrent sync (after our snapshot was taken)
			// is never inserted twice. `skipDuplicates` is the hard DB backstop: a
			// unique index covers routes that have a `via`, and a partial unique index
			// covers LAN routes (via IS NULL) — together they cover every route.
			if (routesToCreate.length > 0) {
				const currentKeys = new Set(
					(
						await tx.routes.findMany({
							where: { networkId },
							select: { target: true, via: true },
						})
					).map(getRouteKey),
				);
				const freshRoutes = routesToCreate.filter(
					(r) => !currentKeys.has(getRouteKey(r)),
				);
				if (freshRoutes.length > 0) {
					await tx.routes.createMany({
						data: freshRoutes.map((route) => ({
							networkId: networkId,
							target: route.target,
							via: route.via || null,
						})),
						skipDuplicates: true,
					});
				}
			}

			// Update existing routes
			for (const route of routesToUpdate) {
				await tx.routes.update({
					where: { id: route.id },
					data: {
						target: route.target,
						via: route.via || null,
					},
				});
			}

			// Delete removed routes
			if (routesToDelete.length > 0) {
				await tx.routes.deleteMany({
					where: {
						id: {
							in: Array.from(routesToDelete),
						},
					},
				});
			}

			// Fetch and return the updated network
			return tx.network.findUnique({
				where: { nwid: networkId },
				include: {
					organization: true,
					routes: true,
				},
			});
		});
		return updatedNetwork;
	} catch (error) {
		console.error("Error syncing network routes:", error);
	}
};

// The frontend fires several getNetworkById calls at once (multiple components,
// each invalidating + refetching), so route syncs for the same network can run
// concurrently and each mirror the same controller route — the source of the
// transient duplicate rows. Serialize them per network: concurrent callers share
// a single in-flight sync instead of racing. Single-process, same pattern as the
// member reconcile guard.
const inFlightRouteSyncs = new Map<string, ReturnType<typeof syncNetworkRoutes>>();

export const syncNetworkRoutesOnce = (
	params: SyncRoutesParams,
): ReturnType<typeof syncNetworkRoutes> => {
	const existing = inFlightRouteSyncs.get(params.networkId);
	if (existing) return existing;
	const run = syncNetworkRoutes(params).finally(() => {
		inFlightRouteSyncs.delete(params.networkId);
	});
	inFlightRouteSyncs.set(params.networkId, run);
	return run;
};

// Helper function to generate a unique key for a route
const getRouteKey = (route: RoutesEntity): string => {
	return `${route.target}-${route.via || "null"}`;
};

// Helper function to check if a route has changed
const hasRouteChanged = (dbRoute: RoutesEntity, ztRoute: RoutesEntity): boolean => {
	return dbRoute.target !== ztRoute.target || dbRoute.via !== (ztRoute.via || null);
};
