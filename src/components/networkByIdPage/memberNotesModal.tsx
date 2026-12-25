import { useTranslations } from "next-intl";
import { NotesEditor } from "~/components/notes/notesEditor";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";

interface Props {
	nwid: string;
	memberId: string;
}

/**
 * Free-text notes for a single network member. READ_ONLY users cannot see them;
 * USER and above can read and edit them (the server decides via `canEdit`).
 */
export const MemberNotesModal = ({ nwid, memberId }: Props) => {
	const t = useTranslations();
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();
	const closeModal = useModalStore((state) => state.closeModal);
	const utils = api.useUtils();

	const { data } = api.networkMember.getMemberNotes.useQuery({ nwid, memberId });

	const { mutate: save, isPending } = api.networkMember.updateMemberNotes.useMutation({
		onSuccess: handleApiSuccess({
			actions: [
				() => void utils.networkMember.getNotedMemberIds.invalidate({ nwid }),
				() => void utils.networkMember.getMemberNotes.invalidate({ nwid, memberId }),
				() => closeModal?.(),
			],
		}),
		onError: handleApiError,
	});

	return (
		<NotesEditor
			data={data}
			placeholder={t("networkById.networkMembersTable.notesPlaceholder")}
			isSaving={isPending}
			onSave={(notes) => save({ nwid, memberId, notes })}
		/>
	);
};
