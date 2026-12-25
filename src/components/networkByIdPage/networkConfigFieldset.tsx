import { type ReactNode } from "react";
import { useRouter } from "next/router";
import cn from "classnames";
import { api } from "~/utils/api";

// What the current user's organization role allows on this network. Personal and central
// networks allow everything; the server enforces it too.
export const useNetworkPermissions = (central = false) => {
	const { query } = useRouter();
	const { data } = api.network.getNetworkById.useQuery(
		{ nwid: query.id as string, central },
		{ enabled: !!query.id },
	);
	return {
		// Routes, DNS, IP assignment and flow rules
		canChangeNetworkConfig: data?.canChangeNetworkConfig ?? true,
		// Everything else on the network and its members, needs the USER role
		canManageNetwork: data?.canManageNetwork ?? true,
		// Authorize and rename members, needs the AUTHORIZE_ONLY role
		canAuthorizeMembers: data?.canAuthorizeMembers ?? true,
	};
};

export const useCanChangeNetworkConfig = (central = false) =>
	useNetworkPermissions(central).canChangeNetworkConfig;

interface IProps {
	central?: boolean;
	className?: string;
	children: ReactNode;
}

const PermissionFieldset = ({
	allowed,
	className,
	children,
}: Omit<IProps, "central"> & { allowed: boolean }) => (
	<fieldset
		disabled={!allowed}
		className={cn("min-w-0", className, { "pointer-events-none opacity-60": !allowed })}
	>
		{children}
	</fieldset>
);

// Disables every control inside for users below the organization's network configuration role
export const NetworkConfigFieldset = ({ central = false, children }: IProps) => {
	const { canChangeNetworkConfig } = useNetworkPermissions(central);
	return (
		<PermissionFieldset allowed={canChangeNetworkConfig}>{children}</PermissionFieldset>
	);
};

// Disables every control inside for users below the USER role
export const NetworkManageFieldset = ({
	central = false,
	className,
	children,
}: IProps) => {
	const { canManageNetwork } = useNetworkPermissions(central);
	return (
		<PermissionFieldset allowed={canManageNetwork} className={className}>
			{children}
		</PermissionFieldset>
	);
};
