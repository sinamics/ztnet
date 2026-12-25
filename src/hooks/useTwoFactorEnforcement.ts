import { useRouter } from "next/router";
import { useEffect } from "react";
import { api } from "~/utils/api";

/**
 * Sends the user to the setup page when two factor authentication becomes
 * required while a page is open. Page loads are redirected by the server.
 */
export const useTwoFactorEnforcement = () => {
	const { data: me } = api.auth.me.useQuery();
	const { replace } = useRouter();
	const setupRequired = me?.twoFactorSetupRequired ?? false;

	useEffect(() => {
		if (setupRequired) void replace("/auth/two-factor-required");
	}, [setupRequired, replace]);
};
