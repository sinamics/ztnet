import { useLocale } from "next-intl";
import TimeAgo from "react-timeago";

interface Props {
	date: string | number | Date;
	title?: string;
	style?: Intl.RelativeTimeFormatStyle;
}

/** Self-updating "5 minutes ago" / "in 5 days" text in the language of the interface. */
export const RelativeTime = ({ date, title, style = "long" }: Props) => {
	const locale = useLocale();
	const format = new Intl.RelativeTimeFormat(locale, { style });

	return (
		<TimeAgo
			date={date}
			title={title}
			formatter={(value, unit, suffix) =>
				format.format(suffix === "ago" ? -value : value, unit)
			}
		/>
	);
};
