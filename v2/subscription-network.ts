import { subscriptionRoute } from "./subscription-policy.js";

const refreshEndpoint = "https://auth.openai.com/oauth/token";
let nativeFetch: typeof fetch | undefined;

/** Constructs a one-shot body so Node cannot replay a POST internally or follow redirects. */
export function oneShotRequest(request: Request, headers: Headers, signal: AbortSignal) {
  if (!request.body) {
    throw new Error("Missing native request body");
  }
  return new Request(request, {
    headers,
    body: request.body,
    redirect: "error",
    signal,
    // Node's native Request supports duplex for one-shot streams.
    ...{ duplex: "half" as const },
  });
}

/** Temporarily closes ambient network access except for Pi's hard-coded OAuth refresh operation. */
export function restrictSubscriptionNetwork() {
  return restrictRefresh(refreshEndpoint);
}

/** Limits ordinary Pi sign-in and refresh to the public ChatGPT OAuth exchange. */
export async function withChatGPTAuth<T>(action: () => Promise<T>) {
  const restore = restrictRefresh("https://auth.openai.com/api/accounts/oauth/token");
  try {
    return await action();
  } finally {
    restore();
  }
}

/** Keep the token exchange for each login separate and refuse redirected credential POSTs. */
function restrictRefresh(endpoint: string) {
  if (nativeFetch) {
    throw new Error("Subscription network scope already active");
  }
  const originalFetch = globalThis.fetch;
  nativeFetch = originalFetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "POST" || request.url !== endpoint) {
      throw new Error("Unexpected native subscription network request");
    }
    return originalFetch(oneShotRequest(request, request.headers, request.signal));
  };
  return () => {
    globalThis.fetch = originalFetch;
    nativeFetch = undefined;
  };
}

/** The budget hook uses the original fetch only after reservation and exact route validation. */
export async function submitSubscription(request: Request) {
  if (!nativeFetch || request.method !== "POST" || request.url !== subscriptionRoute.endpoint) {
    throw new Error("Subscription inference transport is outside its qualified scope");
  }
  return nativeFetch(request);
}
