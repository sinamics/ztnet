import { useTranslations } from "next-intl";
import { RelativeTime } from "~/components/shared/relativeTime";
import type { MemberEntity } from "~/types/local/member";
import { isCentralMemberOnline } from "~/utils/memberStatus";
import { ConnectionStatus } from "../constants";

interface Props {
	original: MemberEntity;
	central: boolean;
}

const cursorStyle = { cursor: "pointer" };

/**
 * Connection status. Central networks show ONLINE/offline from a 5-minute
 * lastSeen window; local controllers distinguish Controller / Relayed /
 * Direct (LAN/WAN, with peer version) / Offline.
 */
export const ConnectionStatusCell = ({ original, central }: Props) => {
	const c = useTranslations("commonTable");
	const lastSeen = new Date(original?.lastSeen);

	const offline = (
		<span
			style={cursorStyle}
			className="text-error space-x-1 text-sm"
			title={c("header.conStatus.userOffline")}
		>
			<span>{c("header.conStatus.offline")}</span>
			<span>
				<RelativeTime date={lastSeen} style="short" title={lastSeen.toString()} />
			</span>
		</span>
	);

	if (central) {
		if (isCentralMemberOnline(original)) {
			return (
				<span
					style={cursorStyle}
					className="text-success text-sm"
					title={c("header.conStatus.userOnline")}
				>
					{c("header.conStatus.online")}
				</span>
			);
		}
		return offline;
	}

	if (original.conStatus === ConnectionStatus.Controller) {
		return (
			<span
				style={cursorStyle}
				className="cursor-pointer text-warning text-sm"
				title={c("header.conStatus.controller")}
			>
				{c("header.conStatus.controller")}
			</span>
		);
	}

	if (original.conStatus === ConnectionStatus.Relayed) {
		return (
			<span
				style={cursorStyle}
				className="cursor-pointer text-warning text-sm"
				title={c("header.conStatus.toolTip")}
			>
				{c("header.conStatus.relayed")}
			</span>
		);
	}

	if (
		original.conStatus === ConnectionStatus.DirectLAN ||
		original.conStatus === ConnectionStatus.DirectWAN
	) {
		const directTitle =
			original.conStatus === ConnectionStatus.DirectLAN
				? c("header.conStatus.directLan")
				: c("header.conStatus.directWan");
		const versionInfo =
			original.peers?.version && original.peers.version !== "-1.-1.-1"
				? ` (v${original.peers.version})`
				: "";

		return (
			<div style={cursorStyle} className="text-success text-sm" title={directTitle}>
				{c("header.conStatus.direct", { version: versionInfo })}{" "}
			</div>
		);
	}

	return offline;
};
