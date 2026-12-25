import { useState } from "react";
import { useTranslations } from "next-intl";
import { useModalStore } from "~/utils/store";
import { NOTES_MAX_LENGTH } from "~/utils/notes";

interface Props {
	// Undefined while the notes are loading.
	data?: { notes: string; canEdit: boolean };
	placeholder: string;
	isSaving: boolean;
	onSave: (notes: string) => void;
}

/**
 * Free-text notes editor shown in a modal, shared by members, networks, users and
 * organizations. The server decides who can edit via `canEdit`.
 */
export const NotesEditor = ({ data, placeholder, isSaving, onSave }: Props) => {
	const t = useTranslations();
	const b = useTranslations("commonButtons");
	const closeModal = useModalStore((state) => state.closeModal);

	// Null until the user types, so a background refetch never replaces their text.
	const [draft, setDraft] = useState<string | null>(null);

	const saved = data?.notes ?? "";
	const notes = draft ?? saved;
	const canEdit = data?.canEdit ?? false;

	return (
		<div className="space-y-3 pt-3">
			<textarea
				className="textarea textarea-bordered min-h-48 w-full"
				placeholder={placeholder}
				value={notes}
				maxLength={NOTES_MAX_LENGTH}
				disabled={!data}
				readOnly={!canEdit}
				onChange={(e) => setDraft(e.target.value)}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-xs opacity-60">
					{canEdit ? `${notes.length} / ${NOTES_MAX_LENGTH}` : null}
					{data && !canEdit ? t("networkById.networkMembersTable.notesReadOnly") : null}
				</span>
				<div className="flex gap-2">
					<button type="button" className="btn btn-sm" onClick={() => closeModal?.()}>
						{b(canEdit ? "cancel" : "close")}
					</button>
					{canEdit ? (
						<button
							type="button"
							className="btn btn-primary btn-sm"
							disabled={isSaving || notes === saved}
							onClick={() => onSave(notes)}
						>
							{b("save")}
						</button>
					) : null}
				</div>
			</div>
		</div>
	);
};
