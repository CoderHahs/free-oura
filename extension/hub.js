// Content script on membership.ouraring.com. It relays the export list to the
// extension and, only when the extension asks during its own check, presses
// "Request your data" or finds a finished export's download link.
// It never reads or types sign-in details.

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== "free-oura" || e.data.type !== "exports") return;
  chrome.runtime.sendMessage({ type: "exports", data: e.data.data, url: location.href });
});

function findButton(name) {
  return [...document.querySelectorAll("button, a")].find((b) => b.textContent.trim().toLowerCase() === name.toLowerCase());
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.cmd === "request") {
    const b = findButton("Request your data");
    if (b) b.click();
    reply({ ok: !!b });
  } else if (msg.cmd === "link") {
    const label = document.getElementById(`export-${msg.id}-label`);
    const row = label?.closest("li");
    const control = row?.querySelector("a, button");
    if (!control) return reply({ ok: false });
    if (control.tagName === "A" && control.href && !control.href.startsWith("javascript:")) {
      return reply({ ok: true, href: control.href });
    }
    control.click();
    reply({ ok: true, clicked: true });
  }
});
