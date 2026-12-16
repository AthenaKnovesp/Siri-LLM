import { respond } from "../oauth/qx.mjs";
import { handleOAuth } from "../oauth/backend.mjs";

const result = handleOAuth(typeof $request === "undefined" ? undefined : $request);
if (result instanceof Promise) result.then(respond);
else respond(result);
