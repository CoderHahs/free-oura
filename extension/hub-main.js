// Runs in the Membership Hub page's own context. It only watches the page's own
// GraphQL replies for the export list and passes that list to hub.js. It sends
// nothing anywhere and changes nothing on the page.
(() => {
  const QUERY = "GetMemberDataExports";
  const post = (data) => window.postMessage({ source: "free-oura", type: "exports", data }, location.origin);
  const pick = (json) => json?.data?.memberDataExports;

  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await origFetch.apply(this, arguments);
    try {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes(QUERY)) res.clone().json().then((j) => pick(j) && post(pick(j))).catch(() => {});
    } catch { /* never break the page */ }
    return res;
  };

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    if (typeof body === "string" && body.includes(QUERY)) {
      this.addEventListener("load", () => {
        try { const d = pick(JSON.parse(this.responseText)); if (d) post(d); } catch { /* ignore */ }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
