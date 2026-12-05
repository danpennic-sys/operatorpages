import { WorkOS } from "@workos-inc/node";

const COOKIE_NAME = "wos-session";

function getWorkOS(env) {
  return new WorkOS(env.WORKOS_API_KEY, { clientId: env.WORKOS_CLIENT_ID });
}

function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const out = {};
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(v.join("=") || "");
  }
  return out;
}

function setSessionCookie(value, maxAge = 60 * 60 * 24 * 7) {
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function requireCookiePassword(env) {
  if (!env.WORKOS_COOKIE_PASSWORD) {
    throw new Error("WORKOS_COOKIE_PASSWORD is required");
  }
  return env.WORKOS_COOKIE_PASSWORD;
}

// Read sid only. Does not verify the JWT and must not be treated as authentication.
function sidFromAccessToken(accessToken) {
  if (typeof accessToken !== "string") return undefined;
  const part = accessToken.split(".")[1];
  if (!part) return undefined;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return typeof payload.sid === "string" && payload.sid.length > 0
      ? payload.sid
      : undefined;
  } catch {
    return undefined;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const workos = getWorkOS(env);

    // --- Sign in / registration (hosted AuthKit) ---
    if (url.pathname === "/login" || url.pathname === "/register") {
      const authorizationUrl = workos.userManagement.getAuthorizationUrl({
        provider: "authkit",
        clientId: env.WORKOS_CLIENT_ID,
        redirectUri: `${url.origin}/callback`,
        screenHint: url.pathname === "/register" ? "sign-up" : "sign-in",
      });
      return Response.redirect(authorizationUrl, 302);
    }

    // --- Callback ---
    if (url.pathname === "/callback") {
      const code = url.searchParams.get("code");
      if (!code) return new Response("Missing code", { status: 400 });

      try {
        const cookiePassword = requireCookiePassword(env);
        const { sealedSession } = await workos.userManagement.authenticateWithCode({
          clientId: env.WORKOS_CLIENT_ID,
          code,
          session: {
            sealSession: true,
            cookiePassword,
          },
        });

        if (!sealedSession) {
          return new Response("Authentication failed", { status: 401 });
        }

        return new Response(null, {
          status: 302,
          headers: {
            Location: "/profile",
            "Set-Cookie": setSessionCookie(sealedSession),
          },
        });
      } catch {
        return new Response("Authentication failed", { status: 401 });
      }
    }

    // --- Protected profile ---
    if (url.pathname === "/profile") {
      const cookies = parseCookies(request);
      const raw = cookies[COOKIE_NAME];
      if (!raw) {
        return Response.redirect(`${url.origin}/login`, 302);
      }

      try {
        const cookiePassword = requireCookiePassword(env);
        const session = workos.userManagement.loadSealedSession({
          sessionData: raw,
          cookiePassword,
        });

        let auth = await session.authenticate();
        let newCookie = null;

        if (!auth.authenticated) {
          const refreshed = await session.refresh();
          if (!refreshed.authenticated || !refreshed.sealedSession) {
            return Response.redirect(`${url.origin}/login`, 302);
          }
          auth = refreshed;
          newCookie = setSessionCookie(refreshed.sealedSession);
        }

        const body = JSON.stringify(
          {
            authenticated: true,
            user: auth.user,
            message: "Account isolation PoC — profile visible only to the signed-in user.",
          },
          null,
          2
        );

        const headers = { "Content-Type": "application/json" };
        if (newCookie) headers["Set-Cookie"] = newCookie;

        return new Response(body, { headers });
      } catch {
        return Response.redirect(`${url.origin}/login`, 302);
      }
    }

    // --- Sign out (same-origin POST only) ---
    if (url.pathname === "/logout") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "POST" },
        });
      }
      const origin = request.headers.get("Origin");
      if (!origin || origin !== url.origin) {
        return new Response("Forbidden", { status: 403 });
      }

      const cookies = parseCookies(request);
      const raw = cookies[COOKIE_NAME];
      let sessionId;

      if (raw) {
        try {
          const cookiePassword = requireCookiePassword(env);
          const sealed = await workos.userManagement.getSessionFromCookie({
            sessionData: raw,
            cookiePassword,
          });
          sessionId = sidFromAccessToken(sealed && sealed.accessToken);
        } catch {
          /* clear the local cookie regardless */
        }
      }

      let location = "/";
      if (sessionId) {
        try {
          location = workos.userManagement.getLogoutUrl({ sessionId });
        } catch {
          location = "/";
        }
      }

      return new Response(null, {
        status: 303,
        headers: {
          Location: location,
          "Set-Cookie": clearSessionCookie(),
        },
      });
    }

    // --- Health / root ---
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          service: "operatorpages-account-service",
          status: "ok",
          endpoints: ["/login", "/register", "/callback", "/profile", "POST /logout"],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("Not found", { status: 404 });
  },
};
