import { useEffect, useState, type RefObject } from "react";

interface IProps {
	name?: string;
	nwid?: string;
	/** the element that shows the name on the page, the bar replaces it once it is scrolled away */
	headingRef: RefObject<HTMLElement | null>;
}

/**
 * Keeps the network name in view while the page is scrolled, so it is always
 * clear which network the members and settings below belong to.
 */
const NetworkNameBar = ({ name, nwid, headingRef }: IProps) => {
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		const heading = headingRef.current;
		if (!heading || typeof IntersectionObserver === "undefined") return;

		const observer = new IntersectionObserver((entries) => {
			setVisible(!entries[entries.length - 1].isIntersecting);
		});
		observer.observe(heading);
		return () => observer.disconnect();
	}, [headingRef]);

	if (!visible) return null;

	// No height of its own, so the page does not move when the bar appears
	return (
		<div className="sticky top-0 z-20 h-0">
			<div
				data-testid="networkNameBar"
				className="flex items-baseline justify-between gap-4 bg-base-200 px-4 py-2 shadow-md sm:px-10"
			>
				<span className="truncate text-lg font-bold" title={name}>
					{name}
				</span>
				<span className="shrink-0 text-sm">{nwid}</span>
			</div>
		</div>
	);
};

export default NetworkNameBar;
