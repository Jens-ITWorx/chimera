'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
test('game, package and exact-confirmation dialogs keep keyboard focus in open order', () => {
  const frames = [], handlers = {}, nodes = new Map(); let document;
  class Element {
    constructor(id, overlay) { this.id = id; this.overlay = overlay; this.hidden = false; this.isConnected = true; this.children = []; this.attributes = {}; this.tabIndex = 0; nodes.set(id, this); }
    getClientRects() { return this.closest('[hidden]') ? [] : [{}]; }
    closest(selector) { return selector === '[hidden]' ? this.hidden ? this : this.overlay?.hidden ? this.overlay : null : null; }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key]; }
    querySelectorAll() { return this.children.flatMap(child => child.children.length ? child.children : [child]); }
    matches() { return this.id.endsWith('-dialog'); }
    querySelector(selector) { return selector.startsWith('#') ? nodes.get(selector.slice(1)) : selector.includes('chimera-dialog-status') ? null : this.children[0]; }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    focus() { assert.equal(Boolean(this.closest('[hidden]')), false, 'closed dialogs must never receive delayed focus'); document.activeElement = this; }
    click() { this.onclick?.(); }
  }
  function dialog(id, cancel) {
    const overlay = new Element(id); overlay.hidden = true;
    const inner = new Element(`${id}-dialog`, overlay), first = new Element(`${id}-first`, overlay), last = new Element(cancel, overlay);
    inner.children = [first, last]; overlay.children = [inner]; return { overlay, inner, first, last };
  }
  const prompt = dialog('prompt-overlay', 'prompt-cancel'), game = dialog('modal-overlay', 'modal-close'), pkg = dialog('ps5-native-packages-overlay', 'ps5-native-packages-close');
  document = { activeElement: null, body: { classList: { toggle() {} } }, getElementById: id => nodes.get(id),
    querySelectorAll: () => [prompt.inner, game.inner, pkg.inner], addEventListener: (name, fn, capture) => { handlers[capture ? `${name}Capture` : name] = fn; } };
  const source = fs.readFileSync('src/renderer/state.js', 'utf8');
  const context = vm.createContext({ document, $: document.getElementById, HTMLElement: Element, requestAnimationFrame: fn => frames.push(fn) });
  vm.runInContext(source.slice(source.indexOf('const _dialogReturnFocus'), source.indexOf("document.addEventListener('error'")), context);
  const flush = () => { while (frames.length) frames.shift()(); };
  const key = (value, shiftKey = false) => ({ key: value, shiftKey, target: document.activeElement, preventDefault() {}, stopImmediatePropagation() {} });
  for (const item of [game, pkg, prompt]) { item.last.onclick = () => context.closeAccessibleDialog(item.overlay); context.openAccessibleDialog(item.overlay, item.first); flush(); }
  handlers.keydown(key('Tab', true)); assert.equal(document.activeElement, prompt.last);
  handlers.keydownCapture(key('Escape')); assert.equal(prompt.overlay.hidden, true); assert.equal(pkg.overlay.hidden, false); assert.equal(game.overlay.hidden, false);
  context.closeAccessibleDialog(pkg.overlay); flush(); assert.equal(document.activeElement, game.first);
});
