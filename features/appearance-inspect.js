// Executed in Chrome's isolated world. Return a small structural view of the live main document.
export function describePage({ selector, rules, probe, viewer } = {}) {
  const page = location.origin + location.pathname;
  if (probe) return { page };
  if (rules) {
    try {
      if (viewer) {
        document.querySelector(viewer.rowSelector);
        document.querySelector(viewer.linkSelector);
      }
      const matches = rules.map(({ selector, declarations }) => {
        for (const [property, value] of Object.entries(declarations)) {
          if (!CSS.supports(property, value)) throw new Error(`Invalid value for ${property} on ${selector}.`);
        }
        return { selector, count: document.querySelectorAll(selector).length };
      });
      return { page, matches };
    } catch (error) {
      return { page, error: error.message };
    }
  }

  const safeToken = (value) => /^[a-z_][a-z0-9_-]{0,63}$/i.test(value ?? '') ? value : null;
  const ignored = new Set(['script', 'style', 'link', 'template', 'noscript', 'iframe', 'object', 'input', 'textarea']);
  const landmarks = 'main, header, nav, aside, footer, form, [role="main"], [role="navigation"], [role="complementary"]';
  function describe(element) {
    const tag = element.localName;
    const id = safeToken(element.id);
    const testId = safeToken(element.getAttribute('data-testid'));
    const role = safeToken(element.getAttribute('role'));
    const classNames = [...element.classList].filter(safeToken).slice(0, 3);
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const selector = testId ? `[data-testid="${testId}"]` : id ? `#${CSS.escape(id)}`
      : role ? `${tag}[role="${role}"]` : tag + classNames.map((name) => `.${CSS.escape(name)}`).join('');
    const attributes = [
      id && `id="${id}"`, testId && `data-testid="${testId}"`, role && `role="${role}"`,
      classNames.length && `class="${classNames.join(' ')}"`,
    ].filter(Boolean);
    return {
      selector, tag, opening: `<${[tag, ...attributes].join(' ')}>`,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      style: { display: style.display, position: style.position, color: style.color, backgroundColor: style.backgroundColor, fontSize: style.fontSize, maxWidth: style.maxWidth },
    };
  }

  const elements = [];
  const lines = [];
  let matches;
  if (selector) {
    let roots;
    try { roots = document.querySelectorAll(selector); } catch { return { page, error: 'Invalid inspection selector.' }; }
    matches = roots.length;
    let visited = 0;
    function walk(element, depth) {
      if (++visited > 100 || elements.length >= 32 || ignored.has(element.localName)) return;
      const { tag, opening, ...details } = describe(element);
      elements.push(details);
      const indent = '  '.repeat(depth);
      lines.push(indent + opening);
      if (depth < 4) {
        for (const child of element.children) {
          if (visited >= 100 || elements.length >= 32) break;
          walk(child, depth + 1);
        }
      }
      lines.push(`${indent}</${tag}>`);
    }
    for (let i = 0; i < Math.min(roots.length, 3); i++) walk(roots[i], 0);
  } else {
    const seen = new Set();
    const candidates = new Set([
      ...document.querySelectorAll(`html, body, ${landmarks}`),
      ...document.querySelectorAll('section, [role], [data-testid]'),
    ]);
    let visited = 0;
    for (const element of candidates) {
      if (++visited > 300 || elements.length >= 40) break;
      if (ignored.has(element.localName)) continue;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > innerHeight) continue;
      const { tag, opening, ...details } = describe(element);
      if (seen.has(details.selector)) continue;
      seen.add(details.selector);
      elements.push(details);
      lines.push(`${opening}</${tag}>`);
    }
  }
  return { page, viewport: { width: innerWidth, height: innerHeight }, matches, html: lines.join('\n'), elements };
}
