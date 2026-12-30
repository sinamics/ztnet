import { useEffect, useState } from "react";
import EditIcon from "~/icons/edit";
import Input from "~/components/elements/input";
import toast from "react-hot-toast";
import { useRouter } from "next/router";
import { useTranslations } from "next-intl";
import { api } from "~/utils/api";
import { networkByIdInput } from "~/utils/networkQueryInput";
import { useTrpcApiErrorHandler } from "~/hooks/useTrpcApiHandler";
import { useNetworkPermissions } from "~/components/networkByIdPage/networkConfigFieldset";

interface IProp {
	central?: boolean;
	organizationId?: string;
}

const NetworkName = ({ central = false, organizationId }: IProp) => {
	const t = useTranslations("networkById");
	const m = useTranslations("commonToast");

	const handleApiError = useTrpcApiErrorHandler();
	const utils = api.useUtils();
	const { canManageNetwork } = useNetworkPermissions(central);

	const [state, setState] = useState({
		editNetworkName: false,
		networkName: "",
	});

	const { query } = useRouter();
	const input = networkByIdInput(query.id as string, central);
	const {
		data: networkById,
		isPending: loadingNetwork,
		error: errorNetwork,
	} = api.network.getNetworkById.useQuery(input);

	useEffect(() => {
		setState((prev) => ({
			...prev,
			networkName: networkById?.network?.name,
		}));
	}, [networkById?.network?.name]);

	const { mutate: updateNetworkName } = api.network.networkName.useMutation({
		// Waits for the new name, so the old one does not show in between.
		onSuccess: () => utils.network.getNetworkById.invalidate(input),
		onError: handleApiError,
	});
	const changeNameHandler = (e: React.ChangeEvent<HTMLFormElement>) => {
		e.preventDefault();
		updateNetworkName(
			{
				nwid: networkById?.network?.id,
				central,
				organizationId,
				updateParams: { name: state?.networkName },
			},
			{
				onSuccess: () => {
					setState({ ...state, editNetworkName: false });
					toast.success(m("updatedSuccessfully"));
				},
			},
		);
	};
	const eventHandler = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
		setState({ ...state, [e.target.name]: e.target.value });
	};

	if (loadingNetwork) {
		// add loading progress bar to center of page, vertially and horizontally
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">
					<progress className="progress progress-primary w-56"></progress>
				</h1>
			</div>
		);
	}
	if (errorNetwork) {
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">{errorNetwork.message}</h1>
				<ul className="list-disc">
					<li>{t("errorSteps.step1")}</li>
					<li>{t("errorSteps.step2")}</li>
				</ul>
			</div>
		);
	}

	const { network } = networkById || {};
	return (
		<div className="flex flex-col justify-between sm:flex-row sm:items-baseline sm:gap-4">
			<span className="shrink-0 font-medium">{t("networkName")}</span>
			<span className="flex min-w-0 items-center gap-2">
				{state.editNetworkName ? (
					<form onSubmit={changeNameHandler}>
						<Input
							focus
							useTooltip
							name="networkName"
							onChange={eventHandler}
							defaultValue={network?.name}
							type="text"
							placeholder={network?.name}
							className="input-bordered input-primary input-xs"
						/>
					</form>
				) : (
					<span className="min-w-0 break-words text-2xl font-bold sm:text-right">
						{network?.name}
					</span>
				)}
				{canManageNetwork ? (
					<EditIcon
						data-testid="changeNetworkName"
						className="hover:text-opacity-50"
						onClick={() =>
							setState({
								// Drop what an earlier, abandoned edit left behind.
								networkName: network?.name,
								editNetworkName: !state.editNetworkName,
							})
						}
					/>
				) : null}
			</span>
		</div>
	);
};

export default NetworkName;
