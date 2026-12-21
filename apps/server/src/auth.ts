import * as oauth from "oauth4webapi";
import type {
  OAuthConfig,
  OAuthCredentials,
  OAuthProviderId,
} from "./config.ts";

export const SESSION_COOKIE_NAME = "cv_session";
const OAUTH_BIND_COOKIE_NAME = "cv_oauth_bind";
const FLOW_TTL_MS = 10 * 60 * 1000;

interface PendingFlow {
  readonly provider: OAuthProviderId;
  readonly codeVerifier: string;
  readonly nonce: string | null;
  readonly bindToken: string;
  readonly expiresAt: number;
}

export interface OAuthIdentity {
  readonly provider: OAuthProviderId;
  readonly providerUserId: string;
  readonly suggestedName: string;
}

const DISCORD_AS: oauth.AuthorizationServer = {
  issuer: "https://discord.com",
  authorization_endpoint: "https://discord.com/oauth2/authorize",
  token_endpoint: "https://discord.com/api/oauth2/token",
};

const GITHUB_AS: oauth.AuthorizationServer = {
  issuer: "https://github.com",
  authorization_endpoint: "https://github.com/login/oauth/authorize",
  token_endpoint: "https://github.com/login/oauth/access_token",
};

const GOOGLE_ISSUER = new URL("https://accounts.google.com");

/** Parse a named cookie out of a `Cookie` header without regex pitfalls. */
export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  const parts = header.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function buildCookie(
  name: string,
  value: string,
  options: {
    readonly maxAgeSeconds: number;
    readonly secure: boolean;
    readonly path?: string;
  },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? "/"}`,
    `Max-Age=${options.maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function parseProviderId(raw: string): OAuthProviderId | null {
  if (raw === "discord" || raw === "google" || raw === "github") return raw;
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  // UNSAFE-CAST(json): narrowed to non-null, non-array object above.
  return value as Record<string, unknown>;
}

function readStringField(
  obj: Record<string, unknown>,
  key: string,
): string | null {
  const v = obj[key];
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Lightweight OAuth 2.0 + PKCE manager powered by `oauth4webapi`.
 * Supports Discord, Google (OIDC `openid profile`), and GitHub.
 */
export class OAuthManager {
  private readonly pending = new Map<string, PendingFlow>();
  private googleAs: oauth.AuthorizationServer | null = null;

  constructor(
    private readonly config: OAuthConfig,
    private readonly publicBaseUrl: string,
    private readonly cookieSecure: boolean,
  ) {}

  enabledProviders(): OAuthProviderId[] {
    const out: OAuthProviderId[] = [];
    if (this.config.discord) out.push("discord");
    if (this.config.google) out.push("google");
    if (this.config.github) out.push("github");
    return out;
  }

  private creds(provider: OAuthProviderId): OAuthCredentials | null {
    if (provider === "discord") return this.config.discord;
    if (provider === "google") return this.config.google;
    return this.config.github;
  }

  private redirectUri(provider: OAuthProviderId): string {
    return `${this.publicBaseUrl}/api/auth/${provider}/callback`;
  }

  private async resolveServer(
    provider: OAuthProviderId,
  ): Promise<oauth.AuthorizationServer> {
    if (provider === "discord") return DISCORD_AS;
    if (provider === "github") return GITHUB_AS;
    if (this.googleAs) return this.googleAs;
    const res = await oauth.discoveryRequest(GOOGLE_ISSUER);
    this.googleAs = await oauth.processDiscoveryResponse(GOOGLE_ISSUER, res);
    return this.googleAs;
  }

  async beginLogin(
    provider: OAuthProviderId,
    nowMs = Date.now(),
  ): Promise<{
    readonly redirectUrl: string;
    readonly bindCookie: string;
  } | null> {
    const creds = this.creds(provider);
    if (!creds) return null;
    this.sweep(nowMs);

    const as = await this.resolveServer(provider);
    if (!as.authorization_endpoint) return null;

    const state = oauth.generateRandomState();
    const codeVerifier = oauth.generateRandomCodeVerifier();
    const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
    const nonce = provider === "google" ? oauth.generateRandomNonce() : null;
    const bindToken = oauth.generateRandomState();

    this.pending.set(state, {
      provider,
      codeVerifier,
      nonce,
      bindToken,
      expiresAt: nowMs + FLOW_TTL_MS,
    });

    const authUrl = new URL(as.authorization_endpoint);
    authUrl.searchParams.set("client_id", creds.clientId);
    authUrl.searchParams.set("redirect_uri", this.redirectUri(provider));
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    if (provider === "discord") {
      authUrl.searchParams.set("scope", "identify");
    } else if (provider === "google") {
      authUrl.searchParams.set("scope", "openid profile");
      if (nonce) authUrl.searchParams.set("nonce", nonce);
    } else {
      authUrl.searchParams.set("scope", "read:user");
    }

    const bindCookie = buildCookie(OAUTH_BIND_COOKIE_NAME, bindToken, {
      maxAgeSeconds: 600,
      secure: this.cookieSecure,
      path: "/api/auth",
    });

    return { redirectUrl: authUrl.toString(), bindCookie };
  }

  async finishLogin(
    provider: OAuthProviderId,
    callbackUrl: URL,
    request: Request,
    nowMs = Date.now(),
  ): Promise<OAuthIdentity | null> {
    const creds = this.creds(provider);
    if (!creds) return null;
    this.sweep(nowMs);

    const state = callbackUrl.searchParams.get("state");
    if (!state) return null;
    const flow = this.pending.get(state);
    this.pending.delete(state);
    if (!flow || flow.provider !== provider || flow.expiresAt <= nowMs) {
      return null;
    }

    // Verify browser binding cookie to prevent login CSRF.
    const bindCookie = readCookie(request, OAUTH_BIND_COOKIE_NAME);
    if (!bindCookie || bindCookie !== flow.bindToken) return null;

    const as = await this.resolveServer(provider);
    const client: oauth.Client = { client_id: creds.clientId };
    const clientAuth = oauth.ClientSecretPost(creds.clientSecret);
    const params = oauth.validateAuthResponse(as, client, callbackUrl, state);

    const tokenResponse = await oauth.authorizationCodeGrantRequest(
      as,
      client,
      clientAuth,
      params,
      this.redirectUri(provider),
      flow.codeVerifier,
    );

    if (provider === "google") {
      const result = await oauth.processAuthorizationCodeResponse(
        as,
        client,
        tokenResponse,
        {
          expectedNonce: flow.nonce ?? oauth.expectNoNonce,
          requireIdToken: true,
        },
      );
      const claims = oauth.getValidatedIdTokenClaims(result);
      if (!claims?.sub) return null;
      const rawName =
        typeof claims["name"] === "string"
          ? claims["name"]
          : typeof claims["given_name"] === "string"
            ? claims["given_name"]
            : "Player";
      return {
        provider: "google",
        providerUserId: String(claims.sub),
        suggestedName: rawName,
      };
    }

    const result = await oauth.processAuthorizationCodeResponse(
      as,
      client,
      tokenResponse,
    );
    const accessToken = result.access_token;
    if (!accessToken) return null;

    if (provider === "discord") {
      const userRes = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!userRes.ok) return null;
      const body = asRecord(await userRes.json());
      if (!body) return null;
      const id = readStringField(body, "id");
      if (!id) return null;
      const name =
        readStringField(body, "global_name") ??
        readStringField(body, "username") ??
        "Player";
      return {
        provider: "discord",
        providerUserId: id,
        suggestedName: name,
      };
    }

    // GitHub
    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "cursor-volley",
      },
    });
    if (!userRes.ok) return null;
    const body = asRecord(await userRes.json());
    if (!body) return null;
    const rawId = body["id"];
    if (typeof rawId !== "number" && typeof rawId !== "string") return null;
    const name =
      readStringField(body, "name") ??
      readStringField(body, "login") ??
      "Player";
    return {
      provider: "github",
      providerUserId: String(rawId),
      suggestedName: name,
    };
  }

  clearBindCookie(): string {
    return buildCookie(OAUTH_BIND_COOKIE_NAME, "", {
      maxAgeSeconds: 0,
      secure: this.cookieSecure,
      path: "/api/auth",
    });
  }

  sweep(nowMs: number): void {
    for (const [key, flow] of this.pending) {
      if (flow.expiresAt <= nowMs) this.pending.delete(key);
    }
  }
}
