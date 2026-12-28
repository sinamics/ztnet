import { createNextApiHandler } from "@trpc/server/adapters/next";

import { env } from "~/env.mjs";
import { createTRPCContext } from "~/server/api/trpc";
import { appRouter } from "~/server/api/root";
import { MAX_TRPC_BATCH_SIZE } from "~/utils/trpcBatch";

// export API handler
export default createNextApiHandler({
	router: appRouter,
	createContext: createTRPCContext,
	maxBatchSize: MAX_TRPC_BATCH_SIZE,
	onError:
		env.NODE_ENV === "development"
			? ({ path, error }) => {
					console.error(`❌ tRPC failed on ${path ?? "<no-path>"}: ${error.message}`);
				}
			: undefined,
});
