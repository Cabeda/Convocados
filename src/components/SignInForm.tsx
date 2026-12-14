import React, { useEffect, useRef, useState } from "react";
import {
  TextField, Button, Stack, Alert, Link, Divider, Tabs, Tab, Box,
} from "@mui/material";
import GoogleIcon from "@mui/icons-material/Google";
import EmailIcon from "@mui/icons-material/Email";
import FingerprintIcon from "@mui/icons-material/Fingerprint";
import { useT } from "~/lib/useT";
import { signIn } from "~/lib/auth.client";
import { sanitizeCallbackUrl } from "~/lib/safeRedirect";

function TabPanel({ children, value, index }: { children: React.ReactNode; value: number; index: number }) {
  return value === index ? <Box>{children}</Box> : null;
}

export interface SignInFormProps {
  /** Relative path to return to after a Google redirect / where to send the user on success. */
  callbackURL: string;
  /**
   * Called after a successful email/password sign-in. When provided (modal use)
   * the form does NOT navigate — the caller closes the dialog and revalidates the
   * session in place. When omitted (full-page use) the form navigates to `callbackURL`.
   */
  onSuccess?: () => void;
  /** Show the "no account → sign up" footer link. Default true. */
  showSignUpLink?: boolean;
}

/**
 * Shared sign-in form body: Google button + magic-link / password tabs.
 *
 * Used both by the full-page `SignInPage` and the in-place `SignInModal`.
 * The only context-dependent behaviour is what happens on success:
 *   - full page → `window.location.href = callbackURL`
 *   - modal     → `onSuccess()` (close + revalidate, no navigation)
 *
 * Google sign-in always uses the plain top-level redirect flow on every
 * platform — including iOS PWA. The earlier popup flow was removed because
 * `window.open` on iOS always opens Safari/SFSafariViewController, which has
 * a separate cookie jar from the standalone PWA, so the session cookie was
 * lost. A same-window top-level redirect stays inside the PWA's browsing
 * context on iOS 16.4+.
 *
 * ponytail: iOS < 16.4 may still hand the cross-origin Google redirect to
 * Safari (cookie lost). Those users fall back to email/password. Upgrade
 * path: Sign in with Apple JS (in-jar, needs Apple Developer credentials).
 */
export function SignInForm({ callbackURL: rawCallbackURL, onSuccess, showSignUpLink = true }: SignInFormProps) {
  const t = useT();
  // The sink: every navigation, magic-link and social call below uses this
  // value, so sanitizing here covers full-page, modal and link consumers at
  // once (callers may pass an unsanitized value).
  const callbackURL = sanitizeCallbackUrl(rawCallbackURL);
  const [tab, setTab] = useState(0);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [loading, setLoading] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  // Passkey support is a static browser capability — read it once. When
  // absent the form renders exactly as before (no button, no preload).
  const [passkeySupported] = useState(
    () => typeof window !== "undefined" && "PublicKeyCredential" in window,
  );
  const autofillStarted = useRef(false);

  // Shared success contract for passkey sign-in (button + conditional UI):
  // same onSuccess/navigation split as the password path above.
  const handlePasskeySuccess = () => {
    if (onSuccess) onSuccess();
    else window.location.href = callbackURL;
  };

  const handlePasskeySignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      const result = await signIn.passkey();
      if (result.error) {
        // User dismissed the OS sheet — not an error worth a banner. The
        // plugin client forwards SimpleWebAuthn's WebAuthnError code
        // verbatim, so match the real cancel codes, not just AUTH_CANCELLED.
        const code = "code" in result.error ? (result.error.code ?? "").toUpperCase() : "";
        const cancelled =
          code === "AUTH_CANCELLED" ||
          code === "ERROR_CEREMONY_ABORTED" ||
          code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY";
        if (!cancelled) {
          // Passkey-specific copy — never blame the password for a
          // passkey failure (no password was involved).
          setError(t("passkeySignInError"));
        }
      } else {
        handlePasskeySuccess();
      }
    } catch {
      setError(t("passkeySignInError"));
    } finally {
      setLoading(false);
    }
  };

  // Conditional UI: if the browser can do passkey autofill, start it on
  // mount so users with a passkey get the OS sheet with no button press.
  // Fire-and-forget: cancellations and failures stay silent (the button
  // and the retained fallbacks remain on screen).
  useEffect(() => {
    if (!passkeySupported || autofillStarted.current) return;
    autofillStarted.current = true;
    const pkc = (window as any).PublicKeyCredential;
    if (typeof pkc?.isConditionalMediationAvailable !== "function") return;
    void pkc
      .isConditionalMediationAvailable()
      .then((available: boolean) => {
        if (!available) return null;
        return signIn.passkey({ autoFill: true });
      })
      .then((result: Awaited<ReturnType<typeof signIn.passkey>> | null) => {
        if (result && !result.error) handlePasskeySuccess();
      })
      .catch(() => {
        // Swallowed by design — see above.
      });
    // handlePasskeySuccess closes over callbackURL/onSuccess (stable props here).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passkeySupported]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setUnverified(false);
    setLoading(true);
    try {
      const result = await signIn.email({ email, password });
      if (result.error) {
        const code = (result.error.code ?? "").toUpperCase();
        if (code === "EMAIL_NOT_VERIFIED") {
          setUnverified(true);
          setError(t("emailNotVerified"));
        } else {
          setError(t("authError"));
        }
      } else if (onSuccess) {
        onSuccess();
      } else {
        window.location.href = callbackURL;
      }
    } catch {
      setError(t("authError"));
    } finally {
      setLoading(false);
    }
  };

  const handleMagicLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMagicLinkSent(false);
    setLoading(true);
    try {
      const result = await signIn.magicLink({ email, callbackURL });
      if (result.error) {
        setError(t("magicLinkError"));
      } else {
        setMagicLinkSent(true);
      }
    } catch {
      setError(t("magicLinkError"));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    // Plain top-level redirect on every platform (see component doc comment).
    await signIn.social({ provider: "google", callbackURL });
  };

  const handleTabChange = (_: React.SyntheticEvent, newValue: number) => {
    setTab(newValue);
    setError(null);
    setUnverified(false);
    setMagicLinkSent(false);
  };

  return (
    <Stack spacing={3}>
      {error && <Alert severity="error">{error}</Alert>}
      {unverified && email && (
        <Alert severity="info">
          <Link href={`/auth/verify-email?email=${encodeURIComponent(email)}`} underline="hover">
            {t("resendVerification")}
          </Link>
        </Alert>
      )}
      {magicLinkSent && (
        <Alert severity="success">
          {t("magicLinkSent").replace("{email}", email)}
        </Alert>
      )}

      <Button
        variant="outlined"
        size="large"
        fullWidth
        startIcon={<GoogleIcon />}
        onClick={handleGoogleSignIn}
        type="button"
        data-testid="google-signin"
      >
        {t("signInWithGoogle")}
      </Button>

      {passkeySupported && (
        <Button
          variant="outlined"
          size="large"
          fullWidth
          startIcon={<FingerprintIcon />}
          onClick={handlePasskeySignIn}
          type="button"
          disabled={loading}
          data-testid="passkey-signin"
        >
          {t("signInWithPasskey")}
        </Button>
      )}

      <Divider>{t("or")}</Divider>

      <Tabs value={tab} onChange={handleTabChange} variant="fullWidth" sx={{ minHeight: 40 }}>
        <Tab
          icon={<EmailIcon sx={{ fontSize: 18 }} />}
          iconPosition="start"
          label={t("signInWithEmail")}
          sx={{ minHeight: 40, textTransform: "none" }}
        />
        <Tab label={t("signInWithPassword")} sx={{ minHeight: 40, textTransform: "none" }} />
      </Tabs>

      {/* Magic link tab */}
      <TabPanel value={tab} index={0}>
        <Stack spacing={3} component="form" action="#" method="post" onSubmit={handleMagicLinkSubmit}>
          <TextField
            label={t("email")}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            fullWidth
            autoComplete="email webauthn"
          />
          <Button type="submit" variant="contained" size="large" disabled={loading || magicLinkSent} fullWidth>
            {loading ? t("sendingMagicLink") : t("magicLinkBtn")}
          </Button>
        </Stack>
      </TabPanel>

      {/* Password tab */}
      <TabPanel value={tab} index={1}>
        <Stack spacing={3} component="form" action="#" method="post" onSubmit={handlePasswordSubmit}>
          <TextField
            label={t("email")}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            fullWidth
            autoComplete="email webauthn"
          />
          <TextField
            label={t("password")}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            fullWidth
            autoComplete="current-password webauthn"
          />
          <Button type="submit" variant="contained" size="large" disabled={loading} fullWidth>
            {loading ? t("signingIn") : t("signIn")}
          </Button>
        </Stack>
      </TabPanel>

      {showSignUpLink && (
        <Box textAlign="center">
          <Link href={`/auth/signup?callbackURL=${encodeURIComponent(callbackURL)}`} underline="hover" variant="body2">
            {t("noAccount")} {t("signUp")}
          </Link>
        </Box>
      )}
    </Stack>
  );
}
