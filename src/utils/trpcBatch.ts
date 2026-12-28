/**
 * The most calls one tRPC request may carry. The client splits a larger batch,
 * and the server answers one with a 400.
 */
export const MAX_TRPC_BATCH_SIZE = 20;
