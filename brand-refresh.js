(() => {
  "use strict";
  const builder = document.getElementById("wg-brief-form");
  const quote = document.getElementById("quoteForm");
  if (!builder || !quote) return;
  const field = (id) => document.getElementById(id);
  const details = quote.elements.namedItem("details");
  let lastDraft = "";
  builder.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!builder.reportValidity() || !details) return;
    const project = field("wg-brief-type").value;
    const lines = ["Project brief", "Goal: " + project, "Available inputs: " + field("wg-brief-input").value, "Timing: " + field("wg-brief-timing").value];
    const location = field("wg-brief-location").value.trim();
    if (location) lines.push("Location / scope: " + location);
    const newDraft = lines.join("\n");
    let existing = details.value.trim();
    if (lastDraft && existing.endsWith(lastDraft)) existing = existing.slice(0,-lastDraft.length).trim();
    details.value = existing ? existing + "\n\n" + newDraft : newDraft;
    lastDraft = newDraft;
    quote.elements.namedItem("type").value = project;
    details.dispatchEvent(new Event("input",{bubbles:true}));
    quote.elements.namedItem("type").dispatchEvent(new Event("change",{bubbles:true}));
    field("wg-brief-status").textContent = "Your draft is ready below. Add your contact details, review, then send when ready.";
    const name = quote.elements.namedItem("name");
    if (name) name.focus({preventScroll:true});
    document.getElementById("quote").scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});
  });
})();