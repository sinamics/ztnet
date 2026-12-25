import { useTranslations } from "next-intl";
import cn from "classnames";
import { useModalStore } from "~/utils/store";
import { MemberOptionsModal } from "~/components/networkByIdPage/memberOptionsModal";
import { MemberNotesModal } from "~/components/networkByIdPage/memberNotesModal";
import { NotesButton } from "~/components/notes/notesButton";
import { api } from "~/utils/api";
import type { MemberEntity } from "~/types/local/member";

interface Props {
	original: MemberEntity;
	central: boolean;
	organizationId?: string;
	stashDisabled?: boolean;
	onStash: (memberId: string) => void;
	onDelete: (memberId: string) => void;
}

/**
 * Row actions: opens the member options modal, and either stashes (local) or
 * permanently deletes (central) the member. Local members also get an icon-only
 * Notes button, so all the actions stay on one line.
 */
export const ActionsCell = ({
	original,
	central,
	organizationId,
	stashDisabled,
	onStash,
	onDelete,
}: Props) => {
	const b = useTranslations("commonButtons");
	const t = useTranslations();
	const callModal = useModalStore((state) => state.callModal);

	const { data: notedMembers } = api.networkMember.getNotedMemberIds.useQuery(
		{ nwid: original.nwid },
		{ enabled: !central },
	);
	const canViewNotes = notedMembers?.canView ?? false;
	const hasNotes = !!notedMembers?.memberIds.includes(original.id);

	return (
		<div
			className={
				central
					? "flex flex-wrap items-center justify-center gap-2"
					: "flex flex-nowrap items-center justify-center gap-2"
			}
		>
			<button
				onClick={() =>
					callModal({
						title: (
							<p>
								{t("networkById.networkMembersTable.optionModalTitle")}{" "}
								<span className="text-primary">{original.name || original.id}</span>
							</p>
						),
						rootStyle: "text-left max-w-4xl w-full",
						content: (
							<MemberOptionsModal
								nwid={original.nwid}
								memberId={original.id}
								central={central}
								organizationId={organizationId}
							/>
						),
					})
				}
				className="btn btn-outline btn-xs rounded-sm"
			>
				{b("options")}
			</button>
			{central ? (
				<button
					onClick={() => onDelete(original.id)}
					className="btn btn-error btn-outline btn-xs rounded-sm"
				>
					{b("delete")}
				</button>
			) : (
				<button
					onClick={() => onStash(original.id)}
					disabled={stashDisabled}
					className={cn("btn btn-outline btn-xs rounded-sm", {
						"btn-warning": !central,
						"btn-error": central,
					})}
				>
					{b("stash")}
				</button>
			)}
			{central ? null : (
				<NotesButton
					hasNotes={hasNotes}
					disabled={!canViewNotes}
					disabledReason={t("networkById.networkMembersTable.notesNoAccess")}
					onClick={() =>
						callModal({
							title: (
								<p>
									{t("networkById.networkMembersTable.notesModalTitle")}{" "}
									<span className="text-primary">{original.name || original.id}</span>
								</p>
							),
							rootStyle: "text-left max-w-2xl w-full",
							showButtons: false,
							content: <MemberNotesModal nwid={original.nwid} memberId={original.id} />,
						})
					}
				/>
			)}
		</div>
	);
};
