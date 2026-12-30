import { useRouter } from "next/router";
import { useRef, useState, type ReactElement } from "react";
import { LayoutAuthenticated } from "~/components/layouts/layout";
import { NetworkRoutes } from "~/components/networkByIdPage/networkRoutes/networkRoutes";
import { NetworkMembersTable } from "~/components/networkByIdPage/table/members/NetworkMembersTable";
import { useNetworkSocketStore } from "~/hooks/useNetworkMembersSocket";
import { api } from "~/utils/api";
import { networkByIdInput } from "~/utils/networkQueryInput";
import { NetworkIpAssignment } from "~/components/networkByIdPage/networkIpAssignments";
import { NetworkPrivatePublic } from "~/components/networkByIdPage/networkPrivatePublic";
import { AddMemberById } from "~/components/networkByIdPage/addMemberById";
import { CopyToClipboard } from "react-copy-to-clipboard";
import CopyIcon from "~/icons/copy";
import toast from "react-hot-toast";
import { DeletedNetworkMembersTable } from "~/components/networkByIdPage/table/members/DeletedMembersTable";
import { useModalStore } from "~/utils/store";
import { NetworkFlowRules } from "~/components/networkByIdPage/networkFlowRules";
import { NetworkDns } from "~/components/networkByIdPage/networkDns";
import { NetworkMulticast } from "~/components/networkByIdPage/networkMulticast";
import cn from "classnames";
import NetworkHelpText from "~/components/networkByIdPage/networkHelp";
import { InviteMemberByMail } from "~/components/networkByIdPage/inviteMemberbyMail";
import { useTranslations } from "next-intl";
import NetworkName from "~/components/networkByIdPage/networkName";
import NetworkNameBar from "~/components/networkByIdPage/networkNameBar";
import NetworkDescription from "~/components/networkByIdPage/networkDescription";
import { NetworkNotesButton } from "~/components/notes/networkNotes";
import Head from "next/head";
import { getServerSideProps } from "~/server/getServerSideProps";
import useOrganizationWebsocket from "~/hooks/useOrganizationWebsocket";
import { useTrpcApiErrorHandler } from "~/hooks/useTrpcApiHandler";
import NetworkLoadingSkeleton from "~/components/shared/networkLoadingSkeleton";
import NetworkQrCode from "~/components/networkByIdPage/networkQrCode";
import { NetworkMemberStatusLog } from "~/components/memberStatusLog/networkMemberStatusLog";

const HeadSection = ({ title }: { title: string }) => (
	<Head>
		<title>{title}</title>
		<meta property="og:title" content={title} key={title} />
		<meta name="robots" content="noindex, nofollow" />
	</Head>
);

type OrganizationId = {
	id: string;
};
interface IProps {
	orgIds: OrganizationId[];
}

const NetworkPage = ({ orgIds }: IProps) => {
	const t = useTranslations();
	const networkNameRef = useRef<HTMLDivElement>(null);

	const [state, setState] = useState({
		viewZombieTable: false,
		viewPermanentlyDeletedTable: false,
		isDebug: false,
	});

	useOrganizationWebsocket(orgIds);

	const callModal = useModalStore((state) => state.callModal);
	const { query, push: router } = useRouter();

	const { data: globalOptions } = api.settings.getAllOptions.useQuery();
	// Live socket state (published by the member table's socket) drives the
	// fallback poll rate below.
	const socketConnected = useNetworkSocketStore((s) => s.connected);

	const handleApiError = useTrpcApiErrorHandler();
	const { mutate: deleteNetwork } = api.network.deleteNetwork.useMutation({
		onError: handleApiError,
	});
	const {
		data: networkById,
		isPending: loadingNetwork,
		error: errorNetwork,
	} = api.network.getNetworkById.useQuery(
		networkByIdInput(query.id as string),
		// The WebSocket is the primary update path (it invalidates this query on
		// change); poll only as a fallback — slow while connected, faster when not.
		{ enabled: !!query.id, refetchInterval: socketConnected ? 60000 : 20000 },
	);
	const { network, memberCount = 0 } = networkById || {};
	const pageTitle = `${globalOptions?.siteName} - ${network?.name}`;
	if (errorNetwork) {
		return (
			<>
				<HeadSection title={`${globalOptions?.siteName}`} />
				<div className="flex flex-col items-center justify-center">
					<h1 className="text-center text-2xl font-semibold">{errorNetwork.message}</h1>
					<ul className="list-disc">
						<li>{t("networkById.errorSteps.step1")}</li>
						<li>{t("networkById.errorSteps.step2")}</li>
					</ul>
					<div className="divider mx-auto flex px-4 py-4 text-sm sm:w-4/5 sm:px-10 md:text-base">
						{t("networkById.networkActions")}
					</div>
					<div className="mx-auto px-4 py-4 text-sm sm:w-4/5 sm:px-10 md:flex-row md:text-base">
						<div className="flex items-end md:justify-end">
							<button
								onClick={() =>
									callModal({
										title: `${t("commonButtons.deleteNetwork")}: ${query.id as string}`,
										description: t("networkById.deleteNetwork.description"),
										yesAction: () => {
											deleteNetwork(
												{ nwid: query.id as string },
												{ onSuccess: () => void router("/network") },
											);
										},
									})
								}
								className="btn btn-error btn-outline btn-wide"
							>
								{t("commonButtons.deleteNetwork")}
							</button>
						</div>
					</div>
				</div>
			</>
		);
	}
	if (loadingNetwork) {
		const pageTitleLoading = `${globalOptions?.siteName}`;
		// add loading progress bar to center of page, vertially and horizontally
		return (
			<>
				<HeadSection title={pageTitleLoading} />
				<NetworkLoadingSkeleton className="w-5/6" />
			</>
		);
	}

	return (
		<div className="isolate animate-fadeIn">
			<HeadSection title={pageTitle} />
			<NetworkNameBar
				name={network?.name}
				nwid={network?.nwid}
				headingRef={networkNameRef}
			/>
			<div className="mx-auto py-10 px-4 text-sm sm:px-10 md:text-base">
				<div className="grid grid-cols-1 xl:grid-cols-[1fr,auto,1fr] gap-10">
					<div className="flex flex-col space-y-3 sm:space-y-0">
						<div ref={networkNameRef}>
							<NetworkName />
						</div>
						<div className="flex flex-col justify-between sm:flex-row">
							<span className="font-semibold">{t("networkById.networkId")}</span>
							<span className="relative flex items-center gap-2">
								<CopyToClipboard
									text={network?.nwid}
									onCopy={() =>
										toast.success(
											t("commonToast.copyToClipboard.success", {
												element: network?.nwid,
											}),
											{
												id: "copyNwid",
											},
										)
									}
									title={t("commonToast.copyToClipboard.title")}
								>
									<div className="flex cursor-pointer items-center gap-2">
										{network?.nwid}
										<CopyIcon />
									</div>
								</CopyToClipboard>
							</span>
						</div>
						<div className="flex flex-col justify-between py-1 sm:flex-row">
							<span className="font-medium">{t("notes.label")}</span>
							<NetworkNotesButton nwid={network?.nwid} name={network?.name} />
						</div>
						<NetworkDescription />
					</div>
					<div className="cursor-pointer">
						<NetworkQrCode networkId={network?.nwid} />
					</div>
					<div>
						<NetworkPrivatePublic />
					</div>
				</div>
			</div>
			<div className="mx-auto flex px-4 text-sm sm:px-10 md:text-base">
				<div className="hidden lg:flex flex-col justify-between space-y-3 whitespace-nowrap lg:flex-row lg:space-x-3 lg:space-y-0">
					<div>
						<span className="text-muted font-medium">
							{t("networkById.networkStart")}
						</span>{" "}
						<span
							className={cn("badge badge-lg rounded-md", {
								"badge-accent": network?.ipAssignmentPools[0]?.ipRangeStart,
							})}
						>
							{network?.ipAssignmentPools[0]?.ipRangeStart || t("networkById.notSet")}
						</span>
					</div>
					<div>
						<span className="text-muted font-medium">{t("networkById.networkEnd")}</span>{" "}
						<span
							className={cn("badge badge-lg rounded-md", {
								"badge-accent": network?.ipAssignmentPools[0]?.ipRangeEnd,
							})}
						>
							{network?.ipAssignmentPools[0]?.ipRangeEnd || t("networkById.notSet")}
						</span>
					</div>
					<div>
						<span className="text-muted font-medium">{t("networkById.networkCidr")}</span>{" "}
						<span
							className={cn("badge badge-lg rounded-md", {
								"badge-accent": network?.routes[0]?.target,
							})}
						>
							{network?.routes[0]?.target || t("networkById.notSet")}
						</span>
					</div>
				</div>
			</div>
			<div className="divider mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				{t("networkById.networkSettings")}
			</div>
			<div className="mx-auto grid grid-cols-1 space-y-3 px-4 py-4 text-sm sm:px-10 md:text-base 2xl-:grid 2xl-:space-y-3 2xl:flex 2xl:space-y-0">
				{/* Ipv4 assignment  */}
				<div className="w-6/6 2xl-:w-full 2xl:w-3/6">
					<NetworkIpAssignment />
				</div>

				<div className="divider col-start-2 hidden lg:divider-horizontal 2xl-:hidden 2xl:inline-flex" />

				{/* Manged routes section */}
				<div className="w-6/6 2xl-:w-full 2xl:w-3/6 ">
					<NetworkRoutes central={false} />
				</div>
			</div>
			<div className="mx-auto grid grid-cols-1 space-y-3 px-4 py-4 text-sm sm:px-10 md:text-base 2xl-:grid 2xl-:space-y-3 2xl:flex 2xl:space-y-0">
				{/* Ipv4 assignment  */}
				<div className="w-6/6 2xl-:w-full 2xl:w-3/6">
					<NetworkDns />
				</div>

				<div className="divider col-start-2 hidden lg:divider-horizontal 2xl-:hidden 2xl:inline-flex" />

				{/* Manged broadcast section */}
				<div className="w-6/6 2xl-:w-full 2xl:w-3/6">
					<NetworkMulticast />
				</div>
			</div>
			<div className="divider mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				{t("networkById.networkMembers")}
			</div>
			<div className="mx-auto w-full px-4 py-4 text-sm sm:px-10 md:text-base">
				{memberCount ? (
					<div className="membersTable-wrapper">
						<NetworkMembersTable nwid={network.nwid} central={false} />
					</div>
				) : (
					<div role="alert" className="alert">
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
							className="stroke-info shrink-0 w-6 h-6"
						>
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth="2"
								d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
							></path>
						</svg>
						<div className="w-full space-y-5 font-medium tracking-wide">
							<div className="w-full flex justify-center">
								<p>{t("networkById.noMembersInformation.title")}</p>
							</div>
							<div>
								<div className="w-full flex justify-center">
									<p>{t("networkById.noMembersInformation.installZerotier")}</p>
								</div>
								<div className="w-full flex justify-center">
									<CopyToClipboard
										text="curl -s https://install.zerotier.com | sudo bash"
										onCopy={() =>
											toast.success(
												t("commonToast.copyToClipboard.success", { element: "" }),
												{
													id: "copyNwid",
												},
											)
										}
										title={t("commonToast.copyToClipboard.title")}
									>
										<div className="flex cursor-pointer items-center gap-2">
											<kbd className="kbd kbd-md">
												curl -s https://install.zerotier.com | sudo bash
											</kbd>
											<CopyIcon />
										</div>
									</CopyToClipboard>
								</div>
							</div>
							<div>
								<div className="w-full flex justify-center">
									<p>{t("networkById.noMembersInformation.joinNetwork")}</p>
								</div>
								<div className="w-full flex justify-center">
									<CopyToClipboard
										text={`zerotier-cli join ${network.nwid}`}
										onCopy={() =>
											toast.success(
												t("commonToast.copyToClipboard.success", { element: "" }),
												{
													id: "copyNwid",
												},
											)
										}
										title={t("commonToast.copyToClipboard.title")}
									>
										<div className="flex cursor-pointer items-center gap-2">
											<kbd className="kbd kbd-md">zerotier-cli join {network.nwid}</kbd>
											<CopyIcon />
										</div>
									</CopyToClipboard>
								</div>
							</div>
						</div>
					</div>
				)}
			</div>
			<div className="mx-auto grid grid-cols-1 space-y-3 px-4 py-4 text-sm sm:px-10 md:text-base 2xl-:grid 2xl-:space-y-3 2xl:flex 2xl:space-y-0">
				{/* Ipv4 assignment  */}
				<div className="flex w-full flex-wrap space-x-0 space-y-5 xl:space-x-5 xl:space-y-0">
					<InviteMemberByMail />
					<AddMemberById />
				</div>
			</div>
			<div className="mx-auto w-full px-4 py-4 text-sm sm:px-10 md:text-base">
				<div className="mb-4 md:mb-0">
					{networkById?.zombieMembers?.length > 0 ? (
						<>
							<button
								onClick={() =>
									setState({
										...state,
										viewZombieTable: !state.viewZombieTable,
									})
								}
								className="btn btn-wide"
							>
								{t("networkById.deletedNetworkMembersTable.buttons.viewStashedMembers")} (
								{networkById?.zombieMembers?.length})
							</button>

							{state.viewZombieTable ? (
								<div className="membersTable-wrapper text-center">
									<DeletedNetworkMembersTable nwid={network.nwid} />
								</div>
							) : null}
						</>
					) : null}
				</div>
			</div>
			<div className="mx-auto w-full px-4 py-4 text-sm sm:px-10 md:text-base">
				{networkById?.permanentlyDeletedMembers?.length > 0 ? (
					<>
						<button
							onClick={() =>
								setState({
									...state,
									viewPermanentlyDeletedTable: !state.viewPermanentlyDeletedTable,
								})
							}
							className="btn btn-wide"
						>
							{t(
								"networkById.deletedNetworkMembersTable.buttons.viewPermanentlyDeletedMembers",
							)}{" "}
							({networkById?.permanentlyDeletedMembers?.length})
						</button>

						{state.viewPermanentlyDeletedTable ? (
							<div className="membersTable-wrapper text-center">
								<DeletedNetworkMembersTable nwid={network.nwid} permanentlyDeleted />
							</div>
						) : null}
					</>
				) : null}
			</div>
			{globalOptions?.memberStatusLogEnabled ? (
				<>
					<div className="divider mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
						{t("memberStatusLog.title")}
					</div>
					<div className="mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
						<NetworkMemberStatusLog nwid={network.nwid} />
					</div>
				</>
			) : null}
			<div className="mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				<NetworkFlowRules />
			</div>
			<div className="mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				<NetworkHelpText />
			</div>
			{/* <div className="divider mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				DEBUG
			</div>
			<div className="mx-auto px-4 py-4 text-sm sm:px-10 md:text-base space-y-8">
				<DebugMirror data={networkById?.network} title="Controler Networks" />
				<DebugMirror data={networkById?.members} title="Controler Members" />
			</div> */}

			<div className="divider mx-auto flex px-4 py-4 text-sm sm:px-10 md:text-base">
				{t("networkById.networkActions")}
			</div>
			<div className="mx-auto px-4 py-4 text-sm sm:px-10 md:flex-row md:text-base">
				<div className="flex items-end md:justify-end">
					<button
						onClick={() =>
							callModal({
								title: t.rich("networkById.deleteNetwork.title", {
									networkName: network.name,
								}),
								description: t("networkById.deleteNetwork.description"),
								yesAction: () => {
									deleteNetwork(
										{ nwid: network.nwid },
										{ onSuccess: () => void router("/network") },
									);
								},
							})
						}
						className="btn btn-error btn-outline btn-wide"
					>
						{t("commonButtons.deleteNetwork")}
					</button>
				</div>
			</div>
		</div>
	);
};

// Next.js keeps the page mounted when one network leads to another (a link, or the
// browser's back button). The key starts it afresh, so the forms never show, or
// save, what belongs to the other network.
const NetworkById = (props: IProps) => {
	const { query } = useRouter();
	return <NetworkPage key={query.id as string} {...props} />;
};

NetworkById.getLayout = function getLayout(page: ReactElement) {
	return <LayoutAuthenticated>{page}</LayoutAuthenticated>;
};

export { getServerSideProps };
export default NetworkById;
