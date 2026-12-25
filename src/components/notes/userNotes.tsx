import { useTranslations } from "next-intl";
import { NotesButton } from "~/components/notes/notesButton";
import { NotesEditor } from "~/components/notes/notesEditor";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const UserNotesModal = ({ userId }: { userId: string }) => {
	const t = useTranslations("notes");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();
	const closeModal = useModalStore((state) => state.closeModal);
	const utils = api.useUtils();

	const { data } = api.notes.getUserNotes.useQuery({ userId });
	const { mutate: save, isPending } = api.notes.updateUserNotes.useMutation({
		onSuccess: handleApiSuccess({
			actions: [
				() => void utils.notes.getNotedUserIds.invalidate(),
				() => void utils.notes.getUserNotes.invalidate({ userId }),
				() => closeModal?.(),
			],
		}),
		onError: handleApiError,
	});

	return (
		<NotesEditor
			data={data}
			placeholder={t("userPlaceholder")}
			isSaving={isPending}
			onSave={(notes) => save({ userId, notes })}
		/>
	);
};

interface Props {
	userId: string;
	name?: string;
}

/**
 * Notes button of a panel user, for instance admins only. Disabled on the admin's
 * own account: nobody reads what the other admins wrote about them.
 */
export const UserNotesButton = ({ userId, name }: Props) => {
	const t = useTranslations("notes");
	const callModal = useModalStore((state) => state.callModal);
	const { data: me } = api.auth.me.useQuery();
	const { data: notedUserIds } = api.notes.getNotedUserIds.useQuery();
	const isOwnAccount = me?.id === userId;

	return (
		<NotesButton
			hasNotes={!!notedUserIds?.includes(userId)}
			disabled={!me || isOwnAccount}
			disabledReason={isOwnAccount ? t("userOwnAccount") : undefined}
			onClick={() =>
				callModal({
					title: (
						<p>
							{t("userTitle")} <span className="text-primary">{name || userId}</span>
						</p>
					),
					rootStyle: "text-left max-w-2xl w-full",
					showButtons: false,
					content: <UserNotesModal userId={userId} />,
				})
			}
		/>
	);
};
