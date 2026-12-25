import { useTranslations } from "next-intl";
import { api } from "~/utils/api";

interface Iprops {
	/** The current owner, left out of the list. */
	userId: string;
	value: string;
	onChange: (userId: string) => void;
	disabled?: boolean;
}

const NetworkRecipientSelect = ({ userId, value, onChange, disabled }: Iprops) => {
	const t = useTranslations("admin.users.users.userOptionModal.networks");
	const { data: users } = api.admin.getUsers.useQuery({ isAdmin: false });

	return (
		<select
			aria-label={t("newOwner")}
			value={value}
			disabled={disabled}
			onChange={(e) => onChange(e.target.value)}
			className="select select-sm select-bordered select-ghost w-full max-w-xs"
		>
			<option value="" disabled>
				{t("selectNewOwner")}
			</option>
			{users
				?.filter((user) => user.id !== userId && user.isActive)
				.map((user) => (
					<option key={user.id} value={user.id}>
						{user.name} ({user.email})
					</option>
				))}
		</select>
	);
};

export default NetworkRecipientSelect;
