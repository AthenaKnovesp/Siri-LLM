import { done } from "../core/deps.mjs";
import { handleOAuth } from "../oauth/backend.mjs";

handleOAuth(globalThis.$request).then(done);
