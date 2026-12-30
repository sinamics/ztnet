import { useRouter } from "next/router";
import { toast } from "react-hot-toast";
import { api } from "~/utils/api";
import { networkByIdInput } from "~/utils/networkQueryInput";
import CardComponent from "./privatePublic";
import { useTranslations } from "next-intl";
import { useTrpcApiErrorHandler } from "~/hooks/useTrpcApiHandler";

interface IProp {
	central?: boolean;
	organizationId?: string;
}

export const NetworkPrivatePublic = ({ central = false, organizationId }: IProp) => {
	const t = useTranslations();

	const handleApiError = useTrpcApiErrorHandler();

	const { query } = useRouter();
	const utils = api.useUtils();
	const input = networkByIdInput(query.id as string, central);
	const { data: networkByIdQuery, isPending: isLoading } =
		api.network.getNetworkById.useQuery(input, { enabled: !!query.id });
	const { mutate: privatePublicNetwork } = api.network.privatePublicNetwork.useMutation({
		onError: handleApiError,
	});
	const privateHandler = (privateNetwork: boolean) => {
		privatePublicNetwork(
			{
				updateParams: { private: privateNetwork },
				organizationId,
				nwid: query.id as string,
				central,
			},
			{
				onSuccess: () => {
					// Change only this field: the answer lacks parts of the page, such as
					// the description and the member counts.
					utils.network.getNetworkById.setData(
						input,
						(old) =>
							old &&
							({
								...old,
								network: { ...old.network, private: privateNetwork },
							} as typeof old),
					);
					void utils.network.getNetworkById.invalidate(input);

					toast.success(
						t("networkById.privatePublicSwitch.accessControllMessage", {
							authType: privateNetwork ? "private" : "public",
						}),
						{ icon: "⚠️" },
					);
				},
			},
		);
	};
	const { network } = networkByIdQuery || {};
	if (isLoading) return <div>{t("networkById.loading")}</div>;

	return (
		<div className="flex gap-3">
			<CardComponent
				onClick={() => privateHandler(true)}
				faded={!network.private}
				title={t("networkById.privatePublicSwitch.privateCardTitle")}
				rootClassName="flex-1 sm:min-w-min transition ease-in-out delay-150 hover:-translate-y-1 border border-success border-2 rounded-md solid cursor-pointer bg-transparent text-inherit  "
				iconClassName="text-green-500"
				content={t("networkById.privatePublicSwitch.privateCardContent")}
			/>
			<CardComponent
				onClick={() => privateHandler(false)}
				faded={network.private}
				title={t("networkById.privatePublicSwitch.publicCardTitle")}
				rootClassName="flex-1 transition ease-in-out delay-150 hover:-translate-y-1 border border-red-500 border-2 rounded-md solid cursor-pointer bg-transparent text-inherit"
				iconClassName="text-warning"
				content={t("networkById.privatePublicSwitch.publicCardContent")}
			/>
		</div>
	);
};
