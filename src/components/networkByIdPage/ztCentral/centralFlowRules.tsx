import { useTranslations } from "next-intl";
import { toast } from "react-hot-toast";
import { api } from "~/utils/api";
import CodeMirror from "@uiw/react-codemirror";
import { okaidia } from "@uiw/codemirror-theme-okaidia";
import { classname } from "@uiw/codemirror-extensions-classname";
import { python } from "@codemirror/lang-python";
import { useEffect, useState } from "react";
import { EditorView } from "@codemirror/view";
// import { useDebounce } from "usehooks-ts";
import { type CustomBackendError } from "~/types/errorHandling";
import { useRouter } from "next/router";
import {
	useTrpcApiErrorHandler,
	useTrpcApiSuccessHandler,
} from "~/hooks/useTrpcApiHandler";

interface IProp {
	central?: boolean;
}

const initialErrorState = { error: null, line: null };
export const CentralFlowRules = ({ central = true }: IProp) => {
	const c = useTranslations("common");
	const b = useTranslations("commonButtons");
	const { query } = useRouter();
	const utils = api.useUtils();

	const handleApiError = useTrpcApiErrorHandler();
	const handleApiSuccess = useTrpcApiSuccessHandler();

	const {
		data: defaultFlowRoute,
		// isLoading,
		mutate: fetchFlowRoute,
	} = api.network.getFlowRule.useMutation({ onError: handleApiError });

	// Local state to store changes to the flow route
	const {
		data: networkById,
		isPending: loadingNetwork,
		error: errorNetwork,
		refetch: refetchNetworkById,
	} = api.network.getNetworkById.useQuery({
		nwid: query.id as string,
		central,
	});

	const [flowRoute, setFlowRoute] = useState(networkById?.network?.rulesSource);
	const [ruleError, setRuleError] = useState(initialErrorState);
	// const debouncedFlowRoute = useDebounce(flowRoute, 500);

	const { mutate: updateFlowRoute } = api.network.setFlowRule.useMutation({
		onSuccess: async () => {
			await utils.network.getNetworkById.invalidate({
				nwid: query.id as string,
				central,
			});
			handleApiSuccess({ actions: [refetchNetworkById] })();
		},
		onError: (error) => {
			let invalidRule: CustomBackendError;
			try {
				invalidRule = JSON.parse(error.message) as CustomBackendError;
			} catch {
				// Only errors in the rules are sent as JSON
				handleApiError(error);
				return;
			}
			setRuleError({ error: invalidRule.error, line: invalidRule.line });
			void toast.error(invalidRule.error);
		},
	});

	useEffect(() => {
		// Empty while the rules load again, which can fail: keep what is shown
		if (defaultFlowRoute === undefined) return;
		setFlowRoute(defaultFlowRoute);
	}, [defaultFlowRoute]);

	useEffect(() => {
		setFlowRoute(networkById?.network?.rulesSource);
	}, [networkById?.network?.rulesSource]);

	// Handle changes in CodeMirror
	const handleFlowRouteChange = (value: string) => {
		setFlowRoute(value);
		setRuleError(initialErrorState);
		// debouncedUpdateFlowRoute();
	};
	// Reset the flow route to the default value
	const handleReset = () => {
		fetchFlowRoute({
			nwid: query.id as string,
			central,
		});
		setRuleError(initialErrorState);
	};
	const classnameExt = classname({
		add: (lineNumber) => {
			if (lineNumber === ruleError.line) {
				return "first-line";
			}
		},
	});
	const errorColorTheme = EditorView.baseTheme({
		"&dark .first-line": { backgroundColor: "#AB2204" },
		"&light .first-line": { backgroundColor: "#AB2204" },
	});

	if (loadingNetwork) {
		// add loading progress bar to center of page, vertially and horizontally
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">
					<progress className="progress progress-primary w-56"></progress>
				</h1>
			</div>
		);
	}
	if (errorNetwork) {
		return (
			<div className="flex flex-col items-center justify-center">
				<h1 className="text-center text-2xl font-semibold">{errorNetwork.message}</h1>
			</div>
		);
	}
	return (
		<div className="collapse-arrow collapse w-full border border-base-300 bg-base-200">
			<input type="checkbox" />
			<div className="collapse-title">{c("flowRules")}</div>
			<div className="collapse-content" style={{ width: "100%" }}>
				<CodeMirror
					tabIndex={0}
					value={flowRoute}
					onChange={handleFlowRouteChange}
					maxHeight="1500px"
					width="100%"
					theme={okaidia}
					extensions={[python(), errorColorTheme, classnameExt]}
					basicSetup={{
						lineNumbers: true,
						highlightActiveLineGutter: false,
						highlightActiveLine: false,
					}}
				/>
				<div className="space-x-4">
					<button
						onClick={() =>
							void updateFlowRoute({
								central,
								nwid: query.id as string,
								updateParams: {
									flowRoute: flowRoute || "#",
								},
							})
						}
						className="btn my-3 bg-base-300"
					>
						{b("saveChanges")}
					</button>
					<button onClick={() => handleReset()} className="btn btn-outline my-3 ">
						{b("reset")}
					</button>
				</div>
			</div>
		</div>
	);
};
