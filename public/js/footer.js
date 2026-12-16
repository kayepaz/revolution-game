// The footer on every page: "Revolution Game" and the version, linking to the Changes page, then Privacy and Terms.
// The version is the newest entry in /changes.json (AGENTS.md → Versions).
(() => {
  const add = async () => {
    if (document.querySelector("footer.site-footer")) return;
    const f = document.createElement("footer");
    f.className = "site-footer";
    f.style.cssText = "text-align:center;padding:1.6rem 1rem 2rem;font:400 .82rem/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;color:#8a8074;";
    f.innerHTML = 'Revolution Game <a href="/changes.html" style="color:inherit">version</a>' +
      ' · <a href="/privacy.html" style="color:inherit">Privacy</a> · <a href="/terms.html" style="color:inherit">Terms</a>';
    document.body.append(f);
    try {
      const r = await fetch("/changes.json");
      const { versions } = await r.json();
      f.querySelector("a[href='/changes.html']").textContent = `v${versions[0].version}`;
      f.querySelector("a[href='/changes.html']").title = "What's new";
    } catch { /* keep "version" as the link text */ }
  };
  if (document.body) add(); else document.addEventListener("DOMContentLoaded", add);
})();
