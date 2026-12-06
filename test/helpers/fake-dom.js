// A small fake DOM for the sign-in signals (utils/login-signals.js, and content.js with it):
// elements with attributes, a field's type, name and value, child elements and an open
// shadow root, linked as the readers walk them (firstElementChild, nextElementSibling,
// parentElement); a page whose document and window take listeners; and trusted events that
// carry the path a real one takes, and reach the window from a shadow root only when they
// are composed. It records what the readers touch: each element whose localName they read
// (one read for each element visited), each field whose value they read, and each call of
// an event's composedPath().

// The element types a form posts from.
const FIELDS = new Set(['input', 'textarea', 'select']);
// The event types that are composed, as UI events are: they cross shadow boundaries. Others
// (submit, formdata) stay in the shadow tree they are fired in.
const COMPOSED = new Set(['click', 'keydown', 'pointerdown', 'input']);

// Properties defined so that a failed assertion does not print them: the links between
// nodes make a graph that util.inspect would follow without end, and the getters record.
const hidden = (props) => Object.fromEntries(Object.entries(props)
  .map(([key, value]) => [key, typeof value === 'function' ? { get: value, configurable: true } : { value, writable: true, configurable: true }]));

// Each element's attributes, where Element.prototype.getAttribute reads them.
const ATTRIBUTES = new WeakMap();

// The page's Element, for the readers that call Element.prototype.getAttribute.call(el, name):
// it reads el's own attributes, whatever stands in for el.getAttribute (a form's field
// named getAttribute does). Called on anything but an element, it throws, as Chrome's does.
export const Element = {
  prototype: {
    getAttribute(name) {
      const attrs = ATTRIBUTES.get(this);
      if (!attrs) throw new TypeError('Illegal invocation');
      return Object.hasOwn(attrs, name) ? String(attrs[name]) : null;
    },
  },
};

export function createDom() {
  const visited = new Set();
  const valueReads = [];

  // children's parent links and sibling links; parentElement is null under a shadow root.
  function link(parent, children, parentElement) {
    children.forEach((child, i) => {
      Object.assign(child, { parentNode: parent, parentElement, nextElementSibling: children[i + 1] || null });
    });
    parent.firstElementChild = children[0] || null;
  }

  // An element. attrs: its attributes (type and name too); value: a field's value; children:
  // its child elements; shadow: the child elements of its open shadow root.
  function el(localName, { attrs = {}, value = '', children = [], shadow = null } = {}) {
    const node = {
      nodeType: 1,
      tag: localName, // read by the fake itself, without counting a visit
      getAttribute: (name) => Element.prototype.getAttribute.call(node, name),
    };
    ATTRIBUTES.set(node, attrs);
    Object.defineProperties(node, hidden({
      localName: () => {
        visited.add(node);
        return localName;
      },
      value: () => {
        valueReads.push(node);
        return value;
      },
      parentNode: null,
      parentElement: null,
      nextElementSibling: null,
      firstElementChild: null,
      shadowRoot: null,
      children: null,
    }));
    node.children = children;
    if (localName === 'input') node.type = String(attrs.type || 'text').toLowerCase();
    if (FIELDS.has(localName)) node.name = String(attrs.name || '');
    link(node, children, node);
    if (shadow) {
      const root = { nodeType: 11 };
      Object.defineProperties(root, hidden({ host: node, children: shadow, activeElement: null, parentNode: null, firstElementChild: null }));
      link(root, shadow, null);
      node.shadowRoot = root;
    }
    return node;
  }

  // Every element under root's light tree, in tree order, as document.forms reads them.
  function lightTree(root) {
    const out = [];
    const walk = (node) => { for (const child of node.children) { out.push(child); walk(child); } };
    walk(root);
    return out;
  }

  // A page whose root element is html. readyState: the document's; url: its URL and base URL;
  // top: whether its window is a top frame's; opener: its window.opener.
  function page(html, { readyState = 'complete', url = 'https://site.test/login', top = true, opener = null } = {}) {
    const listeners = [];
    const listen = (on) => (type, fn, options) => { listeners.push({ on, type, fn, once: Boolean(options && options.once) }); };
    const window = { opener, addEventListener: listen('window') };
    window.top = top ? window : {};
    const document = {
      nodeType: 9,
      readyState,
      URL: url,
      baseURI: url,
      body: null, // the page checks read no layout here
      documentElement: html,
      firstElementChild: html,
      activeElement: null,
      get forms() { return lightTree(html).filter((node) => node.tag === 'form'); },
      querySelectorAll: () => [],
      addEventListener: listen('document'),
    };
    html.parentNode = document;

    // The path of an event at node: up to the document and the window, through open shadow
    // roots when the event is composed; one that is not ends at its shadow tree's root.
    function pathOf(node, composed) {
      const path = [];
      for (let at = node; at; at = at.nodeType === 11 ? (composed ? at.host : null) : at.parentNode) path.push(at);
      return path.at(-1) === document ? [...path, window] : path;
    }

    // node as a listener on the window sees it: its outermost shadow host, if it is in a shadow tree.
    function retarget(node) {
      let target = node;
      for (let at = node; at; at = at.parentNode) {
        if (at.nodeType === 11) {
          target = at.host;
          at = at.host;
        }
      }
      return target;
    }

    function run(on, type, event) {
      for (const listener of listeners.filter((l) => l.on === on && l.type === type)) {
        if (listener.once) listeners.splice(listeners.indexOf(listener), 1);
        listener.fn(event);
      }
    }

    return {
      window,
      document,
      // A trusted event at target, through the window's listeners when its path reaches the
      // window; props: more of its fields. Returns the event; its pathReads counts the
      // listeners' calls of composedPath().
      fire(type, target, props = {}) {
        const composed = COMPOSED.has(type);
        const path = pathOf(target, composed);
        const event = { type, isTrusted: true, composed, target: retarget(target), pathReads: 0, ...props };
        event.composedPath = () => {
          event.pathReads++;
          return [...path];
        };
        if (path.at(-1) === window) run('window', type, event);
        return event;
      },
      // An event at the document itself (DOMContentLoaded).
      fireDocument(type) {
        run('document', type, { type, isTrusted: true, target: document });
      },
    };
  }

  return {
    el,
    page,
    // The elements visited so far: those whose localName was read.
    visited,
    // The fields whose value was read so far, in order.
    valueReads,
    reset() {
      visited.clear();
      valueReads.length = 0;
    },
  };
}
