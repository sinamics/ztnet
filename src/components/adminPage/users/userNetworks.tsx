import { useState } from "react";
import type { User } from "@prisma/client";
import { useTranslations } from "next-intl";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { api } from "~/utils/api";
import NetworkRecipientSelect from "./networkRecipientSelect";

interface Iprops {
	user: Partial<User>;
}

/** Lists the personal networks of a user and lets the admin give them to someone else. */
const UserNetworks = ({ user }: Iprops) => {
	const t = useTranslations("admin.users.users.userOptionModal.networks");
	const b = useTranslations("commonButtons");

	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const [selected, setSelected] = useState<string[]>([]);
	const [toUserId, setToUserId] = useState("");
	const [confirming, setConfirming] = useState(false);

	const utils = api.useUtils();
	const { data: networks } = api.admin.getUserNetworks.useQuery({ userId: user.id });

	const reset = () => {
		setSelected([]);
		setToUserId("");
		setConfirming(false);
	};

	const { mutate: transferNetworks, isPending } = api.admin.transferNetworks.useMutation({
		onError: handleApiError,
		onSuccess: handleApiSuccess({
			actions: [
				reset,
				() => utils.admin.getUserNetworks.invalidate(),
				() => utils.admin.getUser.invalidate(),
				() => utils.admin.getUsers.invalidate(),
				// The admin may be the old or the new owner.
				() => utils.network.getUserNetworks.invalidate(),
			],
			toastMessage: t("success"),
		}),
	});

	if (!networks?.length) return null;

	const allSelected = selected.length === networks.length;
	const toggle = (nwid: string) =>
		setSelected((prev) =>
			prev.includes(nwid) ? prev.filter((id) => id !== nwid) : [...prev, nwid],
		);

	return (
		<div className="space-y-2">
			<div>
				<header className="text-sm">{t("title")}</header>
				<p className="text-xs text-gray-500">{t("description")}</p>
			</div>
			<label className="flex cursor-pointer items-center gap-2 text-sm">
				<input
					type="checkbox"
					className="checkbox checkbox-primary checkbox-sm"
					checked={allSelected}
					disabled={confirming}
					onChange={() => setSelected(allSelected ? [] : networks.map((nw) => nw.nwid))}
				/>
				{t("selectAll")}
			</label>
			<ul className="custom-scrollbar max-h-48 divide-y divide-gray-500/30 overflow-auto rounded-md border border-gray-500/30 text-sm">
				{networks.map(({ nwid, name, memberCount }) => (
					<li key={nwid}>
						<label className="flex cursor-pointer items-center gap-3 px-3 py-2">
							<input
								type="checkbox"
								className="checkbox checkbox-primary checkbox-sm"
								checked={selected.includes(nwid)}
								disabled={confirming}
								onChange={() => toggle(nwid)}
							/>
							<span className="flex-1 truncate">{name || nwid}</span>
							<span className="font-mono text-xs text-gray-500">{nwid}</span>
							<span className="w-24 text-right text-xs text-gray-500">
								{t("members", { count: memberCount })}
							</span>
						</label>
					</li>
				))}
			</ul>
			<div className="flex flex-wrap items-center gap-3">
				<NetworkRecipientSelect
					userId={user.id}
					value={toUserId}
					onChange={setToUserId}
					disabled={confirming}
				/>
				{confirming ? null : (
					<button
						type="button"
						disabled={selected.length === 0 || !toUserId}
						onClick={() => setConfirming(true)}
						className="btn btn-primary btn-sm"
					>
						{t("transfer")}
					</button>
				)}
			</div>
			{confirming ? (
				<div className="space-y-3">
					<p className="text-sm text-red-600">
						{t.rich("warning", {
							user: user.name,
							strong: (children) => <strong>{children}</strong>,
						})}
					</p>
					<div className="flex gap-5">
						<button
							type="button"
							disabled={isPending}
							onClick={() =>
								transferNetworks({ fromUserId: user.id, toUserId, nwids: selected })
							}
							className="btn btn-error btn-sm w-2/6"
						>
							{b("imSure")}
						</button>
						<button
							type="button"
							disabled={isPending}
							onClick={() => setConfirming(false)}
							className="btn btn-sm w-2/6"
						>
							{b("cancel")}
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
};

export default UserNetworks;
