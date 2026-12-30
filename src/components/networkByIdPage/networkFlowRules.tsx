import { useTranslations } from "next-intl";
import { toast } from "react-hot-toast";
import { api } from "~/utils/api";
import CodeMirror from "@uiw/react-codemirror";
import { okaidia } from "@uiw/codemirror-theme-okaidia";
import { classname } from "@uiw/codemirror-extensions-classname";
import { python } from "@codemirror/lang-python";
import { useEffect, useState } from "react";
import { EditorView } from "@codemirror/view";
import { type CustomBackendError } from "~/types/errorHandling";
import { useRouter } from "next/router";
import { useTrpcApiErrorHandler } from "~/hooks/useTrpcApiHandler";
import {
	NetworkConfigFieldset,
	useCanChangeNetworkConfig,
} from "./networkConfigFieldset";

const initialErrorState = { error: null, line: null };
interface IProps {
	organizationId?: string;
}

export const NetworkFlowRules = ({ organizationId }: IProps) => {
	const c = useTranslations("common");
	const b = useTranslations("commonButtons");
	const m = useTranslations("commonToast");
	const { query } = useRouter();
	const utils = api.useUtils();
	const canChangeNetworkConfig = useCanChangeNetworkConfig();
	const handleApiError = useTrpcApiErrorHandler();

	// Local state to store changes to the flow route
	const {
		data: defaultFlowRoute,
		// isLoading,
		mutate: fetchFlowRoute,
	} = api.network.getFlowRule.useMutation({ onError: handleApiError });

	const [flowRoute, setFlowRoute] = useState(defaultFlowRoute);
	const [hasLoaded, setHasLoaded] = useState(false);
	const [ruleError, setRuleError] = useState(initialErrorState);
	// const debouncedFlowRoute = useDebounce(flowRoute, 500);

	const { mutate: updateFlowRoute } = api.network.setFlowRule.useMutation({
		onSuccess: async () => {
			void fetchFlowRoute({ nwid: query.id as string, reset: false });
			await utils.network.getNetworkById.invalidate({
				nwid: query.id as string,
				central: false,
			});
			void toast.success(m("updatedSuccessfully"));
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

	// const debouncedUpdateFlowRoute = useCallback(() => {
	//   void updateFlowRoute({ flowRoute });
	//   // eslint-disable-next-line react-hooks/exhaustive-deps
	// }, [debouncedFlowRoute]);
	useEffect(() => {
		// Empty while the rules load again, which can fail: keep what is shown
		if (defaultFlowRoute === undefined) return;
		setFlowRoute(defaultFlowRoute);
		setHasLoaded(true);
	}, [defaultFlowRoute]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: <explanation>
	useEffect(() => {
		fetchFlowRoute({
			nwid: query.id as string,
			reset: false,
		});
	}, []);

	// Handle changes in CodeMirror
	const handleFlowRouteChange = (value: string) => {
		setFlowRoute(value);
		setRuleError(initialErrorState);
		// debouncedUpdateFlowRoute();
	};
	// Reset the flow route to the default value
	const handleReset = () => {
		void fetchFlowRoute({ nwid: query.id as string, reset: true });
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

	return (
		<div className="collapse-arrow collapse w-full border border-base-300 bg-base-200">
			<input type="checkbox" />
			<div className="collapse-title">{c("flowRules")}</div>
			<div className="collapse-content" style={{ width: "100%" }}>
				<NetworkConfigFieldset>
					<CodeMirror
						tabIndex={0}
						value={flowRoute}
						editable={canChangeNetworkConfig}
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
							// Without the saved rules, saving would replace them with nothing
							disabled={!hasLoaded}
							onClick={() =>
								void updateFlowRoute({
									nwid: query.id as string,
									organizationId,
									updateParams: {
										flowRoute: flowRoute || "#",
									},
								})
							}
							className="btn my-3 bg-base-300"
						>
							{b("saveChanges")}
						</button>
						<button onClick={handleReset} className="btn btn-outline my-3 ">
							{b("reset")}
						</button>
					</div>
				</NetworkConfigFieldset>
			</div>
		</div>
	);
};
