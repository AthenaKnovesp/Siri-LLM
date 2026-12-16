// Temporary QX HTTP Backend diagnostic. No requests, storage access or user data in the reply.
var req = typeof $request === "object" && $request || {};
var url = String(req.url || "").split(/[?#]/)[0];
var path = "/siri-llm/oauth/";
var host = (req.headers || {}).Host || (req.headers || {}).host;
var checks = {
    url: url === "http://127.0.0.1:9999" + path ? "absolute" : url === path ? "path" : url ? "other" : "missing",
    path: req.path === path,
    host: host === "127.0.0.1:9999",
    task: typeof $task !== "undefined" && typeof $task.fetch === "function",
    prefs: typeof $prefs !== "undefined" && typeof $prefs.valueForKey === "function",
    timer: typeof setTimeout === "function",
    promise: typeof Promise === "function",
    globalTask: typeof globalThis !== "undefined" && "$task" in globalThis
};
$done({
    status: "HTTP/1.1 200 OK",
    headers: { "Connection": "Close", "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
    body: "Siri-LLM QX CHECK 1\n" + JSON.stringify(checks, null, 2)
});
