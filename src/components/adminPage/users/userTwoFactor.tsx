import { useState } from "react";
import { useTranslations } from "next-intl";
import { api } from "~/utils/api";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";

interface Iprops {
	user: { id: string; twoFactorEnabled: boolean };
}

const UserTwoFactor = ({ user }: Iprops) => {
	const t = useTranslations("admin.users.users.userOptionModal.twoFactor");
	const b = useTranslations("commonButtons");
	const [confirming, setConfirming] = useState(false);

	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const { data: me } = api.auth.me.useQuery();
	const { refetch: refetchUser } = api.admin.getUser.useQuery({ userId: user.id });
	const { refetch: refetchUsers } = api.admin.getUsers.useQuery({ isAdmin: false });

	const { mutate: resetTwoFactor, isPending } = api.admin.resetUserTwoFactor.useMutation({
		onError: handleApiError,
		onSuccess: handleApiSuccess({
			actions: [refetchUser, refetchUsers, () => setConfirming(false)],
			toastMessage: t("resetSuccess"),
		}),
	});

	// Admins manage their own two factor authentication on the account page
	const canReset = user.twoFactorEnabled && !!me && me.id !== user.id;

	return (
		<div>
			<header className="text-sm">{t("title")}</header>
			<p className="text-sm text-gray-500">
				{user.twoFactorEnabled ? t("enabled") : t("notEnabled")}
			</p>
			{canReset && !confirming ? (
				<button
					type="button"
					onClick={() => setConfirming(true)}
					className="btn btn-xs btn-warning btn-outline mt-2"
				>
					{t("resetButton")}
				</button>
			) : null}
			{canReset && confirming ? (
				<div className="mt-2 space-y-2">
					<p className="text-sm">{t("resetConfirm")}</p>
					<div className="flex gap-5">
						<button
							type="button"
							disabled={isPending}
							onClick={() => resetTwoFactor({ id: user.id })}
							className="btn btn-sm btn-warning"
						>
							{t("resetButton")}
						</button>
						<button
							type="button"
							onClick={() => setConfirming(false)}
							className="btn btn-sm"
						>
							{b("cancel")}
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
};

export default UserTwoFactor;
