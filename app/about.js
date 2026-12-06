// SPDX-License-Identifier: AGPL-3.0-or-later
// Bypass Web, app/about.js: About this page (privacy, source code, credits), a static dialogue in index.html.
const privov = document.getElementById("privov");
document.getElementById("privbtn").onclick = () => { privov.hidden = false; };
document.getElementById("pv-close").onclick = () => { privov.hidden = true; };
privov.addEventListener("click", ev => { if (ev.target === privov) privov.hidden = true; });
document.addEventListener("keydown", ev => { if (ev.key === "Escape") privov.hidden = true; });
