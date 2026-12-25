import { useTranslations } from "next-intl";
import { NotesButton } from "~/components/notes/notesButton";
import { NotesEditor } from "~/components/notes/notesEditor";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";
import { api } from "~/utils/api";
import { useModalStore } from "~/utils/store";

const OrganizationNotesModal = ({ organizationId }: { organizationId: string }) => {
	const t = useTranslations("notes");
	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();
	const closeModal = useModalStore((state) => state.closeModal);
	const utils = api.useUtils();

	const { data } = api.notes.getOrganizationNotes.useQuery({ organizationId });
	const { mutate: save, isPending } = api.notes.updateOrganizationNotes.useMutation({
		onSuccess: handleApiSuccess({
			actions: [
				() => void utils.notes.getOrganizationNotes.invalidate({ organizationId }),
				() => closeModal?.(),
			],
		}),
		onError: handleApiError,
	});

	return (
		<NotesEditor
			data={data}
			placeholder={t("organizationPlaceholder")}
			isSaving={isPending}
			onSave={(notes) => save({ organizationId, notes })}
		/>
	);
};

interface Props {
	organizationId: string;
	name?: string;
}

/** Notes button of an organization. Disabled for READ_ONLY users, who cannot see the notes. */
export const OrganizationNotesButton = ({ organizationId, name }: Props) => {
	const t = useTranslations("notes");
	const callModal = useModalStore((state) => state.callModal);
	const { data } = api.notes.getOrganizationNotes.useQuery(
		{ organizationId },
		{ enabled: !!organizationId },
	);

	return (
		<NotesButton
			hasNotes={!!data?.notes}
			disabled={!data?.canView}
			disabledReason={data ? t("organizationNoAccess") : undefined}
			onClick={() =>
				callModal({
					title: (
						<p>
							{t("organizationTitle")}{" "}
							<span className="text-primary">{name || organizationId}</span>
						</p>
					),
					rootStyle: "text-left max-w-2xl w-full",
					showButtons: false,
					content: <OrganizationNotesModal organizationId={organizationId} />,
				})
			}
		/>
	);
};
