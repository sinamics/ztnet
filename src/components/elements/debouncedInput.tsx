import {
	useEffect,
	useRef,
	useState,
	type InputHTMLAttributes,
	type KeyboardEvent,
	forwardRef,
} from "react";
import { flushSync } from "react-dom";

// A debounced input react component
export const DebouncedInput = forwardRef<
	HTMLInputElement,
	{
		value: string | number;
		onChange: (value: string | number) => void;
		debounce?: number;
	} & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">
>(({ value: initialValue, onChange, debounce = 500, onKeyDown, ...props }, ref) => {
	const [value, setValue] = useState(initialValue);
	const timeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);

	useEffect(() => {
		setValue(initialValue);
	}, [initialValue]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
	useEffect(() => {
		timeoutRef.current = setTimeout(() => {
			onChange(value);
		}, debounce);

		return () => clearTimeout(timeoutRef.current);
	}, [value]);

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			// This Enter confirms text in an input method editor, it does not submit
			if (event.nativeEvent.isComposing) return;

			// Apply the pending value and render it before the parent handles Enter,
			// otherwise the parent acts on the previous value
			if (value !== initialValue) {
				clearTimeout(timeoutRef.current);
				flushSync(() => onChange(value));
			}
		}
		onKeyDown?.(event);
	};

	return (
		<input
			{...props}
			ref={ref}
			className="input input-bordered input-sm w-full max-w-xs"
			value={value}
			onChange={(e) => setValue(e.target.value)}
			onKeyDown={handleKeyDown}
		/>
	);
});

DebouncedInput.displayName = "DebouncedInput";
