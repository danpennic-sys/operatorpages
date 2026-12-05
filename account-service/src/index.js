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
        const { user, accessToken, refreshToken } =
          await workos.userManagement.authenticateWithCode({
            clientId: env.WORKOS_CLIENT_ID,
            code,
          });

        // Seal a minimal session payload (access + refresh + user id)
        const sessionData = JSON.stringify({
          userId: user.id,
          email: user.email,
          accessToken,
          refreshToken,
        });

        // For PoC: store sealed session if cookie password is present, else plain (dev only)
        let cookieValue = sessionData;
        if (env.WORKOS_COOKIE_PASSWORD) {
          const sealed = await workos.userManagement.sealSession({
            sessionData,
            cookiePassword: env.WORKOS_COOKIE_PASSWORD,
          });
          cookieValue = sealed;
        }

        return new Response(null, {
          status: 302,
          headers: {
            Location: "/profile",
            "Set-Cookie": setSessionCookie(cookieValue),
          },
        });
      } catch (err) {
        return new Response(`Auth failed: ${err.message}`, { status: 401 });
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
        let session;
        if (env.WORKOS_COOKIE_PASSWORD) {
          const loaded = await workos.userManagement.loadSealedSession({
            sessionData: raw,
            cookiePassword: env.WORKOS_COOKIE_PASSWORD,
          });
          const auth = await loaded.authenticate();
          if (!auth.authenticated) {
            return Response.redirect(`${url.origin}/login`, 302);
          }
          session = auth.user;
        } else {
          // Dev fallback (not for production)
          session = JSON.parse(raw);
        }

        return new Response(
          JSON.stringify(
            {
              authenticated: true,
              user: session,
              message: "Account isolation PoC — profile visible only to the signed-in user.",
            },
            null,
            2
          ),
          {
            headers: { "Content-Type": "application/json" },
          }
        );
      } catch {
        return Response.redirect(`${url.origin}/login`, 302);
      }
    }

    // --- Sign out ---
    if (url.pathname === "/logout") {
      const cookies = parseCookies(request);
      const raw = cookies[COOKIE_NAME];
      let sessionId;

      if (raw && env.WORKOS_COOKIE_PASSWORD) {
        try {
          const loaded = await workos.userManagement.loadSealedSession({
            sessionData: raw,
            cookiePassword: env.WORKOS_COOKIE_PASSWORD,
          });
          const auth = await loaded.authenticate();
          if (auth.authenticated && auth.sessionId) {
            sessionId = auth.sessionId;
          }
        } catch {
          /* ignore */
        }
      }

      const logoutUrl = sessionId
        ? workos.userManagement.getLogoutUrl({ sessionId })
        : "/";

      return new Response(null, {
        status: 302,
        headers: {
          Location: logoutUrl,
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
          endpoints: ["/login", "/register", "/callback", "/profile", "/logout"],
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("Not found", { status: 404 });
  },
};
