import { useTranslations } from "next-intl";

interface Props {
	hasNotes: boolean;
	disabled?: boolean;
	// Tells why the button is disabled. Without it the tooltip is just "Notes".
	disabledReason?: string;
	onClick: () => void;
}

/** Icon button that opens a notes editor, with a dot when there are notes. */
export const NotesButton = ({
	hasNotes,
	disabled = false,
	disabledReason,
	onClick,
}: Props) => {
	const b = useTranslations("commonButtons");

	return (
		// The tooltip lives on the wrapper: browsers don't show `title` on a disabled button.
		<span title={disabled && disabledReason ? disabledReason : b("notes")}>
			<button
				type="button"
				disabled={disabled}
				aria-label={b("notes")}
				onClick={onClick}
				className="btn btn-outline btn-xs relative rounded-sm px-1.5"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 20 20"
					fill="currentColor"
					className="h-4 w-4"
					aria-hidden="true"
				>
					<path d="M4 3a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8.586a2 2 0 0 0 1.414-.586l2.414-2.414A2 2 0 0 0 17 12.586V5a2 2 0 0 0-2-2H4Zm2 4a1 1 0 0 1 1-1h6a1 1 0 1 1 0 2H7a1 1 0 0 1-1-1Zm1 3a1 1 0 1 0 0 2h3a1 1 0 1 0 0-2H7Z" />
				</svg>
				{hasNotes && !disabled ? (
					<span
						data-testid="notes-indicator"
						className="absolute -right-1 -top-1 inline-block h-2 w-2 rounded-full bg-primary"
					/>
				) : null}
			</button>
		</span>
	);
};
