import { useTranslations } from "next-intl";
import { NotesButton } from "~/components/notes/notesButton";
import { NotesEditor } from "~/components/notes/notesEditor";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const NetworkNotesModal = ({ nwid }: { nwid: string }) => {
	const t = useTranslations("notes");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();
	const closeModal = useModalStore((state) => state.closeModal);
	const utils = api.useUtils();

	const { data } = api.notes.getNetworkNotes.useQuery({ nwid });
	const { mutate: save, isPending } = api.notes.updateNetworkNotes.useMutation({
		onSuccess: handleApiSuccess({
			actions: [
				() => void utils.notes.getNetworkNotes.invalidate({ nwid }),
				() => closeModal?.(),
			],
		}),
		onError: handleApiError,
	});

	return (
		<NotesEditor
			data={data}
			placeholder={t("networkPlaceholder")}
			isSaving={isPending}
			onSave={(notes) => save({ nwid, notes })}
		/>
	);
};

interface Props {
	nwid: string;
	name?: string;
}

/** Notes button of a network. Disabled for READ_ONLY users, who cannot see the notes. */
export const NetworkNotesButton = ({ nwid, name }: Props) => {
	const t = useTranslations("notes");
	const callModal = useModalStore((state) => state.callModal);
	const { data } = api.notes.getNetworkNotes.useQuery({ nwid }, { enabled: !!nwid });

	return (
		<NotesButton
			hasNotes={!!data?.notes}
			disabled={!data?.canView}
			disabledReason={data ? t("networkNoAccess") : undefined}
			onClick={() =>
				callModal({
					title: (
						<p>
							{t("networkTitle")} <span className="text-primary">{name || nwid}</span>
						</p>
					),
					rootStyle: "text-left max-w-2xl w-full",
					showButtons: false,
					content: <NetworkNotesModal nwid={nwid} />,
				})
			}
		/>
	);
};
