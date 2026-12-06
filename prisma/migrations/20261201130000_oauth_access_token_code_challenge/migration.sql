-- PKCE (RFC 7636) for the mobile one-time code: store the S256 challenge, never the verifier.
ALTER TABLE "oauthAccessToken" ADD COLUMN "codeChallenge" TEXT;
