import { useTranslations } from "next-intl";
import NetworkRecipientSelect from "./networkRecipientSelect";

export type NetworksOnDelete = {
	action: "transfer" | "delete";
	transferTo: string;
};

export const isNetworksOnDeleteComplete = ({ action, transferTo }: NetworksOnDelete) =>
	action === "delete" || transferTo !== "";

interface Iprops {
	userId: string;
	networkCount: number;
	value: NetworksOnDelete;
	onChange: (value: NetworksOnDelete) => void;
}

/** Asks what should happen to the networks of a user that is about to be deleted. */
const UserNetworksOnDelete = ({ userId, networkCount, value, onChange }: Iprops) => {
	const t = useTranslations("admin.users.users.userOptionModal.networks");

	return (
		<fieldset className="my-2 space-y-2 text-sm">
			<legend>{t("deleteTitle", { count: networkCount })}</legend>
			<label className="flex cursor-pointer items-center gap-2">
				<input
					type="radio"
					name="networksOnDelete"
					className="radio radio-primary radio-sm"
					checked={value.action === "transfer"}
					onChange={() => onChange({ ...value, action: "transfer" })}
				/>
				{t("deleteTransfer")}
			</label>
			{value.action === "transfer" ? (
				<div className="pl-7">
					<NetworkRecipientSelect
						userId={userId}
						value={value.transferTo}
						onChange={(transferTo) => onChange({ ...value, transferTo })}
					/>
				</div>
			) : null}
			<label className="flex cursor-pointer items-center gap-2">
				<input
					type="radio"
					name="networksOnDelete"
					className="radio radio-error radio-sm"
					checked={value.action === "delete"}
					onChange={() => onChange({ ...value, action: "delete" })}
				/>
				{t("deletePermanently")}
			</label>
			{value.action === "delete" ? (
				<p className="pl-7 text-red-600">{t("deleteWarning")}</p>
			) : null}
		</fieldset>
	);
};

export default UserNetworksOnDelete;
