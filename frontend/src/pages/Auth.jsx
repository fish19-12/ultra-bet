import { useEffect, useState } from "react";
import { ArrowLeft, Check, Eye, EyeOff, Gift, LockKeyhole, Phone, Send, UserRound } from "lucide-react";
import { apiRequest } from "../api";

const initialSignup = {
  firstName: "",
  lastName: "",
  phone: "",
  password: "",
  confirmPassword: "",
  referralCode: new URLSearchParams(window.location.search).get("ref") || "",
};

export default function Auth({ mode, onSuccess, onSwitch, onClose }) {
  const isSignup = mode === "signup";
  const [signup, setSignup] = useState(initialSignup);
  const [login, setLogin] = useState({ phone: "", password: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(null);
  const [bonusLoading, setBonusLoading] = useState(false);
  const [bonusError, setBonusError] = useState("");
  const [screen, setScreen] = useState("form");
  const [pendingSignup, setPendingSignup] = useState(null);
  const [otpCode, setOtpCode] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [telegramBinding, setTelegramBinding] = useState(null);
  const [telegramConnected, setTelegramConnected] = useState(false);
  const [telegramOtpSent, setTelegramOtpSent] = useState(false);
  const [telegramWaiting, setTelegramWaiting] = useState(false);
  const [telegramError, setTelegramError] = useState("");

  useEffect(() => {
    if (screen !== "signupOtp" || !pendingSignup?.phone) return;

    let active = true;
    let intervalId;

    setTelegramBinding(null);
    setTelegramConnected(false);
    setTelegramOtpSent(false);
    setTelegramWaiting(false);
    setTelegramError("");

    apiRequest("/api/auth/telegram/binding", {
      method: "POST",
      body: JSON.stringify({ phone: pendingSignup.phone }),
    })
      .then((binding) => {
        if (!active) return;
        setTelegramBinding(binding);
        setTelegramConnected(Boolean(binding.connected));
        if (binding.otpSent) {
          setTelegramOtpSent(true);
          setNotice(binding.message || "Your Telegram verification code was sent.");
          return;
        }
        if (binding.message) setTelegramError(binding.message);

        intervalId = window.setInterval(async () => {
          try {
            const status = await apiRequest(`/api/auth/telegram/binding/${binding.token}`);
            if (!active) return;
            if (status.otpSent) {
              setTelegramConnected(Boolean(status.connected));
              setTelegramOtpSent(true);
              setTelegramWaiting(false);
              setTelegramError("");
              setNotice("Your Telegram verification code was sent. Enter it below.");
              window.clearInterval(intervalId);
            } else if (status.connected) {
              setTelegramConnected(true);
              if (status.message) {
                setTelegramWaiting(false);
                setTelegramError(status.message);
                window.clearInterval(intervalId);
              }
            }
          } catch (requestError) {
            if (!active) return;
            setTelegramError(requestError.message);
            window.clearInterval(intervalId);
          }
        }, 2000);
      })
      .catch((requestError) => {
        if (active) setTelegramError(requestError.message);
      });

    return () => {
      active = false;
      if (intervalId) window.clearInterval(intervalId);
    };
  }, [screen, pendingSignup?.phone]);

  const updateSignup = (field) => (event) => {
    setSignup((current) => ({ ...current, [field]: event.target.value }));
  };

  const acceptWelcomeBonus = async () => {
    setBonusError("");
    setBonusLoading(true);
    try {
      const payload = await apiRequest("/api/auth/welcome-bonus/accept", {
        method: "POST",
        body: JSON.stringify({}),
      });
      localStorage.setItem("ultraBetUser", JSON.stringify(payload.user));
      setSuccess((current) => ({
        ...current,
        user: payload.user,
        phase: "bonus-accepted",
        title: "Welcome bonus accepted!",
        description: "Your 50 ETB play bonus is now in your bonus account.",
      }));
    } catch (requestError) {
      setBonusError(requestError.message);
    } finally {
      setBonusLoading(false);
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    setError("");

    if (screen === "signupOtp") {
      if (!telegramOtpSent) {
        setError("Request your verification code through Telegram first.");
        return;
      }
      if (!/^\d{6}$/.test(otpCode)) {
        setError("Enter the 6-digit code sent to Telegram");
        return;
      }
      setLoading(true);
      try {
        const verified = await apiRequest("/api/auth/player/verify-phone", {
          method: "POST",
          body: JSON.stringify({ phone: pendingSignup.phone, code: otpCode }),
        });
        const auth = {
          token: verified.token || pendingSignup.auth.token,
          user: verified.user || pendingSignup.auth.user,
        };
        localStorage.setItem("ultraBetToken", auth.token);
        localStorage.setItem("ultraBetUser", JSON.stringify(auth.user));
        setSuccess({
          ...auth,
          phase: "registration",
          title: "Registration successful!",
          description: "Your phone number is verified and your One Ultra Bet account is ready.",
        });
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (screen === "forgot") {
      const phone = login.phone.trim();
      if (phone.replace(/\D/g, "").length < 8) {
        setError("Enter your phone number first");
        return;
      }
      setLoading(true);
      try {
        const response = await apiRequest("/api/auth/player/forgot-password", {
          method: "POST",
          body: JSON.stringify({ phone }),
        });
        setNotice(response.message);
        setScreen("resetOtp");
        setError("");
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (screen === "resetOtp") {
      if (!/^\d{6}$/.test(otpCode)) {
        setError("Enter the 6-digit code sent to Telegram");
        return;
      }
      if (resetPassword.length < 6) {
        setError("Password must be at least 6 characters");
        return;
      }
      if (resetPassword !== resetConfirmPassword) {
        setError("Passwords do not match");
        return;
      }
      setLoading(true);
      try {
        const response = await apiRequest("/api/auth/player/reset-password", {
          method: "POST",
          body: JSON.stringify({
            phone: login.phone.trim(),
            code: otpCode,
            password: resetPassword,
            confirmPassword: resetConfirmPassword,
          }),
        });
        setLogin((current) => ({ ...current, password: "" }));
        setOtpCode("");
        setResetPassword("");
        setResetConfirmPassword("");
        setNotice(response.message);
        setScreen("form");
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (isSignup && (!signup.firstName.trim() || !signup.lastName.trim())) {
      setError("Enter your first and last name");
      return;
    }
    if (values.phone.replace(/\D/g, "").length < 8) {
      setError("Enter a valid phone number");
      return;
    }
    if (values.password.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    if (isSignup && signup.password !== signup.confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    setLoading(true);
    try {
      const payload = isSignup
        ? await apiRequest("/api/auth/signup", {
            method: "POST",
            body: JSON.stringify(signup),
          })
        : await apiRequest("/api/auth/player/login", {
            method: "POST",
            body: JSON.stringify(login),
          });

      if (isSignup) {
        setPendingSignup({
          phone: payload.user.phone,
          otpSent: Boolean(payload.otpSent),
          otpMessage: payload.message,
          auth: { token: payload.token, user: payload.user },
        });
        setOtpCode("");
        setScreen("signupOtp");
        setNotice(payload.message);
        return;
      }
      localStorage.setItem("ultraBetToken", payload.token);
      localStorage.setItem("ultraBetUser", JSON.stringify(payload.user));
      setSuccess({
        token: payload.token,
        user: payload.user,
        title: "Welcome back!",
        description: "You have signed in successfully.",
      });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  };

  const values = isSignup ? signup : login;
  const setValue = isSignup
    ? updateSignup
    : (field) => (event) => setLogin((current) => ({ ...current, [field]: event.target.value }));

  if (success) {
    const showBonusOffer = success.phase === "bonus-offer";
    return (
      <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[#090a12]/80 backdrop-blur-md sm:items-center sm:p-5">
        <div className="w-full rounded-t-[28px] border border-white/[0.08] bg-[#171a2b] px-6 pb-8 pt-8 text-center shadow-[0_-20px_70px_rgba(0,0,0,.42)] sm:max-w-[430px] sm:rounded-[28px] sm:px-9 sm:py-10">
          <img src="/logo.png" alt="One Ultra Bet" className="mx-auto h-14 max-w-[180px] object-contain" />
          {showBonusOffer ? (
            <div className="mx-auto mt-7 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-[#f4bd38]/10 text-[#f4bd38] ring-1 ring-[#f4bd38]/20">
              <Gift size={36} />
            </div>
          ) : (
            <div className="mx-auto mt-7 flex h-[76px] w-[76px] items-center justify-center rounded-full bg-emerald-400/10 text-emerald-300 ring-1 ring-emerald-300/20">
              <Check size={38} strokeWidth={3} />
            </div>
          )}
          <h1 className="mt-6 text-2xl font-black">{success.title}</h1>
          <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-white/50">{success.description}</p>
          {showBonusOffer ? (
            <>
              <div className="mt-5 rounded-2xl border border-[#f4bd38]/20 bg-gradient-to-br from-[#392d47] to-[#242037] p-4 text-left">
                <p className="text-xs font-bold uppercase tracking-[.15em] text-[#f4bd38]">A welcome gift for you</p>
                <p className="mt-1 text-2xl font-black">50 ETB <span className="text-sm font-bold text-white/50">play bonus</span></p>
                <p className="mt-2 text-xs leading-5 text-white/55">Accept to add it to your separate bonus balance. Bonus funds are not withdrawable. Games and markets are currently demos, so real wagers are not enabled yet.</p>
              </div>
              {bonusError ? <p role="alert" className="mt-3 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-left text-sm text-red-200">{bonusError}</p> : null}
              <button
                type="button"
                onClick={acceptWelcomeBonus}
                disabled={bonusLoading}
                className="mt-5 h-[52px] w-full rounded-xl bg-[#f4bd38] font-black text-[#17191f] shadow-[0_10px_24px_rgba(244,189,56,.16)] disabled:opacity-60"
              >
                {bonusLoading ? "Adding your bonus..." : "Accept 50 ETB bonus"}
              </button>
              <button type="button" onClick={() => onSuccess(success.user)} className="mt-3 w-full py-2 text-sm font-bold text-white/50 hover:text-white">
                Continue without the bonus
              </button>
            </>
          ) : success.phase === "registration" ? (
            <button
              type="button"
              onClick={() => setSuccess((current) => ({
                ...current,
                phase: "bonus-offer",
                title: "A welcome gift for you",
                description: "Your registration is complete. Accept your one-time bonus below if you would like to claim it.",
              }))}
              className="mt-7 h-[52px] w-full rounded-xl bg-[#f4bd38] font-black text-[#17191f] shadow-[0_10px_24px_rgba(244,189,56,.16)]"
            >
              Continue
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSuccess(success.user)}
              className="mt-7 h-[52px] w-full rounded-xl bg-[#f4bd38] font-black text-[#17191f] shadow-[0_10px_24px_rgba(244,189,56,.16)]"
            >
              Continue to One Ultra Bet
            </button>
          )}
        </div>
      </div>
    );
  }

  if (screen === "signupOtp" || screen === "resetOtp") {
    const isSignupOtp = screen === "signupOtp";
    const resendSignupCode = async () => {
      setError("");
      setLoading(true);
      try {
        const response = await apiRequest("/api/auth/player/resend-verification", {
          method: "POST",
          body: JSON.stringify({ phone: pendingSignup.phone }),
        });
        setPendingSignup((current) => ({
          ...current,
          otpSent: true,
          otpMessage: response.message,
        }));
        setTelegramConnected(true);
        setTelegramOtpSent(true);
        setNotice(response.message);
      } catch (requestError) {
        setError(requestError.message);
      } finally {
        setLoading(false);
      }
    };

    const requestTelegramOtp = () => {
      if (!telegramBinding?.botUrl) {
        setError(telegramError || "Telegram link is not ready yet. Please wait a moment.");
        return;
      }
      window.open(telegramBinding.botUrl, "_blank", "noopener,noreferrer");
      setTelegramWaiting(true);
      setError("");
      setNotice("Telegram opened. Press Start, then tap “Share my Telegram phone.” This page will update when the code is sent.");
    };

    return (
      <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[#090a12]/80 backdrop-blur-md sm:items-center sm:p-5">
        <div className="relative w-full rounded-t-[28px] border border-white/[0.08] bg-[#171a2b] px-5 pb-8 pt-7 shadow-[0_-20px_70px_rgba(0,0,0,.42)] sm:max-w-[470px] sm:rounded-[28px] sm:p-8">
          <button type="button" onClick={onClose} className="absolute right-5 top-5 hidden h-9 w-9 items-center justify-center rounded-full border border-white/10 text-white/50 hover:text-white sm:flex" aria-label="Close">×</button>
          <img src="/logo.png" alt="One Ultra Bet" className="mx-auto h-14 max-w-[180px] object-contain" />
          <div className="mx-auto mt-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#f4bd38]/10 text-[#f4bd38]"><Phone size={25} /></div>
          <h1 className="mt-5 text-center text-2xl font-black">{isSignupOtp ? "Verify with Telegram" : "Reset your password"}</h1>
          <p className="mt-2 text-center text-sm leading-6 text-white/50">
            {isSignupOtp
              ? telegramOtpSent
                ? `We sent an OTP to your Telegram chat for ${pendingSignup.phone}. Enter it below to verify your account.`
                : `Request a code for ${pendingSignup.phone}. Keep this page open while Telegram verifies your number.`
              : `Enter the OTP sent to your Telegram chat, then choose a new password.`}
          </p>
          {notice ? <p className="mt-4 rounded-xl border border-emerald-300/15 bg-emerald-300/[0.07] px-4 py-3 text-center text-sm text-emerald-200">{notice}</p> : null}
          <form onSubmit={submit} className="mt-5 space-y-3">
            {isSignupOtp && !telegramOtpSent ? (
              <button
                type="button"
                disabled={!telegramBinding?.botUrl || telegramWaiting}
                onClick={requestTelegramOtp}
                className="flex h-[52px] w-full items-center justify-center gap-2 rounded-xl border border-[#2AABEE]/30 bg-[#2AABEE]/10 font-black text-[#79cbed] transition hover:bg-[#2AABEE]/15 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send size={18} />
                {telegramWaiting ? "Waiting for Telegram..." : telegramBinding ? "Get OTP via Telegram" : "Preparing Telegram..."}
              </button>
            ) : null}
            <label className="auth-field">
              <Phone size={18} />
              <input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otpCode} onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit OTP" />
            </label>
            {telegramError && isSignupOtp ? <p role="alert" className="rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{telegramError}</p> : null}
            {!isSignupOtp ? (
              <>
                <label className="auth-field">
                  <LockKeyhole size={18} />
                  <input required minLength={6} type="password" autoComplete="new-password" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} placeholder="New password" />
                </label>
                <label className="auth-field">
                  <LockKeyhole size={18} />
                  <input required minLength={6} type="password" autoComplete="new-password" value={resetConfirmPassword} onChange={(event) => setResetConfirmPassword(event.target.value)} placeholder="Confirm new password" />
                </label>
              </>
            ) : null}
            {error ? <div className="rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</div> : null}
            {(!isSignupOtp || telegramOtpSent) ? (
              <button type="submit" disabled={loading} className="flex h-[52px] w-full items-center justify-center rounded-xl bg-[#f4bd38] font-black text-[#17191f] disabled:opacity-60">
                {loading ? "Please wait..." : isSignupOtp ? "Verify and continue" : "Reset password"}
              </button>
            ) : null}
          </form>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
            {isSignupOtp && telegramConnected ? (
              <button type="button" disabled={loading} onClick={resendSignupCode} className="font-bold text-[#f4bd38] disabled:opacity-50">Resend OTP</button>
            ) : !isSignupOtp ? (
              <button type="button" onClick={() => { setScreen("form"); setError(""); setNotice(""); }} className="font-bold text-[#f4bd38]">Back to login</button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[#090a12]/75 backdrop-blur-md sm:items-center sm:p-5">
      <button type="button" onClick={onClose} className="absolute left-4 top-4 flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-[#171a2b] text-white/70 sm:hidden" aria-label="Close">
        <ArrowLeft size={20} />
      </button>

      <div className="relative max-h-[94vh] w-full overflow-y-auto rounded-t-[28px] border border-white/[0.08] bg-[#171a2b] px-5 pb-8 pt-6 shadow-[0_-20px_70px_rgba(0,0,0,.42)] sm:max-w-[470px] sm:rounded-[28px] sm:p-8">
        <button type="button" onClick={onClose} className="absolute right-5 top-5 hidden h-9 w-9 items-center justify-center rounded-full border border-white/10 text-white/50 hover:text-white sm:flex" aria-label="Close">
          ×
        </button>

        <img src="/logo.png" alt="One Ultra Bet" className="mx-auto h-14 max-w-[180px] object-contain" />
        <h1 className="mt-5 text-center text-2xl font-black">{screen === "forgot" ? "Forgot password" : isSignup ? "Create an account" : "Welcome back"}</h1>
        <p className="mt-2 text-center text-sm text-white/45">
          {screen === "forgot" ? "Enter your registered phone number to receive a Telegram reset code." : isSignup ? "Join One Ultra Bet in less than a minute" : "Log in to continue"}
        </p>

        {notice ? <p className="mt-4 rounded-xl border border-emerald-300/15 bg-emerald-300/[0.07] px-4 py-3 text-center text-sm text-emerald-200">{notice}</p> : null}
        <form onSubmit={submit} className="mt-6 space-y-3">
          {isSignup ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="auth-field">
                <UserRound size={18} />
                <input required value={values.firstName} onChange={setValue("firstName")} placeholder="First Name" autoComplete="given-name" maxLength={50} />
              </label>
              <label className="auth-field">
                <UserRound size={18} />
                <input required value={values.lastName} onChange={setValue("lastName")} placeholder="Last Name" autoComplete="family-name" maxLength={50} />
              </label>
            </div>
          ) : null}

          <label className="auth-field">
            <Phone size={18} />
            <input required value={values.phone} onChange={setValue("phone")} placeholder="Phone Number" inputMode="tel" autoComplete="tel" maxLength={20} />
          </label>

          {screen !== "forgot" ? (
            <label className="auth-field">
              <LockKeyhole size={18} />
              <input required minLength={6} value={values.password} onChange={setValue("password")} type={showPassword ? "text" : "password"} placeholder="Password" autoComplete={isSignup ? "new-password" : "current-password"} />
              <button type="button" onClick={() => setShowPassword((shown) => !shown)} className="ml-auto text-white/40" aria-label={showPassword ? "Hide password" : "Show password"}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </label>
          ) : null}

          {isSignup ? (
            <>
              <label className="auth-field">
                <LockKeyhole size={18} />
                <input required minLength={6} value={values.confirmPassword} onChange={setValue("confirmPassword")} type={showPassword ? "text" : "password"} placeholder="Confirm Password" autoComplete="new-password" />
              </label>
              <label className="auth-field">
                <Gift size={18} />
                <input value={values.referralCode} onChange={setValue("referralCode")} placeholder="Referral Code (Optional)" autoCapitalize="characters" />
              </label>
            </>
          ) : null}
          {isSignup ? <p className="px-1 text-xs text-white/40">Use at least 6 characters for your password.</p> : null}

          {error ? (
            <div className="rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</div>
          ) : null}

          <button type="submit" disabled={loading} className="mt-2 flex h-[52px] w-full items-center justify-center rounded-xl bg-[#f4bd38] font-black text-[#17191f] shadow-[0_10px_24px_rgba(244,189,56,.16)] disabled:opacity-60">
            {loading ? "Please wait..." : screen === "forgot" ? "Send reset code" : isSignup ? "Create account" : "Log in"}
          </button>
        </form>

        {screen === "forgot" ? (
          <button type="button" onClick={() => { setScreen("form"); setError(""); setNotice(""); }} className="mt-5 block w-full text-center text-sm font-bold text-[#f4bd38]">
            Back to login
          </button>
        ) : !isSignup ? (
          <button type="button" onClick={() => { setScreen("forgot"); setError(""); setNotice(""); }} className="mt-4 block w-full text-center text-sm font-bold text-[#f4bd38]">
            Forgot password?
          </button>
        ) : null}

        {screen === "form" ? <p className="mt-5 text-center text-sm text-white/55">
          {isSignup ? "Already have an account?" : "Don't have an account?"}
          <button type="button" onClick={onSwitch} className="ml-2 font-bold text-[#f4bd38]">
            {isSignup ? "Log in" : "Sign up"}
          </button>
        </p> : null}
      </div>
    </div>
  );
}
