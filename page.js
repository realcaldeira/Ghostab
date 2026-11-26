if (!window.__ghostabPage || window.__ghostabPage.version !== 2) {
  const elementByRef = new Map();

  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const stripAccents = (value) => clean(value).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

  const register = (el, ref) => {
    elementByRef.set(String(ref), new WeakRef(el));
    return String(ref);
  };

  const byRef = (ref) => {
    const weakRef = elementByRef.get(String(ref || ""));
    const el = weakRef ? weakRef.deref() : null;
    return el && el.isConnected ? el : null;
  };

  const mainText = (limit) => {
    const maxItems = Number(limit) || 50000;
    const root = document.querySelector("article, main, [role='main']") || document.body;
    const text = String((root && root.innerText) || "");
    return {
      url: location.href,
      title: document.title,
      truncated: text.length > maxItems,
      text: text.slice(0, maxItems)
    };
  };

  const setValue = (ref, value) => {
    const el = byRef(ref);
    if (!el) return { error: "ref-not-found" };
    const tag = el.tagName.toLowerCase();
    const notifyChange = () => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) {
      const desired = value === true || value === 1 || value === "true" || value === "1";
      if (el.checked !== desired) el.click();
      return { ok: true, type: el.type, checked: el.checked };
    }
    if (tag === "select") {
      const selectOptions = Array.from(el.options);
      const wanted = stripAccents(value);
      const option = selectOptions.find((item) => item.value === String(value))
        || selectOptions.find((item) => stripAccents(item.textContent) === wanted);
      if (!option) {
        return { error: "option-not-found", availableOptions: selectOptions.slice(0, 20).map((item) => clean(item.textContent)) };
      }
      el.value = option.value;
      notifyChange();
      return { ok: true, type: "select", value: el.value };
    }
    if (tag === "input" || tag === "textarea") {
      const valuePrototype = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      el.focus();
      Object.getOwnPropertyDescriptor(valuePrototype, "value").set.call(el, String(value ?? ""));
      notifyChange();
      return { ok: true, type: el.type || tag, value: el.type === "password" ? "(hidden)" : el.value };
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = String(value ?? "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, type: "contenteditable" };
    }
    return { error: "field-not-supported", tag };
  };

  window.__ghostabPage = { version: 2, register, byRef, mainText, setValue };
}
