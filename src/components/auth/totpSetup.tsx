import classNames from "classnames";
import { type JSX, useState } from "react";
import { toast } from "react-hot-toast";
import { ErrorCode } from "~/utils/errorCode";
import { useModalStore } from "~/utils/store";
import TwoFactAuthDigits from "./totpDigits";
import { api } from "~/utils/api";
import { IOSIcon } from "~/icons/IOSIcon";
import { AndroidIcon } from "~/icons/androidIcon";
import { WindowsIcon } from "~/icons/windowsIcon";
import { useTranslations } from "next-intl";
import { downloadFile } from "~/utils/downloadFile";

enum SetupStep {
	ConfirmPassword = 0,
	DisplayQrCode = 1,
	EnterTotpCode = 2,
	StoreRecoveryCodes = 3,
}

const WithStep = ({
	step,
	current,
	children,
}: { step: SetupStep; current: SetupStep; children: JSX.Element }) => {
	return step === current ? children : null;
};

const ShowSteps = ({ step }: { step: number }) => {
	const t = useTranslations();
	return (
		<ul className="steps w-full">
			<li
				data-content={`${step > 0 ? "✓" : "?"}`}
				className={classNames("step step-neutral", {
					"step-success": step > 0,
					"step-primary": step === 0,
				})}
			>
				{t("userSettings.account.totp.totpActivation.steps.step1")}
			</li>
			<li
				data-content={`${step > 1 ? "✓" : "?"}`}
				className={classNames("step step-neutral", {
					"step-success": step > 1,
					"step-primary": step === 1,
				})}
			>
				{t("userSettings.account.totp.totpActivation.steps.step2")}
			</li>
			<li
				data-content={`${step > 2 ? "✓" : "?"}`}
				className={classNames("step step-neutral", {
					"step-success": step > 2,
					"step-primary": step === 2,
				})}
			>
				{t("userSettings.account.totp.totpActivation.steps.step3")}
			</li>
		</ul>
	);
};

interface TOTPSetupProps {
	/** Called once the user has seen the recovery codes and closes the last step. */
	onCompleted?: () => void;
}

const TOTPSetup: React.FC<TOTPSetupProps> = ({ onCompleted }) => {
	const closeModal = useModalStore((state) => state.closeModal);
	const t = useTranslations();
	const [state, setState] = useState({
		secret: "",
		dataUri: "",
		password: "",
		totpCode: "",
		recoveryCodes: [],
	});
	const [totpCode, setTotpCode] = useState<string>("");
	const [isSubmitting, setIsSubmitting] = useState(false);
	const [step, setStep] = useState(SetupStep.ConfirmPassword);
	const { refetch: refetchMe } = api.auth.me.useQuery();

	async function handleSetup() {
		setIsSubmitting(true);
		try {
			const response = await fetch("/api/auth/two-factor/totp/setup", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					password: state.password,
				}),
			});
			const body = await response.json();
			if (response.status === 200) {
				setState((prev) => ({ ...prev, secret: body.secret, dataUri: body.dataUri }));
				setStep(SetupStep.DisplayQrCode);
				return;
			}

			if (body.error === ErrorCode.IncorrectPassword) {
				toast.error(t("authPages.toast.incorrectPassword"));
			} else if (body.error === ErrorCode.TooManyRequests) {
				toast.error(t("authPages.toast.tooManyRequests"));
			} else if (body.error) {
				toast.error(t("commonToast.errorOccurred"));
			}
		} catch (error) {
			toast.error(t("commonToast.errorOccurred"));
			console.error(error);
		} finally {
			setIsSubmitting(false);
		}
	}

	async function handleEnable(totpCode: string) {
		setIsSubmitting(true);

		try {
			const response = await fetch("/api/auth/two-factor/totp/enable", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					totpCode,
				}),
			});
			const body = await response.json();
			if (body.error === ErrorCode.IncorrectTwoFactorCode) {
				toast.error(t("authPages.toast.incorrectCode"));
			} else if (body.error) {
				toast.error(t("commonToast.errorOccurred"));
			} else {
				toast.success(t("userSettings.account.totp.enabled"));
				setState((prev) => ({ ...prev, recoveryCodes: body.recoveryCodes }));
				setStep(SetupStep.StoreRecoveryCodes);
			}
		} catch (error) {
			toast.error(t("commonToast.errorOccurred"));
			console.error(error);
		} finally {
			setIsSubmitting(false);
		}
	}

	const completed = () => {
		refetchMe();
		closeModal();
		onCompleted?.();
	};
	return (
		<div className="space-y-10">
			<ShowSteps step={step} />
			<WithStep step={SetupStep.ConfirmPassword} current={step}>
				<form className="space-y-10">
					<section className="flex justify-center">
						<div className="space-y-1">
							<p className="text-sm">
								{t(
									"userSettings.account.totp.totpActivation.confirmPassword.description",
								)}
							</p>
							<input
								type="password"
								value={state.password}
								onChange={(e) => setState({ ...state, password: e.target.value })}
								className="input input-bordered input-sm rounded border"
								placeholder={t("authPages.form.password")}
							/>
						</div>
					</section>
					<footer className="flex justify-end">
						<button
							onClick={handleSetup}
							disabled={isSubmitting}
							type="submit"
							className="btn btn-sm rounded px-4 py-2 btn-primary"
						>
							{isSubmitting ? t("commonSpinners.Checking") : t("commonButtons.next")}
						</button>
					</footer>
				</form>
			</WithStep>
			<WithStep step={SetupStep.DisplayQrCode} current={step}>
				<form className="mt-4 space-y-10">
					<div className="grid grid-cols-2 space-y-5">
						<div className="col-span-2 space-y-5">
							<p className="text-sm">
								{t("userSettings.account.totp.totpActivation.displayQrCode.description")}
							</p>
							<ul>
								<li className="flex items-center text-sm">
									<IOSIcon className="w-5 h-5 mr-1" fill="none" />
									{t("userSettings.account.totp.totpActivation.displayQrCode.IOS")}
									<a
										href="https://itunes.apple.com/us/app/authy/id494168017?mt=8"
										target="_blank"
										rel="noreferrer"
										className="ml-2 text-blue-600 hover:underline"
									>
										Authy
									</a>
								</li>
								<li className="flex items-center text-sm">
									<AndroidIcon className="w-5 h-5 mr-1" fill="none" />
									{t("userSettings.account.totp.totpActivation.displayQrCode.Android")}
									<a
										href="https://play.google.com/store/apps/details?id=com.authy.authy"
										target="_blank"
										rel="noreferrer"
										className="ml-2 text-blue-600 hover:underline"
									>
										Authy
									</a>
								</li>
								<li className="flex items-center text-sm">
									<WindowsIcon className="w-5 h-5 mr-1" fill="none" />
									{t("userSettings.account.totp.totpActivation.displayQrCode.Windows")}

									<a
										href="https://www.microsoft.com/p/authenticator/9wzdncrfj3rj"
										target="_blank"
										rel="noreferrer"
										className="ml-2 text-blue-600 hover:underline"
									>
										Microsoft Authenticator
									</a>
								</li>
							</ul>
							<p className="text-sm">
								{t(
									"userSettings.account.totp.totpActivation.displayQrCode.appDescription",
								)}
							</p>
						</div>
						<p className="mb-2 text-sm">
							{t(
								"userSettings.account.totp.totpActivation.displayQrCode.scanQrDescription",
							)}
						</p>
						<section className="flex justify-center">
							<img src={state.dataUri} alt="totp" width={150} />
						</section>
					</div>
					<p className="mt-2 text-sm">
						{t("userSettings.account.totp.totpActivation.displayQrCode.manualEntry")}
						<kbd className="kbd kbd-lg">{state.secret}</kbd>
					</p>
					<footer className="flex justify-end">
						<button
							onClick={() => setStep(SetupStep.EnterTotpCode)}
							className="btn btn-sm ml-2 rounded px-4 py-2 btn-primary"
							type="submit"
						>
							{t("commonButtons.next")}
						</button>
					</footer>
				</form>
			</WithStep>
			<WithStep step={SetupStep.EnterTotpCode} current={step}>
				<form className="mt-4">
					<div className="mt-4 space-y-10">
						<div className="grid grid-cols-1 text-center">
							<h3 className="text-sm">
								{t("userSettings.account.totp.totpActivation.enterTotpCode.description")}
							</h3>
							<p className="text-sm">
								{t("userSettings.account.totp.totpActivation.enterTotpCode.enterCode")}
							</p>
							<TwoFactAuthDigits value={totpCode} onChange={setTotpCode} />
						</div>
						<footer className="flex justify-end ">
							<button
								type="button"
								className="btn btn-sm ml-2 rounded px-4 py-2 btn-outline"
								onClick={() => setStep(SetupStep.DisplayQrCode)}
							>
								{t("commonButtons.back")}
							</button>
							<button
								onClick={() => handleEnable(totpCode)}
								disabled={isSubmitting}
								type="submit"
								className="btn btn-sm ml-2 rounded px-4 py-2 btn-primary"
							>
								{isSubmitting
									? t("commonSpinners.loading")
									: t("commonButtons.enable2fa")}
							</button>
						</footer>
					</div>
				</form>
			</WithStep>
			<WithStep step={SetupStep.StoreRecoveryCodes} current={step}>
				<form className="mt-4">
					<div className="mt-4 space-y-10">
						<div className="grid grid-cols-1 text-center">
							<h3 className="text-lg font-semibold mb-4">
								{t("userSettings.account.totp.recoveryCodes.title")}
							</h3>
							<p className="text-sm mb-4">
								{t("userSettings.account.totp.recoveryCodes.description")}
							</p>
							<div className="p-4 rounded-lg shadow-inner border">
								<ul className="grid grid-cols-2 gap-2">
									{state.recoveryCodes.map((code) => (
										<li
											key={code}
											className="font-mono text-sm bg-primary/50 p-2 rounded shadow"
										>
											{code}
										</li>
									))}
								</ul>
							</div>
						</div>
						<button
							className="btn btn-sm btn-primary btn-outline w-full"
							type="button"
							onClick={() =>
								downloadFile(
									state.recoveryCodes?.join("\n"),
									"ztnet-2FA-recovery-codes.txt",
								)
							}
						>
							{t("userSettings.account.totp.recoveryCodes.download")}
						</button>
						<footer className="flex justify-end ">
							<button
								onClick={() => completed()}
								disabled={isSubmitting}
								type="submit"
								className="btn btn-sm ml-2 rounded px-4 py-2 btn-primary"
							>
								{isSubmitting ? t("commonSpinners.loading") : t("commonButtons.close")}
							</button>
						</footer>
					</div>
				</form>
			</WithStep>
		</div>
	);
};

export default TOTPSetup;
