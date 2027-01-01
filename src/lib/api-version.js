export const API_VERSION_HEADER = "x-novel-tracker-api-version";
export const API_CLIENT_VERSION_HEADER = "x-novel-tracker-client-version";
export const API_CLIENT_PLATFORM_HEADER = "x-novel-tracker-client-platform";

export const API_CONTRACTS = Object.freeze({
  v1: Object.freeze({
    number: "1",
    endpoints: Object.freeze({
      chapterCatalog: Object.freeze({ method: "POST", path: "/v1/chapters/lookup" }),
      pushMutations: Object.freeze({ method: "POST", path: "/v1/sync/mutations" }),
      pullSync: Object.freeze({ method: "GET", path: "/v1/sync" }),
      deleteSyncData: Object.freeze({ method: "DELETE", path: "/v1/account/data" }),
      deleteAccount: Object.freeze({ method: "DELETE", path: "/v1/account" })
    })
  })
});

// The sign-in API versions separately from sync. 1.8.2 shipped v1 without a
// version in its paths, so later versions must use /better-auth/vN/.
export const AUTH_API_CONTRACTS = Object.freeze({
  v1: Object.freeze({
    number: "1",
    endpoints: Object.freeze({
      authorize: Object.freeze({ method: "GET", path: "/better-auth/authorize" }),
      "login-start": Object.freeze({ method: "POST", path: "/better-auth/extension/login-start" }),
      login: Object.freeze({ method: "POST", path: "/better-auth/extension/login" }),
      exchange: Object.freeze({ method: "POST", path: "/better-auth/extension/exchange" }),
      refresh: Object.freeze({ method: "POST", path: "/better-auth/extension/refresh" }),
      end: Object.freeze({ method: "POST", path: "/better-auth/extension/end" })
    })
  })
});

export const API_VERSION = "v1";
export const AUTH_API_VERSION = "v1";
export const API_VERSION_NUMBER = API_CONTRACTS[API_VERSION].number;
export const AUTH_API_VERSION_NUMBER = AUTH_API_CONTRACTS[AUTH_API_VERSION].number;

const routesOf = (contract) => Object.freeze(Object.fromEntries(
  Object.entries(contract.endpoints).map(([name, endpoint]) => [name, endpoint.path])
));
export const API_ROUTES = routesOf(API_CONTRACTS[API_VERSION]);
export const AUTH_API_ROUTES = routesOf(AUTH_API_CONTRACTS[AUTH_API_VERSION]);

/** Whether a request is for this sync endpoint, in any version still served. */
export function isApiEndpoint(name, { method, path }) {
  return Object.values(API_CONTRACTS).some(({ endpoints }) =>
    endpoints[name]?.method === method && endpoints[name].path === path);
}

export function apiClientHeaders({ version = "unknown", platform = "unknown" } = {}, number = API_VERSION_NUMBER) {
  return {
    [API_VERSION_HEADER]: number,
    [API_CLIENT_VERSION_HEADER]: String(version || "unknown"),
    [API_CLIENT_PLATFORM_HEADER]: String(platform || "unknown")
  };
}
