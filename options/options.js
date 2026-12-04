const saved = document.getElementById("saved");
chrome.storage.sync.get({ defaultTab: "notifications" }, ({ defaultTab }) => {
  const input = document.querySelector(`input[name=defaultTab][value="${defaultTab}"]`);
  if (input) input.checked = true;
});
document.querySelectorAll("input[name=defaultTab]").forEach(input => {
  input.addEventListener("change", () => {
    chrome.storage.sync.set({ defaultTab: input.value }, () => {
      saved.classList.add("show");
      setTimeout(() => saved.classList.remove("show"), 1200);
    });
  });
});
